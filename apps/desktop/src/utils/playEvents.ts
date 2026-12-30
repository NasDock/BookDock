import { getApiClient, type Book, type PlayEventTrackSnapshot } from '@bookdock/api-client';
import { playEventRecorder, type PlayEventStorage } from '@bookdock/annual-report';

const DEVICE_ID_KEY = 'bookdock.deviceId';
let initialized = false;

function getOrCreateDeviceId(): string {
  try {
    const existing = localStorage.getItem(DEVICE_ID_KEY);
    if (existing) return existing;
    const g = globalThis as { crypto?: { randomUUID?: () => string } };
    const id = g.crypto?.randomUUID
      ? g.crypto.randomUUID()
      : `local-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    localStorage.setItem(DEVICE_ID_KEY, id);
    return id;
  } catch {
    return 'desktop-unknown';
  }
}

/**
 * 配置并初始化播放段采集器（页面加载/登录后调用）。
 * 必须校验响应体 success（BookDock 全局响应包装为 { success, data }），
 * 不能只看 HTTP 状态码，否则失败会被当作成功丢弃队列。
 */
export function ensurePlayEventRecorder(): void {
  if (initialized || typeof window === 'undefined') return;
  initialized = true;

  const storage: PlayEventStorage = {
    getItem: (key) => {
      try {
        return localStorage.getItem(key);
      } catch {
        return null;
      }
    },
    setItem: (key, value) => {
      try {
        localStorage.setItem(key, value);
      } catch {
        // 存储满 / 隐私模式：忽略，不影响播放
      }
    },
    removeItem: (key) => {
      try {
        localStorage.removeItem(key);
      } catch {
        // ignore
      }
    },
  };

  const deviceId = getOrCreateDeviceId();
  const bridge = (window as unknown as { desktopBridge?: { platform?: string; isTauri?: boolean } })
    .desktopBridge;
  const platform = bridge?.platform || 'web';
  const isTauri = !!bridge?.isTauri;
  const deviceName = `${isTauri ? 'BookDock Desktop' : 'BookDock Web'} #${deviceId.slice(0, 4)}`;

  playEventRecorder.configure({
    storage,
    send: async (events) => {
      try {
        const res = await getApiClient().sendPlayEventsBatch(events);
        return res;
      } catch (err) {
        return {
          success: false,
          error: err instanceof Error ? err.message : 'network error',
        };
      }
    },
  });
  playEventRecorder.setContext({
    deviceId,
    deviceName,
    platform,
    clientType: 'desktop',
    source: 'bookdock',
  });
  void playEventRecorder.init();

  window.addEventListener('pagehide', () => {
    void playEventRecorder.flushWithTimeout(1500);
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      void playEventRecorder.flushWithTimeout(1500);
    } else {
      void playEventRecorder.flush();
    }
  });
}

export function flushPlayEvents(): void {
  void playEventRecorder.flushWithTimeout(1500);
}

export function bookToPlayTrack(
  book: Book,
  trackType: 'READING' | 'AUDIOBOOK',
): PlayEventTrackSnapshot {
  return {
    trackId: book.id,
    albumId: null,
    artistId: null,
    trackName: book.title,
    artistName: book.author || null,
    albumName: null,
    trackType,
    duration: 100,
    cover: book.coverUrl || null,
  };
}
