import { useCallback, useState } from 'react';
import pkg from '../../package.json';
import { isWeb } from '../utils/platform';

const GITHUB_USER = 'mmdctjj';
const GITHUB_REPO = 'BookDock';

export interface UpdateInfo {
  version: string;
  body: string;
  downloadUrl: string;
  assets: any[];
}

/**
 * 静默检查更新：
 * - checkUpdate() 只做检测并写入 updateInfo，绝不自动弹窗；
 * - 由调用方（首页标题栏的更新按钮）在用户点击时调用 openUpdate() 打开弹窗。
 */
export const useCheckUpdate = () => {
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null);
  const [modalVisible, setModalVisible] = useState(false);
  const [loading, setLoading] = useState(false);

  const checkUpdate = useCallback(async (manual = false) => {
    setLoading(true);
    try {
      const res = await fetch(
        `https://api.github.com/repos/${GITHUB_USER}/${GITHUB_REPO}/releases/latest`,
      );
      const data = await res.json();
      const remoteVersion = data.tag_name?.replace(/^v/, '');
      const localVersion = pkg.version;

      if (!remoteVersion || compareVersions(remoteVersion, localVersion) <= 0) {
        // 已经是最新版本：清掉提示，避免旧信息残留在按钮上
        setUpdateInfo(null);
        if (manual) {
          console.log(`当前已是最新版本 ${localVersion}`);
        }
        return;
      }

      if (isWeb()) {
        setUpdateInfo({
          version: remoteVersion,
          body: data.body,
          downloadUrl: '',
          assets: data.assets || [],
        });
        return;
      }

      // Find asset based on platform
      const platform = getPlatform();
      let asset = null;
      if (data.assets && Array.isArray(data.assets)) {
        if (platform === 'win') {
          // Prefer setup exe, exclude blockmap
          asset = data.assets.find(
            (a: any) => a.name.endsWith('.exe') && !a.name.includes('blockmap'),
          );
        } else if (platform === 'mac') {
          // Prefer dmg
          asset = data.assets.find((a: any) => a.name.endsWith('.dmg'));
          if (!asset) {
            asset = data.assets.find(
              (a: any) => a.name.endsWith('.zip') && !a.name.includes('source'),
            );
          }
        } else if (platform === 'linux') {
          asset = data.assets.find((a: any) => a.name.endsWith('.AppImage'));
          if (!asset) asset = data.assets.find((a: any) => a.name.endsWith('.deb'));
        }
      }

      if (!asset) {
        console.log(
          `No matching asset found for platform ${platform} in version ${remoteVersion}`,
        );
        return;
      }

      setUpdateInfo({
        version: remoteVersion,
        body: data.body,
        downloadUrl: asset.browser_download_url,
        assets: data.assets,
      });
    } catch (e) {
      console.error('Check update failed', e);
    } finally {
      setLoading(false);
    }
  }, []);

  /** 用户点击标题栏更新按钮 → 打开弹窗 */
  const openUpdate = useCallback(() => {
    setModalVisible(true);
  }, []);

  /** 关闭弹窗（不清除 updateInfo，标题栏按钮继续提示） */
  const closeUpdate = useCallback(() => {
    setModalVisible(false);
  }, []);

  return {
    checkUpdate,
    updateInfo,
    /** 是否存在新版本 —— 标题栏更新按钮是否展示 */
    hasUpdate: !!updateInfo,
    modalVisible,
    openUpdate,
    closeUpdate,
    loading,
  };
};

function compareVersions(v1: string, v2: string) {
  const p1 = v1.split('.').map(Number);
  const p2 = v2.split('.').map(Number);
  for (let i = 0; i < Math.max(p1.length, p2.length); i++) {
    const n1 = p1[i] || 0;
    const n2 = p2[i] || 0;
    if (n1 > n2) return 1;
    if (n1 < n2) return -1;
  }
  return 0;
}

function getPlatform() {
  // 桌面端优先使用桥提供的平台标识（win32 / darwin / linux）
  const bridgePlatform =
    typeof window !== 'undefined' ? window.desktopBridge?.platform : undefined;
  if (bridgePlatform === 'win32') return 'win';
  if (bridgePlatform === 'darwin') return 'mac';
  if (bridgePlatform === 'linux') return 'linux';

  const ua = navigator.userAgent.toLowerCase();
  if (ua.includes('win')) return 'win';
  if (ua.includes('mac')) return 'mac';
  if (ua.includes('linux')) return 'linux';
  return 'unknown';
}
