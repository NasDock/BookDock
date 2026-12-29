import { NavigationContainer, useNavigationContainerRef } from "@react-navigation/native";
import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { LoginScreen } from "../screens/LoginScreen";
import { ApiTokensScreen } from "../screens/ApiTokensScreen";
import { ChangePasswordScreen } from "../screens/ChangePasswordScreen";
import { MemberBenefitsScreen } from "../screens/MemberBenefitsScreen";
import { MemberDetailScreen } from "../screens/MemberDetailScreen";
import { MemberLoginScreen } from "../screens/MemberLoginScreen";
import { ReaderScreen } from "../screens/ReaderScreen";
import { ScanLoginScreen } from "../screens/ScanLoginScreen";
import { SettingsScreen } from "../screens/SettingsScreen";
import { ReaderSettingsScreen } from "../screens/ReaderSettingsScreen";
import { TTSSettingsScreen } from "../screens/TTSSettingsScreen";
import { TTSScreen } from "../screens/TTSScreen";
import { AdminUsersScreen } from "../screens/AdminUsersScreen";
import { CollectionDetailScreen } from "../screens/CollectionDetailScreen";
import { CollectionAddBooksScreen } from "../screens/CollectionAddBooksScreen";
import { BookDetailScreen } from "../screens/BookDetailScreen";
import { AuthorDetailScreen } from "../screens/AuthorDetailScreen";
import { NotesScreen } from "../screens/NotesScreen";
import { SearchScreen } from "../screens/SearchScreen";
import StatsScreen from "../screens/StatsScreen";
import AnnualReportScreen from "../screens/AnnualReportScreen";
import { useAuthStore, useTTSStore, useThemeStore } from "../stores";
import { getTheme } from "../utils/theme";
import { setNavigationBarAuto } from "../utils/navigationBar";
import { MainTabNavigator } from "./MainTabNavigator";
import { TTSMiniPlayer } from "../components/TTSMiniPlayer";
import type { RootStackParamList } from "./types";

const Stack = createNativeStackNavigator<RootStackParamList>();

