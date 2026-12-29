export interface PagePalette {
  bg: string;
  glow: string;
  text: string;
  sub: string;
  faint: string;
  accent: string;
  accentSoft: string;
  bar: string;
  divider: string;
  dark: string;
}

/** 11 套页面调色板，首屏封面为深紫，其余为浅色粉彩；按页序循环。 */
export const PAGE_PALETTES: PagePalette[] = [
  {
    bg: '#1b1430',
    glow: '#4c2a85',
    text: '#fff7ed',
    sub: '#d9c9ff',
    faint: '#8b7bb8',
    accent: '#f4b860',
    accentSoft: '#3a2a66',
    bar: '#f4b860',
    divider: '#3a2f5c',
    dark: '#120c22',
  },
  {
    bg: '#fff1f2',
    glow: '#ffd6de',
    text: '#3f1d2b',
    sub: '#8a5568',
    faint: '#b99aa7',
    accent: '#e05b7a',
    accentSoft: '#ffd9e1',
    bar: '#e05b7a',
    divider: '#f3c8d3',
    dark: '#2a0e18',
  },
  {
    bg: '#eefdf5',
    glow: '#c9f5df',
    text: '#123a2c',
    sub: '#4f7d6d',
    faint: '#93b8ab',
    accent: '#2f9e6e',
    accentSoft: '#d5f4e4',
    bar: '#2f9e6e',
    divider: '#c5e8d8',
    dark: '#0b2a1f',
  },
  {
    bg: '#eff7ff',
    glow: '#d3e9ff',
    text: '#14304a',
    sub: '#5a7893',
    faint: '#9db9cf',
    accent: '#3b82c4',
    accentSoft: '#d9ecff',
    bar: '#3b82c4',
    divider: '#c7dff2',
    dark: '#0b2033',
  },
  {
    bg: '#fffbeb',
    glow: '#fff0b8',
    text: '#3d2f0a',
    sub: '#857034',
    faint: '#c0ae7d',
    accent: '#c9941a',
    accentSoft: '#fff2c9',
    bar: '#d5a21f',
    divider: '#eadcab',
    dark: '#2a1f03',
  },
  {
    bg: '#f5f0ff',
    glow: '#e2d4ff',
    text: '#2d1e4d',
    sub: '#6f5c92',
    faint: '#b3a3cc',
    accent: '#7c5cc4',
    accentSoft: '#e7dcff',
    bar: '#7c5cc4',
    divider: '#d8c9ee',
    dark: '#1c1033',
  },
  {
    bg: '#fff4ed',
    glow: '#ffdcc9',
    text: '#4a2618',
    sub: '#93634e',
    faint: '#c4a091',
    accent: '#e07a4f',
    accentSoft: '#ffe1d1',
    bar: '#e07a4f',
    divider: '#f0c9b8',
    dark: '#30150c',
  },
  {
    bg: '#ecfbfb',
    glow: '#c8f1f1',
    text: '#0f3c3e',
    sub: '#4c7d7f',
    faint: '#95babb',
    accent: '#1a9a9c',
    accentSoft: '#d2f1f1',
    bar: '#1a9a9c',
    divider: '#bfe2e3',
    dark: '#082628',
  },
  {
    bg: '#fdf0f6',
    glow: '#f9d6e6',
    text: '#431b30',
    sub: '#8f5c76',
    faint: '#c29caf',
    accent: '#c95c93',
    accentSoft: '#fbdbe9',
    bar: '#c95c93',
    divider: '#edc2d7',
    dark: '#2a0e1c',
  },
  {
    bg: '#f6f8ee',
    glow: '#e5edcd',
    text: '#2b3517',
    sub: '#657347',
    faint: '#a6b08e',
    accent: '#758c2c',
    accentSoft: '#e8f0cf',
    bar: '#758c2c',
    divider: '#d4ddb9',
    dark: '#1a210c',
  },
  {
    bg: '#f7f2ea',
    glow: '#eadfcd',
    text: '#3d3224',
    sub: '#83735d',
    faint: '#b8aa95',
    accent: '#b4874b',
    accentSoft: '#efe3d0',
    bar: '#b4874b',
    divider: '#dfd2be',
    dark: '#261e14',
  },
];

export function paletteForPage(index: number): PagePalette {
  return PAGE_PALETTES[index % PAGE_PALETTES.length];
}
