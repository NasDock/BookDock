import type {
  PlayEventBatchResult,
  PlayEventContext,
  PlayEventInput,
  PlayEventTrackSnapshot,
} from '@bookdock/api-client';

export const MAX_TICK_MS = 60_000;
export const RESUME_CONTINUE_MS = 30_000;
export const MIN_PLAYED_MS = 1_000;
export const MAX_QUEUE = 500;
export const MAX_BATCH = 200;
export const DRAFT_SAVE_INTERVAL_MS = 10_000;
export const FLUSH_DEBOUNCE_MS = 1_000;
export const MAX_BACKOFF_MS = 60_000;
export const COMPLETION_RATIO = 0.95;

export const QUEUE_KEY = 'bookdock.playEvents.queue.v1';
export const DRAFT_KEY = 'bookdock.playEvents.draft.v1';

export type PlayEventEndReason =
  | 'pause'
  | 'track_change'
  | 'complete'
  | 'background'
  | 'exit'
  | 'draft';

export interface PlayEventStorage {
  getItem(key: string): Promise<string | null> | string | null;
  setItem(key: string, value: string): Promise<void> | void;
  removeItem(key: string): Promise<void> | void;
}

export type PlayEventSender = (
  events: PlayEventInput[],
) => Promise<{ success: boolean; data?: PlayEventBatchResult; error?: string }>;

export interface PlayEventRecorderOptions {
  send?: PlayEventSender;
  storage?: PlayEventStorage;
  now?: () => number;
  uuid?: () => string;
}

interface RecorderSegment {
  eventUuid: string;
  track: PlayEventTrackSnapshot;
  context: PlayEventContext;
  startedAtMs: number;
  lastTickAtMs: number;
  playedMs: number;
  progressStart: number;
  progressEnd: number;
  pausedAtMs: number | null;
  lastDraftAtMs: number;
}

