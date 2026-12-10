/**
 * TXT 章节解析器
 *
 * 背景：旧实现（books.service.ts 里的 parseTxtChapters）用「行首前缀匹配」判定章节标题，
 * 只校验 `第X章/第X卷` 这类前缀，没有长度、标点、词法边界约束，导致：
 *   1) 正文散句被误判为标题（"第二卷，国士无双。"、"二、战争中掳来的女子。"）；
 *   2) 真实标题写法未被覆盖（"正文 第一章 …"、"【第一章】"、全角数字）；
 *   3) 首章之前的内容没有任何章节归属（阅读器里翻不到）。
 *
 * 本模块用三层判定替代前缀匹配：
 *   A. 归一化：去 BOM / 全角空格 / 「正文」前缀 / 外层括号；
 *   B. 硬约束：长度上限、不得以句号/省略号结尾、不得含句内句读
 *      （感叹号/问号只对「第X章 + 分隔符 + 短标题」放行，见 SOFT_END_MAX_CHARS）；
 *   C. 结构化识别：章节号 + 编号单位 + （分隔符 or 合法标题首字），并排除
 *      "第一章的剧情…" 这类以助词/标点直接跟正文的句子。
 *
 * 另外做三项边界修复：
 *   - 空正文标题不再直接删除：卷标题丢弃，1~2 个章标题并入下一章，≥3 个连续视为目录页丢弃；
 *   - 首章之前的内容：短导语并入首章正文，长导语单独成「开篇」章，保证没有不可访问区间；
 *   - 每个章节附带 anchor（跨解析版本稳定），供客户端进度/书签定位。
 */

import { createHash } from 'crypto';

/** 章节解析算法版本。改动解析规则时必须递增，服务端缓存与客户端缓存都以此失效。 */
export const TXT_PARSER_VERSION = 2;

export interface ParsedTxtChapter {
  /** 目录显示标题（已归一化：去「正文」前缀、去外层括号、折叠空白） */
  title: string;
  /** 标题所在行号；-1 表示无标题行（合成章节：正文 / 开篇） */
  startLine: number;
  /** 正文起始行号（含）。用于切片，首位章节可能是 0（前导内容并入） */
  contentStartLine: number;
  /** 0 = 卷 / 部 / 集 / 篇 / 册，1 = 章 / 节 / 回 */
  level: 0 | 1;
  /** 跨版本稳定的章节锚点（标题 + 正文头部摘要的哈希） */
  anchor: string;
}

type HeadingLevel = 0 | 1;
type HeadingKind = 'volume' | 'chapter' | 'numsep' | 'chapter-en' | 'matter';

interface Heading {
  title: string;
  startLine: number;
  level: HeadingLevel;
}

const CN_DIGITS = '0-9０-９零〇一二三四五六七八九十百千万两壹贰叁肆伍陆柒捌玖拾佰仟';

/** 标题行长度上限。真实章节标题几乎不会超过 40 字，超出必然是正文。 */
const HEADING_MAX_CHARS = 40;

/** 句末句号/省略号：标题不会以这些结尾（"第三卷结束了。" 属于散文） */
const HARD_SENTENCE_END_RE = /[。…]$/;

/**
 * 感叹号/问号结尾：真实标题里存在（"第一章 出发！"），但散文句也常见
 * （"第一卷是京华风云！"）。因此只对「参数化章节号 + 分隔符 + 短标题」放行，
 * 其余族一律按散文处理。
 */
const SOFT_SENTENCE_END_RE = /[！!？?]$/;

/** 句内句读：标题里几乎不会出现（"第二卷，国士无双" 属于散文；"第一章：风起" 用冒号不算） */
const INNER_SENTENCE_PUNCT_RE = /[。；;]/;

/** 放行感叹号/问号结尾时，标题总长度上限（"第一章 出发！" = 8 字） */
const SOFT_END_MAX_CHARS = 20;

/**
 * 章节号后面直接跟这些字时，几乎一定是正文句子而不是标题：
 * "第一章的剧情…" / "第二卷是为了…" / "第一百章，他走了"
 */
const PROSE_AFTER_NUMBER_RE =
  /^[的是在里中后前时为就还都也又与和有没有不所把被了过着呢吗吧啊，,、。：:]/;

/** 章节号之后允许的「标题分隔符」 */
const SEPARATOR_RE = /^[\s·:：、.．\-—]/;

/** 「一、初见」「3. 归来」——数字 + 顿号/点 + 短标题，标题部分不得含标点 */
const NUM_SEP_RE = new RegExp(
  `^[${CN_DIGITS}]{1,3}\\s*[、.．]\\s*[^\\s，,。！？；;、．.]{1,20}$`,
);

/** 「二十二 群雄归心约三章」——无「第…回」的中文数字编号，数字后必须是空格 */
const BARE_NUM_RE = new RegExp(`^[${CN_DIGITS}]{1,4}\\s+[^\\s].{0,25}$`);

