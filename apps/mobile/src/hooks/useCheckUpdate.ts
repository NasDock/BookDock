import { useCallback, useState } from 'react';
import { Alert, Platform } from 'react-native';
import {
  compareVersions,
  downloadWithSystemManager,
  getLocalVersion,
  openStorePage,
} from '../utils/updateUtils';

// 配置常量
const GITHUB_USER = 'mmdctjj';
const GITHUB_REPO = 'BookDock';
const DOWNLOAD_API_URL = 'https://www.audiodock.cn/api/download/latest?product=bookdock';

interface DownloadFile {
  platform: string;
  label: string;
  filename: string;
  size: number;
  url: string;
}

interface DownloadApiResponse {
  code: number;
  message: string;
  data: {
    version: string;
    files: DownloadFile[];
  };
}

export interface UpdateInfo {
  version: string;
  body: string;
  /** Android: APK 下载地址；iOS: 应用商店地址（可能为空） */
  downloadUrl: string;
  /** 当前平台是否支持应用内下载安装 */
  canInstallInApp: boolean;
}

/**
 * 静默检查更新：
 * - checkUpdate() 只做检测并写入 updateInfo，不自动弹窗；
 * - 首页标题栏在 updateInfo 存在时显示更新按钮，用户点击后 openUpdate() 才弹窗。
 */
export const useCheckUpdate = () => {
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null);
  const [modalVisible, setModalVisible] = useState(false);
  const [isUpdating, setIsUpdating] = useState(false);

  const checkUpdate = useCallback(async () => {
    if (Platform.OS !== 'android' && Platform.OS !== 'ios') return;

    try {
      // 1. 从 audiodock 接口获取最新版本（Android 同时拿到 APK 下载地址）
      const downloadRes = await fetch(DOWNLOAD_API_URL);
      const downloadData: DownloadApiResponse = await downloadRes.json();
      if (downloadData.code !== 200 || !downloadData.data) {
        console.error('audiodock 下载接口返回异常:', downloadData.message);
        return;
      }

      const remoteVersion = downloadData.data.version;
      if (!remoteVersion) return;

      const localVersion = getLocalVersion();
      if (compareVersions(remoteVersion, localVersion) !== 1) {
        // 已是最新：清掉按钮提示
        setUpdateInfo(null);
        return;
      }

      // 2. 分平台准备更新信息
      let downloadUrl = '';
      let canInstallInApp = false;

      if (Platform.OS === 'android') {
        const androidFile = downloadData.data.files?.find((f) => f.platform === 'android');
        if (!androidFile || !androidFile.url) {
          console.log(`Version ${remoteVersion} found but no Android download URL.`);
          return;
        }
        downloadUrl = androidFile.url;
        canInstallInApp = true;
      }

      // 3. 从 GitHub 取 release 说明（失败用默认文案）
      let body = '建议更新以获得最新体验';
      try {
        const tagName = `v${remoteVersion}`;
        const githubApiUrl = `https://api.github.com/repos/${GITHUB_USER}/${GITHUB_REPO}/releases/tags/${tagName}`;
        const githubRes = await fetch(githubApiUrl);
        const githubData = await githubRes.json();
        if (githubData.body) {
          body = githubData.body;
        }
      } catch (e) {
        console.warn('从 GitHub 获取 release 说明失败，使用默认文案', e);
      }

      console.log(`本地: ${localVersion}, 线上: ${remoteVersion}`);
      setUpdateInfo({ version: remoteVersion, body, downloadUrl, canInstallInApp });
    } catch (error) {
      console.error('检查更新失败', error);
    }
  }, []);

  /** 用户点击标题栏更新按钮 → 打开弹窗 */
  const openUpdate = useCallback(() => {
    setModalVisible(true);
  }, []);

  const closeUpdate = useCallback(() => {
    setModalVisible(false);
  }, []);

  /**
   * 弹窗里的“立即更新”：
   * - Android：调起系统下载管理器下载 APK
   * - iOS：不走应用内安装，尝试打开 App Store 页面
   */
  const startUpdate = useCallback(async () => {
    if (!updateInfo || isUpdating) return;

    if (!updateInfo.canInstallInApp) {
      // iOS（及其他不支持应用内安装的平台）：只提示 + 尝试打开应用商店
      const opened = await openStorePage();
      if (!opened) {
        Alert.alert('暂无法打开应用商店', '请手动前往 App Store 搜索「BookDock」更新。');
      }
      return;
    }

    setIsUpdating(true);
    try {
      await downloadWithSystemManager(updateInfo.downloadUrl);
      Alert.alert(
        '已开始下载',
        '更新正在系统下载管理器中下载，完成后请在通知栏中点击安装。',
        [{ text: '知道了', onPress: () => { setIsUpdating(false); setModalVisible(false); } }],
      );
    } catch (e) {
      console.error('系统下载调起失败:', e);
      Alert.alert('更新失败', '无法调起系统下载，请重试');
      setIsUpdating(false);
    }
  }, [updateInfo, isUpdating]);

  return {
    checkUpdate,
    updateInfo,
    /** 存在新版本 —— 首页标题栏更新按钮是否展示 */
    hasUpdate: !!updateInfo,
    modalVisible,
    openUpdate,
    closeUpdate,
    startUpdate,
    isUpdating,
  };
};
