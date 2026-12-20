/**
 * Network utilities for server address auto-switching
 * Inspired by AudioDock's sourceUtils.ts
 */

export interface ServerConfig {
  internal: string;
  external: string;
  name?: string;
}

const STORAGE_KEY = 'bookdock_server_config';
const ACTIVE_SERVER_KEY = 'bookdock_server_address';
const LOCAL_API_BASE_URL = 'http://localhost:8088/api';

function isLoopbackHost(hostname: string): boolean {
  return (
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname === '::1' ||
    hostname === '[::1]'
  );
}

/** 判断当前是否运行在桌面壳（Tauri / Electron）中 */
function isDesktopRuntime(): boolean {
  if (typeof window === 'undefined') return false;
  return '__TAURI_INTERNALS__' in window || !!(window as any).electron;
}

/**
 * 默认 API 地址：
 * - Web / PWA：由服务端同源托管，默认走 `${location.origin}/api`（本机 loopback 开发除外），
 *   避免把用户电脑的 localhost 当成 NAS 后端。
 * - 桌面端（Tauri / Electron）与本地开发：回退到 http://localhost:8088/api。
 */
export function getDefaultApiBaseUrl(): string {
  if (
    typeof window !== 'undefined' &&
    typeof window.location !== 'undefined' &&
    !isDesktopRuntime()
  ) {
    const { protocol, hostname, origin } = window.location;
    if (
      (protocol === 'http:' || protocol === 'https:') &&
      !isLoopbackHost(hostname)
    ) {
      return toApiBaseUrl(origin);
    }
  }
  return LOCAL_API_BASE_URL;
}

export function toApiBaseUrl(address: string): string {
  const trimmed = address.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  return trimmed.endsWith('/api') ? trimmed : `${trimmed}/api`;
}

/**
 * Load saved server config from localStorage
 */
export function loadServerConfig(): ServerConfig {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        internal: parsed.internal || '',
        external: parsed.external || '',
        name: parsed.name || 'Default',
      };
    }
  } catch {
    // ignore
  }
  return { internal: '', external: '' };
}

/**
 * Save server config to localStorage
 */
export function saveServerConfig(config: ServerConfig): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify({
    ...config,
    internal: config.internal ? toApiBaseUrl(config.internal) : '',
    external: config.external ? toApiBaseUrl(config.external) : '',
  }));
}

/**
 * Check if a server address is reachable
 */
export async function checkServerConnectivity(address: string): Promise<boolean> {
  if (!address) return false;
  if (!address.startsWith('http://') && !address.startsWith('https://')) {
    return false;
  }

  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 3000);
    try {
      // 配置保存时带 /api 后缀，探测 /hello 需要回到服务根地址（与 mobile/hm 端一致）
      const baseUrl = address.trim().replace(/\/+$/, '').replace(/\/api$/, '');
      const response = await fetch(`${baseUrl}/hello`, {
        method: 'GET',
        signal: controller.signal,
        // Allow CORS errors to pass through if server responds
        mode: 'cors',
      });

      return response.status >= 200 && response.status < 500;
    } finally {
      clearTimeout(timeoutId);
    }
  } catch {
    // Network error or timeout
    return false;
  }
}

/**
 * Get current network type (best effort)
 */
export function getNetworkType(): { isWifi: boolean; isCellular: boolean; type: string } {
  const conn = (navigator as any).connection;
  const type = conn?.type || 'unknown';

  // In browser, we can only infer from connection type
  const isWifi = type === 'wifi' || type === 'ethernet';
  const isCellular = ['2g', '3g', '4g', '5g', 'cellular'].includes(type);

  return { isWifi, isCellular, type };
}

/**
 * Select the best server address based on network conditions
 * - WiFi: prefer internal, fallback to external
 * - Cellular: prefer external only
 * - Unknown: try both
 */
export async function selectBestServer(
  internalAddress: string,
  externalAddress: string,
): Promise<string | null> {
  const { isWifi, isCellular } = getNetworkType();

  console.log('[Network] Type:', isWifi ? 'WiFi' : isCellular ? 'Cellular' : 'Unknown');
  console.log('[Network] Candidates:', { internalAddress, externalAddress });

  const candidates: string[] = [];

  if (internalAddress && externalAddress) {
    if (isWifi) {
      candidates.push(internalAddress, externalAddress);
    } else if (isCellular) {
      candidates.push(externalAddress);
    } else {
      candidates.push(internalAddress, externalAddress);
    }
  } else {
    if (internalAddress) candidates.push(internalAddress);
    if (externalAddress) candidates.push(externalAddress);
  }

  for (const candidate of candidates) {
    const alive = await checkServerConnectivity(candidate);
    if (alive) {
      console.log('[Network] Selected:', candidate);
      return candidate;
    }
  }

  console.warn('[Network] No server reachable');
  return null;
}

/**
 * Auto-detect and switch to best server on startup
 * Returns the selected address or null
 */
export async function autoSelectServer(): Promise<string | null> {
  const config = loadServerConfig();
  if (!config.internal && !config.external) {
    return null;
  }

  const best = await selectBestServer(config.internal, config.external);
  if (best) {
    localStorage.setItem(ACTIVE_SERVER_KEY, toApiBaseUrl(best));
  }
  return best;
}

/**
 * Get the current active server address
 */
export function getActiveServerAddress(): string | null {
  return localStorage.getItem(ACTIVE_SERVER_KEY);
}

/**
 * Set the active server address
 */
export function setActiveServerAddress(address: string): void {
  localStorage.setItem(ACTIVE_SERVER_KEY, toApiBaseUrl(address));
}

export function getSavedApiBaseUrl(fallback = getDefaultApiBaseUrl()): string {
  const activeAddress = getActiveServerAddress();
  if (activeAddress) return toApiBaseUrl(activeAddress);

  const config = loadServerConfig();
  const configuredAddress = config.internal || config.external;
  if (configuredAddress) return toApiBaseUrl(configuredAddress);

  return fallback;
}

/**
 * Get the server base URL (without /api suffix) for static assets like cover images
 */
export function getServerBaseUrl(): string {
  const apiBaseUrl = getSavedApiBaseUrl();
  return apiBaseUrl.replace(/\/api$/, '');
}

/**
 * Build a full cover image URL from a relative cover path
 */
export function getCoverImageUrl(coverUrl: string | undefined): string | undefined {
  if (!coverUrl) return undefined;
  if (coverUrl.startsWith('http')) return coverUrl;
  const serverBase = getServerBaseUrl();
  return `${serverBase}${coverUrl}`;
}
