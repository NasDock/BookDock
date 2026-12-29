import AsyncStorage from '@react-native-async-storage/async-storage';
import { AppState, Dimensions, Platform } from 'react-native';
import { getApiClient, type Book, type PlayEventTrackSnapshot } from '@bookdock/api-client';
import { playEventRecorder, type PlayEventStorage } from '@bookdock/annual-report';

const DEVICE_ID_KEY = 'bookdock.deviceId';
let initialized = false;

const storage: PlayEventStorage = {
  getItem: (key) => AsyncStorage.getItem(key).catch(() => null),
  setItem: (key, value) => AsyncStorage.setItem(key, value).catch(() => undefined),
  removeItem: (key) => AsyncStorage.removeItem(key).catch(() => undefined),
};

async function getOrCreateDeviceId(): Promise<string> {
  try {
    const existing = await AsyncStorage.getItem(DEVICE_ID_KEY);
    if (existing) return existing;
    const id = `mobile-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    await AsyncStorage.setItem(DEVICE_ID_KEY, id);
    return id;
  } catch {
    return 'mobile-unknown';
  }
}

/**
 * 配置并初始化移动端播放段采集器。
 * 响应体必须判断 success（BookDock 全局包装为 { success, data }）。
 */
export function ensurePlayEventRecorder(): void {
  if (initialized) return;
  initialized = true;

  const { width, height } = Dimensions.get('window');
  const platform = Math.min(width, height) >= 600 ? 'tablet' : 'phone';

  playEventRecorder.configure({
    storage,
    send: async (events) => {
      try {
        return await getApiClient().sendPlayEventsBatch(events);
      } catch (err) {
        return {
          success: false,
          error: err instanceof Error ? err.message : 'network error',
        };
      }
    },
  });
  playEventRecorder.setContext({
    platform,
    clientType: 'mobile',
    source: 'bookdock',
  });
  void playEventRecorder.init();

  void getOrCreateDeviceId().then((deviceId) => {
    playEventRecorder.setContext({
      deviceId,
      deviceName: `BookDock Mobile ${Platform.OS === 'ios' ? 'iOS' : 'Android'} #${deviceId.slice(0, 4)}`,
    });
  });

  AppState.addEventListener('change', (next) => {
    if (next === 'background' || next === 'inactive') {
      void playEventRecorder.flushWithTimeout(1500);
    } else if (next === 'active') {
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
