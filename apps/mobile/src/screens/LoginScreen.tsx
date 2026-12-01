import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  KeyboardAvoidingView,
  Keyboard,
  Platform,
  ActivityIndicator,
  Alert,
  ScrollView,
  useWindowDimensions,
  Image,
  Modal,
  Linking,
} from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { Ionicons } from '@expo/vector-icons';
import { useAuthStore } from '../stores';
import { getTheme, spacing, fontSizes, borderRadius } from '../utils/theme';
import { useThemeStore } from '../stores';
import { initApiClient } from '@bookdock/api-client';
import {
  loadServerConfig,
  saveServerConfig,
  selectBestServer,
  setActiveServerAddress,
  getActiveServerAddress,
  toApiBaseUrl,
} from '../utils/network';
import { setApiBaseUrl } from '../services/api';
import { QrCodeView } from '../components/QrCodeView';
import { buildScanLoginQrValue } from '../utils/scanLogin';
import {
  createScanLoginSession,
  getScanLoginSession,
  subscribeScanLoginSession,
  consumeScanLoginSession,
  reportScanLoginResult,
  reportScanLoginResultViaSocket,
  type ScanLoginSession,
  type ScanLoginSessionStatus,
} from '../services/plus';

export function LoginScreen() {
  const navigation = useNavigation();
  const actualTheme = useThemeStore((state) => state.actualTheme);
  const theme = getTheme(actualTheme === 'dark');
  const authStore = useAuthStore();
  const { width, height } = useWindowDimensions();
  const isLandscape = width > height;

  const [isLogin, setIsLogin] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Address inputs
  const [internalAddress, setInternalAddress] = useState('');
  const [externalAddress, setExternalAddress] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  // 协议勾选:登录/注册/扫码登录前必须同意(对齐 MemberLoginScreen / hm LoginScreen)
  const [agreed, setAgreed] = useState(false);

  // 协议链接(与 MemberLoginScreen / hm 保持同一组 URL)
  const PRIVACY_POLICY_URL = 'https://www.audiodock.cn/book/docs/privacy-policy/?preview=true';
  const USER_AGREEMENT_URL = 'https://www.audiodock.cn/book/docs/user-agreement/?preview=true';

  const openUrl = useCallback((url: string) => {
    Linking.openURL(url).catch(() => Alert.alert('错误', '无法打开链接'));
  }, []);

  // Scan login state
  const [scanSession, setScanSession] = useState<ScanLoginSession | null>(null);
  const [scanStatus, setScanStatus] = useState<ScanLoginSessionStatus | null>(null);
  const [scanBusy, setScanBusy] = useState(false);

  // Report dialog state
  const [showReport, setShowReport] = useState(false);
  const [reportTitle, setReportTitle] = useState('');
  const [reportReason, setReportReason] = useState('');
  const [reportSubmitting, setReportSubmitting] = useState(false);
  const [reportSuccess, setReportSuccess] = useState(false);
  // 弹窗内键盘状态:点空白/按返回键时先收键盘,不要连弹窗一起关掉
  const [reportKeyboardVisible, setReportKeyboardVisible] = useState(false);

  const styles = useMemo(() => createStyles(theme), [theme]);
  const sourceType = 'BookDock';
  // 与 desktop / hm 完全一致的二维码内容,手机端扫码后按 sessionId + secret 认领会话
  const qrValue = useMemo(
    () => (scanSession ? buildScanLoginQrValue(scanSession, 'mobile') : ''),
    [scanSession],
  );

  const reportTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (reportTimerRef.current) clearTimeout(reportTimerRef.current);
  }, []);

  // 跟踪举报弹窗的键盘状态(对齐 ReaderScreen 笔记弹窗)
  useEffect(() => {
    const showSub = Keyboard.addListener('keyboardDidShow', () => setReportKeyboardVisible(true));
    const hideSub = Keyboard.addListener('keyboardDidHide', () => setReportKeyboardVisible(false));
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, []);

  const openReport = useCallback(() => {
    setReportTitle('');
    setReportReason('');
    setReportSuccess(false);
    setShowReport(true);
  }, []);

  const closeReport = useCallback(() => {
    if (reportSubmitting) return;
    setShowReport(false);
  }, [reportSubmitting]);

  const handleReportSubmit = useCallback(() => {
    if (!reportTitle.trim() || !reportReason.trim()) {
      Alert.alert('提示', '请填写标题和原因');
      return;
    }
    setReportSuccess(false);
    setReportSubmitting(true);
    reportTimerRef.current = setTimeout(() => {
      setReportSubmitting(false);
      setReportSuccess(true);
      reportTimerRef.current = setTimeout(() => {
        setShowReport(false);
      }, 1500);
    }, 2000);
  }, [reportTitle, reportReason]);

  // Load saved config on mount
  useEffect(() => {
    const loadConfig = async () => {
      const config = await loadServerConfig();
      setInternalAddress(config.internal || '');
      setExternalAddress(config.external || '');

      // Restore credentials from last used address
      const active = await getActiveServerAddress();
      if (active) {
        await restoreCredentials(active);
      } else if (config.external) {
        await restoreCredentials(config.external);
      } else if (config.internal) {
        await restoreCredentials(config.internal);
      }
    };
    loadConfig();
  }, []);

  const restoreCredentials = async (address: string) => {
    if (!address) return;
    try {
      const credsKey = `creds_${sourceType}_${address}`;
      const savedCreds = await AsyncStorage.getItem(credsKey);
      if (savedCreds) {
        const { username: u, password: p } = JSON.parse(savedCreds);
        if (u) setUsername(u);
        if (p) setPassword(p);
      }
    } catch (e) {
      console.error('Failed to restore credentials', e);
    }
  };

  // --- Scan Login ---
  const createTargetSession = useCallback(async () => {
    try {
      const res = await createScanLoginSession({ role: 'target', deviceKind: 'mobile' });
      if (res.data) {
        setScanSession(res.data);
        setScanStatus({
          sessionId: res.data.sessionId,
          role: res.data.role,
          deviceKind: res.data.deviceKind,
          expiresAt: res.data.expiresAt,
          status: 'waiting_scan',
          sourceBundles: [],
          hasNativeAuth: false,
          hasPlusAuth: false,
        });
      }
    } catch (err) {
      console.error('Failed to create scan session', err);
    }
  }, []);

  useEffect(() => {
    if (!isLandscape) {
      setScanSession(null);
      setScanStatus(null);
      return;
    }
    createTargetSession();
  }, [isLandscape, createTargetSession]);

  useEffect(() => {
    if (!scanSession || !isLandscape) return;
    getScanLoginSession(scanSession.sessionId, scanSession.secret).catch(console.error);
    const unsubscribe = subscribeScanLoginSession(
      scanSession.sessionId,
      scanSession.secret,
      (status) => setScanStatus(status),
    );
    return () => unsubscribe();
  }, [scanSession, isLandscape]);

  useEffect(() => {
    if (!scanSession || scanStatus?.status !== 'confirmed') return;

    const consumeConfirmedScan = async () => {
      // 扫码登录同样是登录入口,未勾选协议则拒绝确认并重建会话,避免绕过勾选(对齐 hm)
      if (!agreed) {
        const msg = '请先阅读并同意《隐私政策》和《用户协议》';
        setError(msg);
        await reportScanLoginResult(scanSession.sessionId, {
          secret: scanSession.secret,
          success: false,
          error: msg,
        }).catch(console.error);
        reportScanLoginResultViaSocket(scanSession.sessionId, scanSession.secret, false, msg);
        setScanSession(null);
        setScanStatus(null);
        createTargetSession();
        return;
      }

      try {
        setScanBusy(true);
        const res = await consumeScanLoginSession(scanSession.sessionId, { secret: scanSession.secret });

        try {
          if (!res.data) throw new Error('No data returned');
          // Apply result: save plus token if present
          if (res.data.plusAuth) {
            await AsyncStorage.setItem('bookdock_plus_token', res.data.plusAuth.token);
            await AsyncStorage.setItem('bookdock_plus_user_id', JSON.stringify(res.data.plusAuth.userId));
          }
        } catch (applyErr: any) {
          await reportScanLoginResult(scanSession.sessionId, {
            secret: scanSession.secret,
            success: false,
            error: applyErr.message,
          }).catch(console.error);
          reportScanLoginResultViaSocket(scanSession.sessionId, scanSession.secret, false, applyErr.message);
          throw applyErr;
        }

        await reportScanLoginResult(scanSession.sessionId, {
          secret: scanSession.secret,
          success: true,
        }).catch(console.error);
        reportScanLoginResultViaSocket(scanSession.sessionId, scanSession.secret, true);
        // @ts-ignore
        navigation.replace('Main');
      } catch (err: any) {
        console.error(err);
        Alert.alert('错误', err.message || '确认扫码登录失败');
      } finally {
        setScanBusy(false);
      }
    };

    consumeConfirmedScan();
    // agreed 变化后需重新触发:未勾选被拒绝时,用户勾选后能直接确认新会话
  }, [scanSession?.sessionId, scanStatus?.status, navigation, agreed, createTargetSession]);

  // --- Form handlers ---
  const saveConfig = async (internal: string, external: string) => {
    const existingStr = await AsyncStorage.getItem(`sourceConfig_${sourceType}`);
    let existingConfigs: Array<{ id: string; internal: string; external: string; name: string }> = [];

    try {
      if (existingStr) {
        const parsed = JSON.parse(existingStr);
        if (Array.isArray(parsed)) existingConfigs = parsed;
        else {
          existingConfigs = [{
            id: Date.now().toString(),
            internal: parsed.internal || '',
            external: parsed.external || '',
            name: '默认服务器',
          }];
        }
      }
    } catch {
      existingConfigs = [];
    }

    const existingIndex = existingConfigs.findIndex(
      (c) => c.internal === internal && c.external === external,
    );

    if (existingIndex === -1) {
      existingConfigs.push({
        id: Date.now().toString(),
        internal,
        external,
        name: `服务器 ${existingConfigs.length + 1}`,
      });
    }

    await AsyncStorage.setItem(`sourceConfig_${sourceType}`, JSON.stringify(existingConfigs));
    await saveServerConfig({ internal, external, name: '服务器' });
  };

  const handleSubmit = async () => {
    if (!agreed) {
      setError('请先阅读并同意《隐私政策》和《用户协议》');
      return;
    }
    if (!externalAddress && !internalAddress) {
      setError('请至少输入一个服务器地址（内网或外网）');
      return;
    }
    if (!username || !password) {
      setError('请填写用户名和密码');
      return;
    }
    if (!isLogin && password !== confirmPassword) {
      setError('两次输入的密码不一致');
      return;
    }

    setLoading(true);
    setError(null);

    try {
      const bestAddress = await selectBestServer(internalAddress, externalAddress);

      if (!bestAddress) {
        setError('无法连接到任一服务器地址，请检查网络或地址输入');
        setLoading(false);
        return;
      }

      const apiBaseUrl = toApiBaseUrl(bestAddress);

      setApiBaseUrl(apiBaseUrl);
      await setActiveServerAddress(apiBaseUrl);

      initApiClient({
        baseURL: apiBaseUrl,
        getAuthToken: () => useAuthStore.getState().token || null,
        onAuthError: () => {
          authStore.logout();
        },
      });

      await saveConfig(internalAddress, externalAddress);

      if (isLogin) {
        await AsyncStorage.setItem(
          `creds_${sourceType}_${apiBaseUrl}`,
          JSON.stringify({ username, password }),
        );
      }

      const { getApiClient } = await import('@bookdock/api-client');
      const apiClient = getApiClient();

      if (isLogin) {
        const response = await apiClient.login(username.trim(), password);
        if (response.success && response.data) {
          authStore.login(response.data.user, response.data.token);
          // @ts-ignore
          navigation.replace('Main');
        } else {
          setError(response.error || '登录失败');
        }
      } else {
        const response = await apiClient.register(username.trim(), password, confirmPassword);
        if (response.success && response.data) {
          authStore.login(response.data.user, response.data.token);
          // @ts-ignore
          navigation.replace('Main');
        } else {
          setError(response.error || '注册失败');
        }
      }
    } catch (err: any) {
      console.error(err);
      setError(err?.message || (isLogin ? '登录失败' : '注册失败'));
    } finally {
      setLoading(false);
    }
  };

  const renderScanPanel = () => {
    if (isLandscape) {
      if (scanStatus?.status === 'waiting_confirm') {
        return (
          <View style={[styles.scanCard, { backgroundColor: theme.colors.surface, borderColor: theme.colors.border }]}>
            <Text style={[styles.scanTitle, { color: theme.colors.text }]}>等待确认</Text>
            <Text style={[styles.scanDesc, { color: theme.colors.textSecondary }]}>
              手机已扫码。请在手机屏幕上确认登录...
            </Text>
            <ActivityIndicator style={{ marginTop: 24, alignSelf: 'center' }} size="large" color={theme.colors.primary} />
          </View>
        );
      }

      return (
        <View style={[styles.scanCard, styles.scanCardQr, { backgroundColor: 'transparent', borderColor: 'transparent' }]}>
          <Text style={[styles.qrLabel, { color: theme.colors.textSecondary }]}>扫码登录</Text>
          <View style={styles.qrBox}>
            {qrValue ? (
              // 深色模块固定深色 + 白底,不跟随主题,否则暗色主题下扫码识别率会掉
              <QrCodeView value={qrValue} size={180} />
            ) : (
              <View style={[styles.qrPlaceholder, { backgroundColor: '#FFFFFF', width: 180, height: 180 }]}>
                <ActivityIndicator size="large" color={theme.colors.primary} />
              </View>
            )}
          </View>
          <TouchableOpacity
            style={[styles.secondaryButton, { borderColor: theme.colors.border, backgroundColor: theme.colors.background }]}
            onPress={createTargetSession}
          >
            <Text style={[styles.secondaryButtonText, { color: theme.colors.text }]}>刷新二维码</Text>
          </TouchableOpacity>
        </View>
      );
    }

    return <></>;
  };

  const renderForm = () => (
    <View style={styles.form}>
      <Text style={[styles.label, { color: theme.colors.text }]}>外网地址 (External)</Text>
      <View style={[styles.inputContainer, { marginBottom: spacing.sm }]}>
        <Ionicons name="globe-outline" size={20} color={theme.colors.textSecondary} />
        <TextInput
          style={[styles.input, { color: theme.colors.text }]}
          placeholder="https://nas.example.com/api"
          placeholderTextColor={theme.colors.textSecondary}
          value={externalAddress}
          onChangeText={(text) => {
            setExternalAddress(text);
            restoreCredentials(text);
          }}
          autoCapitalize="none"
        />
      </View>

      <Text style={[styles.label, { color: theme.colors.text }]}>内网地址 (Internal)</Text>
      <View style={[styles.inputContainer, { marginBottom: spacing.sm }]}>
        <Ionicons name="wifi-outline" size={20} color={theme.colors.textSecondary} />
        <TextInput
          style={[styles.input, { color: theme.colors.text }]}
          placeholder="http://192.168.x.x:8088/api"
          placeholderTextColor={theme.colors.textSecondary}
          value={internalAddress}
          onChangeText={(text) => {
            setInternalAddress(text);
            restoreCredentials(text);
          }}
          autoCapitalize="none"
        />
      </View>

      <Text style={[styles.label, { color: theme.colors.text }]}>用户名</Text>
      <View style={[styles.inputContainer, { marginBottom: spacing.sm }]}>
        <Ionicons name="person-outline" size={20} color={theme.colors.textSecondary} />
        <TextInput
          style={[styles.input, { color: theme.colors.text }]}
          placeholder="请输入用户名"
          placeholderTextColor={theme.colors.textSecondary}
          value={username}
          onChangeText={setUsername}
          autoCapitalize="none"
        />
      </View>

      <Text style={[styles.label, { color: theme.colors.text }]}>密码</Text>
      <View style={[styles.inputContainer, { marginBottom: spacing.sm }]}>
        <Ionicons name="lock-closed-outline" size={20} color={theme.colors.textSecondary} />
        <TextInput
          style={[styles.input, { color: theme.colors.text, flex: 1 }]}
          placeholder="请输入密码"
          placeholderTextColor={theme.colors.textSecondary}
          value={password}
          onChangeText={setPassword}
          secureTextEntry={!showPassword}
        />
        <TouchableOpacity onPress={() => setShowPassword(!showPassword)}>
          <Ionicons
            name={showPassword ? 'eye-off-outline' : 'eye-outline'}
            size={20}
            color={theme.colors.textSecondary}
          />
        </TouchableOpacity>
      </View>

      {!isLogin && (
        <>
          <Text style={[styles.label, { color: theme.colors.text }]}>确认密码</Text>
          <View style={[styles.inputContainer, { marginBottom: spacing.sm }]}>
            <Ionicons name="lock-closed-outline" size={20} color={theme.colors.textSecondary} />
            <TextInput
              style={[styles.input, { color: theme.colors.text, flex: 1 }]}
              placeholder="请再次输入密码"
              placeholderTextColor={theme.colors.textSecondary}
              value={confirmPassword}
              onChangeText={setConfirmPassword}
              secureTextEntry={!showPassword}
            />
          </View>
        </>
      )}

      {error && (
        <Text style={[styles.errorText, { color: theme.colors.error || '#ef4444' }]}>
          {error}
        </Text>
      )}

      <TouchableOpacity
        style={[styles.button, { backgroundColor: theme.colors.primary }]}
        onPress={handleSubmit}
        disabled={loading}
      >
        {loading ? (
          <ActivityIndicator color={theme.colors.background} />
        ) : (
          <Text style={[styles.buttonText, { color: theme.colors.background }]}>
            {isLogin ? '登录' : '注册'}
          </Text>
        )}
      </TouchableOpacity>

      <TouchableOpacity onPress={() => { setIsLogin(!isLogin); setError(null); }}>
        <Text style={[styles.switchText, { color: theme.colors.primary }]}>
          {isLogin ? '没有账号？去注册' : '已有账号？去登录'}
        </Text>
      </TouchableOpacity>

      {/* 协议勾选:登录/注册必选,链接打开系统浏览器 */}
      {/* 用独立 TouchableOpacity 而非嵌套 Text onPress:iOS 上嵌套 Text 的 stopPropagation 不可靠,
          点协议链接会连带触发父 Text 的勾选切换 */}
      <View style={styles.agreeRow}>
        <TouchableOpacity
          style={styles.agreeIcon}
          onPress={() => {
            setAgreed(!agreed);
            if (!agreed) setError(null);
          }}
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
        >
          {/* 自绘方形复选框:不用 Ionicons 的圆形图标,与 hm 端 checkBox 视觉对齐 */}
          <View
            style={[
              styles.checkBox,
              {
                borderColor: agreed ? theme.colors.primary : theme.colors.textSecondary,
                backgroundColor: agreed ? theme.colors.primary : 'transparent',
              },
            ]}
          >
            {agreed && <Ionicons name="checkmark" size={13} color="#fff" />}
          </View>
        </TouchableOpacity>
        <TouchableOpacity
          onPress={() => {
            setAgreed(!agreed);
            if (!agreed) setError(null);
          }}
        >
          <Text style={[styles.agreeText, { color: theme.colors.textSecondary }]}>
            我已阅读并同意
          </Text>
        </TouchableOpacity>
        <TouchableOpacity onPress={() => openUrl(PRIVACY_POLICY_URL)}>
          <Text style={[styles.agreeText, styles.agreeLink, { color: theme.colors.primary }]}>
            《隐私政策》
          </Text>
        </TouchableOpacity>
        <Text style={[styles.agreeText, { color: theme.colors.textSecondary }]}>和</Text>
        <TouchableOpacity onPress={() => openUrl(USER_AGREEMENT_URL)}>
          <Text style={[styles.agreeText, styles.agreeLink, { color: theme.colors.primary }]}>
            《用户协议》
          </Text>
        </TouchableOpacity>
      </View>
    </View>
  );

  return (
    <KeyboardAvoidingView
      style={[styles.container, { backgroundColor: theme.colors.background }]}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
    >
      <ScrollView contentContainerStyle={styles.scrollContent} keyboardShouldPersistTaps="handled">
        {/* Header */}
        <View style={styles.header}>
          <TouchableOpacity
            style={styles.reportBtn}
            onPress={openReport}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            accessibilityLabel="举报数据源"
          >
            <Ionicons name="help-circle-outline" size={26} color={theme.colors.textSecondary} />
          </TouchableOpacity>
          <View style={styles.logoContainer}>
            <Image source={require('../../assets/logo.webp')} style={{ width: 64, height: 64 }} resizeMode="contain" />
            <Text style={[styles.title, { color: theme.colors.text }]}>
              BookDock
            </Text>
            <Text style={[styles.subtitle, { color: theme.colors.textSecondary }]}>
              {sourceType} {isLogin ? '登录' : '注册'}
            </Text>
          </View>
        </View>

        {/* Content */}
        <View style={[styles.content, isLandscape && styles.contentLandscape]}>
          {isLandscape ? renderScanPanel() : null}

          <View style={[styles.formCard, isLandscape && styles.formCardLandscape, { backgroundColor: theme.colors.background }]}>
            {!isLandscape && renderScanPanel()}
            {renderForm()}
          </View>
        </View>
      </ScrollView>

      {/* Report Modal */}
      <Modal
        visible={showReport}
        transparent
        animationType="fade"
        onRequestClose={() => {
          // 键盘弹起时先收键盘,不要连弹窗一起关掉(否则无法点提交)
          if (reportKeyboardVisible) {
            Keyboard.dismiss();
          } else {
            closeReport();
          }
        }}
      >
        <KeyboardAvoidingView
          style={styles.modalOverlay}
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        >
          <ScrollView
            style={styles.reportModalScroll}
            contentContainerStyle={styles.reportModalScrollContent}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
          >
            <View style={[styles.modalCard, { backgroundColor: theme.colors.surface }]}>
              <View style={styles.modalHeader}>
                <Text style={styles.modalTitle}>举报数据源</Text>
                <TouchableOpacity
                  onPress={() => { Keyboard.dismiss(); closeReport(); }}
                  disabled={reportSubmitting}
                  style={styles.modalClose}
                >
                  <Ionicons name="close" size={22} color={theme.colors.textSecondary} />
                </TouchableOpacity>
              </View>

              {reportSuccess ? (
                <View style={styles.successBox}>
                  <Ionicons name="checkmark-circle" size={56} color="#22c55e" />
                  <Text style={styles.successText}>提交成功</Text>
                  <Text style={styles.successDesc}>感谢您的反馈，我们会尽快处理</Text>
                </View>
              ) : (
                <View style={styles.modalBody}>
                  <View>
                    <Text style={styles.modalLabel}>
                      标题 <Text style={styles.requiredMark}>*</Text>
                    </Text>
                    <TextInput
                      style={styles.modalInput}
                      placeholder="请输入举报标题"
                      placeholderTextColor={theme.colors.textSecondary}
                      value={reportTitle}
                      onChangeText={(t) => setReportTitle(t)}
                    />
                  </View>
                  <View>
                    <Text style={styles.modalLabel}>
                      原因 <Text style={styles.requiredMark}>*</Text>
                    </Text>
                    <TextInput
                      style={[styles.modalInput, styles.modalTextArea]}
                      placeholder="请详细描述举报原因"
                      placeholderTextColor={theme.colors.textSecondary}
                      value={reportReason}
                      onChangeText={(t) => setReportReason(t)}
                      multiline
                    />
                  </View>

                  <TouchableOpacity
                    style={styles.modalSubmit}
                    onPress={() => { Keyboard.dismiss(); handleReportSubmit(); }}
                    disabled={reportSubmitting}
                  >
                    {reportSubmitting ? (
                      <ActivityIndicator color="#fff" />
                    ) : (
                      <Text style={styles.modalSubmitText}>提交举报</Text>
                    )}
                  </TouchableOpacity>
                </View>
              )}
            </View>
          </ScrollView>
        </KeyboardAvoidingView>
      </Modal>
    </KeyboardAvoidingView>
  );
}

