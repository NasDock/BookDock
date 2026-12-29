import type { AnnualReport } from '@bookdock/api-client';

export interface RankRowData {
  title: string;
  subtitle: string | null;
  right: string | null;
  cover: string | null;
  showCover: boolean;
  showIndex: boolean;
  roundCover: boolean;
}

export interface ReportPage {
  key: string;
  kicker: string;
  title: string;
  narrative?: string;
  footnote?: string;
  coverYear?: number;
  coverSubtitle?: string;
  stats?: { value: string; label: string }[];
  bars?: {
    values: number[];
    labels: string[];
    highlightIndex: number;
    labelStep: number;
  };
  hbars?: { label: string; value: number; valueText: string }[];
  ranks?: RankRowData[];
  devices?: { name: string; value: string }[];
  highlights?: { label: string; title: string; description: string }[];
  notes?: string[];
  copyrightNotice?: string;
}

const WEEKDAY_NAMES = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

function pad2(n: number): string {
  return n < 10 ? `0${n}` : `${n}`;
}

/** 一律按报告时区偏移后使用 UTC getter，禁止用设备本地时区。 */
export function formatDateTime(iso: string | null | undefined, tzOffsetMinutes: number): string {
  if (!iso) return '—';
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '—';
  const d = new Date(t + tzOffsetMinutes * 60_000);
  return `${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`;
}

export function toMinutes(ms: number): number {
  return Math.max(1, Math.round(ms / 60_000));
}

/** 「X 分钟」/「X 小时」/「X 小时 Y 分钟」 */
export function formatDuration(ms: number): string {
  const totalMins = Math.max(1, Math.round(ms / 60_000));
  if (totalMins < 60) return `${totalMins} 分钟`;
  const hours = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  return mins === 0 ? `${hours} 小时` : `${hours} 小时 ${mins} 分钟`;
}

function typeLabel(type: string): string {
  if (type === 'AUDIOBOOK') return '听书';
  if (type === 'READING') return '阅读';
  return type;
}

function anyAboveZero(values: number[]): boolean {
  return values.some((v) => v > 0);
}

function maxIndex(values: number[]): number {
  let idx = 0;
  let max = -Infinity;
  values.forEach((v, i) => {
    if (v > max) {
      max = v;
      idx = i;
    }
  });
  return idx;
}

/**
 * 数据模型 → 页面描述符（纯函数，不碰 UI 库）。
 * 页面顺序与空维度跳过规则见设计文档 7.2；BookDock 将曲目/专辑/艺人映射为书籍/书单/作者。
 */