export function RootNavigator() {
  const actualTheme = useThemeStore((state) => state.actualTheme);
  const theme = getTheme(actualTheme === "dark");
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
  const isLoading = useAuthStore((state) => state.isLoading);
  const miniPlayerHeight = useTTSStore((state) => state.miniPlayerHeight);
  const navigationRef = useNavigationContainerRef();
  const routeNameRef = useRef<string | undefined>();
  const [topRouteName, setTopRouteName] = useState<string | undefined>();

  // 监听路由变化：从阅读器返回时恢复导航栏颜色；同步根栈顶层路由给全局 mini 播放器
  useEffect(() => {
    const resolveTopRouteName = () => {
      const rootState = navigationRef.getRootState();
      if (!rootState || rootState.routes.length === 0) return undefined;
      return rootState.routes[rootState.index ?? rootState.routes.length - 1]?.name;
    };
    const unsubscribe = navigationRef.addListener('state', () => {
      const currentRoute = navigationRef.getCurrentRoute();
      const currentName = currentRoute?.name;
      const previousName = routeNameRef.current;
      routeNameRef.current = currentName;
      setTopRouteName(resolveTopRouteName());

      // 从阅读器页面返回到非阅读器页面时，恢复 App 主题导航栏颜色
      if (previousName === 'Reader' && currentName !== 'Reader') {
        setNavigationBarAuto(theme.colors.background);
      }
    });

    return unsubscribe;
  }, [navigationRef, theme.colors.background]);

  return (
    <NavigationContainer
      ref={navigationRef}
      onReady={() => {
        const rootState = navigationRef.getRootState();
        if (rootState && rootState.routes.length > 0) {
          setTopRouteName(
            rootState.routes[rootState.index ?? rootState.routes.length - 1]?.name,
          );
        }
      }}
      theme={{
        dark: theme.dark,
        colors: {
          primary: theme.colors.primary,
          background: theme.colors.background,
          card: theme.colors.surface,
          text: theme.colors.text,
          border: theme.colors.border,
          notification: theme.colors.error,
        },
      }}
    >
      <View style={{ flex: 1 }}>
        <Stack.Navigator
          screenOptions={({ route }) => ({
          headerStyle: {
            backgroundColor: theme.colors.background,
          },
          headerTintColor: theme.colors.text,
          headerTitleStyle: {
            fontWeight: "600",
          },
          contentStyle: {
            backgroundColor: theme.colors.background,
            // 为悬浮迷你播放器预留底部空间：Main 由 Tab 场景容器处理，
            // Reader 自带底部工具栏、TTSScreen 不展示播放器，均不额外留白
            paddingBottom:
              miniPlayerHeight > 0 &&
              route.name !== "Main" &&
              route.name !== "Reader" &&
              route.name !== "TTSScreen"
                ? miniPlayerHeight
                : 0,
          },
        })}
      >
        {!isAuthenticated ? (
          <Stack.Screen
            name="Login"
            component={LoginScreen}
            options={{ headerShown: false }}
          />
        ) : (
          <>
            <Stack.Screen
              name="Main"
              component={MainTabNavigator}
              options={{ headerShown: false }}
            />
            <Stack.Screen
              name="Reader"
              component={ReaderScreen}
              options={{ headerShown: false }}
            />
            <Stack.Screen
              name="TTSScreen"
              component={TTSScreen}
              options={{ headerShown: false, animation: 'slide_from_bottom' }}
            />
            <Stack.Screen
              name="Settings"
              component={SettingsScreen}
              options={{
                title: "设置",
                headerBackTitle: "返回",
              }}
            />
            <Stack.Screen
              name="ReaderSettings"
              component={ReaderSettingsScreen}
              options={{
                title: "阅读设置",
                headerBackTitle: "返回",
              }}
            />
            <Stack.Screen
              name="TTSSettings"
              component={TTSSettingsScreen}
              options={{
                title: "语音朗读设置",
                headerBackTitle: "返回",
              }}
            />
            <Stack.Screen
              name="ApiTokens"
              component={ApiTokensScreen}
              options={{
                title: "API 令牌",
                headerBackTitle: "返回",
              }}
            />
            <Stack.Screen
              name="ChangePassword"
              component={ChangePasswordScreen}
              options={{
                title: "修改密码",
                headerBackTitle: "返回",
              }}
            />
            <Stack.Screen
              name="AdminUsers"
              component={AdminUsersScreen}
              options={{ headerShown: false }}
            />
            <Stack.Screen
              name="BookDetails"
              component={BookDetailScreen}
              options={{ headerShown: false }}
            />
            <Stack.Screen
              name="CollectionDetail"
              component={CollectionDetailScreen}
              options={{ headerShown: false }}
            />
            <Stack.Screen
              name="CollectionAddBooks"
              component={CollectionAddBooksScreen}
              options={{ headerShown: false }}
            />
            <Stack.Screen
              name="AuthorDetail"
              component={AuthorDetailScreen}
              options={{ headerShown: false }}
            />
            <Stack.Screen
              name="Search"
              component={SearchScreen}
              options={{ headerShown: false }}
            />
            <Stack.Screen
              name="Notes"
              component={NotesScreen}
              options={{ headerShown: false }}
            />
            <Stack.Screen
              name="Stats"
              component={StatsScreen}
              options={{ headerShown: false }}
            />
            <Stack.Screen
              name="AnnualReport"
              component={AnnualReportScreen}
              options={{ headerShown: false }}
            />
          </>
        )}
        <Stack.Screen
          name="MemberLogin"
          component={MemberLoginScreen}
          options={{ headerShown: false }}
        />
        <Stack.Screen
          name="MemberBenefits"
          component={MemberBenefitsScreen}
          options={{ title: "会员权益", headerBackTitle: "返回" }}
        />
        <Stack.Screen
          name="MemberDetail"
          component={MemberDetailScreen}
          options={{ title: "会员详情", headerBackTitle: "返回" }}
        />
        <Stack.Screen
          name="ScanLogin"
          component={ScanLoginScreen}
          options={{ headerShown: false }}
        />
        </Stack.Navigator>
        {isAuthenticated && topRouteName !== "TTSScreen" && (
          <TTSMiniPlayer topRouteName={topRouteName} />
        )}
      </View>
    </NavigationContainer>
  );
}
