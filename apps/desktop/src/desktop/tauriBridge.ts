/**
 * Tauri 桌面桥接适配层
 *
 * 目标：给前端提供统一的 `window.desktopBridge` 抽象（invoke / on / windowControls），
 * 业务代码无需关心底层实现（Tauri 2）。
 *
 * 关键约定：
 *  1. 参数命名：前端传 camelCase（filePath / bookId），Rust command 用
 *     snake_case（file_path / book_id）。适配层在 invoke 时统一转换。
 *  2. 事件系统：桥的 `on` 内部走 Tauri 的 `listen`。
 *  3. 窗口控制：桥的 `windowControls` 内部走 @tauri-apps/api/window。
 *  4. 平台检测：桥的 `platform` 由 Rust 端 get_platform 提供（win32 / darwin / linux）。
 *  5. 最大化事件：Tauri 无独立的 maximize/unmaximize DOM 事件，用
 *     getCurrentWindow().onResized() 合成。
 */

import { invoke as tauriInvoke } from '@tauri-apps/api/core';
import { listen as tauriListen, type Event, type UnlistenFn } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { open as openExternalUrl } from '@tauri-apps/plugin-shell';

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
  isTauri: boolean;
  platform: string;
  windowControls: WindowControls;
  /** 用系统默认程序打开外部链接 */
  openExternal: (url: string) => Promise<void>;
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

/** 读取全局桌面桥（浏览器/Web 环境下为 undefined） */
export function getDesktopBridge(): DesktopBridge | undefined {
  if (typeof window === 'undefined') return undefined;
  return (window as any).desktopBridge as DesktopBridge | undefined;
}

async function createBridge(): Promise<DesktopBridge> {
  const win = getCurrentWindow();

  // 平台标识由 Rust 端 get_platform 命令提供（win32 / darwin / linux），
  // 保证 App.tsx / WindowTitleBar 的平台判断逻辑无需按基座区分。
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
      // toggleMaximize 返回 void，与外层 max/unmax 切换语义保持一致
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

      tauriListen(channel, (event: Event<any>) => {
        if (disposed) return;
        // 把 payload 作为第一个业务参数；无 payload 时传空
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

    openExternal: async (url: string) => {
      await openExternalUrl(url);
    },
  };
}

/**
 * 初始化并注入 window.desktopBridge。
 * 必须在 React 渲染前 await，确保 App.tsx 同步读取 platform 时已就绪。
 */
export async function initTauriBridge(): Promise<DesktopBridge | null> {
  if (!isTauriRuntime()) {
    // 浏览器预览环境：不注入 bridge，前端走原有的 fallback 逻辑
    return null;
  }

  const bridge = await createBridge();
  (window as any).desktopBridge = bridge;
  return bridge;
}
