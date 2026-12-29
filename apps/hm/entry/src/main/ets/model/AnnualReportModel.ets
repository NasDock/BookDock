// [API 23+] model/AnnualReportModel.ets — 对齐 packages/annual-report/src/buildReportPages.ts
// 数据模型 → 页面描述符；ArkTS 严格模式：全部具名 interface、无对象展开/解构。
import {
  AnnualReport,
  AnnualReportAlbumItem,
  AnnualReportArtistItem,
  AnnualReportTrackItem,
  AnnualReportMonthlyItem,
  AnnualReportHourlyItem,
  AnnualReportWeekdayItem,
  AnnualReportTypeItem,
  AnnualReportDeviceItem
} from './ApiModels';

export interface AnnualStatItem {
  value: string;
  label: string;
}

export interface AnnualBarModel {
  values: number[];
  labels: string[];
  highlightIndex: number;
  labelStep: number;
}

export interface AnnualHBarModel {
  label: string;
  value: number;
  valueText: string;
}

export interface AnnualRankRow {
  title: string;
  subtitle: string;
  right: string;
  cover: string;
  showIndex: boolean;
  roundCover: boolean;
}

export interface AnnualHighlightModel {
  label: string;
  title: string;
  description: string;
}

export interface AnnualPageModel {
  key: string;
  kicker: string;
  title: string;
  narrative: string;
  footnote: string;
  coverYear: number;
  coverSubtitle: string;
  hasStats: boolean;
  stats: AnnualStatItem[];
  hasBars: boolean;
  bars: AnnualBarModel;
  hasHbars: boolean;
  hbars: AnnualHBarModel[];
  hasRanks: boolean;
  ranks: AnnualRankRow[];
  hasDevices: boolean;
  devices: string[];
  hasHighlights: boolean;
  highlights: AnnualHighlightModel[];
  hasNotes: boolean;
  notes: string[];
  hasCopyright: boolean;
  copyrightNotice: string;
}

const WEEKDAY_NAMES: string[] = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

function pad2(n: number): string {
  return n < 10 ? `0${n}` : `${n}`;
}

export function annualFormatDateTime(iso: string | null, tzOffsetMinutes: number): string {
  if (iso === null || iso.length === 0) {
    return '—';
  }
  const t: number = Date.parse(iso);
  if (!Number.isFinite(t)) {
    return '—';
  }
  const d: Date = new Date(t + tzOffsetMinutes * 60000);
  return `${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`;
}

export function annualToMinutes(ms: number): number {
  return Math.max(1, Math.round(ms / 60000));
}

export function annualFormatDuration(ms: number): string {
  const totalMins: number = Math.max(1, Math.round(ms / 60000));
  if (totalMins < 60) {
    return `${totalMins} 分钟`;
  }
  const hours: number = Math.floor(totalMins / 60);
  const mins: number = totalMins % 60;
  return mins === 0 ? `${hours} 小时` : `${hours} 小时 ${mins} 分钟`;
}

function typeLabel(type: string): string {
  if (type === 'AUDIOBOOK') {
    return '听书';
  }
  if (type === 'READING') {
    return '阅读';
  }
  return type;
}

function newBarModel(): AnnualBarModel {
  const model: AnnualBarModel = {
    values: [],
    labels: [],
    highlightIndex: 0,
    labelStep: 1
  };
  return model;
}

function newPage(key: string, kicker: string, title: string): AnnualPageModel {
  const page: AnnualPageModel = {
    key: key,
    kicker: kicker,
    title: title,
    narrative: '',
    footnote: '',
    coverYear: 0,
    coverSubtitle: '',
    hasStats: false,
    stats: [],
    hasBars: false,
    bars: newBarModel(),
    hasHbars: false,
    hbars: [],
    hasRanks: false,
    ranks: [],
    hasDevices: false,
    devices: [],
    hasHighlights: false,
    highlights: [],
    hasNotes: false,
    notes: [],
    hasCopyright: false,
    copyrightNotice: ''
  };
  return page;
}

function anyAboveZero(values: number[]): boolean {
  for (const v of values) {
    if (v > 0) {
      return true;
    }
  }
  return false;
}

function maxIndexOf(values: number[]): number {
  let idx: number = 0;
  let max: number = -1;
  for (let i = 0; i < values.length; i++) {
    if (values[i] > max) {
      max = values[i];
      idx = i;
    }
  }
  return idx;
}

function albumArtistOf(album: AnnualReportAlbumItem): string {
  return album.artist ?? '';
}

