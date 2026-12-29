import { useEffect, useState } from 'react';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { useColorScheme } from 'react-native';
import * as SplashScreen from 'expo-splash-screen';
import * as Font from 'expo-font';
import { Ionicons } from '@expo/vector-icons';
import { RootNavigator } from './navigation';
import { useAuthStore, useThemeStore } from './stores';
import { notificationService } from './services';
import { initApiClient } from '@bookdock/api-client';
import { autoSelectServer, getSavedApiBaseUrl, toApiBaseUrl } from './utils/network';
import { setApiBaseUrl } from './services/api';
import { setNavigationBarAuto } from './utils/navigationBar';
import { getTheme } from './utils/theme';
import { ensurePlayEventRecorder } from './utils/playEvents';

// Keep splash screen visible while loading
SplashScreen.preventAutoHideAsync();

const DEFAULT_API_BASE_URL = 'http://localhost:8088/api';

// 启动页硬超时兜底：无论初始化链卡在哪，到点必须进首页
const SPLASH_GUARD_MS = 3000;

export default function App() {
  useEffect(() => {
    ensurePlayEventRecorder();
  }, []);

  const actualTheme = useThemeStore((state) => state.actualTheme);
  const themeMode = useThemeStore((state) => state.theme);
  const setTheme = useThemeStore((state) => state.setTheme);
  const setLoading = useAuthStore((state) => state.setLoading);
  const restoreAuth = useAuthStore((state) => state.restoreAuth);

  const [appReady, setAppReady] = useState(false);
  const systemColorScheme = useColorScheme();

  useEffect(() => {
    let cancelled = false;
    let revealed = false;
    let splashGuard: ReturnType<typeof setTimeout> | undefined;

    const revealApp = async () => {
      if (revealed || cancelled) return;
      revealed = true;
      if (splashGuard) clearTimeout(splashGuard);
      setLoading(false);
      setAppReady(true);
      await SplashScreen.hideAsync();
    };

    const initApp = async () => {
      let savedAddress = DEFAULT_API_BASE_URL;
      try {
        setLoading(true);

        // 先用默认地址同步初始化一次，保证在任何 await 之前 getApiClient()
        // 就可用（启动页 3s 兜底超时提前放行时也不会出现未初始化异常）。
        const applyApiClient = (baseURL: string) => {
          setApiBaseUrl(baseURL);
          initApiClient({
            baseURL,
            getAuthToken: () => useAuthStore.getState().token || null,
            onAuthError: () => {
              useAuthStore.getState().logout();
            },
          });
        };
        applyApiClient(DEFAULT_API_BASE_URL);

        // 再读取缓存地址覆盖；随后预加载字体（失败不影响 API 初始化）。
        savedAddress = await getSavedApiBaseUrl(DEFAULT_API_BASE_URL).catch(
          () => DEFAULT_API_BASE_URL,
        );
        applyApiClient(savedAddress);

        console.log('[App] API base URL (cached):', savedAddress);

        // Preload icon fonts to prevent glyph map null errors (failure is non-fatal)
        try {
          await Font.loadAsync(Ionicons.font);
        } catch (fontError) {
          console.warn('[App] Icon font preload failed:', fontError);
        }
      } catch (error) {
        console.error('Failed to initialize app:', error);
      } finally {
        await revealApp();
      }

      // ===== 以下都是后台任务，不再阻塞启动页 =====
      void (async () => {
        try {
          // 原阻塞点 1：服务器探测（串行 8s × N）
          const bestAddress = await autoSelectServer();
          if (bestAddress) {
            const bestUrl = toApiBaseUrl(bestAddress);
            if (bestUrl !== savedAddress) {
              setApiBaseUrl(bestUrl);
              initApiClient({
                baseURL: bestUrl,
                getAuthToken: () => useAuthStore.getState().token || null,
                onAuthError: () => {
                  useAuthStore.getState().logout();
                },
              });
              console.log('[App] API base URL (auto):', bestUrl);
            }
          }

          // 原阻塞点 2：restoreAuth 里的 getCurrentUser 是网络请求
          await restoreAuth();
        } catch (error) {
          console.warn('[App] Background init failed:', error);
        }
      })();

      // 原阻塞点 3：通知权限弹窗用户不点就永远 pending
      // 延迟到首页渲染后请求，且 fire-and-forget
      setTimeout(() => {
        if (cancelled) return;
        void notificationService.requestPermissions();

        notificationService.addNotificationReceivedListener((notification) => {
          console.log('Notification received:', notification);
        });

        notificationService.addNotificationResponseListener((response) => {
          console.log('Notification response:', response);
          const data = response.notification.request.content.data;
          if (data?.bookId) {
            // Would navigate to book reader
          }
        });
      }, 1500);
    };

    // 硬超时：即使 Font/AsyncStorage 意外挂住，也强制显示首页
    splashGuard = setTimeout(() => {
      void revealApp();
    }, SPLASH_GUARD_MS);

    void initApp();

    return () => {
      cancelled = true;
      if (splashGuard) clearTimeout(splashGuard);
    };
  }, []);

  // 监听系统主题变化，当设置为 'system' 时自动跟随
  useEffect(() => {
    if (themeMode === 'system' && systemColorScheme) {
      setTheme('system');
    }
  }, [systemColorScheme, themeMode, setTheme]);

  // 同步导航栏主题与 App 主题（必须在所有条件 return 之前调用 Hook）
  const theme = getTheme(actualTheme === 'dark');
  useEffect(() => {
    setNavigationBarAuto(theme.colors.background);
  }, [theme.colors.background]);

  if (!appReady) {
    return null;
  }

  return (
    <SafeAreaProvider>
      <StatusBar style={actualTheme === 'dark' ? 'light' : 'dark'} />
      <RootNavigator />
    </SafeAreaProvider>
  );
}
