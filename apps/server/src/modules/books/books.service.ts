import {
    Inject,
    Injectable,
    Logger,
    NotFoundException,
    OnModuleInit
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaClient } from '@prisma/client';
import { BookMetadataService } from '../book-metadata/book-metadata.service';

import { EPub } from 'epub';
import { createReadStream, existsSync, statSync } from 'fs';
import { copyFile, readdir, readFile, rename, stat, unlink } from 'fs/promises';
import * as iconv from 'iconv-lite';
import { join } from 'path';
import { BookFormat } from '../../common/types/prisma-compat';
import {
    normalizeRelativePath,
    resolveWithinRoot,
    safeFileName,
} from '../../common/utils/path-guard';
import { PRISMA_CLIENT } from '../../config/database.module';
import {
    BookLibraryStatsDto,
    BookQueryDto,
    BookResponseDto,
    BookStatsDto,
    CreateBookDto,
    PaginatedBooksDto,
    UpdateBookDto,
} from './dto/books.dto';
import {
    ParsedTxtChapter,
    TXT_PARSER_VERSION,
    parseTxtChapterLines,
    sliceChapterBody,
    splitTxtLines,
} from './parsers/txt-chapter-parser';

export interface BookParagraph {
  id: string;
  index: number;
  text: string;
  charStart: number;
  charEnd: number;
}

// MOBI parser is ESM-only, use dynamic import
let mobiParser: typeof import('@lingo-reader/mobi-parser') | null = null;
async function getMobiParser() {
  if (!mobiParser) {
    mobiParser = await import('@lingo-reader/mobi-parser');
  }
  return mobiParser;
}

@Injectable()
export class BooksService implements OnModuleInit {
  private readonly logger = new Logger(BooksService.name);
  private readonly nasEbookPaths: string[];
  private readonly primaryEbookPath: string;
  private readonly apiBaseUrl: string;

  /**
   * TXT 解析结果缓存（LRU，key 含文件 size/mtime 与解析器版本）。
   * 旧实现每次请求都重读整本书 + 全量逐行正则：翻 300 章就要解析 300 次，
   * 目录/正文/听书段落三处还会各自解析一遍，既慢又容易不一致。
   *
   * 只压 8 本：一本 5MB 的 TXT 在 V8 里约 5~10MB 常驻，再大就不划算
   * （NAS 场景通常一次只读一两本，听书场景最多两三本来回切）。
   */
  private readonly txtCache = new Map<
    string,
    { lines: string[]; chapters: ParsedTxtChapter[] }
  >();
  private static readonly TXT_CACHE_MAX_ENTRIES = 8;

  constructor(
    @Inject(PRISMA_CLIENT) private readonly prisma: PrismaClient,
    private readonly configService: ConfigService,
    private readonly metadataService?: BookMetadataService, // T7: optional metadata service
  ) {
    // NAS_EBOOK_PATH may be a single path or a colon/comma-separated
    // list. We always treat it as an array; the first entry is the
    // "primary" root used for new uploads.
    const configured =
      this.configService.get<string[]>('app.nasEbookPaths') ||
      this.configService.get<string>('app.nasEbookPath') || // legacy single-string form
      '/data/ebooks';
    this.nasEbookPaths = Array.isArray(configured)
      ? (configured.length > 0 ? configured : ['/data/ebooks'])
      : [configured];
    this.primaryEbookPath = this.nasEbookPaths[0];
    this.apiBaseUrl = this.configService.get<string>('app.apiBaseUrl') || 'http://localhost:3000';

    // Log the parsed roots so misconfigurations (typo, missing
    // volume mount) are immediately visible in `docker logs`.
    this.logger.log(
      `NAS_EBOOK_PATH resolved to ${this.nasEbookPaths.length} root(s): ${JSON.stringify(this.nasEbookPaths)}`,
    );
    for (const root of this.nasEbookPaths) {
      if (existsSync(root)) {
        this.logger.log(`  [ok]    ${root}`);
      } else {
        this.logger.warn(
          `  [MISS]  ${root} — directory not found, scan will skip it. ` +
            `If this is unexpected, check the volume mount in docker-compose.yml: ` +
            `for multi-root setups you need a separate host→container bind per root.`,
        );
      }
    }
  }

  /**
   * Resolve a relative `filePath` (as stored on the Book row) to an
   * absolute path on disk. Order of resolution:
   *   1. filePath → root cache populated by the most recent scan.
   *   2. First configured root where `filePath` exists.
   *   3. `join(primaryEbookPath, filePath)` — used so callers can
   *      surface a clear "file not found" error from a stable path.
   */
  private resolveEbookPath(filePath: string): string {
    // The path comes from the API (POST/PUT /books) or from the scanner.
    // It must always be relative to one of the authorized roots —
    // `../../etc/passwd` and friends are rejected here instead of
    // being handed to the filesystem layer.
    const relative = normalizeRelativePath(filePath);

    const cached = this.filePathRootCache.get(relative);
    if (cached) {
      const candidate = resolveWithinRoot(cached, relative);
      if (existsSync(candidate)) return candidate;
    }
    for (const root of this.nasEbookPaths) {
      const candidate = resolveWithinRoot(root, relative);
      if (existsSync(candidate)) {
        this.filePathRootCache.set(relative, root);
        return candidate;
      }
    }
    return resolveWithinRoot(this.primaryEbookPath, relative);
  }

  onModuleInit() {
    this.scanLocalBooks().catch(() => {
      // ignore scan errors on startup
    });
  }

  async create(dto: CreateBookDto): Promise<BookResponseDto> {
    // Calculate file hash and size if file exists
    let fileHash: string | undefined;
    let fileSize: bigint | undefined;

    const fullPath = this.resolveEbookPath(dto.filePath);
    if (existsSync(fullPath)) {
      try {
        const crypto = await import('crypto');
        const hash = crypto.createHash('sha256');
        await new Promise<void>((resolve, reject) => {
          createReadStream(fullPath)
            .on('data', (chunk) => hash.update(chunk))
            .on('end', () => {
              fileHash = hash.digest('hex');
              const stats = statSync(fullPath);
              fileSize = BigInt(stats.size);
              resolve();
            })
            .on('error', reject);
        });
      } catch {
        // ignore hash errors
      }
    }

    const book = await this.prisma.book.create({
      data: {
        title: dto.title,
        author: dto.author,
        description: dto.description,
        isbn: dto.isbn,
        publisher: dto.publisher,
        publishedDate: dto.publishedDate ? new Date(dto.publishedDate) : undefined,
        language: dto.language || 'en',
        format: dto.format,
        filePath: dto.filePath,
        fileHash,
        fileSize,
      },
      include: {
        bookTags: { include: { tag: true } },
      },
    });

    return this.toBookResponse(book);
  }

