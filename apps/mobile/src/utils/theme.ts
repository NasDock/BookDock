export interface ThemeColors {
  primary: string;
  secondary: string;
  background: string;
  surface: string;
  text: string;
  textSecondary: string;
  border: string;
  error: string;
  success: string;
  warning: string;
}

export interface Theme {
  dark: boolean;
  colors: ThemeColors;
}

export const lightColors: ThemeColors = {
  primary: '#4A90D9',
  secondary: '#6B7280',
  background: '#FFFFFF',
  surface: '#F3F4F6',
  text: '#1F2937',
  textSecondary: '#6B7280',
  border: '#E5E7EB',
  error: '#EF4444',
  success: '#10B981',
  warning: '#F59E0B',
};

export const darkColors: ThemeColors = {
  primary: '#60A5FA',
  secondary: '#9CA3AF',
  background: '#111827',
  surface: '#1F2937',
  text: '#F9FAFB',
  textSecondary: '#9CA3AF',
  border: '#374151',
  error: '#F87171',
  success: '#34D399',
  warning: '#FBBF24',
};

export function getTheme(isDark: boolean): Theme {
  return {
    dark: isDark,
    colors: isDark ? darkColors : lightColors,
  };
}

export function useThemeColors(actualTheme: 'light' | 'dark'): ThemeColors {
  return actualTheme === 'dark' ? darkColors : lightColors;
}

// ─── 听书播放器双主题（浅色 / 深色），与桌面端 tts-player-themes.css 同源 ───
// 浅色：暖纸白底 #FBF7F0 · 赭石强调 #B4562E
// 深色：墨夜深灰 #151920 · 暖琥珀强调 #E2A176
export const ttsLightColors: ThemeColors = {
  primary: '#B4562E',
  secondary: '#A39784',
  background: '#FBF7F0',
  surface: '#FFFDF9',
  text: '#2C2620',
  textSecondary: '#6E6457',
  border: '#E8DCC9',
  error: '#C0392B',
  success: '#5E9E6E',
  warning: '#B8862F',
};

export const ttsDarkColors: ThemeColors = {
  primary: '#E2A176',
  secondary: '#6E7789',
  background: '#151920',
  surface: '#202634',
  text: '#ECE7DE',
  textSecondary: '#A6ADBC',
  border: '#2D3545',
  error: '#F87171',
  success: '#7BC08C',
  warning: '#E8B25C',
};

export function getTtsTheme(isDark: boolean): Theme {
  return {
    dark: isDark,
    colors: isDark ? ttsDarkColors : ttsLightColors,
  };
}

// 主强调色上的前景色：浅色用乳白，深色琥珀上用深墨保证对比度
export function getTtsOnPrimary(theme: Theme): string {
  return theme.dark ? '#1D1610' : '#FFFFFF';
}

// Common spacing values
export const spacing = {
  xs: 4,
  sm: 8,
  md: 16,
  lg: 24,
  xl: 32,
  xxl: 48,
};

// Common font sizes
export const fontSizes = {
  xs: 12,
  sm: 14,
  md: 16,
  lg: 18,
  xl: 20,
  xxl: 24,
  xxxl: 32,
};

// Common border radius
export const borderRadius = {
  sm: 4,
  md: 8,
  lg: 12,
  xl: 16,
  full: 9999,
};
