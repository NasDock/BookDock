#!/usr/bin/env node
/**
 * 年度报告假数据生成器（测试用）。
 *
 * 产出：
 *   - 14 本书的 SVG 封面 + 12 位作者的 SVG 头像（写入 --covers 目录）
 *   - 一整年（2026）的播放/阅读事件 JSON（写入 --out 文件），可直接批量 POST /api/play-events/batch
 *
 * 设计目标（为了验证 11 页报告的每个维度都有内容）：
 *   - 峰值月：10 月；峰值时段：22 点；峰值星期：周日
 *   - 阅读 + 听书两种 trackType 都有
 *   - 3 台设备：desktop / mobile / hm
 *   - 刻意安排的极值：1 月 1 日凌晨第一段、3 月 15 日 01:23 深夜、5 月 20 日 06:12 清晨
 *   - 全部时间按 UTC+8 生成，落库为 UTC ISO 字符串
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i].startsWith('--')) {
      out[argv[i].slice(2)] = argv[i + 1];
      i += 1;
    }
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const coversDir = args.covers;
const outFile = args.out;
if (!coversDir || !outFile) {
  console.error('usage: node generate-fake-data.mjs --covers <dir> --out <events.json>');
  process.exit(1);
}
mkdirSync(coversDir, { recursive: true });

const TZ = 480; // UTC+8
const YEAR = 2026;

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rng = mulberry32(20261229);

function pad2(n) {
  return n < 10 ? `0${n}` : `${n}`;
}
/** 本地时间（UTC+8）→ Date */
function localDate(y, m, d, hh, mm, ss = 0) {
  return new Date(Date.UTC(y, m - 1, d, hh, mm, ss) - TZ * 60_000);
}
function localDayKey(y, m, d) {
  return `${y}-${pad2(m)}-${pad2(d)}`;
}

// ── 作者 / 书单 / 书籍 ──────────────────────────────────────────
const authors = [
  { id: 'author-01', name: '刘慈欣', color: ['#1e3a8a', '#0ea5e9'], initial: '刘' },
  { id: 'author-02', name: '余华', color: ['#7c2d12', '#f97316'], initial: '余' },
  { id: 'author-03', name: '加西亚·马尔克斯', color: ['#14532d', '#22c55e'], initial: '马' },
  { id: 'author-04', name: '尤瓦尔·赫拉利', color: ['#4c1d95', '#a855f7'], initial: '赫' },
  { id: 'author-05', name: '圣埃克苏佩里', color: ['#78350f', '#f59e0b'], initial: '圣' },
  { id: 'author-06', name: '钱锺书', color: ['#831843', '#ec4899'], initial: '钱' },
  { id: 'author-07', name: '路遥', color: ['#713f12', '#eab308'], initial: '路' },
  { id: 'author-08', name: '东野圭吾', color: ['#1e293b', '#64748b'], initial: '东' },
  { id: 'author-09', name: '当年明月', color: ['#7f1d1d', '#ef4444'], initial: '当' },
  { id: 'author-10', name: '毛姆', color: ['#134e4a', '#14b8a6'], initial: '毛' },
  { id: 'author-11', name: '乔治·奥威尔', color: ['#374151', '#9ca3af'], initial: '奥' },
  { id: 'author-12', name: '史铁生', color: ['#365314', '#84cc16'], initial: '史' },
];

const collections = [
  { id: 'col-01', name: '文学经典' },
  { id: 'col-02', name: '科幻星空' },
  { id: 'col-03', name: '思想与历史' },
  { id: 'col-04', name: '悬疑推理' },
  { id: 'col-05', name: '温柔治愈' },
];

