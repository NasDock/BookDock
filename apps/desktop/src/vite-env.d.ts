/// <reference types="vite/client" />

interface DesktopWindowControls {
  minimize: () => Promise<void>;
  maximize: () => Promise<boolean>;
  close: () => Promise<void>;
  isMaximized: () => Promise<boolean>;
  onMaximizedChange: (callback: (maximized: boolean) => void) => () => void;
}

/**
 * 桌面桥接层（由 src/desktop/tauriBridge.ts 注入）
 */
interface DesktopBridge {
  invoke: (channel: string, ...args: any[]) => Promise<any>;
  on: (channel: string, callback: (...args: any[]) => void) => () => void;
  isTauri: boolean;
  platform: string;
  windowControls?: DesktopWindowControls;
  openExternal: (url: string) => Promise<void>;
}

interface Window {
  desktopBridge?: DesktopBridge;
  __TAURI_INTERNALS__?: unknown;
}
