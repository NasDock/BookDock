import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import { PRISMA_CLIENT } from '../../config/database.module';
import { MAX_BATCH, MAX_PLAYED_MS } from '../annual-report/annual-report.types';

export interface PlayEventCounters {
  received: number;
  accepted: number;
  duplicated: number;
  rejected: number;
  deviceDowngraded: number;
  failedBatches: number;
}

export interface PlayEventBatchResult {
  accepted: number;
  duplicated: number;
  rejected: number;
  deviceDowngraded: number;
  errors: string[];
}

type PlayEventCreateData = Prisma.PlayEventCreateManyInput;

function trimToNull(value: unknown, maxLen: number): string | null {
  if (value === undefined || value === null) return null;
  const s = String(value).trim();
  if (!s) return null;
  return s.slice(0, maxLen);
}

function parseDate(value: unknown, fallback: Date): Date {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? fallback : value;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    const ms = value < 1e12 ? value * 1000 : value;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? fallback : d;
  }
  if (typeof value === 'string' && value.trim()) {
    const raw = value.trim();
    if (/^\d+$/.test(raw)) {
      const n = Number(raw);
      const ms = n < 1e12 ? n * 1000 : n;
      const d = new Date(ms);
      if (!Number.isNaN(d.getTime())) return d;
    }
    const d = new Date(raw);
    if (!Number.isNaN(d.getTime())) return d;
  }
  return fallback;
}

function toNonNegInt(value: unknown, fallback: number): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(2_147_483_647, Math.trunc(n)));
}

function toBool(value: unknown): boolean {
  return value === true || value === 'true' || value === 1 || value === '1';
}

export function normalizePlayEvent(
  raw: Record<string, unknown>,
  userId: string,
  now: Date,
): PlayEventCreateData | null {
  const eventUuid = trimToNull(raw.eventUuid, 64);
  if (!eventUuid) return null;

  const startedAt = parseDate(raw.startedAt, now);
  let endedAt = parseDate(raw.endedAt, startedAt);
  if (endedAt.getTime() < startedAt.getTime()) endedAt = startedAt;

  const durationRaw = Number(raw.duration);
  const duration =
    Number.isFinite(durationRaw) && durationRaw > 0
      ? Math.min(2_147_483_647, Math.trunc(durationRaw))
      : null;

  const progressStart = toNonNegInt(raw.progressStart, 0);
  const progressEnd = toNonNegInt(raw.progressEnd, 0);
  const playedRaw = Number(raw.playedMs);
  const playedMs = Number.isFinite(playedRaw)
    ? Math.min(MAX_PLAYED_MS, Math.max(0, Math.trunc(playedRaw)))
    : 0;

  const clientCompleted = toBool(raw.completed);
  const completed =
    duration !== null && duration > 0
      ? progressEnd >= duration * 0.95
      : clientCompleted;

  const trackTypeRaw = trimToNull(raw.trackType, 32);
  const trackType = trackTypeRaw && trackTypeRaw.toUpperCase() === 'AUDIOBOOK'
    ? 'AUDIOBOOK'
    : 'READING';

  return {
    userId,
    eventUuid,
    trackId: trimToNull(raw.trackId, 64),
    albumId: trimToNull(raw.albumId, 64),
    artistId: trimToNull(raw.artistId, 64),
    trackName: trimToNull(raw.trackName, 512) ?? '',
    artistName: trimToNull(raw.artistName, 512),
    albumName: trimToNull(raw.albumName, 512),
    trackType,
    duration,
    cover: trimToNull(raw.cover, 1024),
    playedMs,
    startedAt,
    endedAt,
    progressStart,
    progressEnd,
    completed,
    deviceId: trimToNull(raw.deviceId, 128),
    deviceName: trimToNull(raw.deviceName, 256),
    platform: trimToNull(raw.platform, 64),
    clientType: trimToNull(raw.clientType, 64),
    source: trimToNull(raw.source, 64) ?? 'bookdock',
    isSyncMode: toBool(raw.isSyncMode),
  };
}

@Injectable()
export class PlayEventService {
  private readonly counters: PlayEventCounters = {
    received: 0,
    accepted: 0,
    duplicated: 0,
    rejected: 0,
    deviceDowngraded: 0,
    failedBatches: 0,
  };

  constructor(@Inject(PRISMA_CLIENT) private readonly prisma: PrismaClient) {}

