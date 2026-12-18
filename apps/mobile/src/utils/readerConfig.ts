import type { ReaderMode } from '@bookdock/ebook-reader';

export interface ReaderThemeOption {
  key: ReaderMode;
  label: string;
  bg: string;
  text: string;
  barBg: string;
  barText: string;
  border: string;
}

export const READER_THEMES: ReaderThemeOption[] = [
  { key: 'light', label: '浅色', bg: '#ffffff', text: '#1a1a1a', barBg: '#ffffff', barText: '#1a1a1a', border: '#e5e5e5' },
  { key: 'dark', label: '深色', bg: '#1a1a1a', text: '#e0e0e0', barBg: '#1a1a1a', barText: '#e0e0e0', border: '#333333' },
  { key: 'sepia', label: '护眼', bg: '#f4ecd8', text: '#5c4b37', barBg: '#f4ecd8', barText: '#5c4b37', border: '#d4c4a8' },
];

export interface FontOption {
  label: string;
  value: string;
}

export const FONT_OPTIONS: FontOption[] = [
  { label: '系统默认', value: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif' },
  { label: '衬线体', value: 'Georgia, "Noto Serif SC", serif' },
  { label: '黑体', value: '"Noto Sans SC", "PingFang SC", sans-serif' },
];
