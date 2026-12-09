import { contextBridge as t, ipcRenderer as i } from "electron";
console.log("Preload script loading...");
t.exposeInMainWorld("electron", {
  // IPC methods
  invoke: (e, ...o) => i.invoke(e, ...o),
  // Custom listeners
  on: (e, o) => {
    const n = (r, ...m) => o(...m);
    return i.on(e, n), () => i.removeListener(e, n);
  },
  // Metadata or Env
  isElectron: !0,
  platform: process.platform,
  // 自定义标题栏窗口控制（Windows）
  windowControls: {
    minimize: () => i.invoke("window-minimize"),
    maximize: () => i.invoke("window-maximize"),
    close: () => i.invoke("window-close"),
    isMaximized: () => i.invoke("window-is-maximized"),
    onMaximizedChange: (e) => {
      const o = (n, r) => e(r);
      return i.on("window-maximized-changed", o), () => i.removeListener("window-maximized-changed", o);
    }
  }
});