  private pushError(errors: string[], message: string): void {
    if (errors.length < 10) errors.push(message);
  }

  async ingestBatch(
    userId: string,
    rawBody: unknown,
  ): Promise<PlayEventBatchResult> {
    let eventList: unknown[];
    if (Array.isArray(rawBody)) {
      eventList = rawBody;
    } else if (
      rawBody &&
      typeof rawBody === 'object' &&
      Array.isArray((rawBody as { events?: unknown }).events)
    ) {
      eventList = (rawBody as { events: unknown[] }).events;
    } else {
      throw new BadRequestException('请求体需为事件数组或 { events: [...] }');
    }

    const errors: string[] = [];
    let input = eventList;
    if (input.length > MAX_BATCH) {
      this.pushError(
        errors,
        `单批最多 ${MAX_BATCH} 条，已截断 ${input.length - MAX_BATCH} 条`,
      );
      input = input.slice(0, MAX_BATCH);
    }

    const receivedCount = input.length;
    const now = new Date();
    const seenUuids = new Set<string>();
    const normalized: PlayEventCreateData[] = [];
    let duplicated = 0;
    let rejected = 0;
    const deviceDowngraded = 0;

    input.forEach((raw, index) => {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        rejected += 1;
        this.pushError(errors, `第 ${index + 1} 条不是对象`);
        return;
      }
      const event = normalizePlayEvent(raw as Record<string, unknown>, userId, now);
      if (!event) {
        rejected += 1;
        this.pushError(errors, `第 ${index + 1} 条缺少 eventUuid`);
        return;
      }
      if (seenUuids.has(event.eventUuid)) {
        duplicated += 1;
        return;
      }
      seenUuids.add(event.eventUuid);
      normalized.push(event);
    });

    // 快照兜底：端上缺少书名/作者/书单/封面时，从当前书库补全（失败不阻塞写入）
    await this.enrichFromLibrary(normalized);

    let accepted = 0;
    if (normalized.length > 0) {
      let existingUuids = new Set<string>();
      try {
        const existing = await this.prisma.playEvent.findMany({
          where: { userId, eventUuid: { in: normalized.map((e) => e.eventUuid) } },
          select: { eventUuid: true },
        });
        existingUuids = new Set(existing.map((e) => e.eventUuid));
      } catch (err) {
        // 查询失败时仍继续写，靠唯一索引兜底幂等
        this.pushError(
          errors,
          `查询已存在事件失败：${err instanceof Error ? err.message : String(err)}`,
        );
      }

      const fresh = normalized.filter((e) => !existingUuids.has(e.eventUuid));
      duplicated += normalized.length - fresh.length;

      if (fresh.length > 0) {
        try {
          await this.prisma.$transaction(async (tx) => {
            await tx.playEvent.createMany({ data: fresh });
          });
          accepted = fresh.length;
        } catch {
          // 批量写入失败退回逐条 create，P2002 记为 duplicated，其它记为 rejected
          this.counters.failedBatches += 1;
          for (const row of fresh) {
            try {
              await this.prisma.playEvent.create({ data: row });
              accepted += 1;
            } catch (err) {
              const code =
                err && typeof err === 'object' && 'code' in err
                  ? String((err as { code?: unknown }).code)
                  : '';
              if (code === 'P2002') {
                duplicated += 1;
              } else {
                rejected += 1;
                this.pushError(
                  errors,
                  `写入 ${row.eventUuid} 失败：${err instanceof Error ? err.message : String(err)}`,
                );
              }
            }
          }
        }
      }
    }

    this.counters.received += receivedCount;
    this.counters.accepted += accepted;
    this.counters.duplicated += duplicated;
    this.counters.rejected += rejected;
    this.counters.deviceDowngraded += deviceDowngraded;