  async createFromUpload(file: Express.Multer.File): Promise<BookResponseDto> {
    // Fix multer encoding issue: originalname may be incorrectly encoded as Latin1
    const originalname = Buffer.from(file.originalname, 'latin1').toString('utf8');
    console.log(`[BooksService] createFromUpload: raw originalname="${file.originalname}", fixed originalname="${originalname}"`);

    const ext = originalname.split('.').pop()?.toLowerCase() || '';
    const ebookExts = ['txt', 'epub', 'pdf', 'mobi', 'azw3', 'fb2', 'djvu'];
    if (!ebookExts.includes(ext)) {
      throw new Error(`不支持的文件格式: ${ext}`);
    }

    // Only the plain file name is used — a client must not be able to
    // smuggle a path (`../../evil.epub`) into the upload directory.
    const safeName = safeFileName(originalname);

    const destPath = resolveWithinRoot(this.primaryEbookPath, safeName);

    // If file already exists, append a number
    let finalFileName = safeName;
    let finalDestPath = destPath;
    let counter = 1;
    while (existsSync(finalDestPath)) {
      const nameWithoutExt = safeName.replace(/\.[^/.]+$/, '');
      finalFileName = `${nameWithoutExt} (${counter}).${ext}`;
      finalDestPath = resolveWithinRoot(this.primaryEbookPath, finalFileName);
      counter++;
    }

    try {
      await rename(file.path, finalDestPath);
    } catch (err: any) {
      // EXDEV: cross-device link not permitted — fall back to copy + unlink
      if (err.code === 'EXDEV') {
        await copyFile(file.path, finalDestPath);
        await unlink(file.path);
      } else {
        throw err;
      }
    }

    const fileStat = statSync(finalDestPath);
    const title = finalFileName.replace(/\.[^/.]+$/, '').replace(/[_-]/g, ' ');
    console.log(`[BooksService] createFromUpload: finalFileName="${finalFileName}", title="${title}"`);

    const existing = await this.prisma.book.findFirst({
      where: { filePath: finalFileName, isDeleted: false },
    });
    if (existing) {
      return this.toBookResponse(existing);
    }

    const crypto = await import('crypto');
    const hash = crypto.createHash('sha256');
    let fileHash: string | undefined;
    await new Promise<void>((resolve, reject) => {
      createReadStream(finalDestPath)
        .on('data', (chunk) => hash.update(chunk))
        .on('end', () => {
          fileHash = hash.digest('hex');
          resolve();
        })
        .on('error', reject);
    });

    const book = await this.prisma.book.create({
      data: {
        title,
        author: 'Unknown',
        format: ext,
        filePath: finalFileName,
        fileSize: BigInt(fileStat.size),
        fileHash,
        language: 'zh',
        metadata: '{}',
      },
      include: {
        bookTags: { include: { tag: true } },
      },
    });

    // T7: auto metadata fetch
    if (this.metadataService) {
      this.metadataService.fetchAndUpdateBook(book.id).catch(() => {
        // ignore metadata fetch errors
      });
    }

    return this.toBookResponse(book);
  }

  /**
   * Map of `filePath` (as stored on Book) → root directory that first
   * surfaced that path during the most recent scan. Used by
   * `resolveEbookPath` to look up the correct absolute path on disk
   * even after server restarts. Entries are written by
   * `collectEbookFilesRecursively` and read by `resolveEbookPath`.
   *
   * On a server restart the map starts empty; missing entries fall
   * through to "first existing root" / primary root, which is
   * correct for the common single-root deployment and still works
   * when the user has multiple roots with non-overlapping file names.
   */
  private readonly filePathRootCache = new Map<string, string>();

  async scanLocalBooks(): Promise<number> {
    const ebookExts = ['txt', 'epub', 'pdf', 'mobi', 'azw3', 'fb2', 'djvu'];
    let added = 0;

    try {
      const entries = await this.collectEbookFilesRecursively(ebookExts);
      for (const { filePath, rootPath } of entries) {
        const ext = filePath.split('.').pop()?.toLowerCase() || '';
        const existing = await this.prisma.book.findFirst({
          where: { filePath, isDeleted: false },
        });
        if (existing) {
          // Refresh root cache from re-scan results (e.g. user moved
          // the file to a different root and restarted the server).
          this.filePathRootCache.set(filePath, rootPath);
          continue;
        }

        const fullPath = join(rootPath, filePath);
        const fileStat = await stat(fullPath);
        const fileName = filePath.split(/[\\/]/).pop() || filePath;
        const title = fileName.replace(/\.[^/.]+$/, '').replace(/[_-]/g, ' ');

        const createdBook = await this.prisma.book.create({
          data: {
            title,
            author: 'Unknown',
            format: ext,
            filePath,
            fileSize: BigInt(fileStat.size),
            language: 'zh',
            metadata: '{}',
          },
        });
        this.filePathRootCache.set(filePath, rootPath);

        // T7: auto metadata fetch
        if (this.metadataService) {
          this.metadataService.fetchAndUpdateBook(createdBook.id).catch(() => {
            // ignore
          });
        }
        added++;
      }
    } catch {
      // ignore scan errors
    }
    return added;
  }

  /**
   * Walk every configured NAS root in priority order and return the
   * list of ebook files (with the root that surfaced each one). On
   * collisions — same relative path in two roots — the earlier root
   * wins and the later one is skipped, so the on-disk canonical
   * location is deterministic and matches the user's primary root.
   */
  private async collectEbookFilesRecursively(
    ebookExts: string[],
    rootOverride?: string,
    relativePath = '',
  ): Promise<{ filePath: string; rootPath: string }[]> {
    const roots = rootOverride ? [rootOverride] : this.nasEbookPaths;
    const seen = new Set<string>();
    const out: { filePath: string; rootPath: string }[] = [];

    for (const root of roots) {
      let entries: import('fs').Dirent[];
      try {
        const currentPath = relativePath ? join(root, relativePath) : root;
        entries = await readdir(currentPath, { withFileTypes: true });
      } catch {
        // Root doesn't exist or isn't readable; skip it. Single-root
        // setups keep working because the default '/data/ebooks' is
        // the only entry and is allowed to be missing in dev.
        continue;
      }

      for (const entry of entries) {
        const nextRelativePath = relativePath
          ? join(relativePath, entry.name)
          : entry.name;
        if (entry.isDirectory()) {
          const nested = await this.collectEbookFilesRecursively(
            ebookExts,
            root,
            nextRelativePath,
          );
          for (const f of nested) {
            if (seen.has(f.filePath)) continue;
            seen.add(f.filePath);
            out.push(f);
          }
          continue;
        }

        if (!entry.isFile()) continue;
        const ext = entry.name.split('.').pop()?.toLowerCase() || '';
        if (!ebookExts.includes(ext)) continue;
        if (seen.has(nextRelativePath)) continue;
        seen.add(nextRelativePath);
        out.push({ filePath: nextRelativePath, rootPath: root });
      }
    }

    return out;
  }


  // ─── Chapter Parsing ─────────────────────────────────────────────────────

