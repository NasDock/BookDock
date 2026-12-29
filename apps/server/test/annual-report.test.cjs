'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  buildFromPlayEvents,
  buildFromLegacy,
  mergeReports,
  finalizeReport,
  localDayKey,
} = require('../dist/modules/annual-report/annual-report.builder.js');
const { normalizePlayEvent, PlayEventService } = require('../dist/modules/play-event/play-event.service.js');
const {
  clampYear,
  parseTzOffset,
  parseTopLimit,
} = require('../dist/modules/annual-report/annual-report.service.js');
const { AnnualReportService } = require('../dist/modules/annual-report/annual-report.service.js');

const TZ = 480;

function ctx(overrides = {}) {
  return {
    year: 2026,
    tzOffsetMinutes: TZ,
    topLimit: 20,
    generatedAt: new Date('2026-12-31T00:00:00Z'),
    ...overrides,
  };
}

function event(overrides = {}) {
  return {
    startedAt: new Date('2026-01-01T17:00:00Z'), // 东八区 01-02 01:00
    playedMs: 10 * 60 * 1000,
    trackId: 'book-a',
    albumId: 'col-a',
    artistId: 'author-a',
    trackName: '书 A',
    artistName: '作者甲',
    albumName: '书单甲',
    trackType: 'READING',
    duration: 100,
    cover: '/covers/a.jpg',
    completed: true,
    deviceName: 'MacBook',
    clientType: 'desktop',
    ...overrides,
  };
}

test('buildFromPlayEvents 聚合总量、分桶、榜单与年度之最', () => {
  const rows = [
    event(),
    event({
      startedAt: new Date('2026-02-02T23:10:00Z'), // 东八区 02-03 07:10
      playedMs: 20 * 60 * 1000,
      trackId: 'book-b',
      albumId: null,
      albumName: null,
      artistId: 'author-b',
      trackName: '书 B',
      artistName: '作者乙',
      completed: false,
      deviceName: 'iPhone',
      clientType: 'mobile',
    }),
    event({
      startedAt: new Date('2026-03-03T04:00:00Z'), // 东八区 03-03 12:00
      playedMs: 5 * 60 * 1000,
      completed: false,
    }),
  ];
  const report = buildFromPlayEvents(rows, ctx());
  assert.equal(report.dataSource, 'playEvent');
  assert.equal(report.totals.listenMs, 35 * 60 * 1000);
  assert.equal(report.totals.listenHours, 0.58);
  assert.equal(report.totals.segments, 3);
  assert.equal(report.totals.activeDays, 3);
  assert.equal(report.totals.distinctAlbums, 1);
  assert.equal(report.totals.distinctArtists, 2);
  assert.equal(report.totals.distinctTracks, 2);
  assert.equal(report.totals.completedCount, 1);

  assert.equal(report.monthly[0].listenMs, 10 * 60 * 1000);
  assert.equal(report.monthly[1].listenMs, 20 * 60 * 1000);
  assert.equal(report.monthly[2].listenMs, 5 * 60 * 1000);
  assert.equal(report.monthly[0].activeDays, 1);
  assert.equal(report.hourly[1].listenMs, 10 * 60 * 1000);
  assert.equal(report.hourly[7].listenMs, 20 * 60 * 1000);
  assert.equal(report.hourly[12].listenMs, 5 * 60 * 1000);
  // 2026-01-02 周五(5)，2026-02-03 周二(2)，2026-03-03 周二(2)
  assert.equal(report.weekday[5].listenMs, 10 * 60 * 1000);
  assert.equal(report.weekday[2].listenMs, 25 * 60 * 1000);
  assert.equal(report.weekday[2].activeDays, 2);

  assert.equal(report.topTracks[0].trackId, 'book-b');
  assert.equal(report.topTracks[1].trackId, 'book-a');
  assert.equal(report.topTracks[1].plays, 2);
  assert.equal(report.topTracks[1].completedCount, 1);
  assert.equal(report.topArtists[0].name, '作者乙');
  assert.equal(report.topAlbums[0].name, '书单甲');
  assert.equal(report.byType[0].type, 'READING');
  assert.equal(report.byDevice[0].deviceName, 'MacBook');

  assert.equal(report.extremes.firstAlbum.name, '书单甲');
  assert.equal(report.extremes.latestNightTrack.trackId, 'book-a');
  assert.equal(report.extremes.earliestMorningTrack.trackId, 'book-b');
  assert.equal(report.coverage.listen.rows, 3);
  assert.equal(report.coverage.listen.activeDays, 3);
  assert.equal(report.notes.length, 2);
  assert.equal(report.tracksUnordered, false);
});

