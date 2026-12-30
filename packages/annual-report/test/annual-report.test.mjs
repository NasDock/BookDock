import test from 'node:test';
import assert from 'node:assert/strict';
import { buildReportPages, formatDuration, toMinutes, formatDateTime } from '../src/buildReportPages.ts';
import { PlayEventRecorder, QUEUE_KEY, DRAFT_KEY } from '../src/playEventRecorder.ts';

function baseReport(overrides = {}) {
  return {
    year: 2026,
    generatedAt: '2026-12-31T16:00:00.000Z',
    timezoneOffsetMinutes: 480,
    dataSource: 'playEvent',
    notes: ['说明一', '说明二'],
    coverage: {
      listen: { from: '2026-01-01T00:00:00.000Z', to: '2026-12-01T00:00:00.000Z', rows: 10, activeDays: 5 },
      track: { from: '2026-01-01T00:00:00.000Z', to: '2026-12-01T00:00:00.000Z', rows: 10, activeDays: 5 },
    },
    totals: {
      listenMs: 3_900_000,
      listenHours: 1.08,
      segments: 12,
      activeDays: 5,
      distinctAlbums: 2,
      distinctArtists: 3,
      distinctTracks: 4,
      completedCount: 2,
    },
    monthly: Array.from({ length: 12 }, (_, month) => ({ month, listenMs: month === 2 ? 3_000_000 : 100_000, activeDays: month === 2 ? 2 : 1 })),
    hourly: Array.from({ length: 24 }, (_, hour) => ({ hour, listenMs: hour === 21 ? 2_000_000 : 100_000 })),
    weekday: Array.from({ length: 7 }, (_, weekday) => ({ weekday, listenMs: weekday === 3 ? 2_000_000 : 100_000, activeDays: 1 })),
    topAlbums: [{ albumId: 'c1', name: '书单甲', artist: '作者甲', cover: null, type: 'READING', listenMs: 3_600_000, plays: 3, firstListenedAt: '2026-01-01T00:00:00.000Z', lastListenedAt: '2026-03-01T00:00:00.000Z' }],
    topArtists: [{ artistId: 'a1', name: '作者甲', avatar: '/a.jpg', plays: 3, completedCount: 1, distinctTracks: 2, listenMs: 3_600_000 }],
    topTracks: Array.from({ length: 8 }, (_, i) => ({
      trackId: `b${i}`,
      name: `书 ${i + 1}`,
      artist: '作者甲',
      album: '书单甲',
      cover: null,
      type: 'READING',
      duration: 100,
      plays: 8 - i,
      completedCount: 0,
      listenMs: (8 - i) * 600_000,
      lastPlayedAt: '2026-03-01T00:00:00.000Z',
    })),
    tracksUnordered: false,
    byType: [
      { type: 'READING', listenMs: 3_000_000, plays: 9 },
      { type: 'AUDIOBOOK', listenMs: 900_000, plays: 3 },
    ],
    byDevice: [{ deviceName: 'MacBook', plays: 8, completedCount: 2, listenMs: 3_000_000 }],
    extremes: {
      firstAlbum: { albumId: 'c1', name: '书单甲', artist: '作者甲', cover: null, type: 'READING', listenMs: 3_600_000, plays: 3, firstListenedAt: '2026-01-01T00:00:00.000Z', lastListenedAt: '2026-03-01T00:00:00.000Z' },
      latestNightTrack: { trackId: 'b1', name: '深夜书', artist: '作者乙', album: null, cover: null, type: 'READING', duration: null, plays: 1, completedCount: 0, listenMs: 600_000, lastPlayedAt: '2026-02-01T18:30:00.000Z' },
      earliestMorningTrack: { trackId: 'b2', name: '清晨书', artist: '作者丙', album: null, cover: null, type: 'READING', duration: null, plays: 1, completedCount: 0, listenMs: 600_000, lastPlayedAt: '2026-02-02T23:10:00.000Z' },
    },
    ...overrides,
  };
}

