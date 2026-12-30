// [API 23+] screens/SettingsScreen.ets — 1:1 对齐 mobile SettingsScreen.tsx
// 设置页:账户(用户名/会员类型) / 偏好设置(外观/阅读设置/语音朗读设置) /
// 安全(修改密码) / 内测计划 / 关于(存储空间/检查更新/版本) + 退出登录/注销会员账号
// mobile → hm 关键差异:
//   1. useCheckUpdate / UpdateModal → hm 不做应用内下载更新:检查更新只弹提示并引导到应用市场
//      (见 utils/UpdateChecker.ets,与首页标题栏的更新入口共用)
//   2. notificationService / fileSystemService → hm 端无对应模块,清缓存/通知行不展示
//      (mobile 实际渲染的行里本就没有通知开关,对齐 mobile 最终 UI)
//   3. Ionicons → AppIcon(crown 无对应用 Diamond,flask 用「⚗」几何字符)
//   4. RN Modal(主题选择) → Stack 全屏 overlay
//   5. AsyncStorage plus key → PreferencesStore PrefKey.PLus_USER_ID
//   6. 版本号 → bundleManager.getBundleInfoForSelfSync 动态读 app.json5 versionName
//      (对齐 mobile require(package.json).version / desktop VITE_APP_VERSION)
import { bundleManager, common } from '@kit.AbilityKit';
import { promptAction } from '@kit.ArkUI';
import { getTheme, Theme, spacing, fontSizes, borderRadius, ThemeStore, ThemeMode } from '../theme/Theme';
import { AppIcon, AppIconKind } from '../components/AppIcon';
import { pushRoute, RouteName } from '../router/AppRouter';
import { PrefKey, PreferencesStore } from '../utils/PreferencesStore';
import { AuthStore } from '../store/AuthStore';
import { ReaderStore, ReaderMode, ReadingMode } from '../store/ReaderStore';
import { getApiClient } from '../network/ApiClient';
import { TTSProvider, TTSVoice, TtsLocalPrefs } from '../model/ApiModels';
import { checkUpdateAvailable, showUpdateDialog } from '../utils/UpdateChecker';
import { participateInternalTest, ISuccessResponse, ParticipateInternalTestResponse } from '../network/PlusClient';

// ─── 主题选项(对齐 mobile theme modal 三项)────────────────────────────
interface ThemeOption {
  key: ThemeMode;
  label: string;
  icon: string; // 几何字符(sunny/moon/phone-portrait 无 sys.symbol 对应)
}

const THEME_OPTIONS: ThemeOption[] = [
  { key: 'light', label: '浅色', icon: '☀' },
  { key: 'dark', label: '深色', icon: '☾' },
  { key: 'system', label: '跟随系统', icon: '▣' }
];

// ─── 阅读设置选项(对齐 mobile READER_THEMES / FONT_OPTIONS)────────────
interface ReaderThemeOption {
  key: ReaderMode;
  label: string;
  bg: string;
  text: string;
}

const READER_THEME_OPTIONS: ReaderThemeOption[] = [
  { key: 'light', label: '浅色', bg: '#ffffff', text: '#1a1a1a' },
  { key: 'dark', label: '深色', bg: '#1a1a1a', text: '#e0e0e0' },
  { key: 'sepia', label: '护眼', bg: '#f4ecd8', text: '#5c4b37' }
];

interface FontFamilyOption {
  label: string;
  value: string;
}

