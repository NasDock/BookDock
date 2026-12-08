/// <reference types="vite/client" />

interface ElectronWindowControls {
  minimize: () => Promise<void>;
  maximize: () => Promise<boolean>;
  close: () => Promise<void>;
  isMaximized: () => Promise<boolean>;
  onMaximizedChange: (callback: (maximized: boolean) => void) => () => void;
}

interface ElectronBridge {
  invoke: (channel: string, ...args: any[]) => Promise<any>;
  on: (channel: string, callback: (...args: any[]) => void) => () => void;
  isElectron: boolean;
  platform: string;
  windowControls?: ElectronWindowControls;
}

interface Window {
  electron?: ElectronBridge;
}
