// [API 23+] services/PlayEventRecorder.ets — 1:1 对齐 packages/annual-report/src/playEventRecorder.ts
// 常量与规则必须与 TS 实现保持同步；ArkTS 禁用对象展开/解构/内联对象类型。
import { getApiClient } from '../network/ApiClient';
import { PlayEventInput } from '../model/ApiModels';
import { PreferencesStore } from '../utils/PreferencesStore';
import { Book } from '../model/ApiModels';

export const MAX_TICK_MS: number = 60000;
export const RESUME_CONTINUE_MS: number = 30000;
export const MIN_PLAYED_MS: number = 1000;
export const MAX_QUEUE: number = 500;
export const MAX_BATCH: number = 200;
export const DRAFT_SAVE_INTERVAL_MS: number = 10000;
export const FLUSH_DEBOUNCE_MS: number = 1000;
export const MAX_BACKOFF_MS: number = 60000;
export const COMPLETION_RATIO: number = 0.95;

export const QUEUE_KEY: string = 'play_events_queue_v1';
export const DRAFT_KEY: string = 'play_events_draft_v1';
const DEVICE_ID_KEY: string = 'device_id';

export interface PlayEventTrackSnapshot {
  trackId: string;
  albumId: string;
  artistId: string;
  trackName: string;
  artistName: string;
  albumName: string;
  trackType: string;
  duration: number;
  cover: string;
}

export interface PlayEventContext {
  deviceId: string;
  deviceName: string;
  platform: string;
  clientType: string;
  source: string;
}

interface PlayEventSegment {
  eventUuid: string;
  track: PlayEventTrackSnapshot;
  context: PlayEventContext;
  startedAtMs: number;
  lastTickAtMs: number;
  playedMs: number;
  progressStart: number;
  progressEnd: number;
  pausedAtMs: number; // 0 表示未暂停
  lastDraftAtMs: number;
}