const books = [
  {
    id: 'book-01', title: '三体', lines: ['三体'], authorId: 'author-01', author: '刘慈欣',
    collectionId: 'col-02', collection: '科幻星空', weight: 16, audioProb: 0.3,
    colors: ['#0f172a', '#1d4ed8', '#38bdf8'],
  },
  {
    id: 'book-02', title: '活着', lines: ['活着'], authorId: 'author-02', author: '余华',
    collectionId: 'col-01', collection: '文学经典', weight: 12, audioProb: 0.12,
    colors: ['#7f1d1d', '#c2410c', '#fbbf24'],
  },
  {
    id: 'book-03', title: '百年孤独', lines: ['百年', '孤独'], authorId: 'author-03', author: '加西亚·马尔克斯',
    collectionId: 'col-01', collection: '文学经典', weight: 10, audioProb: 0.15,
    colors: ['#14532d', '#15803d', '#facc15'],
  },
  {
    id: 'book-04', title: '人类简史', lines: ['人类', '简史'], authorId: 'author-04', author: '尤瓦尔·赫拉利',
    collectionId: 'col-03', collection: '思想与历史', weight: 11, audioProb: 0.85,
    colors: ['#3b0764', '#7e22ce', '#f0abfc'],
  },
  {
    id: 'book-05', title: '小王子', lines: ['小王', '子'], authorId: 'author-05', author: '圣埃克苏佩里',
    collectionId: 'col-05', collection: '温柔治愈', weight: 8, audioProb: 0.25,
    colors: ['#78350f', '#d97706', '#fef3c7'],
  },
  {
    id: 'book-06', title: '围城', lines: ['围城'], authorId: 'author-06', author: '钱锺书',
    collectionId: 'col-01', collection: '文学经典', weight: 7, audioProb: 0.1,
    colors: ['#831843', '#be185d', '#fbcfe8'],
  },
  {
    id: 'book-07', title: '平凡的世界', lines: ['平凡', '的', '世界'], authorId: 'author-07', author: '路遥',
    collectionId: 'col-01', collection: '文学经典', weight: 9, audioProb: 0.4,
    colors: ['#713f12', '#a16207', '#fde68a'],
  },
  {
    id: 'book-08', title: '白夜行', lines: ['白夜', '行'], authorId: 'author-08', author: '东野圭吾',
    collectionId: 'col-04', collection: '悬疑推理', weight: 9, audioProb: 0.35,
    colors: ['#0f172a', '#334155', '#cbd5e1'],
  },
  {
    id: 'book-09', title: '明朝那些事儿', lines: ['明朝', '那些', '事儿'], authorId: 'author-09', author: '当年明月',
    collectionId: 'col-03', collection: '思想与历史', weight: 12, audioProb: 0.9,
    colors: ['#7f1d1d', '#b91c1c', '#fca5a5'],
  },
  {
    id: 'book-10', title: '月亮与六便士', lines: ['月亮', '与', '六便士'], authorId: 'author-10', author: '毛姆',
    collectionId: 'col-01', collection: '文学经典', weight: 6, audioProb: 0.1,
    colors: ['#134e4a', '#0f766e', '#99f6e4'],
  },
  {
    id: 'book-11', title: '1984', lines: ['1984'], authorId: 'author-11', author: '乔治·奥威尔',
    collectionId: 'col-02', collection: '科幻星空', weight: 5, audioProb: 0.2,
    colors: ['#111827', '#374151', '#e5e7eb'],
  },
  {
    id: 'book-12', title: '我与地坛', lines: ['我与', '地坛'], authorId: 'author-12', author: '史铁生',
    collectionId: 'col-05', collection: '温柔治愈', weight: 6, audioProb: 0.2,
    colors: ['#365314', '#4d7c0f', '#d9f99d'],
  },
  {
    id: 'book-13', title: '三体II·黑暗森林', lines: ['三体II', '黑暗', '森林'], authorId: 'author-01', author: '刘慈欣',
    collectionId: 'col-02', collection: '科幻星空', weight: 8, audioProb: 0.25,
    colors: ['#020617', '#0f766e', '#5eead4'],
  },
  {
    id: 'book-14', title: '解忧杂货店', lines: ['解忧', '杂货', '店'], authorId: 'author-08', author: '东野圭吾',
    collectionId: 'col-05', collection: '温柔治愈', weight: 8, audioProb: 0.9,
    colors: ['#4a044e', '#a21caf', '#f5d0fe'],
  },
];