const FONT_FAMILY_OPTIONS: FontFamilyOption[] = [
  { label: '系统默认', value: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif' },
  { label: '衬线体', value: 'Georgia, "Noto Serif SC", serif' },
  { label: '黑体', value: '"Noto Sans SC", "PingFang SC", sans-serif' }
];

const TTS_SPEED_OPTIONS: number[] = [0.5, 0.75, 1.0, 1.25, 1.5, 1.75, 2.0];
const DEFAULT_TTS_VOICE_ID: string = 'zh-CN-YunyangNeural';

function ttsProviderLabel(name: string): string {
  if (name === 'edge') {
    return 'Microsoft Edge TTS';
  }
  if (name === 'mi') {
    return '小米 TTS';
  }
  return name;
}

function ttsFormatVoiceName(voice: TTSVoice): string {
  const name: string = voice.name || '';
  if (name.length === 0) {
    return '默认';
  }
  return name.length > 20 ? name.slice(0, 18) + '...' : name;
}

// 数值步进行数据(对齐 mobile ReaderSettingsScreen renderStepper)
interface StepperRowData {
  label: string;
  value: string;
  canDecrease: boolean;
  canIncrease: boolean;
  onDecrease: () => void;
  onIncrease: () => void;
}

interface PanelHeaderData {
  title: string;
  onBack: () => void;
}

// ─── 行数据(对齐 mobile renderRow 参数)─────────────────────────────
interface RowData {
  icon: AppIconKind;
  iconText: string;      // 无 AppIconKind 对应时的几何字符,空串表示用 icon
  label: string;
  value: string;
  showChevron: boolean;
  onTap?: () => void;
}

@Component
export struct SettingsScreen {
  @State private username: string = '-';
  @State private isVip: boolean = false;
  @State private vipTier: string = '';
  @State private themeMode: ThemeMode = 'system';
  @State private themeModalVisible: boolean = false;
  @State private redeemingInternalTest: boolean = false;
  @State private isLoading: boolean = false;
  @State private readerFontSize: number = 18;
  @State private readerLineHeight: number = 1.8;
  @State private readerMode: ReaderMode = 'light';
  @State private readerReadingMode: ReadingMode = 'scroll';
  @State private readerFontFamily: string = 'System';
  @State private readerMargin: number = 16;
  @State private readerAutoScrollSpeed: number = 30;
  @State private ttsRate: number = 1.0;
  @State private ttsProvider: string = 'edge';
  @State private ttsVoiceId: string = '';
  @State private ttsProviders: TTSProvider[] = [];
  @State private ttsVoices: TTSVoice[] = [];
  @State private ttsLoadingVoices: boolean = false;
  @State private appVersion: string = '-';

  // 阅读设置 / 语音朗读设置 / 修改密码全屏面板
  @State private showReaderSettings: boolean = false;
  @State private showTtsSettings: boolean = false;
  @State private showPasswordPanel: boolean = false;
  @State private currentPassword: string = '';
  @State private newPassword: string = '';
  @State private confirmPassword: string = '';
  @State private showPassword: boolean = false;
  @State private passwordError: string = '';
  @State private passwordSubmitting: boolean = false;

  // ─── 主题(@State 镜像)──────────────────────────────────────────
  @State private themeBg: string = '#FFFFFF';
  @State private themeSurface: string = '#F3F4F6';
  @State private themeText: string = '#1F2937';
  @State private themeTextSec: string = '#6B7280';
  @State private themeBorder: string = '#E5E7EB';
  @State private themePrimary: string = '#4A90D9';
  @State private themeError: string = '#EF4444';

  private unsubscribeTheme: (() => void) | null = null;
  private readerStore: ReaderStore = ReaderStore.shared();

  aboutToAppear(): void {
    this.refreshAll();
    this.unsubscribeTheme = ThemeStore.shared().subscribe((): void => {
      this.applyTheme();
    });
  }

  aboutToDisappear(): void {
    this.unsubscribeTheme?.();
  }

  /** 每次进入页面都重取(主题切换后重建也会走这里) */
  private refreshAll(): void {
    this.applyTheme();
    const auth: AuthStore = AuthStore.shared();
    this.username = auth.user?.username ?? '-';
    this.isVip = auth.isVip;
    this.vipTier = auth.vipTier ?? '';
    this.themeMode = ThemeStore.shared().mode;
    const reader: ReaderStore = this.readerStore;
    this.readerFontSize = reader.fontSize;
    this.readerLineHeight = reader.lineHeight;
    this.readerMode = reader.mode;
    this.readerReadingMode = reader.readingMode;
    this.readerFontFamily = reader.fontFamily;
    this.readerMargin = reader.margin;
    this.readerAutoScrollSpeed = reader.autoScrollSpeed;
    this.loadAppVersion();
    void this.loadTtsPrefs();
  }

  /** 动态读取应用版本号(对齐 mobile require(package.json).version) */
  private loadAppVersion(): void {
    try {
      const info = bundleManager.getBundleInfoForSelfSync(
        bundleManager.BundleFlag.GET_BUNDLE_INFO_WITH_APPLICATION
      );
      this.appVersion = info.versionName;
    } catch {
      this.appVersion = '-';
    }
  }

  private applyTheme(): void {
    const t: Theme = ThemeStore.shared().getCurrentTheme();
    this.themeBg = t.colors.background;
    this.themeSurface = t.colors.surface;
    this.themeText = t.colors.text;
    this.themeTextSec = t.colors.textSecondary;
    this.themeBorder = t.colors.border;
    this.themePrimary = t.colors.primary;
    this.themeError = t.colors.error;
  }

  // TTS 本地偏好从 TTS_PREFS 读(TTSScreen 持久化的同一 key)
  private async loadTtsPrefs(): Promise<void> {
    try {
      const empty: TtsLocalPrefs = {};
      const prefs: TtsLocalPrefs = await PreferencesStore.readObject<TtsLocalPrefs>(PrefKey.TTS_PREFS, empty);
      const provider: string | undefined = prefs.provider;
      const voiceId: string | undefined = prefs.voiceId;
      const rate: number | undefined = prefs.playbackRate;
      if (provider !== undefined && provider.length > 0) {
        this.ttsProvider = provider;
      }
      if (voiceId !== undefined && voiceId.length > 0) {
        this.ttsVoiceId = voiceId;
      }
      if (rate !== undefined) {
        this.ttsRate = rate;
      }
    } catch {
      // 静默失败,保持默认值
    }
  }

  private async saveTtsPrefs(): Promise<void> {
    try {
      const prefs: TtsLocalPrefs = {
        provider: this.ttsProvider,
        voiceId: this.ttsVoiceId,
        playbackRate: this.ttsRate
      };
      await PreferencesStore.writeObject<TtsLocalPrefs>(PrefKey.TTS_PREFS, prefs);
    } catch {
      // 持久化失败不影响页面状态
    }
  }

  // ─── 修改密码面板 ───────────────────────────────────────────────

  private openPasswordPanel(): void {
    this.currentPassword = '';
    this.newPassword = '';
    this.confirmPassword = '';
    this.showPassword = false;
    this.passwordError = '';
    this.showPasswordPanel = true;
  }

  private closePasswordPanel(): void {
    if (this.passwordSubmitting) {
      return;
    }
    this.showPasswordPanel = false;
  }

  private async handleChangePassword(): Promise<void> {
    if (this.passwordSubmitting) {
      return;
    }
    this.passwordError = '';
    if (this.currentPassword.length === 0) {
      this.passwordError = '请输入当前密码';
      return;
    }
    if (this.newPassword.length < 6) {
      this.passwordError = '新密码长度至少为 6 位';
      return;
    }
    if (this.newPassword === this.currentPassword) {
      this.passwordError = '新密码不能与当前密码相同';
      return;
    }
    if (this.newPassword !== this.confirmPassword) {
      this.passwordError = '两次输入的新密码不一致';
      return;
    }

    this.passwordSubmitting = true;
    try {
      const res = await getApiClient().changePassword(this.currentPassword, this.newPassword);
      if (res.success) {
        this.showPasswordPanel = false;
        this.currentPassword = '';
        this.newPassword = '';
        this.confirmPassword = '';
        promptAction.showToast({ message: '密码修改成功，下次登录请使用新密码', duration: 2000 });
      } else {
        this.passwordError = res.message ?? res.error ?? '修改失败，请稍后重试';
      }
    } catch (e) {
      const msg: string = e instanceof Error ? e.message : '修改失败，请稍后重试';
      this.passwordError = msg;
    } finally {
      this.passwordSubmitting = false;
    }
  }

  // ─── 阅读设置(直接读写 ReaderStore,与阅读器共用同一份持久化配置)────────

  private openReaderSettings(): void {
    const reader: ReaderStore = this.readerStore;
    this.readerFontSize = reader.fontSize;
    this.readerLineHeight = reader.lineHeight;
    this.readerMode = reader.mode;
    this.readerReadingMode = reader.readingMode;
    this.readerFontFamily = reader.fontFamily;
    this.readerMargin = reader.margin;
    this.readerAutoScrollSpeed = reader.autoScrollSpeed;
    this.showReaderSettings = true;
  }

  private setReaderReadingMode(mode: ReadingMode): void {
    this.readerReadingMode = mode;
    this.readerStore.setReadingMode(mode);
  }

  private setReaderMode(mode: ReaderMode): void {
    this.readerMode = mode;
    this.readerStore.setMode(mode);
  }

  private setReaderFontFamily(family: string): void {
    this.readerFontFamily = family;
    this.readerStore.setFontFamily(family);
  }

  private setReaderFontSize(size: number): void {
    const v: number = Math.max(12, Math.min(32, size));
    this.readerFontSize = v;
    this.readerStore.setFontSize(v);
  }

  private setReaderLineHeight(height: number): void {
    const v: number = Math.max(1, Math.min(3, Math.round(height * 10) / 10));
    this.readerLineHeight = v;
    this.readerStore.setLineHeight(v);
  }

  private setReaderMargin(margin: number): void {
    const v: number = Math.max(8, Math.min(48, margin));
    this.readerMargin = v;
    this.readerStore.setMargin(v);
  }

  private setReaderAutoScrollSpeed(speed: number): void {
    const v: number = Math.max(1, Math.min(100, speed));
    this.readerAutoScrollSpeed = v;
    this.readerStore.setAutoScrollSpeed(v);
  }

  private resetReaderDefaults(): void {
    this.readerStore.resetToDefaults();
    const reader: ReaderStore = this.readerStore;
    this.readerFontSize = reader.fontSize;
    this.readerLineHeight = reader.lineHeight;
    this.readerMode = reader.mode;
    this.readerReadingMode = reader.readingMode;
    this.readerFontFamily = reader.fontFamily;
    this.readerMargin = reader.margin;
    this.readerAutoScrollSpeed = reader.autoScrollSpeed;
  }

  // ─── 语音朗读设置(读写 TTS_PREFS,与 TTSScreen 共用)─────────────────

  private openTtsSettings(): void {
    this.showTtsSettings = true;
    void this.refreshTtsConfig();
  }

  private async refreshTtsConfig(): Promise<void> {
    // 先读回最新持久化配置(听书页可能修改过)，再拉取服务商与音色列表
    await this.loadTtsPrefs();
    await this.loadTtsConfig();
  }

  private async loadTtsConfig(): Promise<void> {
    try {
      const res = await getApiClient().getTtsProviders();
      if (res.success && res.data) {
        const list: TTSProvider[] = res.data.providers || [];
        this.ttsProviders = list;
        const enabled: TTSProvider[] = list.filter((p: TTSProvider): boolean => p.enabled);
        const hasCurrent: boolean = enabled.some((p: TTSProvider): boolean => p.name === this.ttsProvider);
        if (!hasCurrent && enabled.length > 0) {
          this.ttsProvider = enabled[0].name;
          this.ttsVoiceId = '';
          await this.saveTtsPrefs();
        }
      }
    } catch {
      // 加载失败时仍展示本地已保存配置
    }
    await this.loadTtsVoices();
  }

  private async loadTtsVoices(): Promise<void> {
    this.ttsLoadingVoices = true;
    try {
      const res = await getApiClient().getVoices(this.ttsProvider);
      if (res.success && res.data) {
        this.ttsVoices = res.data;
        const valid: boolean = this.ttsVoices.some((v: TTSVoice): boolean => v.id === this.ttsVoiceId);
        if (!valid) {
          this.ttsVoiceId = this.preferredTtsVoiceId();
          await this.saveTtsPrefs();
        }
      } else {
        this.ttsVoices = [];
      }
    } catch {
      this.ttsVoices = [];
    } finally {
      this.ttsLoadingVoices = false;
    }
  }

  private preferredTtsVoiceId(): string {
    if (this.ttsVoices.length === 0) {
      return DEFAULT_TTS_VOICE_ID;
    }
    const yunyang: TTSVoice | undefined = this.ttsVoices.find(
      (v: TTSVoice): boolean => v.id === DEFAULT_TTS_VOICE_ID);
    if (yunyang) {
      return yunyang.id;
    }
    const chinese: TTSVoice | undefined = this.ttsVoices.find(
      (v: TTSVoice): boolean => (v.language || '').toLowerCase().startsWith('zh'));
    return chinese ? chinese.id : this.ttsVoices[0].id;
  }

  private filteredTtsVoices(): TTSVoice[] {
    const zh: TTSVoice[] = this.ttsVoices.filter(
      (v: TTSVoice): boolean => (v.language || '').toLowerCase().startsWith('zh'));
    return zh.length > 0 ? zh : this.ttsVoices;
  }

  private async handleTtsProviderChange(name: string): Promise<void> {
    if (name === this.ttsProvider) {
      return;
    }
    this.ttsProvider = name;
    this.ttsVoiceId = '';
    await this.saveTtsPrefs();
    await this.loadTtsVoices();
  }

  private handleTtsVoiceChange(id: string): void {
    this.ttsVoiceId = id;
    void this.saveTtsPrefs();
  }

  private handleTtsRateChange(rate: number): void {
    this.ttsRate = rate;
    void this.saveTtsPrefs();
  }

  // ─── 主题切换(对齐 mobile handleThemeChange)────────────────────────
  private handleThemeChange(mode: ThemeMode): void {
    ThemeStore.shared().setMode(mode).then((): void => {
      this.themeMode = mode;
      this.applyTheme();
      this.themeModalVisible = false;
    });
  }

  private themeModeLabel(): string {
    if (this.themeMode === 'light') {
      return '浅色';
    }
    if (this.themeMode === 'dark') {
      return '深色';
    }
    return '跟随系统';
  }

  private vipTierLabel(): string {
    if (this.vipTier === 'LIFETIME') {
      return '永久卡';
    }
    if (this.vipTier === 'BASIC') {
      return '年卡';
    }
    return '免费版';
  }

  // ─── 会员类型入口(对齐 mobile handleMembershipPress)──────────────────
  // hm 端隐藏会员购买入口:非 VIP 只展示"免费版"状态,不跳转购买/登录页。
  // soft-disable:原「无 plus token → MemberLogin / 非 VIP → MemberBenefits」链路保留在下方注释
  private async handleMembershipPress(): Promise<void> {
    if (!this.isVip) {
      return;
    }
    // const plusToken: string = await PreferencesStore.readString(PrefKey.PLus_TOKEN, '');
    // if (plusToken.length === 0) {
    //   pushRoute(RouteName.MEMBER_LOGIN);
    //   return;
    // }
    // if (this.isVip) {
    //   pushRoute(RouteName.MEMBER_DETAIL);
    //   return;
    // }
    // pushRoute(RouteName.MEMBER_BENEFITS);
    pushRoute(RouteName.MEMBER_DETAIL);
  }

  // ─── 参与内测(对齐 mobile handleJoinInternalTest)─────────────────────
  private async handleJoinInternalTest(): Promise<void> {
    if (this.isVip) {
      promptAction.showDialog({
        title: '已是内测用户',
        message: '您已经参与内测,无需重复申请',
        buttons: [{ text: '好的', color: this.themePrimary }]
      });
      return;
    }

    const plusUserId: string = await PreferencesStore.readString(PrefKey.PLus_USER_ID, '');
    if (plusUserId.length === 0) {
      promptAction.showDialog({
        title: '需要登录',
        message: '请先登录会员账号',
        buttons: [
          { text: '取消', color: this.themeTextSec },
          { text: '去登录', color: this.themePrimary }
        ]
      }).then((res: promptAction.ShowDialogSuccessResponse): void => {
        if (res.index === 1) {
          pushRoute(RouteName.MEMBER_LOGIN);
        }
      });
      return;
    }

    try {
      this.redeemingInternalTest = true;
      const vipStartsAt: Date = new Date();
      const vipEndsAt: Date = new Date(vipStartsAt.getTime());
      vipEndsAt.setMonth(vipEndsAt.getMonth() + 1);

      const res: ISuccessResponse<ParticipateInternalTestResponse> = await participateInternalTest({
        vipStartsAt: vipStartsAt.toISOString(),
        vipEndsAt: vipEndsAt.toISOString()
      });

      const payload: ParticipateInternalTestResponse | undefined = res.data;
      if (res.code !== 200 || !payload || !payload.ok) {
        throw new Error(res.message || '参与内测失败');
      }

      await PreferencesStore.writeString(PrefKey.VIP_TIER, payload.vipTier || 'BASIC');
      await PreferencesStore.writeString(PrefKey.VIP_EXPIRES, payload.vipEndsAt);

      // 更新全局状态(对齐 mobile useAuthStore.setState)
      const auth: AuthStore = AuthStore.shared();
      auth.isVip = true;
      auth.vipTier = payload.vipTier || 'BASIC';
      this.isVip = true;
      this.vipTier = payload.vipTier || 'BASIC';

      promptAction.showDialog({
        title: '成功',
        message: '恭喜!您已成功参与内测,获得1个月会员体验',
        buttons: [{ text: '好的', color: this.themePrimary }]
      });
    } catch (err) {
      const msg: string = err instanceof Error ? err.message : '参与内测失败,请稍后重试';
      promptAction.showDialog({
        title: '失败',
        message: msg,
        buttons: [{ text: '好的', color: this.themePrimary }]
      });
    } finally {
      this.redeemingInternalTest = false;
    }
  }

  // ─── 检查更新(hm 不做应用内下载,只提示并引导到应用市场)──────
  private async handleCheckUpdatePress(): Promise<void> {
    const latest: string = await checkUpdateAvailable();
    const context: common.UIAbilityContext = getContext(this) as common.UIAbilityContext;
    if (latest) {
      showUpdateDialog(context, latest, this.themePrimary);
      return;
    }
    promptAction.showDialog({
      title: '已是最新版本',
      message: `当前版本 ${this.appVersion} 已是最新。`,
      buttons: [{ text: '好的', color: this.themePrimary }]
    });
  }

  // ─── 删除账户(对齐 mobile handleDeleteAccount)────────────────────────
  private handleDeleteAccount(): void {
    promptAction.showDialog({
      title: '删除账户',
      message: '此操作不可逆,您的所有数据将被永久删除。',
      buttons: [
        { text: '取消', color: this.themeTextSec },
        { text: '删除', color: this.themeError }
      ]
    }).then((res: promptAction.ShowDialogSuccessResponse): void => {
      if (res.index === 1) {
        void this.doDeleteAccount();
      }
    });
  }

  private async doDeleteAccount(): Promise<void> {
    this.isLoading = true;
    try {
      const api = getApiClient();
      const uid: string = AuthStore.shared().user?.id ?? '';
      await api.deleteUser(uid);
      await AuthStore.shared().logout();
    } catch {
      promptAction.showDialog({
        title: '错误',
        message: '删除账户失败,请联系客服',
        buttons: [{ text: '好的', color: this.themePrimary }]
      });
    } finally {
      this.isLoading = false;
    }
  }

  // ─── 退出登录(对齐 mobile useAuthStore.getState().logout)─────────────
  private handleLogout(): void {
    AuthStore.shared().logout().then((): void => {
      // 退出后 AppRoot 的 authStore.subscribe 会捕获 isAuthenticated=false
      // 并切回 LoginScreen,同时清空导航栈;这里无需手动跳转
    });
  }

  // ─── 通用行(对齐 mobile renderRow)───────────────────────────────────
  @Builder
  SettingRow(data: RowData) {
    Row() {
      if (data.iconText.length > 0) {
        Text(data.iconText)
          .fontSize(18)
          .fontColor(this.themePrimary)
      } else {
        AppIcon({ kind: data.icon, iconSize: 20, iconColor: this.themePrimary })
      }

      Text(data.label)
        .fontSize(fontSizes.md)
        .fontColor(this.themeText)
        .layoutWeight(1)
        .margin({ left: spacing.md })

      Row({ space: spacing.xs }) {
        if (data.value.length > 0) {
          Text(data.value)
            .fontSize(fontSizes.md)
            .fontColor(this.themeTextSec)
        }
        if (data.showChevron) {
          AppIcon({ kind: AppIconKind.ChevronRight, iconSize: 18, iconColor: this.themeTextSec })
        }
      }
      .alignItems(VerticalAlign.Center)
    }
    .width('100%')
    .padding(spacing.md)
    .alignItems(VerticalAlign.Center)
    .onClick((): void => {
      if (data.onTap) {
        data.onTap();
      }
    })
  }

  @Builder
  RowDivider() {
    Divider()
      .color(this.themeBorder)
      .margin({ left: spacing.md + 28 })
  }

  build() {
    Stack() {
      Scroll() {
        Column() {
          // ─── 账户 ─────────────────────────────────────────────────
          this.SectionTitle('账户')
          Column() {
            this.SettingRow({
              icon: AppIconKind.Person,
              iconText: '',
              label: '用户名',
              value: this.username,
              showChevron: false
            })
            this.RowDivider()
            this.SettingRow({
              icon: AppIconKind.Diamond,
              iconText: '',
              label: '会员类型',
              value: this.vipTierLabel(),
              // 非会员不可点进购买页,去掉右箭头、点击也不跳转
              showChevron: this.isVip,
              onTap: (): void => {
                void this.handleMembershipPress();
              }
            })
          }
          .width('100%')
          .backgroundColor(this.themeSurface)
          .borderRadius(borderRadius.lg)
          .clip(true)

          // ─── 偏好设置 ─────────────────────────────────────────────
          this.SectionTitle('偏好设置')
          Column() {
            this.SettingRow({
              icon: AppIconKind.Settings,
              iconText: '',
              label: '外观',
              value: this.themeModeLabel(),
              showChevron: true,
              onTap: (): void => {
                this.themeModalVisible = true;
              }
            })
            this.RowDivider()
            this.SettingRow({
              icon: AppIconKind.Book,
              iconText: '',
              label: '阅读设置',
              value: `字体 ${this.readerFontSize}px · 行距 ${this.readerLineHeight}x`,
              showChevron: true,
              onTap: (): void => {
                this.openReaderSettings();
              }
            })
            this.RowDivider()
            this.SettingRow({
              icon: AppIconKind.Headset,
              iconText: '',
              label: '语音朗读设置',
              value: `语速 ${this.ttsRate}x`,
              showChevron: true,
              onTap: (): void => {
                this.openTtsSettings();
              }
            })
          }
          .width('100%')
          .backgroundColor(this.themeSurface)
          .borderRadius(borderRadius.lg)
          .clip(true)

          // ─── 安全 ─────────────────────────────────────────────────
          this.SectionTitle('安全')
          Column() {
            this.SettingRow({
              icon: AppIconKind.Lock,
              iconText: '',
              label: '修改密码',
              value: '',
              showChevron: true,
              onTap: (): void => {
                this.openPasswordPanel();
              }
            })
            this.RowDivider()
            this.SettingRow({
              icon: AppIconKind.Lock,
              iconText: '⚿',
              label: 'API 令牌',
              value: '',
              showChevron: true,
              onTap: (): void => {
                pushRoute(RouteName.API_TOKENS);
              }
            })
          }
          .width('100%')
          .backgroundColor(this.themeSurface)
          .borderRadius(borderRadius.lg)
          .clip(true)

          // ─── 内测计划 ─────────────────────────────────────────────
          this.SectionTitle('内测计划')
          Column() {
            this.SettingRow({
              icon: AppIconKind.Book,
              iconText: '⚗',
              label: '参与内测',
              value: this.isVip ? '已参与' : (this.redeemingInternalTest ? '申请中...' : '点击参与'),
              showChevron: true,
              onTap: (): void => {
                void this.handleJoinInternalTest();
              }
            })
          }
          .width('100%')
          .backgroundColor(this.themeSurface)
          .borderRadius(borderRadius.lg)
          .clip(true)

          // ─── 关于 ─────────────────────────────────────────────────
          this.SectionTitle('关于')
          Column() {
            this.SettingRow({
              icon: AppIconKind.FolderOpen,
              iconText: '',
              label: '存储空间',
              value: '0 GB',
              showChevron: false
            })
            this.RowDivider()
            this.SettingRow({
              icon: AppIconKind.Refresh,
              iconText: '',
              label: '检查更新',
              value: '',
              showChevron: true,
              onTap: (): void => {
                this.handleCheckUpdatePress();
              }
            })
            this.RowDivider()
            this.SettingRow({
              icon: AppIconKind.Book,
              iconText: '',
              label: '年度阅读报告',
              value: '',
              showChevron: true,
              onTap: (): void => {
                pushRoute(RouteName.ANNUAL_REPORT);
              }
            })
            this.RowDivider()
            this.SettingRow({
              icon: AppIconKind.Book,
              iconText: '',
              label: '关于 BookDock',
              value: this.appVersion,
              showChevron: false
            })
          }
          .width('100%')
          .backgroundColor(this.themeSurface)
          .borderRadius(borderRadius.lg)
          .clip(true)

          // ─── 操作按钮(对齐 mobile actionButtonsContainer)───────────────
          Column({ space: spacing.md }) {
            Button('退出登录')
              .width('100%')
              .fontSize(fontSizes.md)
              .fontWeight(FontWeight.Medium)
              .fontColor('#FFFFFF')
              .backgroundColor(this.themeError)
              .borderRadius(borderRadius.lg)
              .padding({ top: spacing.md, bottom: spacing.md })
              .onClick((): void => {
                this.handleLogout();
              })

            Button('注销会员账号')
              .width('100%')
              .fontSize(fontSizes.md)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.themeError)
              .backgroundColor(this.themeError + '20')
              .border({ width: 1, color: this.themeError })
              .borderRadius(borderRadius.lg)
              .padding({ top: spacing.md, bottom: spacing.md })
              .onClick((): void => {
                this.handleDeleteAccount();
              })
          }
          .width('100%')
          .margin({ top: spacing.lg })
          .padding({ left: spacing.md, right: spacing.md })
        }
        .width('100%')
        .padding(spacing.md)
        .padding({ bottom: spacing.xl })
      }
      .width('100%')
      .height('100%')
      .scrollBar(BarState.Off)
      .align(Alignment.Top)

      // ─── 主题选择 Modal(对齐 mobile theme Modal)────────────────────────
      if (this.themeModalVisible) {
        Column()
          .width('100%')
          .height('100%')
          .backgroundColor('#66000000')
          .justifyContent(FlexAlign.Center)
          .alignItems(HorizontalAlign.Center)
          .onClick((): void => {
            this.themeModalVisible = false;
          })

        Column({ space: spacing.sm }) {
          Text('选择外观')
            .fontSize(fontSizes.lg)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.themeText)
            .textAlign(TextAlign.Center)
            .width('100%')
            .margin({ bottom: spacing.md })

          ForEach(THEME_OPTIONS, (item: ThemeOption) => {
            Row({ space: spacing.md }) {
              Text(item.icon)
                .fontSize(20)
                .fontColor(this.themeMode === item.key ? this.themePrimary : this.themeText)
              Text(item.label)
                .fontSize(fontSizes.md)
                .fontColor(this.themeMode === item.key ? this.themePrimary : this.themeText)
                .layoutWeight(1)
              if (this.themeMode === item.key) {
                Text('✓')
                  .fontSize(20)
                  .fontColor(this.themePrimary)
              }
            }
            .width('100%')
            .padding(spacing.md)
            .alignItems(VerticalAlign.Center)
            .backgroundColor(this.themeMode === item.key ? this.themePrimary + '20' : '#00000000')
            .borderRadius(borderRadius.md)
            .onClick((): void => {
              this.handleThemeChange(item.key);
            })
          }, (item: ThemeOption): string => item.key)
        }
        .width('80%')
        .backgroundColor(this.themeSurface)
        .borderRadius(borderRadius.lg)
        .padding(spacing.lg)
      }

      // ─── 阅读设置面板 ─────────────────────────────────────────────
      if (this.showReaderSettings) {
        this.ReaderSettingsPanel()
      }

      // ─── 语音朗读设置面板 ─────────────────────────────────────────
      if (this.showTtsSettings) {
        this.TTSSettingsPanel()
      }

      // ─── 修改密码面板 ─────────────────────────────────────────────
      if (this.showPasswordPanel) {
        this.ChangePasswordPanel()
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.themeBg)
  }

  // ─── 面板通用标题栏 ─────────────────────────────────────────────
  @Builder
  PanelHeader(data: PanelHeaderData) {
    Row() {
      Text('‹')
        .fontSize(30)
        .fontColor(this.themeText)
        .width(44)
        .textAlign(TextAlign.Center)
        .onClick((): void => {
          data.onBack();
        })
      Text(data.title)
        .fontSize(fontSizes.lg)
        .fontWeight(FontWeight.Bold)
        .fontColor(this.themeText)
        .layoutWeight(1)
        .textAlign(TextAlign.Center)
      Text('')
        .width(44)
    }
    .width('100%')
    .height(52)
    .padding({ left: spacing.sm, right: spacing.sm })
    .alignItems(VerticalAlign.Center)
  }

  @Builder
  StepperRow(data: StepperRowData) {
    Row() {
      Text(data.label)
        .fontSize(fontSizes.md)
        .fontColor(this.themeText)
        .layoutWeight(1)
      Row({ space: spacing.sm }) {
        Text('-')
          .fontSize(fontSizes.md)
          .fontColor(this.themeText)
          .padding({ left: spacing.md, right: spacing.md, top: spacing.sm, bottom: spacing.sm })
          .border({ width: 1, color: this.themeBorder })
          .borderRadius(borderRadius.md)
          .backgroundColor(this.themeBg)
          .opacity(data.canDecrease ? 1 : 0.35)
          .onClick((): void => {
            if (data.canDecrease) {
              data.onDecrease();
            }
          })
        Text(data.value)
          .fontSize(fontSizes.md)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.themeText)
          .width(56)
          .textAlign(TextAlign.Center)
        Text('+')
          .fontSize(fontSizes.md)
          .fontColor(this.themeText)
          .padding({ left: spacing.md, right: spacing.md, top: spacing.sm, bottom: spacing.sm })
          .border({ width: 1, color: this.themeBorder })
          .borderRadius(borderRadius.md)
          .backgroundColor(this.themeBg)
          .opacity(data.canIncrease ? 1 : 0.35)
          .onClick((): void => {
            if (data.canIncrease) {
              data.onIncrease();
            }
          })
      }
    }
    .width('100%')
    .padding({ top: spacing.sm, bottom: spacing.sm })
    .alignItems(VerticalAlign.Center)
  }

  // ─── 阅读设置面板 ─────────────────────────────────────────────
  @Builder
  ReaderSettingsPanel() {
    Column() {
      this.PanelHeader({
        title: '阅读设置',
        onBack: (): void => {
          this.showReaderSettings = false;
        }
      })

      Scroll() {
        Column() {
          // 阅读方式
          Column() {
            Text('阅读方式')
              .fontSize(fontSizes.sm)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.themeTextSec)
              .width('100%')
              .margin({ bottom: spacing.sm })
            Row({ space: spacing.sm }) {
              Text('上下滚动')
                .fontSize(fontSizes.sm)
                .fontColor(this.readerReadingMode === 'scroll' ? this.themePrimary : this.themeText)
                .padding({ left: spacing.md, right: spacing.md, top: spacing.sm, bottom: spacing.sm })
                .border({ width: 1, color: this.readerReadingMode === 'scroll' ? this.themePrimary : this.themeBorder })
                .borderRadius(borderRadius.md)
                .backgroundColor(this.readerReadingMode === 'scroll' ? this.themePrimary + '20' : this.themeBg)
                .onClick((): void => {
                  this.setReaderReadingMode('scroll');
                })
              Text('左右翻页')
                .fontSize(fontSizes.sm)
                .fontColor(this.readerReadingMode === 'page' ? this.themePrimary : this.themeText)
                .padding({ left: spacing.md, right: spacing.md, top: spacing.sm, bottom: spacing.sm })
                .border({ width: 1, color: this.readerReadingMode === 'page' ? this.themePrimary : this.themeBorder })
                .borderRadius(borderRadius.md)
                .backgroundColor(this.readerReadingMode === 'page' ? this.themePrimary + '20' : this.themeBg)
                .onClick((): void => {
                  this.setReaderReadingMode('page');
                })
            }
            .width('100%')
          }
          .width('100%')
          .padding(spacing.md)
          .backgroundColor(this.themeSurface)
          .borderRadius(borderRadius.lg)
          .margin({ bottom: spacing.md })

          // 阅读底色
          Column() {
            Text('阅读底色')
              .fontSize(fontSizes.sm)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.themeTextSec)
              .width('100%')
              .margin({ bottom: spacing.sm })
            Row({ space: spacing.sm }) {
              ForEach(READER_THEME_OPTIONS, (tm: ReaderThemeOption) => {
                Text(tm.label)
                  .fontSize(fontSizes.sm)
                  .fontColor(tm.text)
                  .padding({ left: spacing.md, right: spacing.md, top: spacing.sm, bottom: spacing.sm })
                  .backgroundColor(tm.bg)
                  .border({ width: this.readerMode === tm.key ? 2 : 1, color: this.readerMode === tm.key ? this.themePrimary : this.themeBorder })
                  .borderRadius(borderRadius.md)
                  .onClick((): void => {
                    this.setReaderMode(tm.key);
                  })
              }, (tm: ReaderThemeOption): string => tm.key)
            }
            .width('100%')
          }
          .width('100%')
          .padding(spacing.md)
          .backgroundColor(this.themeSurface)
          .borderRadius(borderRadius.lg)
          .margin({ bottom: spacing.md })

          // 字体
          Column() {
            Text('字体')
              .fontSize(fontSizes.sm)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.themeTextSec)
              .width('100%')
              .margin({ bottom: spacing.sm })
            Flex({ wrap: FlexWrap.Wrap }) {
              ForEach(FONT_FAMILY_OPTIONS, (font: FontFamilyOption) => {
                Text(font.label)
                  .fontSize(fontSizes.sm)
                  .fontColor(this.readerFontFamily === font.value ? this.themePrimary : this.themeText)
                  .padding({ left: spacing.md, right: spacing.md, top: spacing.sm, bottom: spacing.sm })
                  .border({ width: 1, color: this.readerFontFamily === font.value ? this.themePrimary : this.themeBorder })
                  .borderRadius(borderRadius.md)
                  .backgroundColor(this.readerFontFamily === font.value ? this.themePrimary + '20' : this.themeBg)
                  .margin({ right: spacing.sm, bottom: spacing.sm })
                  .onClick((): void => {
                    this.setReaderFontFamily(font.value);
                  })
              }, (font: FontFamilyOption): string => font.value)
            }
            .width('100%')
          }
          .width('100%')
          .padding(spacing.md)
          .backgroundColor(this.themeSurface)
          .borderRadius(borderRadius.lg)
          .margin({ bottom: spacing.md })

          // 字体 / 行距 / 边距 / 自动翻页速度
          Column() {
            this.StepperRow({
              label: '字体大小',
              value: `${this.readerFontSize}px`,
              canDecrease: this.readerFontSize > 12,
              canIncrease: this.readerFontSize < 32,
              onDecrease: (): void => {
                this.setReaderFontSize(this.readerFontSize - 2);
              },
              onIncrease: (): void => {
                this.setReaderFontSize(this.readerFontSize + 2);
              }
            })
            Divider().color(this.themeBorder)
            this.StepperRow({
              label: '行间距',
              value: this.readerLineHeight.toFixed(1),
              canDecrease: this.readerLineHeight > 1,
              canIncrease: this.readerLineHeight < 3,
              onDecrease: (): void => {
                this.setReaderLineHeight(this.readerLineHeight - 0.2);
              },
              onIncrease: (): void => {
                this.setReaderLineHeight(this.readerLineHeight + 0.2);
              }
            })
            Divider().color(this.themeBorder)
            this.StepperRow({
              label: '页边距',
              value: `${this.readerMargin}px`,
              canDecrease: this.readerMargin > 8,
              canIncrease: this.readerMargin < 48,
              onDecrease: (): void => {
                this.setReaderMargin(this.readerMargin - 4);
              },
              onIncrease: (): void => {
                this.setReaderMargin(this.readerMargin + 4);
              }
            })
            if (this.readerReadingMode === 'scroll') {
              Divider().color(this.themeBorder)
              this.StepperRow({
                label: '自动翻页速度',
                value: `${this.readerAutoScrollSpeed}`,
                canDecrease: this.readerAutoScrollSpeed > 1,
                canIncrease: this.readerAutoScrollSpeed < 100,
                onDecrease: (): void => {
                  this.setReaderAutoScrollSpeed(this.readerAutoScrollSpeed - 5);
                },
                onIncrease: (): void => {
                  this.setReaderAutoScrollSpeed(this.readerAutoScrollSpeed + 5);
                }
              })
            }
          }
          .width('100%')
          .padding(spacing.md)
          .backgroundColor(this.themeSurface)
          .borderRadius(borderRadius.lg)
          .margin({ bottom: spacing.md })

          Text('恢复默认设置')
            .fontSize(fontSizes.sm)
            .fontColor(this.themeTextSec)
            .padding({ left: spacing.lg, right: spacing.lg, top: spacing.sm, bottom: spacing.sm })
            .border({ width: 1, color: this.themeBorder })
            .borderRadius(borderRadius.lg)
            .margin({ top: spacing.sm })
            .onClick((): void => {
              this.resetReaderDefaults();
            })
        }
        .width('100%')
        .padding(spacing.md)
        .padding({ bottom: spacing.xl })
      }
      .width('100%')
      .layoutWeight(1)
      .scrollBar(BarState.Off)
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.themeBg)
  }

  // ─── 语音朗读设置面板 ─────────────────────────────────────────
  @Builder
  TTSSettingsPanel() {
    Column() {
      this.PanelHeader({
        title: '语音朗读设置',
        onBack: (): void => {
          this.showTtsSettings = false;
        }
      })

      Scroll() {
        Column() {
          // TTS 服务商
          Column() {
            Text('TTS 服务商')
              .fontSize(fontSizes.sm)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.themeTextSec)
              .width('100%')
              .margin({ bottom: spacing.sm })
            if (this.ttsProviders.length === 0) {
              Text('加载中...')
                .fontSize(fontSizes.sm)
                .fontColor(this.themeTextSec)
            } else {
              Flex({ wrap: FlexWrap.Wrap }) {
                ForEach(this.ttsProviders, (p: TTSProvider) => {
                  Text(p.enabled ? ttsProviderLabel(p.name) : `${ttsProviderLabel(p.name)}(未启用)`)
                    .fontSize(fontSizes.sm)
                    .fontColor(this.ttsProvider === p.name ? this.themePrimary : this.themeText)
                    .padding({ left: spacing.md, right: spacing.md, top: spacing.sm, bottom: spacing.sm })
                    .border({ width: 1, color: this.ttsProvider === p.name ? this.themePrimary : this.themeBorder })
                    .borderRadius(borderRadius.md)
                    .backgroundColor(this.ttsProvider === p.name ? this.themePrimary + '20' : this.themeBg)
                    .opacity(p.enabled ? 1 : 0.4)
                    .margin({ right: spacing.sm, bottom: spacing.sm })
                    .onClick((): void => {
                      if (p.enabled) {
                        void this.handleTtsProviderChange(p.name);
                      }
                    })
                }, (p: TTSProvider): string => p.name)
              }
              .width('100%')
            }
          }
          .width('100%')
          .padding(spacing.md)
          .backgroundColor(this.themeSurface)
          .borderRadius(borderRadius.lg)
          .margin({ bottom: spacing.md })

          // 音色
          Column() {
            Text('音色')
              .fontSize(fontSizes.sm)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.themeTextSec)
              .width('100%')
              .margin({ bottom: spacing.sm })
            if (this.ttsLoadingVoices) {
              Text('加载中...')
                .fontSize(fontSizes.sm)
                .fontColor(this.themeTextSec)
            } else if (this.filteredTtsVoices().length === 0) {
              Text('暂无可用音色，请检查后端 TTS 服务是否正常')
                .fontSize(fontSizes.sm)
                .fontColor(this.themeTextSec)
            } else {
              Column() {
                ForEach(this.filteredTtsVoices(), (v: TTSVoice) => {
                  Row() {
                    Column() {
                      Text(ttsFormatVoiceName(v))
                        .fontSize(fontSizes.md)
                        .fontColor(this.ttsVoiceId === v.id ? this.themePrimary : this.themeText)
                        .fontWeight(this.ttsVoiceId === v.id ? FontWeight.Medium : FontWeight.Normal)
                      Text(v.language || 'zh-CN')
                        .fontSize(fontSizes.xs)
                        .fontColor(this.themeTextSec)
                        .margin({ top: 2 })
                    }
                    .alignItems(HorizontalAlign.Start)
                    .layoutWeight(1)

                    if (this.ttsVoiceId === v.id) {
                      Text('✓')
                        .fontSize(18)
                        .fontColor(this.themePrimary)
                    }
                  }
                  .width('100%')
                  .padding(spacing.sm)
                  .borderRadius(borderRadius.md)
                  .border({ width: 1, color: this.ttsVoiceId === v.id ? this.themePrimary : '#00000000' })
                  .backgroundColor(this.ttsVoiceId === v.id ? this.themePrimary + '15' : '#00000000')
                  .margin({ bottom: spacing.xs })
                  .alignItems(VerticalAlign.Center)
                  .onClick((): void => {
                    this.handleTtsVoiceChange(v.id);
                  })
                }, (v: TTSVoice): string => v.id)
              }
              .width('100%')
            }
          }
          .width('100%')
          .padding(spacing.md)
          .backgroundColor(this.themeSurface)
          .borderRadius(borderRadius.lg)
          .margin({ bottom: spacing.md })

          // 默认语速
          Column() {
            Row() {
              Text('默认语速')
                .fontSize(fontSizes.sm)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.themeTextSec)
                .layoutWeight(1)
              Text(`${this.ttsRate}x`)
                .fontSize(fontSizes.md)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.themePrimary)
            }
            .width('100%')
            .margin({ bottom: spacing.sm })
            .alignItems(VerticalAlign.Center)

            Flex({ wrap: FlexWrap.Wrap }) {
              ForEach(TTS_SPEED_OPTIONS, (rate: number) => {
                Text(`${rate}x`)
                  .fontSize(fontSizes.sm)
                  .fontColor(Math.abs(this.ttsRate - rate) < 0.001 ? this.themePrimary : this.themeText)
                  .fontWeight(Math.abs(this.ttsRate - rate) < 0.001 ? FontWeight.Medium : FontWeight.Normal)
                  .width(60)
                  .textAlign(TextAlign.Center)
                  .padding({ top: spacing.sm, bottom: spacing.sm })
                  .border({ width: 1, color: Math.abs(this.ttsRate - rate) < 0.001 ? this.themePrimary : this.themeBorder })
                  .borderRadius(borderRadius.md)
                  .backgroundColor(Math.abs(this.ttsRate - rate) < 0.001 ? this.themePrimary + '20' : this.themeBg)
                  .margin({ right: spacing.sm, bottom: spacing.sm })
                  .onClick((): void => {
                    this.handleTtsRateChange(rate);
                  })
              }, (rate: number): string => `${rate}`)
            }
            .width('100%')
          }
          .width('100%')
          .padding(spacing.md)
          .backgroundColor(this.themeSurface)
          .borderRadius(borderRadius.lg)
          .margin({ bottom: spacing.md })
        }
        .width('100%')
        .padding(spacing.md)
        .padding({ bottom: spacing.xl })
      }
      .width('100%')
      .layoutWeight(1)
      .scrollBar(BarState.Off)
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.themeBg)
  }

  // ─── 修改密码面板 ────────────────────────────────────────────────
  @Builder
  ChangePasswordPanel() {
    Column() {
      this.PanelHeader({
        title: '修改密码',
        onBack: (): void => {
          this.closePasswordPanel();
        }
      })

      Scroll() {
        Column({ space: spacing.md }) {
          Text('修改密码后，下次登录请使用新密码。新密码长度至少为 6 位。')
            .fontSize(fontSizes.sm)
            .fontColor(this.themeTextSec)
            .width('100%')
            .lineHeight(20)

          Column() {
            Text('当前密码')
              .fontSize(fontSizes.sm)
              .fontColor(this.themeTextSec)
              .width('100%')
              .margin({ bottom: spacing.xs })
            TextInput({ placeholder: '请输入当前密码', text: this.currentPassword })
              .type(this.showPassword ? InputType.Normal : InputType.Password)
              .placeholderColor(this.themeTextSec)
              .fontColor(this.themeText)
              .backgroundColor(this.themeBg)
              .border({ width: 1, color: this.themeBorder })
              .borderRadius(borderRadius.md)
              .height(48)
              .width('100%')
              .enabled(!this.passwordSubmitting)
              .onChange((v: string): void => {
                this.currentPassword = v;
                this.passwordError = '';
              })

            Text('新密码')
              .fontSize(fontSizes.sm)
              .fontColor(this.themeTextSec)
              .width('100%')
              .margin({ top: spacing.md, bottom: spacing.xs })
            TextInput({ placeholder: '请输入新密码（至少 6 位）', text: this.newPassword })
              .type(this.showPassword ? InputType.Normal : InputType.Password)
              .placeholderColor(this.themeTextSec)
              .fontColor(this.themeText)
              .backgroundColor(this.themeBg)
              .border({ width: 1, color: this.themeBorder })
              .borderRadius(borderRadius.md)
              .height(48)
              .width('100%')
              .enabled(!this.passwordSubmitting)
              .onChange((v: string): void => {
                this.newPassword = v;
                this.passwordError = '';
              })

            Text('确认新密码')
              .fontSize(fontSizes.sm)
              .fontColor(this.themeTextSec)
              .width('100%')
              .margin({ top: spacing.md, bottom: spacing.xs })
            TextInput({ placeholder: '请再次输入新密码', text: this.confirmPassword })
              .type(this.showPassword ? InputType.Normal : InputType.Password)
              .placeholderColor(this.themeTextSec)
              .fontColor(this.themeText)
              .backgroundColor(this.themeBg)
              .border({ width: 1, color: this.themeBorder })
              .borderRadius(borderRadius.md)
              .height(48)
              .width('100%')
              .enabled(!this.passwordSubmitting)
              .onChange((v: string): void => {
                this.confirmPassword = v;
                this.passwordError = '';
              })

            Row() {
              Text(this.showPassword ? '隐藏密码' : '显示密码')
                .fontSize(fontSizes.sm)
                .fontColor(this.themePrimary)
                .onClick((): void => {
                  this.showPassword = !this.showPassword;
                })
            }
            .width('100%')
            .margin({ top: spacing.sm })
            .justifyContent(FlexAlign.End)

            if (this.passwordError.length > 0) {
              Text(this.passwordError)
                .fontSize(fontSizes.sm)
                .fontColor(this.themeError)
                .width('100%')
                .margin({ top: spacing.sm })
            }

            Button(this.passwordSubmitting ? '修改中...' : '修改密码')
              .width('100%')
              .height(48)
              .fontSize(fontSizes.md)
              .fontWeight(FontWeight.Medium)
              .fontColor(Color.White)
              .backgroundColor(this.themePrimary)
              .borderRadius(borderRadius.lg)
              .enabled(!this.passwordSubmitting)
              .margin({ top: spacing.lg })
              .onClick((): void => {
                void this.handleChangePassword();
              })
          }
          .width('100%')
          .padding(spacing.md)
          .backgroundColor(this.themeSurface)
          .borderRadius(borderRadius.lg)
        }
        .width('100%')
        .padding(spacing.md)
        .padding({ bottom: spacing.xl })
      }
      .width('100%')
      .layoutWeight(1)
      .scrollBar(BarState.Off)
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.themeBg)
  }

  @Builder
  SectionTitle(title: string) {
    Text(title)
      .fontSize(fontSizes.sm)
      .fontWeight(FontWeight.Medium)
      .fontColor(this.themeTextSec)
      .width('100%')
      .margin({ left: spacing.sm, bottom: spacing.sm, top: spacing.md })
      .textAlign(TextAlign.Start)
  }
}