test('buildReportPages 完整报告按 11 页顺序生成，榜单最多 6 条', () => {
  const pages = buildReportPages(baseReport());
  assert.deepEqual(pages.map((p) => p.key), [
    'cover', 'totals', 'monthly', 'hourly', 'weekday', 'topAlbums', 'topArtists', 'topTracks', 'composition', 'extremes', 'notes',
  ]);
  assert.equal(pages[0].coverYear, 2026);
  assert.equal(pages[0].title, '');
  assert.equal(pages[0].coverSubtitle, '你的阅读，这一年');
  const tracks = pages.find((p) => p.key === 'topTracks');
  assert.equal(tracks.ranks.length, 6);
  assert.equal(tracks.ranks[0].title, '书 1');
  assert.equal(tracks.ranks[0].showIndex, true);
  const artists = pages.find((p) => p.key === 'topArtists');
  assert.equal(artists.ranks[0].roundCover, true);
  const composition = pages.find((p) => p.key === 'composition');
  assert.equal(composition.hbars[0].label, '阅读');
  assert.equal(composition.devices[0].value, '8 条记录');
  const extremes = pages.find((p) => p.key === 'extremes');
  assert.equal(extremes.highlights.length, 3);
  // 2026-02-02T23:10Z => 东八区 02-03 07:10
  assert.ok(extremes.highlights[2].description.includes('02-03 07:10'));
  const notes = pages[pages.length - 1];
  assert.deepEqual(notes.notes, ['说明一', '说明二']);
  assert.ok(notes.copyrightNotice.includes('仅供个人回顾'));
});

test('buildReportPages 空记录只保留封面与说明页；无图例时使用兜底句', () => {
  const pages = buildReportPages(baseReport({
    notes: [],
    totals: { ...baseReport().totals, listenMs: 0, segments: 0, activeDays: 0 },
    monthly: baseReport().monthly.map((m) => ({ ...m, listenMs: 0, activeDays: 0 })),
    hourly: baseReport().hourly.map((h) => ({ ...h, listenMs: 0 })),
    weekday: baseReport().weekday.map((w) => ({ ...w, listenMs: 0, activeDays: 0 })),
    topAlbums: [],
    topArtists: [],
    topTracks: [],
    byType: [],
    byDevice: [],
    extremes: { firstAlbum: null, latestNightTrack: null, earliestMorningTrack: null },
  }));
  assert.deepEqual(pages.map((p) => p.key), ['cover', 'notes']);
  assert.equal(pages[0].coverSubtitle, '这一年还没有阅读记录');
  assert.deepEqual(pages[1].notes, ['本年度暂无阅读数据。']);
});

test('legacy 下作者榜隐藏名次并带脚注，tracksUnordered 时书籍榜不显示名次', () => {
  const pages = buildReportPages(baseReport({ dataSource: 'legacy', tracksUnordered: true }));
  const artists = pages.find((p) => p.key === 'topArtists');
  assert.equal(artists.ranks[0].showIndex, false);
  assert.ok(artists.footnote.includes('阅读会话'));
  const tracks = pages.find((p) => p.key === 'topTracks');
  assert.equal(tracks.ranks[0].showIndex, false);
  assert.equal(tracks.footnote, '顺序不代表阅读次数。');
});

test('格式化与按时区换算', () => {
  assert.equal(formatDuration(30_000), '1 分钟');
  assert.equal(formatDuration(3_600_000), '1 小时');
  assert.equal(formatDuration(3_900_000), '1 小时 5 分钟');
  assert.equal(toMinutes(30_000), 1);
  assert.equal(toMinutes(125_000), 2);
  assert.equal(formatDateTime('2026-02-02T23:10:00.000Z', 480), '02-03 07:10');
  assert.equal(formatDateTime('2026-02-02T23:10:00.000Z', 0), '02-02 23:10');
});

function createHarness() {
  let now = 1_700_000_000_000;
  let seq = 0;
  const store = new Map();
  const sent = [];
  let fail = false;
  const recorder = new PlayEventRecorder();
  recorder.configure({
    now: () => now,
    uuid: () => `uuid-${++seq}`,
    storage: {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => { store.set(k, v); },
      removeItem: (k) => { store.delete(k); },
    },
    send: async (events) => {
      if (fail) return { success: false, error: 'boom' };
      sent.push(...events);
      return { success: true, data: { accepted: events.length, duplicated: 0, rejected: 0, deviceDowngraded: 0, errors: [] } };
    },
  });
  return {
    recorder,
    store,
    sent,
    advance: (ms) => { now += ms; },
    setFail: (v) => { fail = v; },
  };
}

