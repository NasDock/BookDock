/** 判断当前是否运行在桌面壳（Tauri）中 */
export function isDesktopApp(): boolean {
  if (typeof window === 'undefined') return false;
  return '__TAURI_INTERNALS__' in window || !!window.desktopBridge;
}

/** 判断当前是否为 Web/PWA 环境（非桌面壳） */
export const isWeb = () => !isDesktopApp();
