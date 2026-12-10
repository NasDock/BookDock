/**
 * Tauri 兼容适配层
 *
 * 目标：让前端继续沿用原来的 `window.electron` 抽象（invoke / on / windowControls），
 * 无需改动 useDesktopCommands / WindowTitleBar / App 等业务逻辑，即可把底座从
 * Electron 替换为 Tauri。
 *
 * 关键差异处理：
 *  1. 参数命名：Electron 侧前端用 camelCase（filePath / bookId），Rust command 用
 *     snake_case（file_path / book_id）。适配层在 invoke 时统一转换。
 *  2. 事件系统：Electron 的 `ipcRenderer.on` → Tauri 的 `listen`。
 *  3. 窗口控制：Electron IPC（window-minimize 等）→ @tauri-apps/api/window。
 *  4. 平台检测：Electron 的 process.platform（win32/darwin）→ Tauri os.platform()。
 *  5. 最大化事件：Electron 由主进程 emit `window-maximized-changed`，Tauri 侧用
 *     getCurrentWindow().onResized() 合成，保持 onMaximizedChange 签名不变。
 */

import { invoke as tauriInvoke } from '@tauri-apps/api/core';
import { listen as tauriListen, type Event, type UnlistenFn } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';

type WindowControls = {
  minimize: () => Promise<void>;
  maximize: () => Promise<boolean>;
  close: () => Promise<void>;
  isMaximized: () => Promise<boolean>;
  onMaximizedChange: (callback: (maximized: boolean) => void) => () => void;
};

export interface DesktopBridge {
  invoke: (channel: string, ...args: any[]) => Promise<any>;
  on: (channel: string, callback: (...args: any[]) => void) => () => void;
  isElectron: boolean;
  isTauri: boolean;
  platform: string;
  windowControls: WindowControls;
}

/** camelCase -> snake_case，用于把前端参数 key 映射成 Rust command 参数名 */
function toSnakeCase(key: string): string {
  return key.replace(/([A-Z])/g, '_$1').toLowerCase();
}

function normalizeArgs(args: any[]): Record<string, any> {
  if (args.length === 0) return {};
  const payload = args[0];
  // 前端统一以单个对象传参（如 { filePath }），保持该约定
  if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
    const normalized: Record<string, any> = {};
    for (const [key, value] of Object.entries(payload)) {
      normalized[toSnakeCase(key)] = value;
    }
    return normalized;
  }
  return payload;
}

/** 判断当前是否运行在 Tauri 环境 */
export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

async function createBridge(): Promise<DesktopBridge> {
  const win = getCurrentWindow();

  // 平台标识由 Rust 端 get_platform 命令提供，返回 Electron 风格 win32/darwin/linux，
  // 保证 App.tsx / WindowTitleBar 的平台判断逻辑无需改动。
  let platform = 'linux';
  if (isTauriRuntime()) {
    try {
      platform = await tauriInvoke<string>('get_platform');
    } catch {
      platform = 'linux';
    }
  }

  const windowControls: WindowControls = {
    minimize: () => win.minimize(),
    maximize: async () => {
      // toggleMaximize 返回 void，与 Electron 的 max/unmax 切换语义保持一致
      await win.toggleMaximize();
      return win.isMaximized();
    },
    close: () => win.close(),
    isMaximized: () => win.isMaximized(),
    onMaximizedChange: (callback) => {
      let disposed = false;
      let unlistenResize: UnlistenFn | null = null;
      let lastValue: boolean | null = null;

      // Tauri 没有独立的 maximize/unmaximize DOM 事件，用 onResized 合成
      win.onResized(() => {
        if (disposed) return;
        win.isMaximized().then((maximized) => {
          if (disposed || maximized === lastValue) return;
          lastValue = maximized;
          callback(maximized);
        });
      }).then((unlisten) => {
        if (disposed) {
          unlisten();
        } else {
          unlistenResize = unlisten;
        }
      });

      // 初始化一次当前状态
      win.isMaximized().then((maximized) => {
        if (disposed) return;
        lastValue = maximized;
        callback(maximized);
      });

      return () => {
        disposed = true;
        unlistenResize?.();
      };
    },
  };

  return {
    isElectron: false,
    isTauri: true,
    platform,
    windowControls,

    invoke: async (channel: string, ...args: any[]) => {
      try {
        return await tauriInvoke(channel, normalizeArgs(args));
      } catch (error) {
        console.error(`Error invoking Tauri command ${channel}:`, error);
        throw error;
      }
    },

    on: (channel: string, callback: (...args: any[]) => void) => {
      let disposed = false;
      let unlisten: UnlistenFn | null = null;

      // 兼容 Electron 的 channel 命名：部分带连字符，Tauri 侧 emit 用的是短横线名称，
      // 这里做一次归一化（相同的直接透传）。
      const eventName = channel;

      tauriListen(eventName, (event: Event<any>) => {
        if (disposed) return;
        // Electron 的 ipcRenderer.on 回调收到 (_event, ...args)；
        // 这里对齐为 (...args)，即把 payload 作为第一个业务参数
        if (event.payload !== undefined && event.payload !== null) {
          callback(event.payload);
        } else {
          callback();
        }
      }).then((fn) => {
        if (disposed) {
          fn();
        } else {
          unlisten = fn;
        }
      });

      return () => {
        disposed = true;
        unlisten?.();
      };
    },
  };
}

/**
 * 初始化并注入 window.electron 兼容桥。
 * 必须在 React 渲染前 await，确保 App.tsx 同步读取 platform 时已就绪。
 */
export async function initTauriBridge(): Promise<DesktopBridge | null> {
  if (!isTauriRuntime()) {
    // 浏览器预览环境：不注入 bridge，前端走原有的 fallback 逻辑
    return null;
  }

  const bridge = await createBridge();
  (window as any).electron = bridge;
  return bridge;
}
