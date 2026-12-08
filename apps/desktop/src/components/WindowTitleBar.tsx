import { BookOpen, Copy, Minus, Square, X } from "lucide-react";
import { useEffect, useState, type CSSProperties } from "react";

type WindowControls = {
  minimize: () => Promise<void>;
  maximize: () => Promise<boolean>;
  close: () => Promise<void>;
  isMaximized: () => Promise<boolean>;
  onMaximizedChange: (callback: (maximized: boolean) => void) => () => void;
};

const getElectron = () =>
  (window as any).electron as
    | { platform?: string; windowControls?: WindowControls }
    | undefined;

/** Electron 桌面端且为 Windows —— 需要渲染自定义标题栏 */
export function isWindowsDesktop(): boolean {
  return (
    typeof window !== "undefined" && getElectron()?.platform === "win32"
  );
}

/**
 * Windows 自定义标题栏：可拖拽区 + 应用标识 + 最小化/最大化/关闭按钮。
 * 原生窗口边框已在主进程通过 frame: false 去掉。
 */
export default function WindowTitleBar() {
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    const controls = getElectron()?.windowControls;
    if (!controls) return;

    controls
      .isMaximized()
      .then((value) => setMaximized(Boolean(value)))
      .catch(() => {});

    return controls.onMaximizedChange((value) => setMaximized(Boolean(value)));
  }, []);

  const dragStyle = { WebkitAppRegion: "drag" } as CSSProperties;
  const noDragStyle = { WebkitAppRegion: "no-drag" } as CSSProperties;

  return (
    <div
      style={dragStyle}
      className="sticky top-0 z-[60] flex h-9 shrink-0 select-none items-center justify-between border-b border-gray-200 bg-white px-3 dark:border-gray-700 dark:bg-gray-800"
    >
      <div className="flex items-center gap-2 text-sm font-medium text-gray-700 dark:text-gray-200">
        <BookOpen className="h-4 w-4" />
        <span>BookDock · 书仓</span>
      </div>

      <div style={noDragStyle} className="flex h-full items-center">
        <button
          type="button"
          aria-label="最小化"
          title="最小化"
          onClick={() => getElectron()?.windowControls?.minimize()}
          className="flex h-9 w-11 items-center justify-center text-gray-600 transition-colors hover:bg-gray-200 dark:text-gray-300 dark:hover:bg-gray-700"
        >
          <Minus className="h-4 w-4" />
        </button>
        <button
          type="button"
          aria-label={maximized ? "还原" : "最大化"}
          title={maximized ? "还原" : "最大化"}
          onClick={() => getElectron()?.windowControls?.maximize()}
          className="flex h-9 w-11 items-center justify-center text-gray-600 transition-colors hover:bg-gray-200 dark:text-gray-300 dark:hover:bg-gray-700"
        >
          {maximized ? (
            <Copy className="h-3.5 w-3.5" />
          ) : (
            <Square className="h-3.5 w-3.5" />
          )}
        </button>
        <button
          type="button"
          aria-label="关闭"
          title="关闭"
          onClick={() => getElectron()?.windowControls?.close()}
          className="flex h-9 w-11 items-center justify-center text-gray-600 transition-colors hover:bg-red-500 hover:text-white dark:text-gray-300"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}