/** 英文章节 */
const EN_CHAPTER_RE = /^(?:chapter|chap)\s*\d{1,4}(?:[\s:：.\-—]+\S.{0,30})?$/i;

/** 前后置单独成行 */
const MATTER_RE = /^(?:序[言章]?|前言|引子|楔子|后记|跋|尾声|终章|附录[一二三四五六七八九十]?)$/;

/**
 * 按行切分。兼容 CRLF / CR / LF —— 旧实现只处理 /\r?\n/，遇到老式 CR 换行会把整本书当成一行。
 */
export function splitTxtLines(text: string): string[] {
  return text.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/);
}

/** 归一化单行：去「正文/最新章节」前缀、全角空格、折叠空白、拆外层括号 */
export function normalizeHeadingLine(raw: string): string {
  let t = raw.replace(/^\uFEFF/, '').replace(/\u3000/g, ' ');
  // 部分 TXT 每章前都带「正文」标记
  t = t.replace(/^\s*(?:正文|最新章节)\s*[:：]?\s*/, '');
  t = t.replace(/\s+/g, ' ').trim();
  return unwrapBrackets(t);
}

/** 把「【第一章】风起」「（第一章）」拆成「第一章 风起」 */
function unwrapBrackets(t: string): string {
  const m = t.match(/^[【[（(]\s*(第[^[\]【】（）()]{1,38}?)\s*[】\]）)]\s*(.*)$/);
  if (!m) return t;
  return `${m[1]}${m[2] ? ` ${m[2]}` : ''}`.trim();
}

/** 匹配「第X章/第X卷」并返回章节号之后剩下的部分 */
function matchNumberedUnit(title: string, units: string): string | null {
  const m = title.match(new RegExp(`^第[${CN_DIGITS}]{1,6}[${units}]`));
  return m ? title.slice(m[0].length) : null;
}

/**
 * 章节号之后的部分是否长得像标题：
 * - 空 → 「第一章」单独成行，合法；
 * - 以分隔符开头 → 「第一章 风起」，合法；
 * - 否则（如「第一章的…」）→ 正文句子，拒绝。
 */
function isTitleTail(rest: string): boolean {
  if (!rest) return true;
  if (SEPARATOR_RE.test(rest)) return true;
  return !PROSE_AFTER_NUMBER_RE.test(rest);
}

/**
 * 判定一行是否为章节标题。
 * 返回归一化后的标题、层级与模式族，供上层做合并/过滤。
 */
export function detectHeading(
  rawLine: string,
): { title: string; level: HeadingLevel; kind: HeadingKind } | null {
  const title = normalizeHeadingLine(rawLine);
  if (!title || title.length > HEADING_MAX_CHARS) return null;
  if (HARD_SENTENCE_END_RE.test(title)) return null;
  if (INNER_SENTENCE_PUNCT_RE.test(title)) return null;

  const softEnd = SOFT_SENTENCE_END_RE.test(title);
  // 感叹号/问号结尾：只有当它是「第X章 + 分隔符 + 短标题」时才当标题
  const acceptSoftEnd = (tail: string): boolean =>
    !softEnd || (SEPARATOR_RE.test(tail) && title.length <= SOFT_END_MAX_CHARS);

  const volumeTail = matchNumberedUnit(title, '卷部集篇册');
  if (volumeTail !== null && isTitleTail(volumeTail) && acceptSoftEnd(volumeTail)) {
    return { title, level: 0, kind: 'volume' };
  }

  const chapterTail = matchNumberedUnit(title, '章回节');
  if (chapterTail !== null && isTitleTail(chapterTail) && acceptSoftEnd(chapterTail)) {
    return { title, level: 1, kind: 'chapter' };
  }

  // 其余模式族（数字顿号 / 无「第…回」编号 / 英文 / 前后置）遇到感叹号、问号一律不认，
  // 这些族本身误判风险就高。
  if (softEnd) return null;

  if (NUM_SEP_RE.test(title)) return { title, level: 1, kind: 'numsep' };
  if (BARE_NUM_RE.test(title)) return { title, level: 1, kind: 'chapter' };
  if (EN_CHAPTER_RE.test(title)) return { title, level: 1, kind: 'chapter-en' };
  if (MATTER_RE.test(title)) return { title, level: 1, kind: 'matter' };

  return null;
}

function anchorOf(title: string, body: string): string {
  return createHash('sha1')
    .update(`${title}|${body.slice(0, 32)}`)
    .digest('hex')
    .slice(0, 16);
}

/**
 * 取某一章的正文行（唯一的切片实现，解析器算 anchor、服务端返回内容、听书段落都走这里）。
 *
 * 两个容易踩的边界：
 *   - 结束位置是「下一章的标题行」，不是下一章的正文起点；否则每章末尾都会多出下一章的标题；
 *   - 首章可能带着前导内容（书名/作者）而使其 contentStartLine 小于 startLine，
 *     此时也要把自身的标题行从正文里剔除，避免标题在正文里重复出现。
 */
