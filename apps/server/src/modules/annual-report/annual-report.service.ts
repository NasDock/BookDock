import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { PRISMA_CLIENT } from '../../config/database.module';
import {
  buildFromLegacy,
  buildFromPlayEvents,
  finalizeReport,
  localDayKey,
  mergeReports,
} from './annual-report.builder';
import {
  ANNUAL_REPORT_DEFAULT_TZ,
  AnnualReport,
  BuildContext,
  CACHE_TTL_MS,
  LegacyReadingRow,
  PlayEventLike,
} from './annual-report.types';

interface CacheEntry {
  at: number;
  data: AnnualReport;
}

const PLAY_EVENT_TABLE_SQL = `CREATE TABLE IF NOT EXISTS "play_events" (
  "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  "userId" TEXT NOT NULL,
  "eventUuid" TEXT NOT NULL,
  "trackId" TEXT,
  "albumId" TEXT,
  "artistId" TEXT,
  "trackName" TEXT NOT NULL DEFAULT '',
  "artistName" TEXT,
  "albumName" TEXT,
  "trackType" TEXT NOT NULL DEFAULT 'READING',
  "duration" INTEGER,
  "cover" TEXT,
  "playedMs" INTEGER NOT NULL DEFAULT 0,
  "startedAt" DATETIME NOT NULL,
  "endedAt" DATETIME NOT NULL,
  "progressStart" INTEGER NOT NULL DEFAULT 0,
  "progressEnd" INTEGER NOT NULL DEFAULT 0,
  "completed" BOOLEAN NOT NULL DEFAULT false,
  "deviceId" TEXT,
  "deviceName" TEXT,
  "platform" TEXT,
  "clientType" TEXT,
  "source" TEXT NOT NULL DEFAULT 'bookdock',
  "isSyncMode" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
)`;

const PLAY_EVENT_INDEX_SQL = [
  `CREATE UNIQUE INDEX IF NOT EXISTS "play_events_userId_eventUuid_key" ON "play_events"("userId", "eventUuid")`,
  `CREATE INDEX IF NOT EXISTS "play_events_userId_startedAt_idx" ON "play_events"("userId", "startedAt")`,
  `CREATE INDEX IF NOT EXISTS "play_events_userId_trackId_startedAt_idx" ON "play_events"("userId", "trackId", "startedAt")`,
  `CREATE INDEX IF NOT EXISTS "play_events_userId_albumId_idx" ON "play_events"("userId", "albumId")`,
  `CREATE INDEX IF NOT EXISTS "play_events_userId_artistId_idx" ON "play_events"("userId", "artistId")`,
];

export function clampYear(raw: unknown): number {
  const current = new Date().getFullYear();
  const n = Number.parseInt(String(raw ?? ''), 10);
  if (!Number.isFinite(n)) return current;
  return Math.min(2100, Math.max(2000, n));
}

export function parseTzOffset(raw: unknown): number {
  if (raw === undefined || raw === null || raw === '') return ANNUAL_REPORT_DEFAULT_TZ;
  const n = Number.parseInt(String(raw), 10);
  if (!Number.isFinite(n)) return ANNUAL_REPORT_DEFAULT_TZ;
  return Math.min(840, Math.max(-720, n));
}

export function parseTopLimit(raw: unknown): number {
  if (raw === undefined || raw === null || raw === '') return 20;
  const n = Number.parseInt(String(raw), 10);
  if (!Number.isFinite(n)) return 20;
  return Math.min(100, Math.max(1, n));
}

export function parseExcludeDeviceNames(raw: unknown): string[] {
  if (raw === undefined || raw === null) return [];
  const values = Array.isArray(raw) ? raw : String(raw).split(',');
  const out: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    const name = String(value ?? '').trim();
    if (name && !seen.has(name)) {
      seen.add(name);
      out.push(name);
    }
  }
  return out;
}

@Injectable()
export class AnnualReportService implements OnModuleInit {
  private readonly logger = new Logger(AnnualReportService.name);
  private readonly cache = new Map<string, CacheEntry>();