// ── 生成 SVG 封面 / 头像 ─────────────────────────────────────────
function escapeXml(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function coverSvg(book, idx) {
  const [c1, c2, c3] = book.colors;
  const lineH = 64;
  const startY = 168 - ((book.lines.length - 1) * lineH) / 2;
  const lines = book.lines
    .map((line, i) => `<text x="160" y="${startY + i * lineH}" text-anchor="middle" font-size="52" font-weight="900" fill="${c3}" font-family="PingFang SC, Hiragino Sans GB, STHeiti, sans-serif">${escapeXml(line)}</text>`)
    .join('\n  ');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="440" viewBox="0 0 320 440">
  <defs>
    <linearGradient id="g${idx}" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="${c1}"/>
      <stop offset="100%" stop-color="${c2}"/>
    </linearGradient>
  </defs>
  <rect width="320" height="440" rx="10" fill="url(#g${idx})"/>
  <circle cx="270" cy="70" r="120" fill="${c3}" opacity="0.10"/>
  <circle cx="40" cy="390" r="90" fill="${c3}" opacity="0.08"/>
  <rect x="18" y="18" width="284" height="404" rx="6" fill="none" stroke="${c3}" stroke-opacity="0.35" stroke-width="1.5"/>
  ${lines}
  <line x1="90" y1="330" x2="230" y2="330" stroke="${c3}" stroke-opacity="0.5" stroke-width="1.5"/>
  <text x="160" y="366" text-anchor="middle" font-size="20" fill="${c3}" opacity="0.9" font-family="PingFang SC, Hiragino Sans GB, STHeiti, sans-serif">${escapeXml(book.author)}</text>
  <text x="160" y="402" text-anchor="middle" font-size="12" fill="${c3}" opacity="0.55" letter-spacing="2" font-family="Helvetica, Arial, sans-serif">BOOKDOCK LIBRARY</text>
</svg>`;
}

function avatarSvg(author, idx) {
  const [c1, c2] = author.color;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200" viewBox="0 0 200 200">
  <defs>
    <linearGradient id="a${idx}" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="${c1}"/>
      <stop offset="100%" stop-color="${c2}"/>
    </linearGradient>
  </defs>
  <rect width="200" height="200" fill="url(#a${idx})"/>
  <text x="100" y="128" text-anchor="middle" font-size="92" font-weight="800" fill="#ffffff" opacity="0.92" font-family="PingFang SC, Hiragino Sans GB, STHeiti, sans-serif">${escapeXml(author.initial)}</text>
</svg>`;
}

books.forEach((b, i) => {
  b.cover = `/covers/${b.id}.svg`;
  writeFileSync(join(coversDir, `${b.id}.svg`), coverSvg(b, i), 'utf8');
});
authors.forEach((a, i) => {
  a.avatar = `/covers/${a.id}.svg`;
  writeFileSync(join(coversDir, `${a.id}.svg`), avatarSvg(a, i), 'utf8');
});

// ── 事件生成 ───────────────────────────────────────────────────
const devices = [
  { deviceId: 'dev-desktop-a1b2', deviceName: 'BookDock Desktop #a1b2', platform: 'darwin', clientType: 'desktop', clientWeight: 0.55 },
  { deviceId: 'dev-mobile-9f3c', deviceName: 'BookDock Mobile #9f3c', platform: 'android', clientType: 'mobile', clientWeight: 0.35 },
  { deviceId: 'dev-hm-7d21', deviceName: 'BookDock Harmony #7d21', platform: 'harmony', clientType: 'hm', clientWeight: 0.1 },
];

const monthWeights = [1.0, 1.15, 0.9, 0.95, 1.05, 0.55, 1.1, 1.0, 0.9, 1.6, 1.0, 0.85];
const weekdayWeights = [1.4, 0.8, 0.85, 0.9, 0.85, 0.95, 1.25]; // 0=周日
// [hour, weight, avgMinutes]
// 随机事件避开 0/1/6 点，保证「最晚深夜 01:23」「最早清晨 06:12」两个极值由手工事件稳定拿下
const hourProfile = [
  [7, 0.35, 25],
  [8, 1.15, 32],
  [9, 0.35, 25],
  [12, 0.6, 30],
  [13, 1.05, 35],
  [14, 0.25, 25],
  [18, 0.5, 30],
  [20, 0.7, 35],
  [21, 1.05, 40],
  [22, 1.6, 45],
  [23, 0.75, 30],
];

function pickWeighted(items, weightOf) {
  const total = items.reduce((s, it) => s + weightOf(it), 0);
  let r = rng() * total;
  for (const it of items) {
    r -= weightOf(it);
    if (r <= 0) return it;
  }
  return items[items.length - 1];
}

function pickBook() {
  return pickWeighted(books, (b) => b.weight);
}
function pickDevice() {
  return pickWeighted(devices, (d) => d.clientWeight);
}
function pickHour() {
  return pickWeighted(hourProfile, (h) => h[1]);
}

const events = [];
let seq = 0;

function makeEvent({ y, m, d, hh, mm, ss = 0, book, device, trackType, minutes, forceStart, forceEnd }) {
  seq += 1;
  const startedAt = localDate(y, m, d, hh, mm, ss);
  const playedMs = minutes * 60_000;
  const endedAt = new Date(startedAt.getTime() + playedMs);
  const progressStart = forceStart ?? (rng() < 0.3 ? 0 : Math.floor(rng() * 65));
  let progressEnd;
  if (forceEnd !== undefined) {
    progressEnd = forceEnd;
  } else {
    progressEnd = Math.min(100, progressStart + Math.max(2, Math.round(minutes * 0.62)));
  }
  const doc = {
    eventUuid: `seed-${YEAR}-${String(seq).padStart(4, '0')}`,
    trackId: book.id,
    albumId: book.collectionId,
    artistId: book.authorId,
    trackName: book.title,
    artistName: book.author,
    albumName: book.collection,
    trackType: trackType ?? (rng() < book.audioProb ? 'AUDIOBOOK' : 'READING'),
    duration: 100,
    cover: book.cover,
    playedMs,
    startedAt: startedAt.toISOString(),
    endedAt: endedAt.toISOString(),
    progressStart,
    progressEnd,
    completed: progressEnd >= 95,
    deviceId: device.deviceId,
    deviceName: device.deviceName,
    platform: device.platform,
    clientType: device.clientType,
    source: 'bookdock',
    isSyncMode: false,
  };
  events.push(doc);
  return doc;
}

const bookById = Object.fromEntries(books.map((b) => [b.id, b]));
const desktop = devices[0];
const mobile = devices[1];
const hm = devices[2];

// 极值事件（先放，确保时间点准确）
// 1) 1 月 1 日凌晨 00:35，第一段（本地时间，仍属 2026 年）
makeEvent({ y: 2026, m: 1, d: 1, hh: 0, mm: 35, book: bookById['book-02'], device: mobile, trackType: 'READING', minutes: 38, forceStart: 0, forceEnd: 6 });
// 2) 3 月 15 日 01:23，全年最晚的深夜
makeEvent({ y: 2026, m: 3, d: 15, hh: 1, mm: 23, book: bookById['book-01'], device: desktop, trackType: 'READING', minutes: 47, forceStart: 34, forceEnd: 62 });
// 3) 5 月 20 日 06:12，全年最早的清晨
makeEvent({ y: 2026, m: 5, d: 20, hh: 6, mm: 12, book: bookById['book-12'], device: desktop, trackType: 'READING', minutes: 31, forceStart: 12, forceEnd: 30 });
// 4) 10 月 2 日 23:40，国庆长假深夜读《三体II》
makeEvent({ y: 2026, m: 10, d: 2, hh: 23, mm: 40, book: bookById['book-13'], device: desktop, trackType: 'READING', minutes: 52, forceStart: 40, forceEnd: 96 });
// 5) 12 月 31 日 22:50，跨年前最后一段（完整读完《活着》）
makeEvent({ y: 2026, m: 12, d: 31, hh: 22, mm: 50, book: bookById['book-02'], device: desktop, trackType: 'AUDIOBOOK', minutes: 44, forceStart: 88, forceEnd: 100 });

const forcedDays = new Set(['2026-01-01', '2026-03-15', '2026-05-20', '2026-10-02', '2026-12-31']);

for (let month = 1; month <= 12; month += 1) {
  const daysInMonth = new Date(Date.UTC(YEAR, month, 0)).getUTCDate();
  for (let day = 1; day <= daysInMonth; day += 1) {
    const key = localDayKey(YEAR, month, day);
    const weekday = new Date(Date.UTC(YEAR, month - 1, day)).getUTCDay();
    const p = 0.4 * monthWeights[month - 1] * weekdayWeights[weekday];
    if (rng() > p) continue;

    // 1~3 段
    const r = rng();
    const segments = r < 0.38 ? 1 : r < 0.78 ? 2 : 3;
    const usedHours = new Set();
    for (let s = 0; s < segments; s += 1) {
      const [hour, , avgMinutes] = pickHour();
      if (usedHours.has(hour)) continue;
      usedHours.add(hour);
      const minute = Math.floor(rng() * 60);
      const minutes = Math.max(8, Math.round(avgMinutes * (0.6 + rng() * 0.8)));
      const book = pickBook();
      const device = pickDevice();
      makeEvent({ y: YEAR, m: month, d: day, hh: hour, mm: minute, book, device, minutes });
    }
  }
}

events.sort((a, b) => a.startedAt.localeCompare(b.startedAt));

// 统计摘要
const totalMs = events.reduce((s, e) => s + e.playedMs, 0);
const days = new Set(events.map((e) => e.startedAt.slice(0, 10)));
console.error(`[fake-data] events=${events.length} books=${books.length} authors=${authors.length} collections=${collections.length}`);
console.error(`[fake-data] totalHours=${(totalMs / 3_600_000).toFixed(1)} activeDays≈${days.size}`);

writeFileSync(outFile, JSON.stringify(events, null, 2), 'utf8');
// 附带输出作者表与书单表，供 E2E 脚本直接写入测试库
writeFileSync(
  outFile.replace(/\.json$/, '.meta.json'),
  JSON.stringify({ authors, collections, books: books.map(({ weight, audioProb, colors, lines, ...rest }) => rest) }, null, 2),
  'utf8',
);
console.error(`[fake-data] wrote ${outFile}`);
