import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import AsyncStorage from '@react-native-async-storage/async-storage';

/**
 * 听书播放器主题：仅「浅色 / 深色」两项（与桌面端共用同一组设计令牌）。
 * 持久化键与桌面端一致：bookdock-tts-player-theme。
 */
export type TtsPlayerTheme = 'light' | 'dark';

interface TtsThemeState {
  ttsTheme: TtsPlayerTheme;
  setTtsTheme: (theme: TtsPlayerTheme) => void;
}

export const useTtsThemeStore = create<TtsThemeState>()(
  persist(
    (set) => ({
      ttsTheme: 'light',
      setTtsTheme: (ttsTheme) =>
        set({ ttsTheme: ttsTheme === 'dark' ? 'dark' : 'light' }),
    }),
    {
      name: 'bookdock-tts-player-theme',
      storage: createJSONStorage(() => AsyncStorage),
      version: 1,
      migrate: (persistedState) => {
        const state = (persistedState || {}) as Record<string, unknown>;
        const raw = state.ttsTheme;
        const ttsTheme: TtsPlayerTheme =
          raw === 'dark' || raw === 'glass' ? 'dark' : 'light';
        return { ...state, ttsTheme } as unknown as TtsThemeState;
      },
    }
  )
);