function makeUuid(): string {
  return `pe-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function safePosition(position: number): number {
  if (!Number.isFinite(position) || position < 0) {
    return 0;
  }
  return Math.floor(position);
}

export class PlayEventRecorder {
  private static instance: PlayEventRecorder | null = null;

  private queue: PlayEventInput[] = [];
  private segment: PlayEventSegment | null = null;
  private context: PlayEventContext = {
    deviceId: '',
    deviceName: '',
    platform: 'phone',
    clientType: 'hm',
    source: 'bookdock'
  };
  private initialized: boolean = false;
  private flushing: boolean = false;
  private flushAgain: boolean = false;
  private retryTimer: number = -1;
  private debounceTimer: number = -1;
  private backoffMs: number = 0;
  private droppedCount: number = 0;

  static shared(): PlayEventRecorder {
    if (!PlayEventRecorder.instance) {
      PlayEventRecorder.instance = new PlayEventRecorder();
    }
    return PlayEventRecorder.instance;
  }

  setContext(deviceId: string, deviceName: string, platform: string): void {
    const next: PlayEventContext = {
      deviceId: deviceId,
      deviceName: deviceName,
      platform: platform,
      clientType: 'hm',
      source: 'bookdock'
    };
    this.context = next;
  }

  getQueueLength(): number {
    return this.queue.length;
  }

  getDroppedCount(): number {
    return this.droppedCount;
  }

  async init(): Promise<void> {
    if (this.initialized) {
      return;
    }
    this.initialized = true;
    try {
      const queueRaw: string = await PreferencesStore.readString(QUEUE_KEY, '');
      if (queueRaw.length > 0) {
        try {
          const saved: PlayEventInput[] = JSON.parse(queueRaw) as PlayEventInput[];
          if (Array.isArray(saved)) {
            this.queue = saved.filter((e: PlayEventInput): boolean =>
              e !== null && e !== undefined && typeof e.eventUuid === 'string');
          }
        } catch (err) {
          this.queue = [];
        }
      }
      const draftRaw: string = await PreferencesStore.readString(DRAFT_KEY, '');
      if (draftRaw.length > 0) {
        try {
          const draft: PlayEventSegment = JSON.parse(draftRaw) as PlayEventSegment;
          if (draft !== null && draft !== undefined && typeof draft.eventUuid === 'string') {
            const now: number = Date.now();
            if (draft.pausedAtMs === 0) {
              const tail: number = now - draft.lastTickAtMs;
              if (tail > 0 && tail <= MAX_TICK_MS) {
                draft.playedMs += tail;
              }
            }
            if (draft.playedMs >= MIN_PLAYED_MS) {
              this.enqueue(this.buildEvent(draft, now, 'draft'));
            }
          }
        } catch (err) {
          // ignore corrupt draft
        }
        void PreferencesStore.delete(DRAFT_KEY).catch((): void => undefined);
      }
      if (this.queue.length > 0) {
        this.persistQueue();
        this.scheduleFlush(0);
      }
    } catch (err) {
      // 持久化失败不影响播放
    }
  }

  start(track: PlayEventTrackSnapshot, position: number): void {
    if (this.segment !== null) {
      this.end('track_change', position);
    }
    const now: number = Date.now();
    const pos: number = safePosition(position);
    const segment: PlayEventSegment = {
      eventUuid: makeUuid(),
      track: track,
      context: this.context,
      startedAtMs: now,
      lastTickAtMs: now,
      playedMs: 0,
      progressStart: pos,
      progressEnd: pos,
      pausedAtMs: 0,
      lastDraftAtMs: 0
    };
    this.segment = segment;
    this.persistDraft(true);
  }

  pause(position: number): void {
    const seg: PlayEventSegment | null = this.segment;
    if (seg === null || seg.pausedAtMs !== 0) {
      return;
    }
    this.tick(position, true);
    seg.pausedAtMs = Date.now();
    this.persistDraft(true);
  }

  resume(position: number, track: PlayEventTrackSnapshot | null = null): void {
    const seg: PlayEventSegment | null = this.segment;
    const now: number = Date.now();
    if (seg === null) {
      if (track !== null) {
        this.start(track, position);
      }
      return;
    }
    if (seg.pausedAtMs === 0) {
      return;
    }
    const pausedFor: number = now - seg.pausedAtMs;
    if (pausedFor <= RESUME_CONTINUE_MS) {
      seg.pausedAtMs = 0;
      seg.lastTickAtMs = now;
      seg.progressEnd = Math.max(seg.progressEnd, safePosition(position));
      this.persistDraft(true);
      return;
    }
    const previousTrack: PlayEventTrackSnapshot = seg.track;
    this.end('pause', position);
    this.start(previousTrack, position);
  }

  tick(position: number, isPlaying: boolean = true): void {
    const seg: PlayEventSegment | null = this.segment;
    if (seg === null) {
      return;
    }
    const now: number = Date.now();
    const wallMs: number = now - seg.lastTickAtMs;
    seg.lastTickAtMs = now;
    seg.progressEnd = safePosition(position);
    if (isPlaying && seg.pausedAtMs === 0 && wallMs > 0 && wallMs <= MAX_TICK_MS) {
      seg.playedMs += wallMs;
    }
    if (now - seg.lastDraftAtMs >= DRAFT_SAVE_INTERVAL_MS) {
      this.persistDraft(true);
    }
  }

  end(reason: string, position: number = -1): void {
    const seg: PlayEventSegment | null = this.segment;
    if (seg === null) {
      return;
    }
    const now: number = Date.now();
    if (position >= 0) {
      seg.progressEnd = safePosition(position);
    }
    if (seg.pausedAtMs === 0) {
      const tail: number = now - seg.lastTickAtMs;
      if (tail > 0 && tail <= MAX_TICK_MS) {
        seg.playedMs += tail;
      }
    }
    if (seg.playedMs >= MIN_PLAYED_MS) {
      this.enqueue(this.buildEvent(seg, now, reason));
    }
    this.segment = null;
    void PreferencesStore.delete(DRAFT_KEY).catch((): void => undefined);
    this.persistQueue();
    if (this.queue.length > 0) {
      this.scheduleFlush(FLUSH_DEBOUNCE_MS);
    }
  }

  async flush(): Promise<void> {
    if (this.flushing) {
      this.flushAgain = true;
      return;
    }
    if (this.queue.length === 0) {
      return;
    }
    if (this.debounceTimer >= 0) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = -1;
    }
    this.flushing = true;
    try {
      while (this.queue.length > 0) {
        const batch: PlayEventInput[] = this.queue.slice(0, MAX_BATCH);
        const res = await getApiClient().sendPlayEventsBatch(batch);
        // 必须校验响应体 success，不能只看 HTTP 状态码
        if (!res || res.success !== true) {
          throw new Error(res?.error ?? 'play event batch failed');
        }
        const sentUuids: string[] = batch.map((e: PlayEventInput): string => e.eventUuid);
        const remaining: PlayEventInput[] = [];
        for (const item of this.queue) {
          if (sentUuids.indexOf(item.eventUuid) < 0) {
            remaining.push(item);
          }
        }
        this.queue = remaining;
        this.persistQueue();
        this.backoffMs = 0;
      }
    } catch (err) {
      this.scheduleRetry();
    } finally {
      this.flushing = false;
      if (this.flushAgain && this.queue.length > 0) {
        this.flushAgain = false;
        this.scheduleFlush(0);
      }
    }
  }

  flushWithTimeout(timeoutMs: number = 3000): Promise<void> {
    return new Promise<void>((resolve) => {
      let settled: boolean = false;
      const finish: () => void = (): void => {
        if (!settled) {
          settled = true;
          resolve();
        }
      };
      setTimeout(finish, timeoutMs);
      this.flush().then((): void => finish()).catch((): void => finish());
    });
  }

  private buildEvent(seg: PlayEventSegment, now: number, reason: string): PlayEventInput {
    const track: PlayEventTrackSnapshot = seg.track;
    const duration: number = track.duration > 0 ? track.duration : 0;
    const progressEnd: number = safePosition(seg.progressEnd);
    let completed: boolean = false;
    if (duration > 0) {
      completed = progressEnd >= duration * COMPLETION_RATIO;
    } else {
      completed = reason === 'complete';
    }
    const endedAt: number = Math.max(now, seg.startedAtMs);
    const event: PlayEventInput = {
      eventUuid: seg.eventUuid,
      trackId: track.trackId,
      albumId: track.albumId,
      artistId: track.artistId,
      trackName: track.trackName,
      artistName: track.artistName,
      albumName: track.albumName,
      trackType: track.trackType === 'AUDIOBOOK' ? 'AUDIOBOOK' : 'READING',
      duration: duration > 0 ? duration : null,
      cover: track.cover,
      playedMs: Math.round(Math.max(0, seg.playedMs)),
      startedAt: new Date(seg.startedAtMs).toISOString(),
      endedAt: new Date(endedAt).toISOString(),
      progressStart: safePosition(seg.progressStart),
      progressEnd: progressEnd,
      completed: completed,
      deviceId: seg.context.deviceId,
      deviceName: seg.context.deviceName,
      platform: seg.context.platform,
      clientType: seg.context.clientType,
      source: seg.context.source,
      isSyncMode: false
    };
    return event;
  }

  private enqueue(event: PlayEventInput): void {
    this.queue.push(event);
    if (this.queue.length > MAX_QUEUE) {
      const overflow: number = this.queue.length - MAX_QUEUE;
      this.queue.splice(0, overflow);
      this.droppedCount += overflow;
    }
  }

  private persistQueue(): void {
    void PreferencesStore.writeString(QUEUE_KEY, JSON.stringify(this.queue)).catch((): void => undefined);
  }

  private persistDraft(immediate: boolean): void {
    const seg: PlayEventSegment | null = this.segment;
    if (seg === null) {
      return;
    }
    const now: number = Date.now();
    if (!immediate && now - seg.lastDraftAtMs < DRAFT_SAVE_INTERVAL_MS) {
      return;
    }
    seg.lastDraftAtMs = now;
    void PreferencesStore.writeString(DRAFT_KEY, JSON.stringify(seg)).catch((): void => undefined);
  }

  private scheduleRetry(): void {
    if (this.retryTimer >= 0) {
      return;
    }
    let delay: number = 2000;
    if (this.backoffMs > 0) {
      delay = Math.min(MAX_BACKOFF_MS, this.backoffMs * 2);
    }
    this.backoffMs = delay;
    this.retryTimer = setTimeout((): void => {
      this.retryTimer = -1;
      void this.flush();
    }, delay);
  }

  private scheduleFlush(delayMs: number): void {
    if (this.debounceTimer >= 0) {
      if (delayMs > 0) {
        return;
      }
      clearTimeout(this.debounceTimer);
    }
    this.debounceTimer = setTimeout((): void => {
      this.debounceTimer = -1;
      void this.flush();
    }, delayMs);
  }
}

export const playEventRecorder: PlayEventRecorder = PlayEventRecorder.shared();

let playEventSetupDone: boolean = false;

export function ensurePlayEventRecorder(): void {
  if (playEventSetupDone) {
    return;
  }
  playEventSetupDone = true;
  void (async (): Promise<void> => {
    try {
      let deviceId: string = await PreferencesStore.readString(DEVICE_ID_KEY, '');
      if (deviceId.length === 0) {
        deviceId = `hm-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
        await PreferencesStore.writeString(DEVICE_ID_KEY, deviceId);
      }
      const suffix: string = deviceId.length >= 4 ? deviceId.slice(0, 4) : deviceId;
      playEventRecorder.setContext(deviceId, `BookDock HarmonyOS #${suffix}`, 'phone');
    } catch (err) {
      playEventRecorder.setContext('hm-unknown', 'BookDock HarmonyOS', 'phone');
    }
    await playEventRecorder.init();
  })();
}

export function flushPlayEvents(): void {
  void playEventRecorder.flushWithTimeout(1500);
}

export function bookToPlayTrack(book: Book, trackType: string): PlayEventTrackSnapshot {
  const snapshot: PlayEventTrackSnapshot = {
    trackId: book.id,
    albumId: '',
    artistId: '',
    trackName: book.title,
    artistName: book.author ?? '',
    albumName: '',
    trackType: trackType,
    duration: 100,
    cover: book.coverUrl ?? ''
  };
  return snapshot;
}