function defaultUuid(): string {
  const g = globalThis as { crypto?: { randomUUID?: () => string } };
  if (g.crypto?.randomUUID) {
    try {
      return g.crypto.randomUUID();
    } catch {
      // fall through
    }
  }
  return `pe-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function parseJson<T>(raw: string | null): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function toSafePosition(position: unknown): number {
  const n = Number(position);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.floor(n);
}

/**
 * 播放/阅读段状态机 + 本地持久化队列 + 草稿 + 指数退避重试。
 * 与 AudioDock design doc §4 对齐；BookDock 中“播放段”同时覆盖视觉阅读与 TTS 听书。
 * 所有持久化失败只忽略，不影响主流程。
 */
export class PlayEventRecorder {
  private sendFn: PlayEventSender | null = null;
  private storage: PlayEventStorage | null = null;
  private now: () => number = () => Date.now();
  private uuid: () => string = defaultUuid;

  private queue: PlayEventInput[] = [];
  private segment: RecorderSegment | null = null;
  private context: PlayEventContext = {};
  private initialized = false;
  private flushing = false;
  private flushAgain = false;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private backoffMs = 0;
  private droppedCount = 0;

  configure(options: PlayEventRecorderOptions): void {
    if (options.send) this.sendFn = options.send;
    if (options.storage) this.storage = options.storage;
    if (options.now) this.now = options.now;
    if (options.uuid) this.uuid = options.uuid;
  }

  setContext(context: PlayEventContext): void {
    this.context = { ...this.context, ...context };
  }

  getContext(): PlayEventContext {
    return { ...this.context };
  }

  getQueueLength(): number {
    return this.queue.length;
  }

  getDroppedCount(): number {
    return this.droppedCount;
  }

  getActiveSegment(): { eventUuid: string; playedMs: number; paused: boolean } | null {
    if (!this.segment) return null;
    return {
      eventUuid: this.segment.eventUuid,
      playedMs: Math.round(this.segment.playedMs),
      paused: this.segment.pausedAtMs !== null,
    };
  }

  /** 启动时恢复队列；若存在草稿则按最后 tick 时间补成一条事件（进程被杀/系统回收兜底）。 */
  async init(): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;
    if (!this.storage) return;

    try {
      const [queueRaw, draftRaw] = await Promise.all([
        Promise.resolve(this.storage.getItem(QUEUE_KEY)).catch(() => null),
        Promise.resolve(this.storage.getItem(DRAFT_KEY)).catch(() => null),
      ]);

      const savedQueue = parseJson<PlayEventInput[]>(queueRaw);
      if (Array.isArray(savedQueue)) {
        this.queue = savedQueue.filter(
          (e) => e && typeof e === 'object' && typeof e.eventUuid === 'string',
        );
      }

      const draft = parseJson<RecorderSegment>(draftRaw);
      if (draft && typeof draft.eventUuid === 'string' && draft.track) {
        const now = this.now();
        if (draft.pausedAtMs === null) {
          const tail = now - draft.lastTickAtMs;
          if (tail > 0 && tail <= MAX_TICK_MS) {
            draft.playedMs = (Number(draft.playedMs) || 0) + tail;
          }
        }
        if ((Number(draft.playedMs) || 0) >= MIN_PLAYED_MS) {
          this.enqueue(this.buildEvent(draft, now, 'draft'));
        }
        await this.removeStorage(DRAFT_KEY);
      }

      if (this.queue.length > 0) {
        this.persistQueue();
        this.scheduleFlush(0);
      }
    } catch {
      // ignore storage errors
    }
  }

  start(track: PlayEventTrackSnapshot, position = 0): void {
    if (this.segment) {
      this.end('track_change', position);
    }
    const now = this.now();
    const pos = toSafePosition(position);
    this.segment = {
      eventUuid: this.uuid(),
      track: { ...track },
      context: { ...this.context },
      startedAtMs: now,
      lastTickAtMs: now,
      playedMs: 0,
      progressStart: pos,
      progressEnd: pos,
      pausedAtMs: null,
      lastDraftAtMs: 0,
    };
    this.persistDraft(true);
  }

  pause(position: number): void {
    const seg = this.segment;
    if (!seg || seg.pausedAtMs !== null) return;
    this.tick(position, true);
    seg.pausedAtMs = this.now();
    this.persistDraft(true);
  }

  resume(position: number, track?: PlayEventTrackSnapshot): void {
    const seg = this.segment;
    const now = this.now();
    if (!seg) {
      if (track) this.start(track, position);
      return;
    }
    if (seg.pausedAtMs === null) return;
    const pausedFor = now - seg.pausedAtMs;
    if (pausedFor <= RESUME_CONTINUE_MS) {
      seg.pausedAtMs = null;
      seg.lastTickAtMs = now;
      seg.progressEnd = Math.max(seg.progressEnd, toSafePosition(position));
      this.persistDraft(true);
      return;
    }
    // 暂停超过 30 秒：结算旧段并另起新段（算新的一遍）
    const previousTrack = seg.track;
    this.end('pause', position);
    this.start(previousTrack, position);
  }

  tick(position: number, isPlaying = true): void {
    const seg = this.segment;
    if (!seg) return;
    const now = this.now();
    const wallMs = now - seg.lastTickAtMs;
    seg.lastTickAtMs = now;
    seg.progressEnd = toSafePosition(position);
    if (isPlaying && seg.pausedAtMs === null && wallMs > 0 && wallMs <= MAX_TICK_MS) {
      seg.playedMs += wallMs;
    }
    if (now - seg.lastDraftAtMs >= DRAFT_SAVE_INTERVAL_MS) {
      this.persistDraft(true);
    }
  }

  end(reason: PlayEventEndReason, position?: number): void {
    const seg = this.segment;
    if (!seg) return;
    const now = this.now();
    if (position !== undefined && position !== null) {
      seg.progressEnd = toSafePosition(position);
    }
    if (seg.pausedAtMs === null) {
      const tail = now - seg.lastTickAtMs;
      if (tail > 0 && tail <= MAX_TICK_MS) {
        seg.playedMs += tail;
      }
    }
    if (seg.playedMs >= MIN_PLAYED_MS) {
      this.enqueue(this.buildEvent(seg, now, reason));
    }
    this.segment = null;
    void this.removeStorage(DRAFT_KEY);
    this.persistQueue();
    if (this.queue.length > 0) this.scheduleFlush(FLUSH_DEBOUNCE_MS);
  }

  async flush(): Promise<void> {
    if (this.flushing) {
      this.flushAgain = true;
      return;
    }
    if (!this.sendFn) return;
    if (this.queue.length === 0) return;

    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    this.flushing = true;
    try {
      while (this.queue.length > 0) {
        const batch = this.queue.slice(0, MAX_BATCH);
        const res = await this.sendFn(batch);
        // 必须校验响应体 success（等价于文档要求的 body.code === 200）
        if (!res || res.success !== true) {
          throw new Error(res?.error || 'play event batch failed');
        }
        const sent = new Set(batch.map((e) => e.eventUuid));
        this.queue = this.queue.filter((e) => !sent.has(e.eventUuid));
        this.persistQueue();
        this.backoffMs = 0;
      }
    } catch {
      this.scheduleRetry();
    } finally {
      this.flushing = false;
      if (this.flushAgain && this.queue.length > 0) {
        this.flushAgain = false;
        this.scheduleFlush(0);
      }
    }
  }

  /** 测试/退出前等待队列清空；带超时避免阻塞退出。 */
  async flushWithTimeout(timeoutMs = 3000): Promise<void> {
    await Promise.race([
      this.flush(),
      new Promise<void>((resolve) => setTimeout(resolve, timeoutMs)),
    ]);
  }

  private buildEvent(
    seg: RecorderSegment,
    now: number,
    reason: PlayEventEndReason,
  ): PlayEventInput {
    const track = seg.track;
    const duration =
      typeof track.duration === 'number' && track.duration > 0 ? track.duration : null;
    const progressEnd = toSafePosition(seg.progressEnd);
    const completed =
      duration !== null
        ? progressEnd >= duration * COMPLETION_RATIO
        : reason === 'complete';
    const endedAt = Math.max(now, seg.startedAtMs);
    const ctx = seg.context;
    return {
      eventUuid: seg.eventUuid,
      trackId: track.trackId ?? null,
      albumId: track.albumId ?? null,
      artistId: track.artistId ?? null,
      trackName: track.trackName || '',
      artistName: track.artistName ?? null,
      albumName: track.albumName ?? null,
      trackType: track.trackType === 'AUDIOBOOK' ? 'AUDIOBOOK' : 'READING',
      duration,
      cover: track.cover ?? null,
      playedMs: Math.round(Math.max(0, seg.playedMs)),
      startedAt: new Date(seg.startedAtMs).toISOString(),
      endedAt: new Date(endedAt).toISOString(),
      progressStart: toSafePosition(seg.progressStart),
      progressEnd,
      completed,
      deviceId: ctx.deviceId ?? null,
      deviceName: ctx.deviceName ?? null,
      platform: ctx.platform ?? null,
      clientType: ctx.clientType ?? null,
      source: ctx.source ?? 'bookdock',
      isSyncMode: ctx.isSyncMode ?? false,
    };
  }

  private enqueue(event: PlayEventInput): void {
    this.queue.push(event);
    if (this.queue.length > MAX_QUEUE) {
      const overflow = this.queue.length - MAX_QUEUE;
      this.queue.splice(0, overflow);
      this.droppedCount += overflow;
    }
  }

  private persistQueue(): void {
    if (!this.storage) return;
    try {
      void Promise.resolve(
        this.storage.setItem(QUEUE_KEY, JSON.stringify(this.queue)),
      ).catch(() => undefined);
    } catch {
      // ignore
    }
  }

  private persistDraft(immediate = false): void {
    const seg = this.segment;
    if (!seg || !this.storage) return;
    const now = this.now();
    if (!immediate && now - seg.lastDraftAtMs < DRAFT_SAVE_INTERVAL_MS) return;
    seg.lastDraftAtMs = now;
    try {
      void Promise.resolve(
        this.storage.setItem(DRAFT_KEY, JSON.stringify(seg)),
      ).catch(() => undefined);
    } catch {
      // ignore
    }
  }

  private async removeStorage(key: string): Promise<void> {
    if (!this.storage) return;
    try {
      await Promise.resolve(this.storage.removeItem(key)).catch(() => undefined);
    } catch {
      // ignore
    }
  }

  private scheduleRetry(): void {
    if (this.retryTimer) return;
    const delay =
      this.backoffMs === 0
        ? 2_000
        : Math.min(MAX_BACKOFF_MS, this.backoffMs * 2);
    this.backoffMs = delay;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.flush();
    }, delay);
  }

  private scheduleFlush(delayMs: number): void {
    if (this.debounceTimer) {
      if (delayMs > 0) return;
      clearTimeout(this.debounceTimer);
    }
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      void this.flush();
    }, delayMs);
  }

  /** 仅用于测试：清空内存状态（不触碰已配置的 storage）。 */
  resetForTest(): void {
    this.queue = [];
    this.segment = null;
    this.initialized = false;
    this.flushing = false;
    this.flushAgain = false;
    this.backoffMs = 0;
    this.droppedCount = 0;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    this.retryTimer = null;
    this.debounceTimer = null;
  }
}

export const playEventRecorder = new PlayEventRecorder();

/**
 * 只上报自有曲库。BookDock 中显式标记为 external / third-party 的来源跳过采集；
 * 未标记来源（本地 / NAS 同步入库）均视为自有书库。
 */
export function isPlayEventSourceSupported(source?: string | null): boolean {
  if (!source) return true;
  const s = source.trim().toLowerCase();
  return s !== 'external' && s !== 'third-party' && s !== 'thirdparty';
}
