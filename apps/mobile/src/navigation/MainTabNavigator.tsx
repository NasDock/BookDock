import type { JSX } from 'react';
import {
  BottomTabBar,
  createBottomTabNavigator,
  type BottomTabBarProps,
} from '@react-navigation/bottom-tabs';
import { Ionicons } from '@expo/vector-icons';
import { View } from 'react-native';
import { LibraryScreen } from '../screens/LibraryScreen';
import { RecommendScreen } from '../screens/RecommendScreen';
import { ProfileScreen } from '../screens/ProfileScreen';
import { TTSMiniPlayer } from '../components/TTSMiniPlayer';
import { useThemeStore } from '../stores';
import { getTheme } from '../utils/theme';
import type { MainTabParamList } from './types';

const Tab = createBottomTabNavigator<MainTabParamList>();

/**
 * 把 mini 播放器挂在 tab bar 容器内部、贴着 tab bar 顶部显示。
 * 这样它的定位基准就是实际 tab bar 高度(含 iOS 安全区),不会盖住 tab 图标。
 */
function TabBarWithMiniPlayer(props: BottomTabBarProps) {
  return (
    <View style={{ position: 'relative' }}>
      <BottomTabBar {...props} />
      <TTSMiniPlayer />
    </View>
  );
}

export function MainTabNavigator() {
  const actualTheme = useThemeStore((state) => state.actualTheme);
  const theme = getTheme(actualTheme === 'dark');

  return (
    <View style={{ flex: 1 }}>
      <Tab.Navigator
        tabBar={(props) => <TabBarWithMiniPlayer {...props} />}
        screenOptions={{
          tabBarActiveTintColor: theme.colors.primary,
          tabBarInactiveTintColor: theme.colors.textSecondary,
          tabBarStyle: {
            backgroundColor: theme.colors.background,
            borderTopColor: theme.colors.border,
          },
          headerStyle: {
            backgroundColor: theme.colors.background,
          },
          headerTintColor: theme.colors.text,
          headerTitleStyle: {
            fontWeight: '600',
          },
        }}
      >
      <Tab.Screen
        name="Recommend"
        component={RecommendScreen}
        options={{
          title: '推荐',
          tabBarIcon: ({ color, size }) => (
            <Ionicons name="sparkles" size={size} color={color} />
          ),
          headerTitle: '推荐',
        }}
      />
      <Tab.Screen
        name="Library"
        component={LibraryScreen}
        options={{
          title: '书仓',
          tabBarIcon: ({ color, size }) => (
            <Ionicons name="library" size={size} color={color} />
          ),
          headerTitle: '我的书仓',
        }}
      />
      <Tab.Screen
        name="Profile"
        component={ProfileScreen}
        options={{
          title: '我的',
          tabBarIcon: ({ color, size }) => (
            <Ionicons name="person" size={size} color={color} />
          ),
          headerTitle: '',
        }}
      />
      </Tab.Navigator>
    </View>
  );
}