test('buildFromLegacy 合并 30 秒内相邻会话为同一阅读段，并尊重 excludedDays', () => {
  const rows = [
    { bookId: 'a', bookTitle: '书 A', authorId: 'ar1', authorName: '作者甲', collectionId: 'c1', collectionName: '书单', cover: null, durationSecs: 10, createdAt: new Date('2026-01-01T00:00:00Z') },
    { bookId: 'a', bookTitle: '书 A', authorId: 'ar1', authorName: '作者甲', collectionId: 'c1', collectionName: '书单', cover: null, durationSecs: 10, createdAt: new Date('2026-01-01T00:00:20Z') },
    { bookId: 'a', bookTitle: '书 A', authorId: 'ar1', authorName: '作者甲', collectionId: 'c1', collectionName: '书单', cover: null, durationSecs: 10, createdAt: new Date('2026-01-01T00:01:10Z') },
    { bookId: 'b', bookTitle: '书 B', authorId: 'ar2', authorName: '作者乙', collectionId: null, collectionName: null, cover: null, durationSecs: 30, createdAt: new Date('2026-01-01T00:01:20Z') },
  ];
  const report = buildFromLegacy(rows, ctx(), new Set(), 2);
  assert.equal(report.dataSource, 'legacy');
  assert.equal(report.totals.listenMs, 60 * 1000);
  assert.equal(report.totals.segments, 3);
  assert.equal(report.totals.activeDays, 1);
  const bookA = report.topTracks.find((t) => t.trackId === 'a');
  assert.equal(bookA.plays, 2);
  assert.equal(bookA.listenMs, 30 * 1000);
  const bookB = report.topTracks.find((t) => t.trackId === 'b');
  assert.equal(bookB.plays, 1);
  assert.equal(report.byType[0].type, 'READING');
  assert.equal(report.byType[0].plays, 3);
  assert.deepEqual(report.byDevice, []);
  assert.ok(report.notes.some((n) => n.includes('TTS 听书历史')));
  assert.equal(report.extremes.firstAlbum.name, '书单');

  const excluded = buildFromLegacy(rows, ctx(), new Set(['2026-01-01']), 0);
  assert.equal(excluded.totals.listenMs, 0);
  assert.equal(excluded.topTracks.length, 0);
});

test('mergeReports 按天互斥合并，重算 distinct 与 coverage', () => {
  const legacy = buildFromLegacy(
    [
      { bookId: 'a', bookTitle: '书 A', authorId: 'ar1', authorName: '作者甲', collectionId: 'c1', collectionName: '书单', cover: null, durationSecs: 600, createdAt: new Date('2026-01-01T02:00:00Z') },
      { bookId: 'b', bookTitle: '书 B', authorId: 'ar2', authorName: '作者乙', collectionId: null, collectionName: null, cover: null, durationSecs: 300, createdAt: new Date('2026-01-02T02:00:00Z') },
    ],
    ctx(),
  );
  const play = buildFromPlayEvents(
    [
      event({
        startedAt: new Date('2026-02-01T02:00:00Z'),
        playedMs: 900 * 1000,
        trackId: 'a',
        trackName: '书 A',
        artistId: 'ar1',
        artistName: '作者甲',
        albumId: 'c1',
        albumName: '书单',
      }),
      event({
        startedAt: new Date('2026-02-02T02:00:00Z'),
        playedMs: 100 * 1000,
        trackId: 'c',
        trackName: '书 C',
        artistId: 'ar3',
        artistName: '作者丙',
        albumId: 'c2',
        albumName: '书单二',
        completed: true,
      }),
    ],
    ctx(),
  );
  const merged = mergeReports(legacy, play, TZ, 20);
  assert.equal(merged.dataSource, 'mixed');
  assert.equal(merged.totals.listenMs, legacy.totals.listenMs + play.totals.listenMs);
  assert.equal(merged.totals.segments, legacy.totals.segments + play.totals.segments);
  assert.equal(merged.totals.activeDays, 4);
  assert.equal(merged.totals.distinctTracks, 3);
  assert.equal(merged.totals.distinctArtists, 3);
  assert.equal(merged.totals.distinctAlbums, 2);
  assert.equal(merged.coverage.listen.rows, 4);
  assert.equal(merged.coverage.listen.activeDays, 4);
  const bookA = merged.topTracks.find((t) => t.trackId === 'a');
  assert.equal(bookA.listenMs, 600 * 1000 + 900 * 1000);
  assert.equal(bookA.plays, 2);
  assert.ok(merged.notes.some((n) => n.includes('本年度数据按天合并')));
  assert.ok(merged.extremes.earliestMorningTrack);
  assert.equal(merged.extremes.latestNightTrack, null);
  const limited = finalizeReport(merged, 1);
  assert.equal(limited.topTracks.length, 1);
});