export function sliceChapterBody(
  chapters: ParsedTxtChapter[],
  index: number,
  lines: string[],
): string[] {
  const chapter = chapters[index];
  if (!chapter) return [];
  const next = chapters[index + 1];
  // 结束位置取下一章的「标题行」（而不是它的正文起点），标题行本身要排除。
  // 合成章节（startLine = -1）没有标题行，直接用它的正文起点。
  const nextStart = next
    ? next.startLine >= 0
      ? next.startLine
      : next.contentStartLine
    : lines.length;
  const from = Math.max(0, Math.min(chapter.contentStartLine, lines.length));
  const to = Math.max(from, Math.min(nextStart, lines.length));
  const body = lines.slice(from, to);
  const titleOffset = chapter.startLine - from;
  if (titleOffset >= 0 && titleOffset < body.length) {
    body.splice(titleOffset, 1);
  }
  return body;
}

/**
 * 解析整本书。输入是全文件的行数组，输出章节列表（保证覆盖全文，不存在不可访问区间）。
 */
export function parseTxtChapterLines(lines: string[]): ParsedTxtChapter[] {
  // ─── 1. 收集候选标题（去掉相邻重复，常见于分页残留 / 重复排版）
  const heads: Heading[] = [];
  for (let i = 0; i < lines.length; i++) {
    const hit = detectHeading(lines[i]);
    if (!hit) continue;
    const prev = heads[heads.length - 1];
    if (prev && prev.title === hit.title) continue;
    heads.push({ title: hit.title, startLine: i, level: hit.level });
  }

  if (heads.length === 0) {
    return [makeWholeBookChapter(lines)];
  }

  // ─── 2. 标题到下一个标题之间是否有正文
  const hasBody = heads.map((head, i) => {
    const end = i + 1 < heads.length ? heads[i + 1].startLine : lines.length;
    for (let k = head.startLine + 1; k < end; k++) {
      if (lines[k].trim()) return true;
    }
    return false;
  });

  // ─── 3. 处理空正文标题
  //   - 纯卷标题（无正文）→ 丢弃（旧行为也是这样，卷名本身没有内容）
  //   - 连续 ≥3 个空章标题 → 判定为文件头部的目录页，丢弃
  //   - 1~2 个空章标题 → 标题并入下一个保留章节，避免真实标题丢失
  const kept: Heading[] = [];
  const pendingPrefix: string[] = [];
  let leadingTocEndLine = -1;
  let i = 0;
  while (i < heads.length) {
    if (hasBody[i]) {
      kept.push({
        title: pendingPrefix.length
          ? `${pendingPrefix.join(' ')} ${heads[i].title}`
          : heads[i].title,
        startLine: heads[i].startLine,
        level: heads[i].level,
      });
      pendingPrefix.length = 0;
      i += 1;
      continue;
    }

    let j = i;
    while (j + 1 < heads.length && !hasBody[j + 1]) j += 1;
    const run = heads.slice(i, j + 1);
    const hasChapterLevel = run.some((h) => h.level === 1);

    if (!hasChapterLevel) {
      // 纯卷标题，无内容可展示
      i = j + 1;
      continue;
    }
    if (run.length >= 3) {
      // 连续空标题 → 目录页
      if (i === 0) leadingTocEndLine = run[run.length - 1].startLine;
      i = j + 1;
      continue;
    }
    for (const h of run) pendingPrefix.push(h.title);
    i = j + 1;
  }

  if (kept.length === 0) {
    return [makeWholeBookChapter(lines)];
  }

  // ─── 4. 前导内容归属：不能出现"任何章节都取不到"的行区间
  let frontMatterIntoFirst = false;
  if (kept[0].startLine > 0 && leadingTocEndLine < 0) {
    const frontText = lines.slice(0, kept[0].startLine).join('\n').trim();
    if (frontText.length >= 200) {
      kept.unshift({ title: '开篇', startLine: -1, level: 1 });
    } else {
      // 短导语（书名、作者、简介残行）并入首章正文，不额外占目录项
      frontMatterIntoFirst = true;
    }
  }

  // ─── 5. 生成结果 + 稳定锚点
  const chapters: ParsedTxtChapter[] = kept.map((head, idx) => ({
    title: head.title,
    startLine: head.startLine,
    contentStartLine: head.startLine < 0 ? 0 : head.startLine + 1,
    level: head.level,
    anchor: '',
  }));

  if (frontMatterIntoFirst) chapters[0].contentStartLine = 0;

  chapters.forEach((chapter, idx) => {
    const body = sliceChapterBody(chapters, idx, lines)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
    chapter.anchor = anchorOf(chapter.title, body);
  });

  return chapters;
}

function makeWholeBookChapter(lines: string[]): ParsedTxtChapter {
  const body = lines.join(' ').replace(/\s+/g, ' ').trim();
  return {
    title: '正文',
    startLine: -1,
    contentStartLine: 0,
    level: 1,
    anchor: anchorOf('正文', body),
  };
}
