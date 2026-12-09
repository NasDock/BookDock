import { protocol as w, app as d, net as S, Menu as z, BrowserWindow as _, ipcMain as t, dialog as g } from "electron";
import l from "fs";
import r from "path";
import { fileURLToPath as b, pathToFileURL as I } from "url";
const R = b(import.meta.url), p = r.dirname(R);
process.env.DIST_ELECTRON = r.join(p, "../dist-electron");
process.env.DIST = r.join(p, "../dist");
process.env.VITE_PUBLIC = process.env.VITE_DEV_SERVER_URL ? r.join(p, "../public") : process.env.DIST;
let o = null;
const h = r.join(p, "preload.mjs"), u = process.env.VITE_DEV_SERVER_URL;
let c = [], x = {}, m = {
  theme: "system",
  fontSize: 16,
  autoPlayTts: !1,
  ttsRate: 1,
  ttsVolume: 1,
  nasPaths: []
};
function f() {
  console.log("Main process using preload script at:", h);
  const i = process.platform === "darwin", e = process.platform === "win32";
  o = new _({
    width: 1200,
    height: 800,
    minWidth: 800,
    minHeight: 600,
    title: "BookDock - 书仓",
    icon: r.join(process.env.VITE_PUBLIC, "logo.png"),
    // macOS: 隐藏原生标题栏文字，只保留红黄绿三个系统按钮
    ...i ? { titleBarStyle: "hiddenInset" } : {},
    // Windows: 去掉原生边框，改由前端渲染自定义标题栏和窗口按钮
    ...e ? { frame: !1 } : {},
    webPreferences: {
      preload: h,
      nodeIntegration: !1,
      contextIsolation: !0,
      sandbox: !1
    }
  }), u ? (console.log("Main process loading URL:", u), o.loadURL(u), o.webContents.openDevTools()) : (console.log("Main process loading app://./index.html"), o.loadURL("app://./index.html"));
  const n = o, s = () => {
    n.isDestroyed() || n.webContents.send(
      "window-maximized-changed",
      n.isMaximized()
    );
  };
  n.on("maximize", s), n.on("unmaximize", s), n.on("resize", s), n.webContents.on("did-finish-load", s);
}
w.registerSchemesAsPrivileged([
  {
    scheme: "app",
    privileges: {
      standard: !0,
      secure: !0,
      supportFetchAPI: !0,
      bypassCSP: !1,
      corsEnabled: !0
    }
  }
]);
d.whenReady().then(() => {
  w.handle("app", (i) => {
    try {
      const e = new URL(i.url);
      let n = decodeURIComponent(e.pathname);
      n.startsWith("/") && (n = n.slice(1));
      const s = r.join(process.env.DIST, n || "index.html");
      return console.log(`[Main] App Protocol: url=${i.url} -> filePath=${s}`), S.fetch(I(s).href);
    } catch (e) {
      return console.error("[Main] App protocol error:", e), new Response("Internal error", { status: 500 });
    }
  }), process.platform === "win32" && z.setApplicationMenu(null), f(), d.on("activate", () => {
    _.getAllWindows().length === 0 && f();
  });
});
d.on("window-all-closed", () => {
  o = null, process.platform !== "darwin" && d.quit();
});
t.handle("read_directory", async (i, e) => {
  try {
    return l.readdirSync(e, { withFileTypes: !0 }).filter((s) => s.isDirectory() || /\.(epub|pdf|mobi|txt)$/i.test(s.name)).map((s) => ({
      name: s.name,
      path: r.join(e, s.name),
      is_dir: s.isDirectory(),
      size: s.isFile() ? l.statSync(r.join(e, s.name)).size : 0,
      modified: l.statSync(r.join(e, s.name)).mtime.toISOString()
    }));
  } catch (n) {
    throw new Error(n.message);
  }
});
t.handle("add_book", async (i, e) => {
  const { book: n } = e;
  return c.find((s) => s.id === n.id) || c.push(n), { success: !0 };
});
t.handle("get_home_directory", () => d.getPath("home"));
t.handle("read_file_text", async (i, e) => {
  try {
    return l.readFileSync(e, "utf-8");
  } catch (n) {
    throw new Error(n.message);
  }
});
t.handle("open_file_dialog", async () => (await g.showOpenDialog({
  properties: ["openFile"],
  filters: [
    { name: "E-books", extensions: ["epub", "pdf", "mobi", "txt"] }
  ]
})).filePaths[0] || null);
t.handle("open_folder_dialog", async () => (await g.showOpenDialog({
  properties: ["openDirectory"]
})).filePaths[0] || null);
t.handle("load_settings", () => m);
t.handle("save_settings", (i, e) => (m = { ...m, ...e }, { success: !0 }));
t.handle("save_window_state", (i, { label: e }) => {
  if (o) {
    const n = o.getBounds();
    x[e] = {
      ...n,
      maximized: o.isMaximized()
    };
  }
  return { success: !0 };
});
t.handle("restore_window_state", (i, { label: e }) => x[e] || null);
t.handle("open_reader_window", async (i, { bookId: e, bookTitle: n }) => (console.log("Open reader for:", e, n), { success: !0 }));
t.handle("minimize_to_tray", () => (o && o.hide(), { success: !0 }));
t.handle("show_main_window", () => (o && o.show(), { success: !0 }));
t.handle("window-minimize", () => (o == null || o.minimize(), { success: !0 }));
t.handle("window-maximize", () => o ? (o.isMaximized() ? o.unmaximize() : o.maximize(), o.isMaximized()) : !1);
t.handle("window-close", () => (o == null || o.close(), { success: !0 }));
t.handle("window-is-maximized", () => (o == null ? void 0 : o.isMaximized()) ?? !1);
t.handle("import_local_book", async (i, { filePath: e }) => {
  const n = r.basename(e), s = {
    id: Math.random().toString(36).substring(7),
    title: n.replace(/\.[^/.]+$/, ""),
    author: "本地书籍",
    cover: null,
    path: e,
    format: r.extname(e).slice(1).toLowerCase(),
    fileSize: l.statSync(e).size,
    lastRead: (/* @__PURE__ */ new Date()).toISOString(),
    progress: 0
  };
  return c.find((a) => a.path === e) || c.push(s), s;
});
t.handle("update_reading_progress", async (i, { bookId: e, progress: n, currentPage: s }) => {
  const a = c.find((y) => y.id === e);
  return a && (a.progress = n, s !== void 0 && (a.currentPage = s), a.lastRead = (/* @__PURE__ */ new Date()).toISOString()), { success: !0 };
});
