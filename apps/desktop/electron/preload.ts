import { contextBridge, ipcRenderer } from 'electron';

console.log('Preload script loading...');

// Expose Electron API to the frontend
contextBridge.exposeInMainWorld('electron', {
  // IPC methods
  invoke: (channel: string, ...args: any[]) => ipcRenderer.invoke(channel, ...args),
  
  // Custom listeners
  on: (channel: string, callback: (...args: any[]) => void) => {
    const subscription = (_event: any, ...args: any[]) => callback(...args);
    ipcRenderer.on(channel, subscription);
    return () => ipcRenderer.removeListener(channel, subscription);
  },
  
  // Metadata or Env
  isElectron: true,
  platform: process.platform,

  // 自定义标题栏窗口控制（Windows）
  windowControls: {
    minimize: () => ipcRenderer.invoke('window-minimize'),
    maximize: () => ipcRenderer.invoke('window-maximize'),
    close: () => ipcRenderer.invoke('window-close'),
    isMaximized: () => ipcRenderer.invoke('window-is-maximized'),
    onMaximizedChange: (callback: (maximized: boolean) => void) => {
      const subscription = (_event: any, maximized: boolean) => callback(maximized);
      ipcRenderer.on('window-maximized-changed', subscription);
      return () => ipcRenderer.removeListener('window-maximized-changed', subscription);
    },
  },
});
