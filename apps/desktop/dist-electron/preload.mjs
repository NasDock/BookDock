import { contextBridge, ipcRenderer } from "electron";
console.log("Preload script loading...");
contextBridge.exposeInMainWorld("electron", {
  // IPC methods
  invoke: (channel, ...args) => ipcRenderer.invoke(channel, ...args),
  // Custom listeners
  on: (channel, callback) => {
    const subscription = (_event, ...args) => callback(...args);
    ipcRenderer.on(channel, subscription);
    return () => ipcRenderer.removeListener(channel, subscription);
  },
  // Metadata or Env
  isElectron: true,
  platform: process.platform,
  // 自定义标题栏窗口控制（Windows）
  windowControls: {
    minimize: () => ipcRenderer.invoke("window-minimize"),
    maximize: () => ipcRenderer.invoke("window-maximize"),
    close: () => ipcRenderer.invoke("window-close"),
    isMaximized: () => ipcRenderer.invoke("window-is-maximized"),
    onMaximizedChange: (callback) => {
      const subscription = (_event, maximized) => callback(maximized);
      ipcRenderer.on("window-maximized-changed", subscription);
      return () => ipcRenderer.removeListener("window-maximized-changed", subscription);
    }
  }
});
