/// <reference types="vite/client" />

interface ElectronWindowControls {
  minimize: () => Promise<void>;
  maximize: () => Promise<boolean>;
  close: () => Promise<void>;
  isMaximized: () => Promise<boolean>;
  onMaximizedChange: (callback: (maximized: boolean) => void) => () => void;
}

/**
 * 桌面桥接层（Electron 兼容抽象，底层由 Tauri 实现）
 * 详见 src/desktop/tauriBridge.ts
 */
interface ElectronBridge {
  invoke: (channel: string, ...args: any[]) => Promise<any>;
  on: (channel: string, callback: (...args: any[]) => void) => () => void;
  isElectron: boolean;
  isTauri?: boolean;
  platform: string;
  windowControls?: ElectronWindowControls;
}

interface Window {
  electron?: ElectronBridge;
  __TAURI_INTERNALS__?: unknown;
}