test('normalizePlayEvent 归一化与 completed 重算', () => {
  assert.equal(normalizePlayEvent({}, 'u1', new Date()), null);
  const now = new Date('2026-06-01T00:00:00Z');
  const n = normalizePlayEvent(
    {
      eventUuid: '  uuid-1  ',
      startedAt: 1767225600, // 秒级时间戳
      endedAt: 1767225500, // 早于 startedAt，应夹到 startedAt
      playedMs: 99 * 24 * 3600 * 1000,
      duration: 100,
      progressStart: -5,
      progressEnd: 96,
      completed: false,
      trackType: 'MUSIC',
      trackName: '  ' + 'x'.repeat(600),
      cover: 'y'.repeat(1200),
    },
    'u1',
    now,
  );
  assert.equal(n.eventUuid, 'uuid-1');
  assert.equal(n.startedAt.getTime(), 1767225600 * 1000);
  assert.equal(n.endedAt.getTime(), n.startedAt.getTime());
  assert.equal(n.playedMs, 24 * 3600 * 1000);
  assert.equal(n.progressStart, 0);
  assert.equal(n.completed, true); // progressEnd 96 >= 100 * 0.95
  assert.equal(n.trackType, 'READING');
  assert.equal(n.trackName.length, 512);
  assert.equal(n.cover.length, 1024);
  assert.equal(n.source, 'bookdock');

  const audiobook = normalizePlayEvent(
    { eventUuid: 'u2', trackType: 'audiobook', duration: 0, completed: true },
    'u1',
    now,
  );
  assert.equal(audiobook.trackType, 'AUDIOBOOK');
  assert.equal(audiobook.duration, null);
  assert.equal(audiobook.completed, true);
  assert.equal(audiobook.startedAt.getTime(), now.getTime());
});

test('参数钳制', () => {
  assert.equal(clampYear('1999'), 2000);
  assert.equal(clampYear('2101'), 2100);
  assert.equal(clampYear('abc'), new Date().getFullYear());
  assert.equal(parseTzOffset('-999'), -720);
  assert.equal(parseTzOffset('960'), 840);
  assert.equal(parseTzOffset(undefined), 480);
  assert.equal(parseTopLimit('0'), 1);
  assert.equal(parseTopLimit('999'), 100);
  assert.equal(parseTopLimit(undefined), 20);
  assert.equal(localDayKey(new Date('2026-01-01T16:00:00Z'), 480), '2026-01-02');
});

function createService(prisma) {
  const svc = new AnnualReportService(prisma);
  return svc;
}

test('AnnualReportService 无埋点时降级 legacy，并按缓存键复用结果', async () => {
  let playFindCalls = 0;
  const prisma = {
    playEvent: {
      findMany: async () => {
        playFindCalls += 1;
        return [];
      },
    },
    readingSession: {
      findMany: async () => [
        {
          bookId: 'b1',
          durationSecs: 120,
          createdAt: new Date('2026-03-01T02:00:00Z'),
          book: {
            id: 'b1',
            title: '书 1',
            author: '作者 1',
            coverUrl: null,
            bookAuthors: [{ authorId: 'a1', author: { id: 'a1', name: '作者 1' } }],
            collectionItems: [],
          },
        },
      ],
    },
    author: { findMany: async () => [{ id: 'a1', avatarUrl: '/a.png' }] },
    ttsReadingProgress: { count: async () => 0 },
  };
  const svc = createService(prisma);
  const r1 = await svc.getAnnualReport('u1', '2026', '480', undefined, '20');
  assert.equal(r1.dataSource, 'legacy');
  assert.equal(r1.totals.listenMs, 120 * 1000);
  assert.equal(r1.topArtists[0].avatar, '/a.png');
  const r2 = await svc.getAnnualReport('u1', '2026', '480', undefined, '20');
  assert.equal(r2, r1);
  assert.equal(playFindCalls, 1);
});

