import { create } from "zustand";
import { persist } from "zustand/middleware";

/**
 * 听书播放器主题（对应 .workbuddy/mockups/tts-player-four.html 中的四款风格）：
 *  - paper     纸感 · 悬浮唱片卡
 *  - glass     暗夜 · 玻璃声场
 *  - editorial 编辑 · 墨线极简
 *  - capsule   悬浮 · 胶囊底栏
 * 明暗由全局外观主题（bookdock-theme）决定，这里只记录风格。
 */
export type TtsPlayerTheme = "paper" | "glass" | "editorial" | "capsule";

export const TTS_THEME_IDS: TtsPlayerTheme[] = [
  "paper",
  "glass",
  "editorial",
  "capsule",
];

interface TtsThemeState {
  ttsTheme: TtsPlayerTheme;
  setTtsTheme: (theme: TtsPlayerTheme) => void;
}

export const useTtsThemeStore = create<TtsThemeState>()(
  persist(
    (set) => ({
      ttsTheme: "paper",
      setTtsTheme: (ttsTheme) => set({ ttsTheme }),
    }),
    {
      name: "bookdock-tts-player-theme",
    }
  )
);