    return {
      accepted,
      duplicated,
      rejected,
      deviceDowngraded,
      errors: errors.slice(0, 10),
    };
  }

  private async enrichFromLibrary(events: PlayEventCreateData[]): Promise<void> {
    const trackIds = Array.from(
      new Set(
        events
          .map((e) => e.trackId)
          .filter((id): id is string => typeof id === 'string' && id.length > 0),
      ),
    );
    if (trackIds.length === 0) return;

    try {
      const books = await this.prisma.book.findMany({
        where: { id: { in: trackIds } },
        select: {
          id: true,
          title: true,
          author: true,
          coverUrl: true,
          bookAuthors: {
            orderBy: { sortOrder: 'asc' },
            select: {
              authorId: true,
              author: { select: { name: true } },
            },
          },
          collectionItems: {
            orderBy: { addedAt: 'asc' },
            select: {
              collection: { select: { id: true, name: true } },
            },
          },
        },
      });
      const byId = new Map(books.map((b) => [b.id, b]));
      for (const event of events) {
        if (!event.trackId) continue;
        const book = byId.get(event.trackId);
        if (!book) continue;
        if (!event.trackName) {
          event.trackName = (book.title || '').slice(0, 512);
        }
        const firstAuthor = book.bookAuthors?.[0];
        if (!event.artistName) {
          const authorName = firstAuthor?.author?.name ?? book.author ?? null;
          event.artistName = authorName ? authorName.slice(0, 512) : null;
        }
        if (!event.artistId && firstAuthor?.authorId) {
          event.artistId = firstAuthor.authorId.slice(0, 64);
        }
        const firstCollection = book.collectionItems?.[0]?.collection;
        if (!event.albumId && firstCollection) {
          event.albumId = firstCollection.id.slice(0, 64);
        }
        if (!event.albumName && firstCollection) {
          event.albumName = firstCollection.name.slice(0, 512);
        }
        if (!event.cover && book.coverUrl) {
          event.cover = book.coverUrl.slice(0, 1024);
        }
      }
    } catch {
      // 书库补全失败时保留端上快照，不阻塞埋点写入
    }
  }

  getCounters(): PlayEventCounters {
    return { ...this.counters };
  }

  async getStats(userId: string, daysRaw?: string) {
    const parsedDays = Number.parseInt(String(daysRaw ?? '30'), 10);
    const days = Number.isFinite(parsedDays)
      ? Math.min(365, Math.max(1, parsedDays))
      : 30;
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

    const events = await this.prisma.playEvent.findMany({
      where: { userId, startedAt: { gte: since } },
      select: {
        startedAt: true,
        playedMs: true,
        completed: true,
        trackId: true,
        trackName: true,
        clientType: true,
        deviceId: true,
        deviceName: true,
      },
      orderBy: { startedAt: 'asc' },
    });

    const byDayMap = new Map<string, { date: string; events: number; playedMs: number }>();
    const byClientMap = new Map<string, { clientType: string; events: number; playedMs: number }>();
    const byDeviceMap = new Map<
      string,
      { deviceId: string | null; deviceName: string | null; events: number; playedMs: number }
    >();
    const distinctTracks = new Set<string>();
    let totalPlayedMs = 0;
    let completedCount = 0;

    for (const e of events) {
      const date = e.startedAt.toISOString().slice(0, 10);
      const day = byDayMap.get(date) ?? { date, events: 0, playedMs: 0 };
      day.events += 1;
      day.playedMs += e.playedMs;
      byDayMap.set(date, day);

      const clientType = e.clientType || 'unknown';
      const client = byClientMap.get(clientType) ?? {
        clientType,
        events: 0,
        playedMs: 0,
      };
      client.events += 1;
      client.playedMs += e.playedMs;
      byClientMap.set(clientType, client);

      const deviceKey = `${e.deviceId ?? ''}|${e.deviceName ?? 'unknown'}`;
      const device = byDeviceMap.get(deviceKey) ?? {
        deviceId: e.deviceId,
        deviceName: e.deviceName,
        events: 0,
        playedMs: 0,
      };
      device.events += 1;
      device.playedMs += e.playedMs;
      byDeviceMap.set(deviceKey, device);

      distinctTracks.add(e.trackId ?? e.trackName);
      totalPlayedMs += e.playedMs;
      if (e.completed) completedCount += 1;
    }

    return {
      days,
      totalEvents: events.length,
      totalPlayedMs,
      totalPlayedHours: Math.round((totalPlayedMs / 3_600_000) * 100) / 100,
      distinctTracks: distinctTracks.size,
      completedCount,
      firstStartedAt: events.length ? events[0].startedAt.toISOString() : null,
      lastStartedAt: events.length
        ? events[events.length - 1].startedAt.toISOString()
        : null,
      byDay: Array.from(byDayMap.values()).sort((a, b) => a.date.localeCompare(b.date)),
      byClient: Array.from(byClientMap.values()).sort((a, b) => b.events - a.events),
      byDevice: Array.from(byDeviceMap.values()).sort((a, b) => b.events - a.events),
      counters: this.getCounters(),
    };
  }
}
