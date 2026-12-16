// [API 23+] utils/UpdateChecker.ets — 版本检查(首页更新入口 + 设置页「检查更新」共用)
// 对齐 mobile useCheckUpdate 的语义:
//   1. 只拉取线上最新版本号与本地 bundle versionName 比对,不自动弹窗;
//   2. 有新版本时首页标题栏出现更新按钮,用户点击后才提示;
//   3. hm 不做应用内下载安装,只提示并引导到应用市场。
import { http } from '@kit.NetworkKit';
import { bundleManager, common, Want } from '@kit.AbilityKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { promptAction } from '@kit.ArkUI';

const DOMAIN: number = 0x0001;
const TAG: string = 'UpdateChecker';

/** 与 mobile 同源的版本接口(取 version 字段即可) */
const DOWNLOAD_API_URL: string = 'https://www.audiodock.cn/api/download/latest?product=bookdock';

/** 应用市场详情页;未上架或未安装应用市场时 startAbility 会失败,自动降级到网页搜索页 */
const APP_MARKET_DETAIL_URI: string = 'appmarket://details?id=com.bookdock.app';
const APP_MARKET_WEB_URL: string = 'https://appgallery.huawei.com/search/BookDock';

interface DownloadApiData {
  version?: string;
}

interface DownloadApiResponse {
  code?: number;
  message?: string;
  data?: DownloadApiData;
}

/** 本地版本号(读 app.json5 的 versionName,对齐 SettingsScreen 的取值方式) */
export function getLocalVersionName(): string {
  try {
    const info = bundleManager.getBundleInfoForSelfSync(
      bundleManager.BundleFlag.GET_BUNDLE_INFO_WITH_APPLICATION
    );
    return info.versionName;
  } catch (err) {
    hilog.warn(DOMAIN, TAG, 'getLocalVersionName fail %{public}s', JSON.stringify(err));
    return '';
  }
}

/** 1: remote > local; 0: 相等; -1: remote < local */
export function compareVersions(remote: string, local: string): number {
  const p1: number[] = remote.split('.').map((s: string): number => Number(s));
  const p2: number[] = local.split('.').map((s: string): number => Number(s));
  const len: number = Math.max(p1.length, p2.length);
  for (let i = 0; i < len; i++) {
    const n1: number = p1[i] ?? 0;
    const n2: number = p2[i] ?? 0;
    if (n1 > n2) {
      return 1;
    }
    if (n1 < n2) {
      return -1;
    }
  }
  return 0;
}

/** 拉取线上最新版本号,失败返回 '' */
export async function fetchLatestVersion(): Promise<string> {
  const req = http.createHttp();
  try {
    const options: http.HttpRequestOptions = {
      method: http.RequestMethod.GET,
      connectTimeout: 8000,
      readTimeout: 8000,
      expectDataType: http.HttpDataType.STRING,
    };
    const resp = await req.request(DOWNLOAD_API_URL, options);
    if (resp.responseCode !== 200) {
      hilog.warn(DOMAIN, TAG, 'fetchLatestVersion http %{public}d', resp.responseCode);
      return '';
    }
    const raw: string = resp.result as string;
    if (!raw) {
      return '';
    }
    const parsed: DownloadApiResponse = JSON.parse(raw) as DownloadApiResponse;
    if (parsed.code !== 200 || !parsed.data || !parsed.data.version) {
      return '';
    }
    return parsed.data.version;
  } catch (err) {
    hilog.warn(DOMAIN, TAG, 'fetchLatestVersion fail %{public}s', JSON.stringify(err));
    return '';
  } finally {
    req.destroy();
  }
}

/** 有新版本时返回线上版本号,否则返回 '' */
export async function checkUpdateAvailable(): Promise<string> {
  const latest: string = await fetchLatestVersion();
  if (!latest) {
    return '';
  }
  const local: string = getLocalVersionName();
  if (!local) {
    return '';
  }
  return compareVersions(latest, local) > 0 ? latest : '';
}

/** 打开应用市场:先试应用详情页,失败降级到网页搜索页 */
export function openAppMarket(context: common.UIAbilityContext): void {
  const detailWant: Want = {
    action: 'ohos.want.action.viewData',
    entities: ['entity.system.browsable'],
    uri: APP_MARKET_DETAIL_URI
  };
  context.startAbility(detailWant).catch((): void => {
    const webWant: Want = {
      action: 'ohos.want.action.viewData',
      entities: ['entity.system.browsable'],
      uri: APP_MARKET_WEB_URL
    };
    context.startAbility(webWant).catch((): void => {
      promptAction.showToast({ message: '无法打开应用市场,请手动搜索「书仓」更新', duration: 2000 });
    });
  });
}

/**
 * 统一的更新提示弹窗(首页更新按钮 / 设置页检查更新共用)
 * @param context UIAbility 上下文
 * @param version 线上版本号
 * @param primaryColor 主题主色(按钮颜色)
 */
export function showUpdateDialog(context: common.UIAbilityContext, version: string, primaryColor: string): void {
  promptAction.showDialog({
    title: `发现新版本 ${version}`,
    message: 'HarmonyOS 版本请前往应用市场更新:在应用市场搜索「书仓」即可下载最新版本。',
    buttons: [
      { text: '稍后', color: '#6B7280' },
      { text: '打开应用市场', color: primaryColor }
    ]
  }).then((res: promptAction.ShowDialogSuccessResponse): void => {
    if (res.index === 1) {
      openAppMarket(context);
    }
  }).catch((): void => {
    // 弹窗失败静默忽略
  });
}