test('AnnualReportService 部分日期有埋点时返回 mixed', async () => {
  const legacyRow = {
    bookId: 'b-legacy',
    durationSecs: 60,
    createdAt: new Date('2026-01-15T02:00:00Z'),
    book: {
      id: 'b-legacy',
      title: '旧书',
      author: null,
      coverUrl: null,
      bookAuthors: [],
      collectionItems: [],
    },
  };
  const playRow = event({
    startedAt: new Date('2026-06-01T02:00:00Z'),
    playedMs: 300 * 1000,
  });
  const prisma = {
    playEvent: {
      findMany: async (args) => {
        // 第一次查 startedAt 列表，第二次查完整字段
        if (args.select && args.select.playedMs) return [playRow];
        return [{ startedAt: playRow.startedAt }];
      },
    },
    readingSession: {
      findFirst: async (args) =>
        args.orderBy?.createdAt === 'desc'
          ? { createdAt: legacyRow.createdAt }
          : { createdAt: legacyRow.createdAt },
      findMany: async () => [legacyRow],
    },
    author: { findMany: async () => [] },
    ttsReadingProgress: { count: async () => 0 },
  };
  const svc = createService(prisma);
  const r = await svc.getAnnualReport('u1', '2026', '480', undefined, '20');
  assert.equal(r.dataSource, 'mixed');
  assert.equal(r.totals.listenMs, 360 * 1000);
  assert.ok(r.notes.some((n) => n.includes('本年度数据按天合并')));
});

test('AnnualReportService 埋点覆盖 legacy 首末日期时只用 playEvent', async () => {
  const first = event({ startedAt: new Date('2026-01-01T02:00:00Z') });
  const last = event({ startedAt: new Date('2026-06-01T02:00:00Z') });
  let legacyFindManyCalled = false;
  const prisma = {
    playEvent: {
      findMany: async (args) => {
        if (args.select && args.select.playedMs) return [first, last];
        return [{ startedAt: first.startedAt }, { startedAt: last.startedAt }];
      },
    },
    readingSession: {
      findFirst: async (args) =>
        args.orderBy?.createdAt === 'desc'
          ? { createdAt: last.startedAt }
          : { createdAt: first.startedAt },
      findMany: async () => {
        legacyFindManyCalled = true;
        return [];
      },
    },
    author: { findMany: async () => [] },
    ttsReadingProgress: { count: async () => 0 },
  };
  const svc = createService(prisma);
  const r = await svc.getAnnualReport('u1', '2026', '480', undefined, '20');
  assert.equal(r.dataSource, 'playEvent');
  assert.equal(legacyFindManyCalled, false);
});

test('PlayEventService.ingestBatch 归一化、批内/已存在去重与批量失败退回逐条', async () => {
  const existingUuids = new Set(['old-uuid']);
  let createManyShouldFail = true;
  let p2002Once = true;
  const created = [];
  const prisma = {
    playEvent: {
      findMany: async ({ where }) =>
        where.eventUuid.in.filter((id) => existingUuids.has(id)).map((eventUuid) => ({ eventUuid })),
      createMany: async ({ data }) => {
        if (createManyShouldFail) throw new Error('bulk failed');
        return { count: data.length };
      },
      create: async ({ data }) => {
        if (p2002Once && data.eventUuid === 'race-drag') {
          p2002Once = false;
          const err = new Error('unique');
          err.code = 'P2002';
          throw err;
        }
        if (data.eventUuid === 'bad-row') throw new Error('db reject');
        created.push(data);
        return data;
      },
    },
    book: { findMany: async () => [] },
    $transaction: async (fn) => fn(prisma),
  };
  const svc = new PlayEventService(prisma);
  const body = {
    events: [
      { eventUuid: 'u1', playedMs: 5000, startedAt: '2026-01-01T00:00:00Z', endedAt: '2026-01-01T00:00:05Z', trackType: 'AUDIOBOOK', duration: 100, progressEnd: 96 },
      { eventUuid: 'u1', playedMs: 5000 },
      { playedMs: 1000 }, // 缺 eventUuid -> rejected
      { eventUuid: 'old-uuid', playedMs: 1000 },
      { eventUuid: 'race-drag', playedMs: 1000 },
      { eventUuid: 'bad-row', playedMs: 1000 },
    ],
  };
  const r = await svc.ingestBatch('u1', body);
  assert.equal(r.duplicated, 3); // 批内重复 + old-uuid + P2002
  assert.equal(r.rejected, 2); // 缺 uuid + bad-row
  assert.equal(r.accepted, 1);
  assert.equal(created[0].eventUuid, 'u1');
  assert.equal(created[0].userId, 'u1');
  assert.equal(created[0].completed, true);
  assert.equal(created[0].trackType, 'AUDIOBOOK');
  assert.ok(r.errors.length >= 1);
  assert.equal(svc.getCounters().failedBatches, 1);

  // 批量成功路径
  createManyShouldFail = false;
  const ok = await svc.ingestBatch('u1', { events: [{ eventUuid: 'u2', playedMs: 1000 }] });
  assert.equal(ok.accepted, 1);
  assert.equal(ok.rejected, 0);

  // 非法 body
  await assert.rejects(() => svc.ingestBatch('u1', { foo: 1 }), /数组/);
});
