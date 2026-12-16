import { create } from "zustand";
import { persist } from "zustand/middleware";

/**
 * 听书播放器主题：只保留「浅色 / 深色」两套同结构的明暗主题。
 *  - light 浅色：暖纸白底 · 赭石强调
 *  - dark  深色：墨夜深灰 · 暖琥珀强调
 * 桌面端与移动端共用同一组令牌；旧的四款风格值在持久化迁移时归并：
 *   glass → dark，paper / editorial / capsule → light。
 */
export type TtsPlayerTheme = "light" | "dark";

export const TTS_THEME_IDS: TtsPlayerTheme[] = ["light", "dark"];

const DEFAULT_TTS_THEME: TtsPlayerTheme = "light";

export function normalizeTtsTheme(value: unknown): TtsPlayerTheme {
  if (value === "dark" || value === "glass") return "dark";
  if (
    value === "light" ||
    value === "paper" ||
    value === "editorial" ||
    value === "capsule"
  ) {
    return "light";
  }
  return DEFAULT_TTS_THEME;
}

interface TtsThemeState {
  ttsTheme: TtsPlayerTheme;
  setTtsTheme: (theme: TtsPlayerTheme) => void;
}

export const useTtsThemeStore = create<TtsThemeState>()(
  persist(
    (set) => ({
      ttsTheme: DEFAULT_TTS_THEME,
      setTtsTheme: (ttsTheme) => set({ ttsTheme }),
    }),
    {
      name: "bookdock-tts-player-theme",
      version: 1,
      migrate: (persistedState) => {
        const state = (persistedState || {}) as Partial<TtsThemeState> & {
          ttsTheme?: unknown;
        };
        return {
          ...state,
          ttsTheme: normalizeTtsTheme(state.ttsTheme),
        } as TtsThemeState;
      },
      merge: (persistedState, currentState) => {
        const state = (persistedState || {}) as Partial<TtsThemeState>;
        return {
          ...currentState,
          ...state,
          ttsTheme: normalizeTtsTheme(state.ttsTheme),
        };
      },
    },
  ),
);
