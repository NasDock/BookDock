import { protocol, app, net, Menu, BrowserWindow, ipcMain, dialog } from "electron";
import fs from "fs";
import path from "path";
import { fileURLToPath, pathToFileURL } from "url";
const __filename$1 = fileURLToPath(import.meta.url);
const __dirname$1 = path.dirname(__filename$1);
process.env.DIST_ELECTRON = path.join(__dirname$1, "../dist-electron");
process.env.DIST = path.join(__dirname$1, "../dist");
process.env.VITE_PUBLIC = process.env.VITE_DEV_SERVER_URL ? path.join(__dirname$1, "../public") : process.env.DIST;
let win = null;
const preload = path.join(__dirname$1, "preload.mjs");
const url = process.env.VITE_DEV_SERVER_URL;
let books = [];
let windowStates = {};
let settings = {
  theme: "system",
  fontSize: 16,
  autoPlayTts: false,
  ttsRate: 1,
  ttsVolume: 1,
  nasPaths: []
};
function createWindow() {
  console.log("Main process using preload script at:", preload);
  const isMac = process.platform === "darwin";
  const isWindows = process.platform === "win32";
  win = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 800,
    minHeight: 600,
    title: "BookDock - 书仓",
    icon: path.join(process.env.VITE_PUBLIC, "logo.png"),
    // macOS: 隐藏原生标题栏文字，只保留红黄绿三个系统按钮
    ...isMac ? { titleBarStyle: "hiddenInset" } : {},
    // Windows: 去掉原生边框，改由前端渲染自定义标题栏和窗口按钮
    ...isWindows ? { frame: false } : {},
    webPreferences: {
      preload,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: false
    }
  });
  if (url) {
    console.log("Main process loading URL:", url);
    win.loadURL(url);
    win.webContents.openDevTools();
  } else {
    console.log("Main process loading app://./index.html");
    win.loadURL("app://./index.html");
  }
  const currentWindow = win;
  const notifyMaximized = () => {
    if (!currentWindow.isDestroyed()) {
      currentWindow.webContents.send(
        "window-maximized-changed",
        currentWindow.isMaximized()
      );
    }
  };
  currentWindow.on("maximize", notifyMaximized);
  currentWindow.on("unmaximize", notifyMaximized);
  currentWindow.on("resize", notifyMaximized);
  currentWindow.webContents.on("did-finish-load", notifyMaximized);
}
protocol.registerSchemesAsPrivileged([
  {
    scheme: "app",
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      bypassCSP: false,
      corsEnabled: true
    }
  }
]);
app.whenReady().then(() => {
  protocol.handle("app", (request) => {
    try {
      const url2 = new URL(request.url);
      let pathname = decodeURIComponent(url2.pathname);
      if (pathname.startsWith("/")) pathname = pathname.slice(1);
      const filePath = path.join(process.env.DIST, pathname || "index.html");
      console.log(`[Main] App Protocol: url=${request.url} -> filePath=${filePath}`);
      return net.fetch(pathToFileURL(filePath).href);
    } catch (e) {
      console.error("[Main] App protocol error:", e);
      return new Response("Internal error", { status: 500 });
    }
  });
  if (process.platform === "win32") {
    Menu.setApplicationMenu(null);
  }
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});
app.on("window-all-closed", () => {
  win = null;
  if (process.platform !== "darwin") {
    app.quit();
  }
});
ipcMain.handle("read_directory", async (_, dirPath) => {
  try {
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    return entries.filter((entry) => entry.isDirectory() || /\.(epub|pdf|mobi|txt)$/i.test(entry.name)).map((entry) => ({
      name: entry.name,
      path: path.join(dirPath, entry.name),
      is_dir: entry.isDirectory(),
      size: entry.isFile() ? fs.statSync(path.join(dirPath, entry.name)).size : 0,
      modified: fs.statSync(path.join(dirPath, entry.name)).mtime.toISOString()
    }));
  } catch (error) {
    throw new Error(error.message);
  }
});
ipcMain.handle("add_book", async (_, payload) => {
  const { book } = payload;
  if (!books.find((b) => b.id === book.id)) {
    books.push(book);
  }
  return { success: true };
});
ipcMain.handle("get_home_directory", () => {
  return app.getPath("home");
});
ipcMain.handle("read_file_text", async (_, filePath) => {
  try {
    return fs.readFileSync(filePath, "utf-8");
  } catch (error) {
    throw new Error(error.message);
  }
});
ipcMain.handle("open_file_dialog", async () => {
  const result = await dialog.showOpenDialog({
    properties: ["openFile"],
    filters: [
      { name: "E-books", extensions: ["epub", "pdf", "mobi", "txt"] }
    ]
  });
  return result.filePaths[0] || null;
});
ipcMain.handle("open_folder_dialog", async () => {
  const result = await dialog.showOpenDialog({
    properties: ["openDirectory"]
  });
  return result.filePaths[0] || null;
});
ipcMain.handle("load_settings", () => {
  return settings;
});
ipcMain.handle("save_settings", (_, newSettings) => {
  settings = { ...settings, ...newSettings };
  return { success: true };
});
ipcMain.handle("save_window_state", (_, { label }) => {
  if (win) {
    const bounds = win.getBounds();
    windowStates[label] = {
      ...bounds,
      maximized: win.isMaximized()
    };
  }
  return { success: true };
});
ipcMain.handle("restore_window_state", (_, { label }) => {
  return windowStates[label] || null;
});
ipcMain.handle("open_reader_window", async (_, { bookId, bookTitle }) => {
  console.log("Open reader for:", bookId, bookTitle);
  return { success: true };
});
ipcMain.handle("minimize_to_tray", () => {
  if (win) win.hide();
  return { success: true };
});
ipcMain.handle("show_main_window", () => {
  if (win) win.show();
  return { success: true };
});
ipcMain.handle("window-minimize", () => {
  win == null ? void 0 : win.minimize();
  return { success: true };
});
ipcMain.handle("window-maximize", () => {
  if (!win) return false;
  if (win.isMaximized()) {
    win.unmaximize();
  } else {
    win.maximize();
  }
  return win.isMaximized();
});
ipcMain.handle("window-close", () => {
  win == null ? void 0 : win.close();
  return { success: true };
});
ipcMain.handle("window-is-maximized", () => (win == null ? void 0 : win.isMaximized()) ?? false);
ipcMain.handle("import_local_book", async (_, { filePath }) => {
  const fileName = path.basename(filePath);
  const book = {
    id: Math.random().toString(36).substring(7),
    title: fileName.replace(/\.[^/.]+$/, ""),
    author: "本地书籍",
    cover: null,
    path: filePath,
    format: path.extname(filePath).slice(1).toLowerCase(),
    fileSize: fs.statSync(filePath).size,
    lastRead: (/* @__PURE__ */ new Date()).toISOString(),
    progress: 0
  };
  if (!books.find((b) => b.path === filePath)) {
    books.push(book);
  }
  return book;
});
ipcMain.handle("update_reading_progress", async (_, { bookId, progress, currentPage }) => {
  const book = books.find((b) => b.id === bookId);
  if (book) {
    book.progress = progress;
    if (currentPage !== void 0) book.currentPage = currentPage;
    book.lastRead = (/* @__PURE__ */ new Date()).toISOString();
  }
  return { success: true };
});