export function buildAnnualReportPages(report: AnnualReport): AnnualPageModel[] {
  const pages: AnnualPageModel[] = [];
  const tz: number = report.timezoneOffsetMinutes;
  const hasListening: boolean = report.totals.listenMs > 0;

  // 1. 封面
  const cover: AnnualPageModel = newPage('cover', 'BOOKDOCK · 年度报告', '');
  cover.coverYear = report.year;
  cover.coverSubtitle = hasListening ? '你的阅读，这一年' : '这一年还没有阅读记录';
  cover.footnote = `生成于 ${annualFormatDateTime(report.generatedAt, tz)}`;
  pages.push(cover);

  // 2. 总量
  if (hasListening) {
    const totals: AnnualPageModel = newPage('totals', '这一年', `你一共读了 ${annualFormatDuration(report.totals.listenMs)}`);
    totals.narrative = `相当于连续阅读 ${Math.round((report.totals.listenMs / 86400000) * 10) / 10} 天。`;
    totals.hasStats = true;
    const statActive: AnnualStatItem = { value: `${report.totals.activeDays}`, label: '活跃天数' };
    const statBooks: AnnualStatItem = { value: `${report.totals.distinctTracks}`, label: '书籍' };
    const statSegments: AnnualStatItem = { value: `${report.totals.segments}`, label: '阅读片段' };
    totals.stats = [statActive, statBooks, statSegments];
    pages.push(totals);
  }

  // 3. 月度
  const monthlyValues: number[] = report.monthly.map((m: AnnualReportMonthlyItem): number => m.listenMs);
  if (anyAboveZero(monthlyValues)) {
    const peak: number = maxIndexOf(monthlyValues);
    const page: AnnualPageModel = newPage('monthly', '月度分布', `阅读高峰在 ${peak + 1} 月`);
    page.narrative = `这个月你一共读了 ${annualFormatDuration(monthlyValues[peak])}。`;
    page.hasBars = true;
    page.bars = {
      values: monthlyValues,
      labels: report.monthly.map((m: AnnualReportMonthlyItem): string => `${m.month + 1}月`),
      highlightIndex: peak,
      labelStep: 1
    };
    pages.push(page);
  }

  // 4. 时段
  const hourlyValues: number[] = report.hourly.map((h: AnnualReportHourlyItem): number => h.listenMs);
  if (anyAboveZero(hourlyValues)) {
    const peak: number = maxIndexOf(hourlyValues);
    const page: AnnualPageModel = newPage('hourly', '时段分布', `最常在 ${peak} 点阅读`);
    page.narrative = `这个时段累计 ${annualFormatDuration(hourlyValues[peak])}。`;
    page.hasBars = true;
    page.bars = {
      values: hourlyValues,
      labels: report.hourly.map((h: AnnualReportHourlyItem): string => `${h.hour}`),
      highlightIndex: peak,
      labelStep: 6
    };
    pages.push(page);
  }

  // 5. 星期
  const weekdayValues: number[] = report.weekday.map((w: AnnualReportWeekdayItem): number => w.listenMs);
  if (anyAboveZero(weekdayValues)) {
    const peak: number = maxIndexOf(weekdayValues);
    const page: AnnualPageModel = newPage('weekday', '星期分布', `${WEEKDAY_NAMES[peak]}读得最多`);
    page.narrative = `${WEEKDAY_NAMES[peak]}累计 ${annualFormatDuration(weekdayValues[peak])}。`;
    page.hasHbars = true;
    page.hbars = report.weekday.map((w: AnnualReportWeekdayItem): AnnualHBarModel => {
      const row: AnnualHBarModel = {
        label: WEEKDAY_NAMES[w.weekday] ?? `周${w.weekday}`,
        value: w.listenMs,
        valueText: annualFormatDuration(w.listenMs)
      };
      return row;
    });
    pages.push(page);
  }

  // 6. 书单榜
  if (report.topAlbums.length > 0) {
    const legacyOnly: boolean = report.dataSource === 'legacy';
    const page: AnnualPageModel = newPage('topAlbums', '书单榜', legacyOnly ? '常读的书单' : '最常读的书单');
    page.narrative = '总有些书单，陪你走了很远。';
    page.hasRanks = true;
    page.ranks = report.topAlbums.slice(0, 6).map((a: AnnualReportAlbumItem): AnnualRankRow => {
      const row: AnnualRankRow = {
        title: a.name,
        subtitle: albumArtistOf(a),
        right: `${annualToMinutes(a.listenMs)} 分钟`,
        cover: a.cover ?? '',
        showIndex: true,
        roundCover: false
      };
      return row;
    });
    pages.push(page);
  }

  // 7. 作者榜
  if (report.topArtists.length > 0) {
    const legacyOnly: boolean = report.dataSource === 'legacy';
    const page: AnnualPageModel = newPage('topArtists', '作者榜', legacyOnly ? '常读的作者' : '最常读的作者');
    if (!legacyOnly) {
      page.narrative = '这些名字，构成了你的这一年。';
    } else {
      page.footnote = '历史数据来自阅读会话，作者次数不代表完整阅读遍数。';
    }
    page.hasRanks = true;
    page.ranks = report.topArtists.slice(0, 6).map((a: AnnualReportArtistItem): AnnualRankRow => {
      const row: AnnualRankRow = {
        title: a.name,
        subtitle: `${annualFormatDuration(a.listenMs ?? 0)} · ${a.distinctTracks} 本`,
        right: legacyOnly ? '' : `${a.plays} 段`,
        cover: a.avatar ?? '',
        showIndex: !legacyOnly,
        roundCover: true
      };
      return row;
    });
    pages.push(page);
  }

  // 8. 书籍榜
  if (report.topTracks.length > 0) {
    const unordered: boolean = report.tracksUnordered;
    const page: AnnualPageModel = newPage('topTracks', '书籍榜', unordered ? '常读的书' : '最常读的书');
    if (unordered) {
      page.footnote = '顺序不代表阅读次数。';
    } else {
      page.narrative = '翻得最多的那几本，值得再读一遍。';
    }
    page.hasRanks = true;
    page.ranks = report.topTracks.slice(0, 6).map((t: AnnualReportTrackItem): AnnualRankRow => {
      const row: AnnualRankRow = {
        title: t.name,
        subtitle: t.artist ?? '',
        right: `${annualToMinutes(t.listenMs ?? 0)} 分钟`,
        cover: t.cover ?? '',
        showIndex: !unordered,
        roundCover: false
      };
      return row;
    });
    pages.push(page);
  }

  // 9. 构成
  if (report.byType.length > 0) {
    const page: AnnualPageModel = newPage('composition', '阅读构成', '阅读与听书，都是你的故事');
    page.narrative = `共阅读 ${report.totals.distinctTracks} 本书，跨越 ${report.totals.activeDays} 天。`;
    page.hasHbars = true;
    page.hbars = report.byType.map((t: AnnualReportTypeItem): AnnualHBarModel => {
      const row: AnnualHBarModel = {
        label: typeLabel(t.type),
        value: t.listenMs,
        valueText: annualFormatDuration(t.listenMs)
      };
      return row;
    });
    page.hasDevices = report.byDevice.length > 0;
    page.devices = report.byDevice.slice(0, 4).map((d: AnnualReportDeviceItem): string => `${d.deviceName} · ${d.plays} 条记录`);
    pages.push(page);
  }

  // 10. 年度之最
  const highlights: AnnualHighlightModel[] = [];
  if (report.extremes.firstAlbum !== null) {
    const firstAlbum: AnnualReportAlbumItem = report.extremes.firstAlbum;
    const h: AnnualHighlightModel = {
      label: '第一本书单',
      title: firstAlbum.name,
      description: `从 ${annualFormatDateTime(firstAlbum.firstListenedAt, tz)} 开始`
    };
    highlights.push(h);
  }
  if (report.extremes.latestNightTrack !== null) {
    const night: AnnualReportTrackItem = report.extremes.latestNightTrack;
    const h: AnnualHighlightModel = {
      label: '最晚的深夜',
      title: night.name,
      description: `在 ${annualFormatDateTime(night.lastPlayedAt, tz)} 读到深夜`
    };
    highlights.push(h);
  }
  if (report.extremes.earliestMorningTrack !== null) {
    const morning: AnnualReportTrackItem = report.extremes.earliestMorningTrack;
    const h: AnnualHighlightModel = {
      label: '最早的清晨',
      title: morning.name,
      description: `在 ${annualFormatDateTime(morning.lastPlayedAt, tz)} 开始阅读`
    };
    highlights.push(h);
  }
  if (highlights.length > 0) {
    const page: AnnualPageModel = newPage('extremes', '年度之最', '那些特别的时间');
    page.narrative = '有些书，遇见的时机刚刚好。';
    page.hasHighlights = true;
    page.highlights = highlights;
    pages.push(page);
  }

  // 11. 数据说明（永不可省略）
  const notesPage: AnnualPageModel = newPage('notes', '数据说明', '关于这份报告');
  notesPage.hasNotes = true;
  notesPage.notes = report.notes.length > 0 ? report.notes : ['本年度暂无阅读数据。'];
  const from: string | null = report.coverage.listen.from;
  const to: string | null = report.coverage.listen.to;
  const rangeText: string = (from !== null || to !== null)
    ? `${annualFormatDateTime(from, tz)} ~ ${annualFormatDateTime(to, tz)}`
    : '本年度暂无记录';
  notesPage.footnote = `数据覆盖：${rangeText} · 仅统计 BookDock 原生书库`;
  notesPage.hasCopyright = true;
  notesPage.copyrightNotice = '本报告数据归原权利人所有，仅供个人回顾使用。';
  pages.push(notesPage);

  return pages;
}