const TRACK = {
  trackId: 'book-1',
  trackName: '书 1',
  artistName: '作者',
  albumName: '书单',
  artistId: 'a1',
  albumId: 'c1',
  trackType: 'READING',
  duration: 100,
};

test('PlayEventRecorder: tick 累计、暂停 ≤30s 续同一段、超时另起新段', async () => {
  const h = createHarness();
  h.recorder.setContext({ deviceName: 'Mac', platform: 'desktop', clientType: 'desktop' });
  h.recorder.start(TRACK, 10);
  h.advance(10_000);
  h.recorder.tick(20, true);
  h.advance(5_000);
  h.recorder.pause(25);
  // 暂停期间不计时
  h.advance(20_000);
  h.recorder.resume(25);
  h.advance(4_000);
  h.recorder.tick(30, true);
  h.advance(6_000);
  h.recorder.end('exit', 40);
  assert.equal(h.recorder.getQueueLength(), 1);
  // 10s + 5s + 4s + 6s = 25s
  const q1 = JSON.parse(h.store.get(QUEUE_KEY));
  assert.equal(q1[0].playedMs, 25_000);
  assert.equal(q1[0].progressStart, 10);
  assert.equal(q1[0].progressEnd, 40);
  assert.equal(q1[0].trackId, 'book-1');
  assert.equal(q1[0].deviceName, 'Mac');
  assert.equal(q1[0].clientType, 'desktop');

  // 暂停超过 30 秒恢复 -> 旧段结算，另起新段
  h.recorder.start(TRACK, 0);
  h.advance(3_000);
  h.recorder.pause(3);
  h.advance(31_000);
  h.recorder.resume(3);
  h.advance(2_000);
  h.recorder.end('exit', 5);
  assert.equal(h.recorder.getQueueLength(), 3);
  const q2 = JSON.parse(h.store.get(QUEUE_KEY));
  assert.equal(q2[1].playedMs, 3_000);
  assert.equal(q2[2].playedMs, 2_000);
  assert.equal(q2[1].completed, false);
});

test('PlayEventRecorder: 小于 1 秒的段不入队；completed 按 95% 阈值计算', async () => {
  const h = createHarness();
  h.recorder.start(TRACK, 0);
  h.advance(500);
  h.recorder.end('exit', 0);
  assert.equal(h.recorder.getQueueLength(), 0);

  h.recorder.start(TRACK, 90);
  h.advance(3_000);
  h.recorder.end('exit', 95);
  const q = JSON.parse(h.store.get(QUEUE_KEY));
  assert.equal(q.length, 1);
  assert.equal(q[0].completed, true);
});

test('PlayEventRecorder: flush 校验 success，失败保留队列，成功后清空', async () => {
  const h = createHarness();
  h.recorder.start(TRACK, 0);
  h.advance(2_000);
  h.recorder.end('exit', 10);
  h.setFail(true);
  await h.recorder.flush();
  assert.equal(h.recorder.getQueueLength(), 1);
  assert.equal(h.sent.length, 0);
  h.setFail(false);
  await h.recorder.flush();
  assert.equal(h.recorder.getQueueLength(), 0);
  assert.equal(h.sent.length, 1);
  assert.equal(JSON.parse(h.store.get(QUEUE_KEY)).length, 0);
});

test('PlayEventRecorder: init 将草稿按最后 tick 补成事件并清空草稿', async () => {
  const h = createHarness();
  const now = 1_700_000_000_000;
  h.store.set(DRAFT_KEY, JSON.stringify({
    eventUuid: 'draft-1',
    track: TRACK,
    context: { deviceName: 'Web', clientType: 'desktop' },
    startedAtMs: now - 8_000,
    lastTickAtMs: now - 3_000,
    playedMs: 5_000,
    progressStart: 0,
    progressEnd: 20,
    pausedAtMs: null,
    lastDraftAtMs: now - 3_000,
  }));
  await h.recorder.init();
  assert.equal(h.recorder.getQueueLength(), 1);
  assert.equal(h.store.has(DRAFT_KEY), false);
  await h.recorder.flush();
  assert.equal(h.sent.length, 1);
  assert.equal(h.sent[0].eventUuid, 'draft-1');
  assert.equal(h.sent[0].playedMs, 8_000);
});