  private async readTextFile(fullPath: string): Promise<string> {
    const buffer = await readFile(fullPath);
    // UTF-8 BOM
    if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
      return buffer.toString('utf-8');
    }
    // Try UTF-8 first, fallback to GBK if replacement characters appear
    const utf8 = buffer.toString('utf-8');
    if (!utf8.includes('\uFFFD')) {
      return utf8;
    }
    return iconv.decode(buffer, 'gbk');
  }

  /**
   * 读取 + 解析 TXT，带 LRU 缓存。
   *
   * 缓存 key 包含 size / mtime / 解析器版本：文件被替换、或解析算法升级
   * （TXT_PARSER_VERSION 递增）都会自动失效，不需要手动清缓存。
   */
  private async loadTxtDocument(
    filePath: string,
  ): Promise<{ lines: string[]; chapters: ParsedTxtChapter[] }> {
    const fullPath = this.resolveEbookPath(filePath);
    if (!existsSync(fullPath)) {
      throw new NotFoundException('TXT file not found');
    }

    const fileStat = await stat(fullPath);
    const cacheKey = `${filePath}|${fileStat.size}|${fileStat.mtimeMs}|${TXT_PARSER_VERSION}`;

    const cached = this.txtCache.get(cacheKey);
    if (cached) {
      // 命中后移到队尾，维持 LRU 顺序
      this.txtCache.delete(cacheKey);
      this.txtCache.set(cacheKey, cached);
      return cached;
    }

    const text = await this.readTextFile(fullPath);
    const lines = splitTxtLines(text);
    const chapters = parseTxtChapterLines(lines);

    this.txtCache.set(cacheKey, { lines, chapters });
    if (this.txtCache.size > BooksService.TXT_CACHE_MAX_ENTRIES) {
      const oldest = this.txtCache.keys().next().value;
      if (oldest !== undefined) this.txtCache.delete(oldest);
    }

    return { lines, chapters };
  }

  private async parseTxtChapters(filePath: string): Promise<ParsedTxtChapter[]> {
    const { chapters } = await this.loadTxtDocument(filePath);
    return chapters;
  }

  async getChapters(
    id: string,
  ): Promise<{ title: string; index: number; level?: number; anchor?: string }[]> {
    const book = await this.prisma.book.findUnique({
      where: { id, isDeleted: false },
    });
    if (!book) throw new NotFoundException('Book not found');

    if (book.format === 'txt') {
      const chapters = await this.parseTxtChapters(book.filePath);
      // level/anchor 是新增的可选字段：老客户端忽略即可，
      // 新客户端用它区分「卷/章」并做稳定的进度定位。
      return chapters.map((c, i) => ({
        title: c.title,
        index: i,
        level: c.level,
        anchor: c.anchor,
      }));
    }

    if (book.format === 'epub') {
      const chapters = await this.parseEpubChapters(book.filePath);
      return chapters.map((c) => ({ title: c.title, index: c.index }));
    }

    if (book.format === 'mobi' || book.format === 'azw3') {
      const chapters = await this.parseMobiChapters(book.filePath);
      return chapters.map((c) => ({ title: c.title, index: c.index }));
    }

    // For other formats, return a single chapter placeholder
    return [{ title: '全文', index: 0 }];
  }

  async getChapterContent(id: string, chapterIndex: number): Promise<{ title: string; content: string }> {
    const book = await this.prisma.book.findUnique({
      where: { id, isDeleted: false },
    });
    if (!book) throw new NotFoundException('Book not found');

    if (book.format === 'txt') {
      return this.getTxtChapterContent(book.filePath, chapterIndex);
    }

    if (book.format === 'epub') {
      return this.getEpubChapterContent(book.filePath, chapterIndex);
    }

    if (book.format === 'mobi' || book.format === 'azw3') {
      return this.getMobiChapterContent(book.filePath, chapterIndex);
    }

    throw new NotFoundException('Chapter content only supported for txt, epub, and mobi files');
  }

  private async getTxtChapterContent(filePath: string, chapterIndex: number): Promise<{ title: string; content: string }> {
    const { lines, chapters } = await this.loadTxtDocument(filePath);
    if (chapterIndex < 0 || chapterIndex >= chapters.length) {
      throw new NotFoundException('Chapter not found');
    }

    // contentStartLine / 标题行剔除逻辑都收敛在 sliceChapterBody 里：
    // 首章可能带前导内容，且每章末尾不能把下一章的标题当正文。
    const contentLines = sliceChapterBody(chapters, chapterIndex, lines);
    const content = contentLines.join('\n').trim();

    return {
      title: chapters[chapterIndex].title,
      content: content || '(本章无内容)',
    };
  }

  // ─── EPUB Parsing ────────────────────────────────────────────────────────

  private async parseEpubChapters(filePath: string): Promise<{ title: string; id: string; index: number }[]> {
    const fullPath = this.resolveEbookPath(filePath);
    if (!existsSync(fullPath)) return [];

    try {
      const epub = new EPub(fullPath);
      await epub.parse();

      // Use TOC for chapter titles, fallback to spine order
      const tocMap = new Map<string, string>();
      for (const tocItem of epub.toc) {
        // href may contain fragment like "chapter1.xhtml#section1"
        const baseHref = tocItem.href.split('#')[0];
        if (!tocMap.has(baseHref) || tocItem.level === 0) {
          tocMap.set(baseHref, tocItem.title);
        }
      }

      const chapters: { title: string; id: string; index: number }[] = [];
      for (let i = 0; i < epub.flow.length; i++) {
        const item = epub.flow[i];
        const href = item.href;
        const title = tocMap.get(href) || (item.title as string) || `第 ${i + 1} 章`;
        chapters.push({ title, id: item.id, index: i });
      }

      return chapters;
    } catch (err) {
      console.error('Failed to parse EPUB:', err);
      return [];
    }
  }

  // ─── Paragraph Extraction (TTS-friendly) ────────────────────────────────

  /**
   * Extract paragraphs from a chapter's HTML.
   * - splits the HTML on <p>, <h1>..<h6>, <li>, <blockquote>
   * - strips any remaining tags from each block
   * - skips blocks with empty / whitespace-only text
   * - returns stable ids of the form "p-<n>" and char offsets so the
   *   client can compute a progress bar.
   */
  private extractParagraphs(html: string): BookParagraph[] {
    if (!html) return [];
    const blockTag = '(?:p|h[1-6]|li|blockquote|div)';
    const re = new RegExp(`<${blockTag}\\b[^>]*>([\\s\\S]*?)<\\/${blockTag}>`, 'gi');
    const out: BookParagraph[] = [];
    let cursor = 0;
    let idx = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(html)) !== null) {
      const inner = m[1]
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<[^>]+>/g, '')
        .replace(/&nbsp;/g, ' ')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/\s+/g, ' ')
        .trim();
      if (!inner) continue;
      out.push({
        id: `p-${idx}`,
        index: idx,
        text: inner,
        charStart: cursor,
        charEnd: cursor + inner.length,
      });
      cursor += inner.length + 1;
      idx += 1;
    }
    return out;
  }

  /** Public entry point used by Reader-TTS. */
  async getChapterParagraphs(
    id: string,
    chapterIndex: number,
  ): Promise<{ title: string; paragraphs: BookParagraph[] }> {
    const book = await this.prisma.book.findUnique({ where: { id, isDeleted: false } });
    if (!book) throw new NotFoundException('Book not found');

    if (book.format === 'txt') {
      return this.getTxtChapterParagraphs(book.filePath, chapterIndex);
    }
    if (book.format === 'epub') {
      return this.getEpubChapterParagraphs(book.filePath, chapterIndex);
    }
    if (book.format === 'mobi' || book.format === 'azw3') {
      return this.getMobiChapterParagraphs(book.filePath, chapterIndex);
    }
    // Fallback: legacy content endpoint, split on blank lines.
    const { title, content } = await this.getChapterContent(id, chapterIndex);
    return {
      title,
      paragraphs: content
        .split(/\n\s*\n+/)
        .map((para, i) => ({ id: `p-${i}`, index: i, text: para.trim(), charStart: 0, charEnd: para.length }))
        .filter((p) => p.text.length > 0),
    };
  }

  private async getEpubChapterParagraphs(
    filePath: string,
    chapterIndex: number,
  ): Promise<{ title: string; paragraphs: BookParagraph[] }> {
    const fullPath = this.resolveEbookPath(filePath);
    if (!existsSync(fullPath)) {
      throw new NotFoundException('EPUB file not found');
    }
    try {
      const epub = new EPub(fullPath);
      await epub.parse();
      if (chapterIndex < 0 || chapterIndex >= epub.flow.length) {
        throw new NotFoundException('Chapter not found');
      }
      const item = epub.flow[chapterIndex];
      const rawHtml = await epub.getChapterRaw(item.id);
      const withImages = await this.inlineEpubImages(epub, rawHtml, item.href);
      const cleanContent = this.cleanEpubHtml(withImages, item.href);
      const paragraphs = this.extractParagraphs(cleanContent);
      let title = (item.title as string) || `第 ${chapterIndex + 1} 章`;
      const tocItem = epub.toc.find((t) => t.href.split('#')[0] === item.href);
      if (tocItem) title = tocItem.title as string;
      return { title, paragraphs };
    } catch (err) {
      if (err instanceof NotFoundException) throw err;
      console.error('Failed to get EPUB paragraphs:', err);
      throw new NotFoundException('Failed to read EPUB chapter');
    }
  }

  private async getTxtChapterParagraphs(
    filePath: string,
    chapterIndex: number,
  ): Promise<{ title: string; paragraphs: BookParagraph[] }> {
    const { lines, chapters } = await this.loadTxtDocument(filePath);
    if (chapterIndex < 0 || chapterIndex >= chapters.length) {
      throw new NotFoundException('Chapter not found');
    }
    const contentLines = sliceChapterBody(chapters, chapterIndex, lines);
    const body = contentLines.join('\n').trim();
    const blocks = body
      .split(/\n\s*\n+/)
      .map((b) => b.replace(/\s+/g, ' ').trim())
      .filter(Boolean);
    const paragraphs: BookParagraph[] = [];
    let cursor = 0;
    blocks.forEach((b, i) => {
      paragraphs.push({ id: `p-${i}`, index: i, text: b, charStart: cursor, charEnd: cursor + b.length });
      cursor += b.length + 1;
    });
    return { title: chapters[chapterIndex].title, paragraphs };
  }

  private async getMobiChapterParagraphs(
    filePath: string,
    chapterIndex: number,
  ): Promise<{ title: string; paragraphs: BookParagraph[] }> {
    let mobi: any;
    const fullPath = this.resolveEbookPath(filePath);
    if (!existsSync(fullPath)) throw new NotFoundException('MOBI/AZW3 file not found');
    try {
      const parser = await getMobiParser();
      mobi = await parser.initMobiFile(fullPath);
      const spine = mobi.getSpine();
      if (chapterIndex < 0 || chapterIndex >= spine.length) {
        throw new NotFoundException('Chapter not found');
      }
      const chapterId = spine[chapterIndex].id;
      const chapter = mobi.loadChapter(chapterId);
      if (!chapter) throw new NotFoundException('Failed to load chapter');
      const cleanContent = this.cleanEpubHtml(chapter.html, '');
      const paragraphs = this.extractParagraphs(cleanContent);
      let title = `第 ${chapterIndex + 1} 章`;
      const toc = mobi.getToc();
      const resolved = mobi.resolveHref(chapterId);
      if (resolved) {
        const baseId = resolved.id;
        const findTitle = (items: any[]): string | undefined => {
          for (const item of items) {
            const itemBase = item.href.split('#')[0];
            if (itemBase === baseId || item.href === baseId) return item.label;
            if (item.children?.length) {
              const found = findTitle(item.children);
              if (found) return found;
            }
          }
          return undefined;
        };
        const tocTitle = findTitle(toc);
        if (tocTitle) title = tocTitle;
      }
      return { title, paragraphs };
    } catch (err) {
      if (err instanceof NotFoundException) throw err;
      console.error('Failed to get MOBI paragraphs:', err);
      throw new NotFoundException('Failed to read MOBI/AZW3 chapter');
    } finally {
      if (mobi) {
        try { mobi.destroy(); } catch { /* ignore */ }
      }
    }
  }

  private async getEpubChapterContent(filePath: string, chapterIndex: number): Promise<{ title: string; content: string }> {
    const fullPath = this.resolveEbookPath(filePath);
    if (!existsSync(fullPath)) {
      throw new NotFoundException('EPUB file not found');
    }

    try {
      const epub = new EPub(fullPath);
      await epub.parse();

      if (chapterIndex < 0 || chapterIndex >= epub.flow.length) {
        throw new NotFoundException('Chapter not found');
      }

      const item = epub.flow[chapterIndex];
      // Use getChapterRaw (not getChapter) so the <img src="..."> attributes
      // survive: getChapter does a buggy relative-path rewrite that strips
      // the src entirely if the image's href doesn't match a manifest entry
      // by raw concatenation (which it never does for ../Images/foo.jpg
      // because the manifest stores the absolute-style href).
      const rawHtml = await epub.getChapterRaw(item.id);

      // Replace <img src="..."> references with inline data URIs so the
      // client can render images without any extra HTTP round-trips
      // (and without needing to know the EPUB's internal file layout).
      const withImages = await this.inlineEpubImages(epub, rawHtml, item.href);

      // Clean HTML for reading: remove scripts, styles, keep basic structure
      const cleanContent = this.cleanEpubHtml(withImages, item.href);

      // Try to get title from TOC
      let title = (item.title as string) || `第 ${chapterIndex + 1} 章`;
      const tocItem = epub.toc.find((t) => t.href.split('#')[0] === item.href);
      if (tocItem) {
        title = tocItem.title as string;
      }

      return {
        title,
        content: cleanContent || '(本章无内容)',
      };
    } catch (err) {
      console.error('Failed to get EPUB chapter:', err);
      throw new NotFoundException('Failed to read EPUB chapter');
    }
  }

  /**
   * Walk through the chapter HTML and replace every <img src="..."> with
   * a data URI. The chapter is identified by its href within the EPUB
   * (e.g. "OEBPS/Text/chapter1.xhtml"), and image srcs are resolved
   * relative to that chapter's parent directory.
   *
   * The EPub lib exposes image bytes via getImage(id); we look the id up
   * in the manifest by matching the resolved href.
   */
  private async inlineEpubImages(epub: any, html: string, chapterHref: string): Promise<string> {
    if (!html) return html;
    // Match <img ... src="..."> tags. Use a non-greedy match for the src
    // attribute; the tag itself may carry other attributes (alt, class, etc.)
    const imgRegex = /<img\b([^>]*?)\ssrc=(["'])([^"']+)\2([^>]*)>/gi;
    const matches: { match: string; prefix: string; src: string; suffix: string; quote: string }[] = [];
    let m: RegExpExecArray | null;
    while ((m = imgRegex.exec(html)) !== null) {
      matches.push({
        match: m[0],
        prefix: m[1] || '',
        src: m[3],
        suffix: m[4] || '',
        quote: m[2],
      });
    }
    if (matches.length === 0) return html;

    // Build a quick lookup: archive-href -> manifest id
    const hrefToId = new Map<string, string>();
    for (const [id, info] of Object.entries<any>(epub.manifest || {})) {
      if (info && typeof info.href === 'string') {
        hrefToId.set(info.href, id);
      }
    }

    // The chapter's href may be e.g. "OEBPS/Text/chapter1.xhtml". The
    // base directory for resolving relative image paths is the chapter's
    // parent, e.g. "OEBPS/Text/".
    const baseDir = chapterHref.includes('/')
      ? chapterHref.substring(0, chapterHref.lastIndexOf('/') + 1)
      : '';

    let result = html;
    for (const match of matches) {
      // Skip data URIs, absolute URLs, or already-resolved URLs
      if (
        /^(data:|https?:\/\/|blob:|file:)/i.test(match.src)
      ) {
        continue;
      }

      // Resolve the src against the chapter's base directory.
      const resolvedHref = this.resolveEpubPath(baseDir, match.src);
      const manifestId = hrefToId.get(resolvedHref);
      if (!manifestId) {
        // Image not in manifest (could be a remote URL, or path mismatch);
        // leave the original src so the WebView can try to load it.
        continue;
      }

      try {
        const { data, mimeType } = await epub.getImage(manifestId);
        const dataUri = `data:${mimeType};base64,${data.toString('base64')}`;
        const replacement = `<img${match.prefix} src=${match.quote}${dataUri}${match.quote}${match.suffix}>`;
        result = result.replace(match.match, replacement);
      } catch (err) {
        // If the image can't be read for any reason, fall back to the
        // original src so the chapter still renders.
        console.warn(`[epub] failed to inline image ${match.src}:`, (err as Error).message);
      }
    }
    return result;
  }

  /**
   * Resolve a relative href against a base directory, both expressed in
   * POSIX style (forward slashes). Handles ".." segments. Returns an
   * absolute-style path within the EPUB archive.
   */
  private resolveEpubPath(baseDir: string, relative: string): string {
    if (!relative) return baseDir;
    // Already absolute (rare for EPUB hrefs)
    if (relative.startsWith('/')) return relative.substring(1);

    const stack: string[] = baseDir.split('/').filter(Boolean);
    for (const seg of relative.split('/')) {
      if (!seg || seg === '.') continue;
      if (seg === '..') {
        stack.pop();
        continue;
      }
      stack.push(seg);
    }
    return stack.join('/');
  }

  /**
   * Clean EPUB HTML for reading:
   * - Remove scripts and event handlers
   * - Inline styles that break reading layout
   * - Keep basic text structure (p, h1-h6, img, etc.)
   */
  private cleanEpubHtml(html: string, baseHref: string): string {
    if (!html) return '';

    // Remove DOCTYPE, html, head, body tags - keep inner content
    let cleaned = html
      .replace(/<!DOCTYPE[^>]*>/gi, '')
      .replace(/<html[^>]*>/gi, '')
      .replace(/<\/html>/gi, '')
      .replace(/<head[^>]*>[\s\S]*?<\/head>/gi, '')
      .replace(/<body[^>]*>/gi, '')
      .replace(/<\/body>/gi, '');

    // Remove scripts
    cleaned = cleaned.replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '');
    cleaned = cleaned.replace(/<script[^>]*\/>/gi, '');

    // Remove inline event handlers
    cleaned = cleaned.replace(/\son\w+="[^"]*"/gi, '');
    cleaned = cleaned.replace(/\son\w+='[^']*'/gi, '');

    // Remove style tags (we'll apply reader's own styles)
    cleaned = cleaned.replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '');

    // Remove class attributes that may conflict with reader styles
    cleaned = cleaned.replace(/\sclass="[^"]*"/gi, '');
    cleaned = cleaned.replace(/\sclass='[^']*'/gi, '');

    // Remove id attributes (may conflict)
    cleaned = cleaned.replace(/\sid="[^"]*"/gi, '');
    cleaned = cleaned.replace(/\sid='[^']*'/gi, '');

    // Remove style attributes
    cleaned = cleaned.replace(/\sstyle="[^"]*"/gi, '');
    cleaned = cleaned.replace(/\sstyle='[^']*'/gi, '');

    // Clean up excessive whitespace
    cleaned = cleaned.replace(/\n\s*\n/g, '\n');

    return cleaned.trim();
  }

  // ─── MOBI / AZW3 Parsing ─────────────────────────────────────────────────

  private async parseMobiChapters(filePath: string): Promise<{ title: string; id: string; index: number }[]> {
    const fullPath = this.resolveEbookPath(filePath);
    if (!existsSync(fullPath)) return [];

    let mobi: any;
    try {
      const parser = await getMobiParser();
      mobi = await parser.initMobiFile(fullPath);
      const spine = mobi.getSpine();
      const toc = mobi.getToc();

      // Build TOC map: href -> title
      const tocMap = new Map<string, string>();
      const walkToc = (items: any[]) => {
        for (const item of items) {
          const baseHref = item.href.split('#')[0];
          if (!tocMap.has(baseHref)) {
            tocMap.set(baseHref, item.label);
          }
          if (item.children && item.children.length > 0) {
            walkToc(item.children);
          }
        }
      };
      walkToc(toc);

      const chapters: { title: string; id: string; index: number }[] = [];
      for (let i = 0; i < spine.length; i++) {
        const item = spine[i];
        // For MOBI, try to resolve href from id to find TOC title
        let title: string | undefined;
        const resolved = mobi.resolveHref(item.id);
        if (resolved) {
          // resolved has { id, selector }, use id to match spine item
          const baseId = resolved.id;
          title = tocMap.get(baseId);
        }
        chapters.push({
          title: title || `第 ${i + 1} 章`,
          id: item.id,
          index: i,
        });
      }

      return chapters;
    } catch (err) {
      console.error('Failed to parse MOBI/AZW3:', err);
      return [];
    } finally {
      if (mobi) {
        try { mobi.destroy(); } catch { /* ignore */ }
      }
    }
  }

  private async getMobiChapterContent(filePath: string, chapterIndex: number): Promise<{ title: string; content: string }> {
    const fullPath = this.resolveEbookPath(filePath);
    if (!existsSync(fullPath)) {
      throw new NotFoundException('MOBI/AZW3 file not found');
    }

    let mobi: any;
    try {
      const parser = await getMobiParser();
      mobi = await parser.initMobiFile(fullPath);
      const spine = mobi.getSpine();

      if (chapterIndex < 0 || chapterIndex >= spine.length) {
        throw new NotFoundException('Chapter not found');
      }

      const chapterId = spine[chapterIndex].id;
      const chapter = mobi.loadChapter(chapterId);

      if (!chapter) {
        throw new NotFoundException('Failed to load chapter');
      }

      // Clean HTML for reading
      const cleanContent = this.cleanEpubHtml(chapter.html, '');

      // Try to get title from TOC
      let title = `第 ${chapterIndex + 1} 章`;
      const toc = mobi.getToc();
      const resolved = mobi.resolveHref(chapterId);
      if (resolved) {
        const baseId = resolved.id;
        const findTitle = (items: any[]): string | undefined => {
          for (const item of items) {
            // MOBI TOC href may be internal IDs like "_123" or "html#anchor"
            const itemBase = item.href.split('#')[0];
            if (itemBase === baseId || item.href === baseId) {
              return item.label;
            }
            if (item.children && item.children.length > 0) {
              const found = findTitle(item.children);
              if (found) return found;
            }
          }
          return undefined;
        };
        const tocTitle = findTitle(toc);
        if (tocTitle) title = tocTitle;
      }

      return {
        title,
        content: cleanContent || '(本章无内容)',
      };
    } catch (err) {
      console.error('Failed to get MOBI/AZW3 chapter:', err);
      throw new NotFoundException('Failed to read MOBI/AZW3 chapter');
    } finally {
      if (mobi) {
        try { mobi.destroy(); } catch { /* ignore */ }
      }
    }
  }

  async findAll(query: BookQueryDto, userId?: string): Promise<PaginatedBooksDto> {
    const {
      page = 1,
      limit = 20,
      search,
      format,
      author,
      authorId,
      language,
      progress,
      sortBy = 'createdAt',
      order = 'desc',
      fields = 'full',
    } = query;
    const summary = fields === 'summary';
    const safePage = Math.max(1, page);
    const safeLimit = Math.min(Math.max(1, limit), 200);
    const skip = (safePage - 1) * safeLimit;
    const sortOrder: 'asc' | 'desc' = order === 'asc' ? 'asc' : 'desc';

    // Auto-scan local books if DB is empty
    const totalCount = await this.prisma.book.count({ where: { isDeleted: false } });
    if (totalCount === 0) {
      await this.scanLocalBooks();
    }

    const where: Record<string, any> = { isDeleted: false };
    if (format) where.format = format;
    if (language) where.language = language;
    if (author) where.author = { contains: author };
    if (search) {
      // 书库搜索框同时匹配书名与作者
      where.OR = [
        { title: { contains: search } },
        { author: { contains: search } },
      ];
    }
    // 按当前用户阅读状态过滤（未登录时无法关联进度，保持原样）
    if (userId && progress && progress !== 'all') {
      if (progress === 'reading') {
        where.readingProgress = {
          some: { userId, progressPct: { gt: 0, lt: 100 } },
        };
      } else if (progress === 'completed') {
        where.readingProgress = {
          some: { userId, progressPct: { gte: 100 } },
        };
      } else if (progress === 'unread') {
        where.readingProgress = {
          none: { userId, progressPct: { gt: 0 } },
        };
      }
    }

    const include: any = {
      bookTags: { include: { tag: true } },
    };
    if (authorId) {
      include.bookAuthors = {
        where: { authorId },
        include: { author: true },
      };
    } else {
      include.bookAuthors = {
        include: { author: true },
      };
    }

    const sortField = BooksService.resolveBookSortField(sortBy);

    const totalPromise = this.prisma.book.count({ where });
    // 全库阅读状态统计只在首页计算，翻页时不需要重复统计（客户端保留上次结果）
    const statsPromise =
      safePage === 1
        ? this.getUserLibraryStats(userId)
        : Promise.resolve<BookLibraryStatsDto | undefined>(undefined);
    let books: any[];
    if (sortField === 'lastReadAt' && userId) {
      books = await this.findBooksPageOrderedByLastRead(
        where,
        include,
        userId,
        skip,
        safeLimit,
        sortOrder,
      );
    } else {
      // 非阅读时间排序：按字段 + id 二级排序，避免翻页时相同值记录顺序漂移导致重复/遗漏
      books = await this.prisma.book.findMany({
        where,
        skip,
        take: safeLimit,
        orderBy: [
          { [sortField === 'lastReadAt' ? 'createdAt' : sortField]: sortOrder },
          { id: sortOrder },
        ],
        include,
      });
    }

    const [total, stats] = await Promise.all([totalPromise, statsPromise]);

    const progressMap = await this.loadProgressMap(
      userId,
      books.map((b) => b.id),
    );

    return {
      books: books.map((b) => this.toBookResponse(b, progressMap.get(b.id), summary)),
      total,
      page: safePage,
      limit: safeLimit,
      totalPages: Math.ceil(total / safeLimit),
      ...(stats ? { stats } : {}),
    };
  }

  /** 允许排序的 Book 字段白名单（外加 lastRead 别名 → 按 readingProgress.lastReadAt 排序） */
  private static readonly SORTABLE_BOOK_FIELDS = new Set([
    'createdAt',
    'updatedAt',
    'title',
    'author',
    'readCount',
    'downloadCount',
    'publishedDate',
  ]);

  private static resolveBookSortField(sortBy: string): string {
    const alias =
      sortBy === 'lastRead' || sortBy === 'lastReadAt'
        ? 'lastReadAt'
        : sortBy === 'addedAt'
          ? 'createdAt'
          : sortBy;
    if (alias === 'lastReadAt') return 'lastReadAt';
    return BooksService.SORTABLE_BOOK_FIELDS.has(alias) ? alias : 'createdAt';
  }

  private async loadProgressMap(userId: string | undefined, bookIds: string[]) {
    const progresses = userId && bookIds.length > 0
      ? await this.prisma.readingProgress.findMany({
          where: { userId, bookId: { in: bookIds } },
        })
      : [];
    return new Map(progresses.map((p) => [p.bookId, p]));
  }

  /**
   * 全库阅读状态统计（header 展示用，与分页/筛选无关）。
   * 与客户端原本的判定保持一致：progressPct === 0 算未读、0<p<100 在读、>=100 已读完。
   */
  private async getUserLibraryStats(userId?: string): Promise<BookLibraryStatsDto> {
    const base = { isDeleted: false };
    if (!userId) {
      const total = await this.prisma.book.count({ where: base });
      return { total, unread: total, reading: 0, completed: 0 };
    }

    const [total, reading, completed] = await Promise.all([
      this.prisma.book.count({ where: base }),
      this.prisma.book.count({
        where: {
          ...base,
          readingProgress: { some: { userId, progressPct: { gt: 0, lt: 100 } } },
        },
      }),
      this.prisma.book.count({
        where: {
          ...base,
          readingProgress: { some: { userId, progressPct: { gte: 100 } } },
        },
      }),
    ]);
    return {
      total,
      unread: Math.max(0, total - reading - completed),
      reading,
      completed,
    };
  }

  /**
   * 按当前用户「最近阅读」排序的分页查询。
   *
   * Prisma 不支持按一对多关联字段排序，这里分两段拼接：
   *   1. 有阅读时间记录的书（按 lastReadAt 排序）
   *   2. 其余书（按 createdAt 排序）
   * 并依据 skip/take 精确切出当页，保证翻页结果稳定、可完整遍历。
   */
  private async findBooksPageOrderedByLastRead(
    where: Record<string, any>,
    include: any,
    userId: string,
    skip: number,
    take: number,
    order: 'asc' | 'desc',
  ): Promise<any[]> {
    const progressRows = await this.prisma.readingProgress.findMany({
      where: { userId, lastReadAt: { not: null } },
      orderBy: [{ lastReadAt: order }, { id: order }],
      select: { bookId: true },
    });
    const orderedProgressIds = progressRows.map((p) => p.bookId);

    // 满足当前筛选条件、且读过（有 lastReadAt）的书，保持最近阅读顺序
    let progressedIds: string[] = [];
    if (orderedProgressIds.length > 0) {
      const matched = await this.prisma.book.findMany({
        where: { ...where, id: { in: orderedProgressIds } },
        select: { id: true },
      });
      const matchedSet = new Set(matched.map((b) => b.id));
      progressedIds = orderedProgressIds.filter((id) => matchedSet.has(id));
    }

    const pageIds: string[] = [];
    if (skip < progressedIds.length) {
      pageIds.push(...progressedIds.slice(skip, skip + take));
    }

    if (pageIds.length < take) {
      // 无阅读记录的书：排在有阅读记录的书之后，按 createdAt 排序
      const whereWithoutProgress = { ...where };
      delete whereWithoutProgress.readingProgress;
      const andConditions: any[] = [whereWithoutProgress];
      if (where.readingProgress) andConditions.push({ readingProgress: where.readingProgress });
      andConditions.push({
        readingProgress: { none: { userId, lastReadAt: { not: null } } },
      });

      const rest = await this.prisma.book.findMany({
        where: { AND: andConditions },
        skip: Math.max(0, skip - progressedIds.length),
        take: take - pageIds.length,
        orderBy: [{ createdAt: order }, { id: order }],
        select: { id: true },
      });
      pageIds.push(...rest.map((b) => b.id));
    }

    if (pageIds.length === 0) return [];

    const fullBooks = await this.prisma.book.findMany({
      where: { id: { in: pageIds }, isDeleted: false },
      include,
    });
    const bookMap = new Map(fullBooks.map((b) => [b.id, b]));
    return pageIds
      .map((id) => bookMap.get(id))
      .filter((b): b is NonNullable<typeof b> => Boolean(b));
  }

  async findOne(id: string, userId?: string): Promise<BookResponseDto> {
    const book = await this.prisma.book.findUnique({
      where: { id, isDeleted: false },
      include: {
        bookTags: { include: { tag: true } },
        bookAuthors: {
          include: { author: true },
          orderBy: { sortOrder: 'asc' },
        },
      },
    });

    if (!book) {
      throw new NotFoundException(`Book with id ${id} not found`);
    }

    const progress = userId
      ? await this.prisma.readingProgress.findUnique({
          where: { userId_bookId: { userId, bookId: id } },
        })
      : null;

    return this.toBookResponse(book, progress);
  }

  async update(id: string, dto: UpdateBookDto): Promise<BookResponseDto> {
    const existing = await this.prisma.book.findUnique({ where: { id, isDeleted: false } });
    if (!existing) {
      throw new NotFoundException(`Book with id ${id} not found`);
    }

    const book = await this.prisma.book.update({
      where: { id },
      data: {
        ...dto,
        publishedDate: dto.publishedDate ? new Date(dto.publishedDate) : undefined,
      },
      include: { bookTags: { include: { tag: true } } },
    });

    return this.toBookResponse(book);
  }

  async remove(id: string): Promise<void> {
    const existing = await this.prisma.book.findUnique({ where: { id, isDeleted: false } });
    if (!existing) {
      throw new NotFoundException(`Book with id ${id} not found`);
    }

    // Soft delete
    await this.prisma.book.update({
      where: { id },
      data: { isDeleted: true },
    });
  }

  /**
   * Full sync: scan all local books, add new ones, mark missing ones as deleted.
   * Also re-fetches metadata for all existing books.
   */
  async fullSync(): Promise<{ added: number; removed: number; updated: number }> {
    const ebookExts = ['txt', 'epub', 'pdf', 'mobi', 'azw3', 'fb2', 'djvu'];
    let added = 0;
    let removed = 0;
    let updated = 0;

    try {
      // 1. Collect all files on disk (across every configured NAS root)
      const entries = await this.collectEbookFilesRecursively(ebookExts);
      const filePathsOnDisk = new Set(entries.map((e) => e.filePath));

      // 2. Get all existing books from DB
      const existingBooks = await this.prisma.book.findMany({
        where: { isDeleted: false },
        select: { id: true, filePath: true, title: true },
      });
      const existingPaths = new Map(existingBooks.map((b) => [b.filePath, b]));

      // 3. Add new books
      for (const { filePath, rootPath } of entries) {
        if (existingPaths.has(filePath)) continue;

        const ext = filePath.split('.').pop()?.toLowerCase() || '';
        const fullPath = join(rootPath, filePath);
        const fileStat = await stat(fullPath);
        const fileName = filePath.split(/[\\/]/).pop() || filePath;
        const title = fileName.replace(/\.[^/.]+$/, '').replace(/[_-]/g, ' ');

        const createdBook = await this.prisma.book.create({
          data: {
            title,
            author: 'Unknown',
            format: ext,
            filePath,
            fileSize: BigInt(fileStat.size),
            language: 'zh',
            metadata: '{}',
          },
        });
        this.filePathRootCache.set(filePath, rootPath);

        if (this.metadataService) {
          this.metadataService.fetchAndUpdateBook(createdBook.id).catch(() => {});
        }
        added++;
      }

      // 4. Mark missing books as deleted
      for (const book of existingBooks) {
        if (!filePathsOnDisk.has(book.filePath)) {
          await this.prisma.book.update({
            where: { id: book.id },
            data: { isDeleted: true },
          });
          removed++;
        }
      }

      // 5. Re-fetch metadata for all existing books
      for (const book of existingBooks) {
        if (filePathsOnDisk.has(book.filePath) && this.metadataService) {
          this.metadataService.fetchAndUpdateBook(book.id).catch(() => {});
          updated++;
        }
      }
    } catch {
      // ignore errors
    }

    return { added, removed, updated };
  }

  /**
   * Incremental sync: only add new books found on disk, no removal or metadata refresh.
   */
  async incrementalSync(): Promise<{ added: number }> {
    const ebookExts = ['txt', 'epub', 'pdf', 'mobi', 'azw3', 'fb2', 'djvu'];
    let added = 0;

    try {
      const entries = await this.collectEbookFilesRecursively(ebookExts);

      for (const { filePath, rootPath } of entries) {
        const existing = await this.prisma.book.findFirst({
          where: { filePath, isDeleted: false },
        });
        if (existing) {
          this.filePathRootCache.set(filePath, rootPath);
          continue;
        }

        const ext = filePath.split('.').pop()?.toLowerCase() || '';
        const fullPath = join(rootPath, filePath);
        const fileStat = await stat(fullPath);
        const fileName = filePath.split(/[\\/]/).pop() || filePath;
        const title = fileName.replace(/\.[^/.]+$/, '').replace(/[_-]/g, ' ');

        const createdBook = await this.prisma.book.create({
          data: {
            title,
            author: 'Unknown',
            format: ext,
            filePath,
            fileSize: BigInt(fileStat.size),
            language: 'zh',
            metadata: '{}',
          },
        });
        this.filePathRootCache.set(filePath, rootPath);

        if (this.metadataService) {
          this.metadataService.fetchAndUpdateBook(createdBook.id).catch(() => {});
        }
        added++;
      }
    } catch {
      // ignore errors
    }

    return { added };
  }

  async getCover(id: string): Promise<{ stream: unknown; contentType: string }> {
    const book = await this.prisma.book.findUnique({
      where: { id, isDeleted: false },
      select: { coverUrl: true, filePath: true, title: true },
    });

    if (!book) {
      throw new NotFoundException(`Book with id ${id} not found`);
    }

    // Return cover URL or generate placeholder
    if (book.coverUrl) {
      // Proxy external cover
      return { stream: null, contentType: 'image/jpeg' };
    }

    // Generate SVG placeholder
    const svg = this.generateCoverPlaceholder(book.title, book.filePath);
    return { stream: Buffer.from(svg), contentType: 'image/svg+xml' };
  }

  async download(id: string): Promise<{ path: string; filename: string; contentType: string }> {
    const book = await this.prisma.book.findUnique({
      where: { id, isDeleted: false },
    });

    if (!book) {
      throw new NotFoundException(`Book with id ${id} not found`);
    }

    // resolveEbookPath 在所有书库根目录都找不到文件时会回退到主根目录拼出
    // 一个并不存在的路径。此前直接交给 res.sendFile，ENOENT 会被全局过滤器
    // 当成未知异常返回 500；这里提前检查并给出可定位的 404 原因。
    const resolvedPath = this.resolveEbookPath(book.filePath);
    if (!existsSync(resolvedPath)) {
      this.logger.warn(
        `[download] book ${id} file missing: filePath="${book.filePath}" resolved="${resolvedPath}" roots=${JSON.stringify(this.nasEbookPaths)}`,
      );
      throw new NotFoundException(
        `书籍文件不存在：${resolvedPath}（请检查 NAS 挂载或重新同步书库）`,
      );
    }

    // Increment download count
    await this.prisma.book.update({
      where: { id },
      data: { downloadCount: { increment: 1 } },
    });

    const formatMimeTypes: Record<BookFormat, string> = {
      epub: 'application/epub+zip',
      pdf: 'application/pdf',
      mobi: 'application/x-mobipocket-ebook',
      azw3: 'application/vnd.amazon.ebook',
      fb2: 'application/fb2',
      txt: 'text/plain',
      djvu: 'image/vnd.djvu',
      other: 'application/octet-stream',
    };

    const format = (book.format || '').toLowerCase();
    return {
      path: resolvedPath,
      filename: `${book.title}.${format || 'bin'}`,
      contentType: formatMimeTypes[format as BookFormat] || 'application/octet-stream',
    };
  }

  async search(query: string, limit = 50, userId?: string): Promise<BookResponseDto[]> {
    const books = await this.prisma.book.findMany({
      where: {
        isDeleted: false,
        OR: [
          { title: { contains: query } },
          { author: { contains: query } },
          { description: { contains: query } },
        ],
      },
      take: limit,
      include: {
        bookTags: { include: { tag: true } },
      },
    });

    const bookIds = books.map((b) => b.id);
    const progresses = userId && bookIds.length > 0
      ? await this.prisma.readingProgress.findMany({
          where: { userId, bookId: { in: bookIds } },
        })
      : [];
    const progressMap = new Map(progresses.map((p) => [p.bookId, p]));

    return books.map((b) => this.toBookResponse(b, progressMap.get(b.id)));
  }

  async getStats(): Promise<BookStatsDto> {
    const [totalBooks, booksByFormat, totalSizeResult, recentBooks] = await Promise.all([
      this.prisma.book.count({ where: { isDeleted: false } }),
      this.prisma.book.groupBy({
        by: ['format'],
        _count: { id: true },
        where: { isDeleted: false },
      }),
      this.prisma.book.aggregate({
        _sum: { fileSize: true },
        where: { isDeleted: false },
      }),
      this.prisma.book.findMany({
        where: { isDeleted: false },
        orderBy: { createdAt: 'desc' },
        take: 10,
        include: { bookTags: { include: { tag: true } } },
      }),
    ]);

    const totalFormats: Record<string, number> = {};
    for (const f of booksByFormat) {
      totalFormats[f.format] = f._count.id;
    }

    return {
      totalBooks,
      totalFormats,
      // Prisma 的 fileSize 是 BigInt，直接返回会导致 JSON 序列化 500（Do not know how to serialize a BigInt）
      totalSize: Number(totalSizeResult._sum.fileSize ?? 0),
      recentBooks: recentBooks.map((b) => this.toBookResponse(b)),
    };
  }

  async addTag(bookId: string, tagName: string, userId: string): Promise<BookResponseDto> {
    // Ensure tag exists
    let tag = await this.prisma.tag.findUnique({ where: { name: tagName } });
    if (!tag) {
      tag = await this.prisma.tag.create({ data: { name: tagName } });
    }

    // Link tag to book
    await this.prisma.bookTag.upsert({
      where: { bookId_tagId: { bookId, tagId: tag.id } },
      create: { bookId, tagId: tag.id },
      update: {},
    });

    return this.findOne(bookId);
  }

  async removeTag(bookId: string, tagName: string): Promise<BookResponseDto> {
    const tag = await this.prisma.tag.findUnique({ where: { name: tagName } });
    if (tag) {
      await this.prisma.bookTag.deleteMany({
        where: { bookId, tagId: tag.id },
      });
    }
    return this.findOne(bookId);
  }

  private toBookResponse(book: any, progress?: any, summary = false) {
    const authors = book.bookAuthors?.map((ba: any) => ({
      id: ba.author.id,
      name: ba.author.name,
      nameSort: ba.author.nameSort,
      avatarUrl: ba.author.avatarUrl,
    })) || [];

    // 书库列表精简模式（fields=summary）：省略 description / metadata 等大字段，
    // 200 条/页的响应体可缩小一个数量级；详情、搜索等仍返回完整字段。
    if (summary) {
      return {
        id: book.id,
        title: book.title,
        author: book.author || undefined,
        authors: authors.length > 0 ? authors : undefined,
        language: book.language,
        format: book.format,
        fileType: book.format,
        filePath: book.filePath,
        fileSize: book.fileSize ? Number(book.fileSize) : undefined,
        coverUrl: book.coverUrl || undefined,
        createdAt: book.createdAt,
        addedAt: book.createdAt,
        updatedAt: book.updatedAt,
        tags: book.bookTags?.map((bt: any) => bt.tag.name) || [],
        readingProgress: progress ? progress.progressPct : undefined,
        currentPage: progress ? progress.currentChapter : undefined,
        lastReadAt: progress ? progress.lastReadAt : undefined,
      } as any;
    }

    return {
      id: book.id,
      title: book.title,
      author: book.author || undefined,
      authors: authors.length > 0 ? authors : undefined,
      description: book.description || undefined,
      isbn: book.isbn || undefined,
      publisher: book.publisher || undefined,
      publishedDate: book.publishedDate || undefined,
      language: book.language,
      format: book.format,
      fileType: book.format,
      filePath: book.filePath,
      fileHash: book.fileHash || undefined,
      fileSize: book.fileSize ? Number(book.fileSize) : undefined,
      pageCount: book.pageCount || undefined,
      coverUrl: book.coverUrl || undefined,
      metadata: book.metadata || {},
      readCount: book.readCount,
      downloadCount: book.downloadCount,
      createdAt: book.createdAt,
      addedAt: book.createdAt,
      updatedAt: book.updatedAt,
      tags: book.bookTags?.map((bt: any) => bt.tag.name) || [],
      readingProgress: progress ? progress.progressPct : undefined,
      currentPage: progress ? progress.currentChapter : undefined,
      lastReadAt: progress ? progress.lastReadAt : undefined,
    } as any;
  }

  private generateCoverPlaceholder(title: string, filePath: string): string {
    const colors = ['#1a1a2e', '#16213e', '#0f3460', '#533483', '#2c3e50'];
    const color = colors[title.charCodeAt(0) % colors.length];
    const initials = title.split(' ').slice(0, 2).map((w) => w[0]).join('').toUpperCase();
    return `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="600">
      <rect width="400" height="600" fill="${color}"/>
      <text x="200" y="300" text-anchor="middle" fill="white" font-size="120" font-family="Arial">${initials}</text>
      <text x="200" y="500" text-anchor="middle" fill="white" font-size="24" font-family="Arial">${title.substring(0, 30)}</text>
    </svg>`;
  }
}
// T7 completed