const createStyles = (theme: ReturnType<typeof getTheme>) =>
  StyleSheet.create({
    container: {
      flex: 1,
    },
    scrollContent: {
      flexGrow: 1,
      padding: spacing.lg,
    },
    header: {
      alignItems: 'center',
      marginBottom: spacing.lg,
      position: 'relative',
    },
    reportBtn: {
      position: 'absolute',
      // logo 下移后帮助按钮同步下移,保持与 logo 顶部齐平(原 top:0)
      top: spacing.md,
      right: 0,
      padding: 4,
    },
    logoContainer: {
      alignItems: 'center',
      // logo 原本紧贴刘海下沿偏高,整体下移一点(往下 spacing.md)
      marginTop: spacing.md,
    },
    logo: {
      width: 72,
      height: 72,
      borderRadius: borderRadius.xl,
      alignItems: 'center',
      justifyContent: 'center',
      marginBottom: spacing.md,
    },
    title: {
      fontSize: fontSizes.xxl,
      fontWeight: '700',
    },
    subtitle: {
      fontSize: fontSizes.sm,
      marginTop: spacing.xs,
      color: theme.colors.textSecondary,
    },
    content: {
      flex: 1,
      gap: spacing.lg,
      justifyContent: 'center',
      width: '100%',
      maxWidth: 600,
      alignSelf: 'center',
    },
    contentLandscape: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 40,
    },
    formCard: {
      flex: 1,
      minWidth: 0,
      width: '100%',
    },
    formCardLandscape: {
      justifyContent: 'center',
    },
    scanCard: {
      borderWidth: 1,
      borderRadius: borderRadius.lg,
      padding: spacing.lg,
      gap: spacing.md,
      width: '100%',
    },
    scanCardQr: {
      width: 200,
      maxWidth: 200,
      padding: 0,
    },
    scanTitle: {
      fontSize: fontSizes.lg,
      fontWeight: '700',
    },
    scanDesc: {
      fontSize: fontSizes.sm,
      lineHeight: 20,
    },
    qrLabel: {
      fontSize: fontSizes.sm,
      fontWeight: '500',
      textAlign: 'center',
    },
    qrBox: {
      alignItems: 'center',
      justifyContent: 'center',
      paddingVertical: spacing.md,
    },
    qrPlaceholder: {
      width: 160,
      height: 160,
      borderRadius: borderRadius.lg,
      alignItems: 'center',
      justifyContent: 'center',
    },
    secondaryButton: {
      borderWidth: 1,
      borderRadius: borderRadius.md,
      paddingVertical: spacing.sm,
      alignItems: 'center',
    },
    secondaryButtonText: {
      fontSize: fontSizes.sm,
      fontWeight: '600',
    },
    form: {
      width: '100%',
      gap: spacing.sm,
    },
    label: {
      fontSize: fontSizes.sm,
      fontWeight: '500',
      marginBottom: spacing.xs,
    },
    inputContainer: {
      flexDirection: 'row',
      alignItems: 'center',
      borderWidth: 1,
      borderColor: theme.colors.border,
      borderRadius: borderRadius.md,
      paddingHorizontal: spacing.md,
      height: 48,
    },
    input: {
      flex: 1,
      marginLeft: spacing.sm,
      fontSize: fontSizes.md,
    },
    button: {
      height: 48,
      borderRadius: borderRadius.md,
      justifyContent: 'center',
      alignItems: 'center',
      marginTop: spacing.sm,
    },
    buttonText: {
      fontSize: fontSizes.md,
      fontWeight: '600',
    },
    switchText: {
      textAlign: 'center',
      fontSize: fontSizes.sm,
      fontWeight: '600',
      marginTop: spacing.sm,
    },
    agreeRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      // 图标与文字垂直居中对齐,整行水平居中
      alignItems: 'center',
      justifyContent: 'center',
      rowGap: 2,
      columnGap: 0,
      marginTop: spacing.xs,
    },
    agreeIcon: {
      marginRight: 4,
    },
    checkBox: {
      width: 18,
      height: 18,
      borderRadius: 3,
      borderWidth: 1,
      alignItems: 'center',
      justifyContent: 'center',
    },
    agreeText: {
      fontSize: fontSizes.xs,
      lineHeight: 20,
    },
    agreeLink: {
      fontWeight: '500',
    },
    errorText: {
      fontSize: fontSizes.sm,
      textAlign: 'center',
      marginTop: spacing.xs,
    },
    modalOverlay: {
      flex: 1,
      backgroundColor: 'rgba(0,0,0,0.5)',
    },
    // 举报弹窗:由 ScrollView 负责垂直居中与溢出滚动,键盘弹起后提交按钮仍可达
    reportModalScroll: {
      flex: 1,
    },
    reportModalScrollContent: {
      flexGrow: 1,
      justifyContent: 'center',
      padding: spacing.lg,
    },
    modalCard: {
      width: '100%',
      maxWidth: 420,
      alignSelf: 'center',
      borderRadius: borderRadius.lg,
      overflow: 'hidden',
    },
    modalHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: spacing.lg,
      paddingVertical: spacing.md,
      borderBottomWidth: 1,
      borderBottomColor: theme.colors.border,
    },
    modalTitle: {
      fontSize: fontSizes.lg,
      fontWeight: '600',
      color: theme.colors.text,
    },
    modalClose: {
      padding: 4,
    },
    modalBody: {
      padding: spacing.lg,
      gap: spacing.md,
    },
    modalLabel: {
      fontSize: fontSizes.sm,
      fontWeight: '500',
      color: theme.colors.text,
      marginBottom: spacing.xs,
    },
    requiredMark: {
      color: '#ef4444',
    },
    modalInput: {
      borderWidth: 1,
      borderColor: theme.colors.border,
      borderRadius: borderRadius.md,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm,
      fontSize: fontSizes.md,
      color: theme.colors.text,
      backgroundColor: theme.colors.background,
    },
    modalTextArea: {
      minHeight: 96,
      textAlignVertical: 'top',
    },
    modalError: {
      fontSize: fontSizes.sm,
      color: theme.colors.error || '#ef4444',
    },
    modalSubmit: {
      height: 44,
      borderRadius: borderRadius.md,
      backgroundColor: theme.colors.primary,
      justifyContent: 'center',
      alignItems: 'center',
      flexDirection: 'row',
      gap: 8,
    },
    modalSubmitText: {
      color: '#fff',
      fontSize: fontSizes.md,
      fontWeight: '600',
    },
    successBox: {
      paddingVertical: spacing.xl,
      alignItems: 'center',
    },
    successText: {
      fontSize: fontSizes.md,
      fontWeight: '600',
      color: theme.colors.text,
      marginTop: spacing.md,
    },
    successDesc: {
      fontSize: fontSizes.sm,
      color: theme.colors.textSecondary,
      marginTop: spacing.xs,
    },
  });