export function buildReportPages(report: AnnualReport): ReportPage[] {
  const pages: ReportPage[] = [];
  const tz = report.timezoneOffsetMinutes;
  const hasListening = report.totals.listenMs > 0;

  // 1. 封面
  pages.push({
    key: 'cover',
    kicker: 'BOOKDOCK · 年度报告',
    title: '',
    coverYear: report.year,
    coverSubtitle: hasListening ? '你的阅读，这一年' : '这一年还没有阅读记录',
    footnote: `生成于 ${formatDateTime(report.generatedAt, tz)}`,
  });

  // 2. 总量
  if (hasListening) {
    pages.push({
      key: 'totals',
      kicker: '这一年',
      title: `你一共读了 ${formatDuration(report.totals.listenMs)}`,
      narrative: `相当于连续阅读 ${Math.round((report.totals.listenMs / 86_400_000) * 10) / 10} 天。`,
      stats: [
        { value: String(report.totals.activeDays), label: '活跃天数' },
        { value: String(report.totals.distinctTracks), label: '书籍' },
        { value: String(report.totals.segments), label: '阅读片段' },
      ],
    });
  }

  // 3. 月度
  const monthlyValues = report.monthly.map((m) => m.listenMs);
  if (anyAboveZero(monthlyValues)) {
    const peak = maxIndex(monthlyValues);
    pages.push({
      key: 'monthly',
      kicker: '月度分布',
      title: `阅读高峰在 ${peak + 1} 月`,
      narrative: `这个月你一共读了 ${formatDuration(monthlyValues[peak])}。`,
      bars: {
        values: monthlyValues,
        labels: report.monthly.map((m) => `${m.month + 1}月`),
        highlightIndex: peak,
        labelStep: 1,
      },
    });
  }

  // 4. 时段
  const hourlyValues = report.hourly.map((h) => h.listenMs);
  if (anyAboveZero(hourlyValues)) {
    const peak = maxIndex(hourlyValues);
    pages.push({
      key: 'hourly',
      kicker: '时段分布',
      title: `最常在 ${peak} 点阅读`,
      narrative: `这个时段累计 ${formatDuration(hourlyValues[peak])}。`,
      bars: {
        values: hourlyValues,
        labels: report.hourly.map((h) => `${h.hour}`),
        highlightIndex: peak,
        labelStep: 6,
      },
    });
  }

  // 5. 星期
  const weekdayValues = report.weekday.map((w) => w.listenMs);
  if (anyAboveZero(weekdayValues)) {
    const peak = maxIndex(weekdayValues);
    pages.push({
      key: 'weekday',
      kicker: '星期分布',
      title: `${WEEKDAY_NAMES[peak]}读得最多`,
      narrative: `${WEEKDAY_NAMES[peak]}累计 ${formatDuration(weekdayValues[peak])}。`,
      hbars: report.weekday.map((w) => ({
        label: WEEKDAY_NAMES[w.weekday] || `周${w.weekday}`,
        value: w.listenMs,
        valueText: formatDuration(w.listenMs),
      })),
    });
  }

  // 6. 书单榜
  if (report.topAlbums.length > 0) {
    const legacyOnly = report.dataSource === 'legacy';
    pages.push({
      key: 'topAlbums',
      kicker: '书单榜',
      title: legacyOnly ? '常读的书单' : '最常读的书单',
      narrative: '总有些书单，陪你走了很远。',
      ranks: report.topAlbums.slice(0, 6).map((a) => ({
        title: a.name,
        subtitle: a.artist,
        right: `${toMinutes(a.listenMs)} 分钟`,
        cover: a.cover,
        showCover: true,
        showIndex: true,
        roundCover: false,
      })),
    });
  }

  // 7. 作者榜
  if (report.topArtists.length > 0) {
    const legacyOnly = report.dataSource === 'legacy';
    pages.push({
      key: 'topArtists',
      kicker: '作者榜',
      title: legacyOnly ? '常读的作者' : '最常读的作者',
      narrative: legacyOnly ? undefined : '这些名字，构成了你的这一年。',
      footnote: legacyOnly
        ? '历史数据来自阅读会话，作者次数不代表完整阅读遍数。'
        : undefined,
      ranks: report.topArtists.slice(0, 6).map((a) => ({
        title: a.name,
        subtitle: `${formatDuration(a.listenMs ?? 0)} · ${a.distinctTracks} 本`,
        right: legacyOnly ? null : `${a.plays} 段`,
        cover: a.avatar,
        showCover: true,
        showIndex: !legacyOnly,
        roundCover: true,
      })),
    });
  }

  // 8. 书籍榜
  if (report.topTracks.length > 0) {
    pages.push({
      key: 'topTracks',
      kicker: '书籍榜',
      title: report.tracksUnordered ? '常读的书' : '最常读的书',
      narrative: report.tracksUnordered ? undefined : '翻得最多的那几本，值得再读一遍。',
      footnote: report.tracksUnordered ? '顺序不代表阅读次数。' : undefined,
      ranks: report.topTracks.slice(0, 6).map((t) => ({
        title: t.name,
        subtitle: t.artist,
        right: `${toMinutes(t.listenMs ?? 0)} 分钟`,
        cover: t.cover,
        showCover: true,
        showIndex: !report.tracksUnordered,
        roundCover: false,
      })),
    });
  }

  // 9. 构成
  if (report.byType.length > 0) {
    pages.push({
      key: 'composition',
      kicker: '阅读构成',
      title: '阅读与听书，都是你的故事',
      narrative: `共阅读 ${report.totals.distinctTracks} 本书，跨越 ${report.totals.activeDays} 天。`,
      hbars: report.byType.map((t) => ({
        label: typeLabel(t.type),
        value: t.listenMs,
        valueText: formatDuration(t.listenMs),
      })),
      devices: report.byDevice.slice(0, 4).map((d) => ({
        name: d.deviceName || 'unknown',
        value: `${d.plays} 条记录`,
      })),
    });
  }

  // 10. 年度之最
  const highlights: { label: string; title: string; description: string }[] = [];
  const ex = report.extremes;
  if (ex.firstAlbum) {
    highlights.push({
      label: '第一本书单',
      title: ex.firstAlbum.name,
      description: `从 ${formatDateTime(ex.firstAlbum.firstListenedAt, tz)} 开始`,
    });
  }
  if (ex.latestNightTrack) {
    highlights.push({
      label: '最晚的深夜',
      title: ex.latestNightTrack.name,
      description: `在 ${formatDateTime(ex.latestNightTrack.lastPlayedAt, tz)} 读到深夜`,
    });
  }
  if (ex.earliestMorningTrack) {
    highlights.push({
      label: '最早的清晨',
      title: ex.earliestMorningTrack.name,
      description: `在 ${formatDateTime(ex.earliestMorningTrack.lastPlayedAt, tz)} 开始阅读`,
    });
  }
  if (highlights.length > 0) {
    pages.push({
      key: 'extremes',
      kicker: '年度之最',
      title: '那些特别的时间',
      narrative: '有些书，遇见的时机刚刚好。',
      highlights,
    });
  }

  // 11. 数据说明（永不可省略）
  const from = report.coverage.listen.from;
  const to = report.coverage.listen.to;
  const rangeText =
    from || to
      ? `${formatDateTime(from, tz)} ~ ${formatDateTime(to, tz)}`
      : '本年度暂无记录';
  pages.push({
    key: 'notes',
    kicker: '数据说明',
    title: '关于这份报告',
    notes:
      report.notes.length > 0 ? report.notes : ['本年度暂无阅读数据。'],
    footnote: `数据覆盖：${rangeText} · 仅统计 BookDock 原生书库`,
    copyrightNotice: '本报告数据归原权利人所有，仅供个人回顾使用。',
  });

  return pages;
}