  constructor(@Inject(PRISMA_CLIENT) private readonly prisma: PrismaClient) {}

  async onModuleInit(): Promise<void> {
    // 兜底：未执行迁移的环境启动时补建表；正式环境仍应走 migration / db push。
    try {
      await this.prisma.$executeRawUnsafe(PLAY_EVENT_TABLE_SQL);
      for (const sql of PLAY_EVENT_INDEX_SQL) {
        await this.prisma.$executeRawUnsafe(sql);
      }
    } catch (err) {
      this.logger.warn(
        `ensure play_events table failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  async getAnnualReport(
    userId: string,
    yearRaw: unknown,
    tzOffsetRaw: unknown,
    excludeDeviceNamesRaw: unknown,
    topLimitRaw: unknown,
  ): Promise<AnnualReport> {
    const year = clampYear(yearRaw);
    const tzOffset = parseTzOffset(tzOffsetRaw);
    const topLimit = parseTopLimit(topLimitRaw);
    const excludeDeviceNames = parseExcludeDeviceNames(excludeDeviceNamesRaw);

    const cacheKey = `${userId}:${year}:${tzOffset}:${topLimit}:${[...excludeDeviceNames].sort().join(',')}`;
    const cached = this.cache.get(cacheKey);
    if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
      return cached.data;
    }

    // 年份边界按用户时区切
    const startUtc = new Date(Date.UTC(year, 0, 1) - tzOffset * 60_000);
    const endUtc = new Date(Date.UTC(year + 1, 0, 1) - tzOffset * 60_000);
    const generatedAt = new Date();
    const baseCtx = { year, tzOffsetMinutes: tzOffset, generatedAt };

    const playDates = await this.prisma.playEvent.findMany({
      where: { userId, startedAt: { gte: startUtc, lt: endUtc } },
      select: { startedAt: true },
      orderBy: { startedAt: 'asc' },
    });

    let data: AnnualReport;
    if (playDates.length === 0) {
      const legacy = await this.loadLegacyRows(userId, startUtc, endUtc);
      const avatars = await this.loadArtistAvatars(
        legacy.map((r) => r.authorId).filter((x): x is string => !!x),
      );
      const ctx: BuildContext = { ...baseCtx, topLimit, avatars };
      data = finalizeReport(
        buildFromLegacy(legacy, ctx, new Set(), await this.countTtsProgress(userId, startUtc, endUtc)),
        topLimit,
      );
    } else {
      const playRows = await this.loadPlayEventRows(userId, startUtc, endUtc);
      const playArtistIds = playRows
        .map((r) => r.artistId)
        .filter((x): x is string => !!x);
      const avatars = await this.loadArtistAvatars(playArtistIds);
      const playCtx: BuildContext = { ...baseCtx, topLimit, avatars };
      const playReport = buildFromPlayEvents(playRows, playCtx);

      const playDays = new Set(
        playRows.map((e) => localDayKey(e.startedAt, tzOffset)),
      );
      const legacyFirst = await this.prisma.readingSession.findFirst({
        where: { userId, createdAt: { gte: startUtc, lt: endUtc } },
        orderBy: { createdAt: 'asc' },
        select: { createdAt: true },
      });
      const legacyLast = await this.prisma.readingSession.findFirst({
        where: { userId, createdAt: { gte: startUtc, lt: endUtc } },
        orderBy: { createdAt: 'desc' },
        select: { createdAt: true },
      });
      const legacyFullyCovered =
        !!legacyFirst &&
        !!legacyLast &&
        playDays.has(localDayKey(legacyFirst.createdAt, tzOffset)) &&
        playDays.has(localDayKey(legacyLast.createdAt, tzOffset));

      if (legacyFullyCovered) {
        data = finalizeReport(playReport, topLimit);
      } else {
        const legacyRows = await this.loadLegacyRows(userId, startUtc, endUtc);
        if (legacyRows.length === 0) {
          data = finalizeReport(playReport, topLimit);
        } else {
          const legacyArtistIds = legacyRows
            .map((r) => r.authorId)
            .filter((x): x is string => !!x);
          const allAvatars = await this.loadArtistAvatars([
            ...playArtistIds,
            ...legacyArtistIds,
          ]);
          const legacyCtx: BuildContext = { ...baseCtx, topLimit, avatars: allAvatars };
          const legacyReport = buildFromLegacy(
            legacyRows,
            legacyCtx,
            playDays,
            await this.countTtsProgress(userId, startUtc, endUtc),
          );
          data = mergeReports(legacyReport, playReport, tzOffset, topLimit);
        }
      }
    }

    this.cache.set(cacheKey, { at: Date.now(), data });
    return data;
  }

  private async loadPlayEventRows(
    userId: string,
    startUtc: Date,
    endUtc: Date,
  ): Promise<PlayEventLike[]> {
    const rows = await this.prisma.playEvent.findMany({
      where: { userId, startedAt: { gte: startUtc, lt: endUtc } },
      select: {
        startedAt: true,
        playedMs: true,
        trackId: true,
        albumId: true,
        artistId: true,
        trackName: true,
        artistName: true,
        albumName: true,
        trackType: true,
        duration: true,
        cover: true,
        completed: true,
        deviceName: true,
        clientType: true,
      },
      orderBy: { startedAt: 'asc' },
    });
    return rows.map((r) => ({
      startedAt: r.startedAt,
      playedMs: r.playedMs,
      trackId: r.trackId,
      albumId: r.albumId,
      artistId: r.artistId,
      trackName: r.trackName,
      artistName: r.artistName,
      albumName: r.albumName,
      trackType: r.trackType,
      duration: r.duration,
      cover: r.cover,
      completed: r.completed,
      deviceName: r.deviceName,
      clientType: r.clientType,
    }));
  }

  private async loadLegacyRows(
    userId: string,
    startUtc: Date,
    endUtc: Date,
  ): Promise<LegacyReadingRow[]> {
    const rows = await this.prisma.readingSession.findMany({
      where: { userId, createdAt: { gte: startUtc, lt: endUtc } },
      orderBy: { createdAt: 'asc' },
      include: {
        book: {
          select: {
            id: true,
            title: true,
            author: true,
            coverUrl: true,
            bookAuthors: {
              orderBy: { sortOrder: 'asc' },
              include: {
                author: { select: { id: true, name: true } },
              },
            },
            collectionItems: {
              orderBy: { addedAt: 'asc' },
              include: {
                collection: { select: { id: true, name: true } },
              },
            },
          },
        },
      },
    });

    return rows.map((r) => {
      const book = r.book;
      const firstAuthor = book?.bookAuthors?.[0];
      const firstCollection = book?.collectionItems?.[0]?.collection;
      return {
        bookId: r.bookId,
        bookTitle: book?.title ?? '',
        authorId: firstAuthor?.authorId ?? null,
        authorName: firstAuthor?.author?.name ?? book?.author ?? null,
        collectionId: firstCollection?.id ?? null,
        collectionName: firstCollection?.name ?? null,
        cover: book?.coverUrl ?? null,
        durationSecs: r.durationSecs,
        createdAt: r.createdAt,
      };
    });
  }

  private async loadArtistAvatars(artistIds: string[]): Promise<Map<string, string | null>> {
    const map = new Map<string, string | null>();
    const ids = Array.from(new Set(artistIds)).filter(Boolean);
    if (ids.length === 0) return map;
    try {
      const authors = await this.prisma.author.findMany({
        where: { id: { in: ids } },
        select: { id: true, avatarUrl: true },
      });
      for (const a of authors) {
        map.set(a.id, a.avatarUrl ?? null);
      }
    } catch {
      // 头像查询失败不影响报告主体
    }
    return map;
  }

  private async countTtsProgress(
    userId: string,
    startUtc: Date,
    endUtc: Date,
  ): Promise<number> {
    try {
      return await this.prisma.ttsReadingProgress.count({
        where: { userId, updatedAt: { gte: startUtc, lt: endUtc } },
      });
    } catch {
      return 0;
    }
  }
}
