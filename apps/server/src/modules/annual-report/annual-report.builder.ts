import {
  AnnualReport,
  AnnualReportAlbumItem,
  AnnualReportArtistItem,
  AnnualReportCoverage,
  AnnualReportTrackItem,
  BuildContext,
  LegacyReadingRow,
  PlayEventLike,
} from './annual-report.types';

const LEGACY_GAP_MS = 30_000;

interface LocalParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  weekday: number;
  minutesOfDay: number;
  dayKey: string;
}

interface TrackAccum {
  trackId: string | null;
  name: string;
  artist: string | null;
  album: string | null;
  cover: string | null;
  type: string;
  duration: number | null;
  plays: number;
  completedCount: number;
  listenMs: number;
  lastPlayedAtMs: number;
}

interface AlbumAccum {
  albumId: string | null;
  name: string;
  artist: string | null;
  cover: string | null;
  type: string;
  listenMs: number;
  plays: number;
  firstListenedAtMs: number;
  lastListenedAtMs: number;
}

interface ArtistAccum {
  artistId: string | null;
  name: string;
  avatar: string | null;
  plays: number;
  completedCount: number;
  listenMs: number;
  tracks: Set<string>;
}

interface ExtremeCandidate {
  row: PlayEventLike;
  startedAt: Date;
  minutesOfDay: number;
  hour: number;
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : `${n}`;
}

export function localParts(date: Date, tzOffsetMinutes: number): LocalParts {
  const d = new Date(date.getTime() + tzOffsetMinutes * 60_000);
  const year = d.getUTCFullYear();
  const month = d.getUTCMonth();
  const day = d.getUTCDate();
  const hour = d.getUTCHours();
  const weekday = d.getUTCDay();
  return {
    year,
    month,
    day,
    hour,
    weekday,
    minutesOfDay: hour * 60 + d.getUTCMinutes(),
    dayKey: `${year}-${pad2(month + 1)}-${pad2(day)}`,
  };
}

export function localDayKey(date: Date, tzOffsetMinutes: number): string {
  return localParts(date, tzOffsetMinutes).dayKey;
}

function normalizeType(type: string | null | undefined): 'READING' | 'AUDIOBOOK' {
  return type === 'AUDIOBOOK' ? 'AUDIOBOOK' : 'READING';
}

function trackKeyOf(trackId: string | null, trackName: string, artistName: string | null): string {
  return trackId ? `id:${trackId}` : `name:${trackName}|${artistName ?? ''}`;
}

function albumKeyOf(albumId: string | null, albumName: string | null): string | null {
  if (albumId) return `id:${albumId}`;
  if (albumName) return `name:${albumName}`;
  return null;
}

function artistKeyOf(artistId: string | null, artistName: string | null): string | null {
  if (artistId) return `id:${artistId}`;
  if (artistName) return `name:${artistName}`;
  return null;
}

function roundHours(listenMs: number): number {
  return Math.round((listenMs / 3_600_000) * 100) / 100;
}

function emptyMonthly(): { month: number; listenMs: number; activeDays: number }[] {
  return Array.from({ length: 12 }, (_, month) => ({ month, listenMs: 0, activeDays: 0 }));
}

function emptyHourly(): { hour: number; listenMs: number }[] {
  return Array.from({ length: 24 }, (_, hour) => ({ hour, listenMs: 0 }));
}

function emptyWeekday(): { weekday: number; listenMs: number; activeDays: number }[] {
  return Array.from({ length: 7 }, (_, weekday) => ({ weekday, listenMs: 0, activeDays: 0 }));
}

function makeCoverage(
  dates: Date[],
  rows: number,
  activeDays: number,
): AnnualReportCoverage {
  if (dates.length === 0) {
    return { from: null, to: null, rows, activeDays };
  }
  let min = dates[0].getTime();
  let max = min;
  for (const d of dates) {
    const t = d.getTime();
    if (t < min) min = t;
    if (t > max) max = t;
  }
  return {
    from: new Date(min).toISOString(),
    to: new Date(max).toISOString(),
    rows,
    activeDays,
  };
}

function trackItem(acc: TrackAccum): AnnualReportTrackItem {
  return {
    trackId: acc.trackId,
    name: acc.name,
    artist: acc.artist,
    album: acc.album,
    cover: acc.cover,
    type: acc.type,
    duration: acc.duration,
    plays: acc.plays,
    completedCount: acc.completedCount,
    listenMs: acc.listenMs,
    lastPlayedAt: new Date(acc.lastPlayedAtMs).toISOString(),
  };
}

function albumItem(acc: AlbumAccum): AnnualReportAlbumItem {
  return {
    albumId: acc.albumId,
    name: acc.name,
    artist: acc.artist,
    cover: acc.cover,
    type: acc.type,
    listenMs: acc.listenMs,
    plays: acc.plays,
    firstListenedAt: new Date(acc.firstListenedAtMs).toISOString(),
    lastListenedAt: new Date(acc.lastListenedAtMs).toISOString(),
  };
}

function artistItem(acc: ArtistAccum): AnnualReportArtistItem {
  return {
    artistId: acc.artistId,
    name: acc.name,
    avatar: acc.avatar,
    plays: acc.plays,
    completedCount: acc.completedCount,
    distinctTracks: acc.tracks.size,
    listenMs: acc.listenMs,
  };
}

function candidateToTrackItem(c: ExtremeCandidate): AnnualReportTrackItem {
  const row = c.row;
  return {
    trackId: row.trackId,
    name: row.trackName || '未知书籍',
    artist: row.artistName,
    album: row.albumName,
    cover: row.cover,
    type: normalizeType(row.trackType),
    duration: row.duration,
    plays: 1,
    completedCount: row.completed ? 1 : 0,
    listenMs: row.playedMs,
    lastPlayedAt: c.startedAt.toISOString(),
  };
}

/**
 * 完全基于 PlayEvent 埋点的实测口径聚合（不读当前书库表）。
 * 与设计文档 6.2 对应；BookDock 中 track/album/artist 分别代表书籍/书单/作者。
 */
export function buildFromPlayEvents(rows: PlayEventLike[], ctx: BuildContext): AnnualReport {
  const tz = ctx.tzOffsetMinutes;
  const monthlyMs = new Array<number>(12).fill(0);
  const monthlyDays = Array.from({ length: 12 }, () => new Set<string>());
  const hourlyMs = new Array<number>(24).fill(0);
  const weekdayMs = new Array<number>(7).fill(0);
  const weekdayDays = Array.from({ length: 7 }, () => new Set<string>());
  const activeDays = new Set<string>();

  const trackMap = new Map<string, TrackAccum>();
  const albumMap = new Map<string, AlbumAccum>();
  const artistMap = new Map<string, ArtistAccum>();
  const typeMap = new Map<string, { listenMs: number; plays: number }>();
  const deviceMap = new Map<
    string,
    { deviceName: string; plays: number; completedCount: number; listenMs: number }
  >();

  let totalMs = 0;
  let completedCount = 0;
  let nightCandidate: ExtremeCandidate | null = null;
  let morningCandidate: ExtremeCandidate | null = null;
  const allDates: Date[] = [];

  for (const row of rows) {
    const startedAt = row.startedAt;
    const ms = Math.max(0, Number(row.playedMs) || 0);
    const lp = localParts(startedAt, tz);
    const type = normalizeType(row.trackType);
    const name = row.trackName || '未知书籍';
    const completed = !!row.completed;

    allDates.push(startedAt);
    totalMs += ms;
    if (completed) completedCount += 1;
    activeDays.add(lp.dayKey);

    monthlyMs[lp.month] += ms;
    monthlyDays[lp.month].add(lp.dayKey);
    hourlyMs[lp.hour] += ms;
    weekdayMs[lp.weekday] += ms;
    weekdayDays[lp.weekday].add(lp.dayKey);

    const tKey = trackKeyOf(row.trackId, name, row.artistName);
    let track = trackMap.get(tKey);
    if (!track) {
      track = {
        trackId: row.trackId,
        name,
        artist: row.artistName,
        album: row.albumName,
        cover: row.cover,
        type,
        duration: row.duration,
        plays: 0,
        completedCount: 0,
        listenMs: 0,
        lastPlayedAtMs: 0,
      };
      trackMap.set(tKey, track);
    }
    track.plays += 1;
    track.completedCount += completed ? 1 : 0;
    track.listenMs += ms;
    const ts = startedAt.getTime();
    if (ts >= track.lastPlayedAtMs) {
      track.lastPlayedAtMs = ts;
      track.name = name;
      track.artist = row.artistName ?? track.artist;
      track.album = row.albumName ?? track.album;
      track.cover = row.cover ?? track.cover;
      track.type = type;
      track.duration = row.duration ?? track.duration;
    } else {
      track.artist = track.artist ?? row.artistName;
      track.album = track.album ?? row.albumName;
      track.cover = track.cover ?? row.cover;
    }

    const aKey = albumKeyOf(row.albumId, row.albumName);
    if (aKey) {
      let album = albumMap.get(aKey);
      if (!album) {
        album = {
          albumId: row.albumId,
          name: row.albumName || '未命名书单',
          artist: row.artistName,
          cover: row.cover,
          type,
          listenMs: 0,
          plays: 0,
          firstListenedAtMs: ts,
          lastListenedAtMs: ts,
        };
        albumMap.set(aKey, album);
      }
      album.listenMs += ms;
      album.plays += 1;
      if (ts < album.firstListenedAtMs) album.firstListenedAtMs = ts;
      if (ts > album.lastListenedAtMs) {
        album.lastListenedAtMs = ts;
        if (row.albumName) album.name = row.albumName;
      }
      album.cover = album.cover ?? row.cover;
      album.artist = album.artist ?? row.artistName;
    }

    const arKey = artistKeyOf(row.artistId, row.artistName);
    if (arKey) {
      let artist = artistMap.get(arKey);
      if (!artist) {
        artist = {
          artistId: row.artistId,
          name: row.artistName || '未知作者',
          avatar: row.artistId ? ctx.avatars?.get(row.artistId) ?? null : null,
          plays: 0,
          completedCount: 0,
          listenMs: 0,
          tracks: new Set<string>(),
        };
        artistMap.set(arKey, artist);
      }
      artist.plays += 1;
      artist.completedCount += completed ? 1 : 0;
      artist.listenMs += ms;
      artist.tracks.add(tKey);
      if (row.artistName) artist.name = row.artistName;
      if (row.artistId && !artist.avatar) {
        artist.avatar = ctx.avatars?.get(row.artistId) ?? artist.avatar;
      }
    }

    const typeEntry = typeMap.get(type) ?? { listenMs: 0, plays: 0 };
    typeEntry.listenMs += ms;
    typeEntry.plays += 1;
    typeMap.set(type, typeEntry);

    const deviceName = row.deviceName || row.clientType || 'unknown';
    const device = deviceMap.get(deviceName) ?? {
      deviceName,
      plays: 0,
      completedCount: 0,
      listenMs: 0,
    };
    device.plays += 1;
    device.completedCount += completed ? 1 : 0;
    device.listenMs += ms;
    deviceMap.set(deviceName, device);

    if (lp.hour < 6) {
      if (!nightCandidate || lp.minutesOfDay > nightCandidate.minutesOfDay) {
        nightCandidate = { row, startedAt, minutesOfDay: lp.minutesOfDay, hour: lp.hour };
      }
    } else if (!morningCandidate || lp.minutesOfDay < morningCandidate.minutesOfDay) {
      morningCandidate = { row, startedAt, minutesOfDay: lp.minutesOfDay, hour: lp.hour };
    }
  }

  const allAlbums = Array.from(albumMap.values()).sort(
    (a, b) => b.listenMs - a.listenMs || b.plays - a.plays,
  );
  const allArtists = Array.from(artistMap.values()).sort(
    (a, b) => b.listenMs - a.listenMs || b.plays - a.plays,
  );
  const allTracks = Array.from(trackMap.values()).sort(
    (a, b) => b.listenMs - a.listenMs || b.plays - a.plays || b.lastPlayedAtMs - a.lastPlayedAtMs,
  );

  let firstAlbum: AlbumAccum | null = null;
  for (const album of allAlbums) {
    if (!firstAlbum || album.firstListenedAtMs < firstAlbum.firstListenedAtMs) {
      firstAlbum = album;
    }
  }

  const dates = allDates;
  const coverage = makeCoverage(dates, rows.length, activeDays.size);
  const listenHours = roundHours(totalMs);

  const report: AnnualReport = {
    year: ctx.year,
    generatedAt: ctx.generatedAt.toISOString(),
    timezoneOffsetMinutes: tz,
    dataSource: 'playEvent',
    notes: [
      '数据来源：播放事件埋点（append-only），时长为端上实际阅读/播放累计，暂停不计。',
      '仅统计 BookDock 原生书库，第三方书源不计入。',
    ],
    coverage: { listen: coverage, track: coverage },
    totals: {
      listenMs: totalMs,
      listenHours,
      segments: rows.length,
      activeDays: activeDays.size,
      distinctAlbums: albumMap.size,
      distinctArtists: artistMap.size,
      distinctTracks: trackMap.size,
      completedCount,
    },
    monthly: emptyMonthly().map((m) => ({
      ...m,
      listenMs: monthlyMs[m.month],
      activeDays: monthlyDays[m.month].size,
    })),
    hourly: emptyHourly().map((h) => ({ ...h, listenMs: hourlyMs[h.hour] })),
    weekday: emptyWeekday().map((w) => ({
      ...w,
      listenMs: weekdayMs[w.weekday],
      activeDays: weekdayDays[w.weekday].size,
    })),
    // 内部先保留全量榜单，finalizeReport 再按 topLimit 截断
    topAlbums: allAlbums.map(albumItem),
    topArtists: allArtists.map(artistItem),
    topTracks: allTracks.map(trackItem),
    tracksUnordered: false,
    byType: Array.from(typeMap.entries())
      .map(([type, v]) => ({ type, listenMs: v.listenMs, plays: v.plays }))
      .sort((a, b) => b.listenMs - a.listenMs),
    byDevice: Array.from(deviceMap.values()).sort(
      (a, b) => b.plays - a.plays || b.listenMs - a.listenMs,
    ),
    extremes: {
      firstAlbum: firstAlbum ? albumItem(firstAlbum) : null,
      latestNightTrack: nightCandidate ? candidateToTrackItem(nightCandidate) : null,
      earliestMorningTrack: morningCandidate ? candidateToTrackItem(morningCandidate) : null,
    },
  };
  return report;
}

/**
 * ReadingSession 降级口径（设计文档 6.3 的 BookDock 适配）。
 * - 用真实 durationSecs 累加时长；
 * - 相邻记录间隔 <= 30s 合并为同一阅读段，段数作为 plays；
 * - 无法还原完成数与设备，completedCount=0、byDevice=[]；
 * - excludedDays 为已有 PlayEvent 覆盖的本地日期，按天互斥避免重复计算。
 */
export function buildFromLegacy(
  rows: LegacyReadingRow[],
  ctx: BuildContext,
  excludedDays: Set<string> = new Set(),
  ttsRowCount = 0,
): AnnualReport {
  const tz = ctx.tzOffsetMinutes;
  const filtered = rows
    .filter((r) => !excludedDays.has(localDayKey(r.createdAt, tz)))
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());

  const monthlyMs = new Array<number>(12).fill(0);
  const monthlyDays = Array.from({ length: 12 }, () => new Set<string>());
  const hourlyMs = new Array<number>(24).fill(0);
  const weekdayMs = new Array<number>(7).fill(0);
  const weekdayDays = Array.from({ length: 7 }, () => new Set<string>());
  const activeDays = new Set<string>();

  const trackMap = new Map<string, TrackAccum>();
  const albumMap = new Map<string, AlbumAccum>();
  const artistMap = new Map<string, ArtistAccum>();
  let totalMs = 0;
  let totalSegments = 0;

  let prevRow: LegacyReadingRow | null = null;
  let nightCandidate: ExtremeCandidate | null = null;
  let morningCandidate: ExtremeCandidate | null = null;
  const allDates: Date[] = [];

  for (const row of filtered) {
    const ts = row.createdAt.getTime();
    const ms = Math.max(0, row.durationSecs) * 1000;
    const lp = localParts(row.createdAt, tz);
    allDates.push(row.createdAt);
    totalMs += ms;
    activeDays.add(lp.dayKey);
    monthlyMs[lp.month] += ms;
    monthlyDays[lp.month].add(lp.dayKey);
    hourlyMs[lp.hour] += ms;
    weekdayMs[lp.weekday] += ms;
    weekdayDays[lp.weekday].add(lp.dayKey);

    const isNewSegment =
      !prevRow ||
      prevRow.bookId !== row.bookId ||
      ts - prevRow.createdAt.getTime() > LEGACY_GAP_MS;
    if (isNewSegment) totalSegments += 1;

    const tKey = `id:${row.bookId}`;
    let track = trackMap.get(tKey);
    if (!track) {
      track = {
        trackId: row.bookId,
        name: row.bookTitle || '未知书籍',
        artist: row.authorName,
        album: row.collectionName,
        cover: row.cover,
        type: 'READING',
        duration: null,
        plays: 0,
        completedCount: 0,
        listenMs: 0,
        lastPlayedAtMs: ts,
      };
      trackMap.set(tKey, track);
    }
    if (isNewSegment) track.plays += 1;
    track.listenMs += ms;
    if (ts >= track.lastPlayedAtMs) {
      track.lastPlayedAtMs = ts;
      if (row.bookTitle) track.name = row.bookTitle;
    }
    track.artist = track.artist ?? row.authorName;
    track.album = track.album ?? row.collectionName;
    track.cover = track.cover ?? row.cover;

    if (row.collectionId || row.collectionName) {
      const aKey = albumKeyOf(row.collectionId, row.collectionName);
      if (aKey) {
        let album = albumMap.get(aKey);
        if (!album) {
          album = {
            albumId: row.collectionId,
            name: row.collectionName || '未命名书单',
            artist: row.authorName,
            cover: row.cover,
            type: 'READING',
            listenMs: 0,
            plays: 0,
            firstListenedAtMs: ts,
            lastListenedAtMs: ts,
          };
          albumMap.set(aKey, album);
        }
        if (isNewSegment) album.plays += 1;
        album.listenMs += ms;
        if (ts < album.firstListenedAtMs) album.firstListenedAtMs = ts;
        if (ts > album.lastListenedAtMs) album.lastListenedAtMs = ts;
        album.cover = album.cover ?? row.cover;
        album.artist = album.artist ?? row.authorName;
      }
    }

    const arKey = artistKeyOf(row.authorId, row.authorName);
    if (arKey) {
      let artist = artistMap.get(arKey);
      if (!artist) {
        artist = {
          artistId: row.authorId,
          name: row.authorName || '未知作者',
          avatar: row.authorId ? ctx.avatars?.get(row.authorId) ?? null : null,
          plays: 0,
          completedCount: 0,
          listenMs: 0,
          tracks: new Set<string>(),
        };
        artistMap.set(arKey, artist);
      }
      if (isNewSegment) artist.plays += 1;
      artist.listenMs += ms;
      artist.tracks.add(tKey);
    }

    const candidateRow: PlayEventLike = {
      startedAt: row.createdAt,
      playedMs: ms,
      trackId: row.bookId,
      albumId: row.collectionId,
      artistId: row.authorId,
      trackName: row.bookTitle,
      artistName: row.authorName,
      albumName: row.collectionName,
      trackType: 'READING',
      duration: null,
      cover: row.cover,
      completed: false,
      deviceName: null,
      clientType: null,
    };
    if (lp.hour < 6) {
      if (!nightCandidate || lp.minutesOfDay > nightCandidate.minutesOfDay) {
        nightCandidate = {
          row: candidateRow,
          startedAt: row.createdAt,
          minutesOfDay: lp.minutesOfDay,
          hour: lp.hour,
        };
      }
    } else if (!morningCandidate || lp.minutesOfDay < morningCandidate.minutesOfDay) {
      morningCandidate = {
        row: candidateRow,
        startedAt: row.createdAt,
        minutesOfDay: lp.minutesOfDay,
        hour: lp.hour,
      };
    }

    prevRow = row;
  }

  const allAlbums = Array.from(albumMap.values()).sort(
    (a, b) => b.listenMs - a.listenMs || b.plays - a.plays,
  );
  const allArtists = Array.from(artistMap.values()).sort(
    (a, b) => b.listenMs - a.listenMs || b.plays - a.plays,
  );
  const allTracks = Array.from(trackMap.values()).sort(
    (a, b) => b.listenMs - a.listenMs || b.plays - a.plays || b.lastPlayedAtMs - a.lastPlayedAtMs,
  );

  let firstAlbum: AlbumAccum | null = null;
  for (const album of allAlbums) {
    if (!firstAlbum || album.firstListenedAtMs < firstAlbum.firstListenedAtMs) {
      firstAlbum = album;
    }
  }

  const coverage = makeCoverage(allDates, filtered.length, activeDays.size);
  const notes = [
    '时长为阅读会话（ReadingSession）实测累计：相邻记录间隔≤30 秒合并为同一阅读段，暂停不计。',
    '仅统计 BookDock 原生书库，第三方书源不计入。',
    '历史数据来自阅读会话记录，无法区分阅读与听书，且不包含完成次数与设备信息。',
  ];
  if (ttsRowCount > 0) {
    notes.push('TTS 听书历史仅保存最后阅读位置，无法还原收听时长，未计入本报告。');
  }

  return {
    year: ctx.year,
    generatedAt: ctx.generatedAt.toISOString(),
    timezoneOffsetMinutes: tz,
    dataSource: 'legacy',
    notes,
    coverage: { listen: coverage, track: coverage },
    totals: {
      listenMs: totalMs,
      listenHours: roundHours(totalMs),
      segments: totalSegments,
      activeDays: activeDays.size,
      distinctAlbums: albumMap.size,
      distinctArtists: artistMap.size,
      distinctTracks: trackMap.size,
      completedCount: 0,
    },
    monthly: emptyMonthly().map((m) => ({
      ...m,
      listenMs: monthlyMs[m.month],
      activeDays: monthlyDays[m.month].size,
    })),
    hourly: emptyHourly().map((h) => ({ ...h, listenMs: hourlyMs[h.hour] })),
    weekday: emptyWeekday().map((w) => ({
      ...w,
      listenMs: weekdayMs[w.weekday],
      activeDays: weekdayDays[w.weekday].size,
    })),
    topAlbums: allAlbums.map(albumItem),
    topArtists: allArtists.map(artistItem),
    topTracks: allTracks.map(trackItem),
    tracksUnordered: false,
    byType: totalSegments > 0 || totalMs > 0
      ? [{ type: 'READING', listenMs: totalMs, plays: totalSegments }]
      : [],
    byDevice: [],
    extremes: {
      firstAlbum: firstAlbum ? albumItem(firstAlbum) : null,
      latestNightTrack: nightCandidate ? candidateToTrackItem(nightCandidate) : null,
      earliestMorningTrack: morningCandidate ? candidateToTrackItem(morningCandidate) : null,
    },
  };
}

function entityTrackKey(item: AnnualReportTrackItem): string {
  return item.trackId ? `id:${item.trackId}` : `name:${item.name}|${item.artist ?? ''}`;
}

function entityAlbumKey(item: AnnualReportAlbumItem): string {
  return item.albumId ? `id:${item.albumId}` : `name:${item.name}`;
}

function entityArtistKey(item: AnnualReportArtistItem): string {
  return item.artistId ? `id:${item.artistId}` : `name:${item.name}`;
}

function mergeTrackMaps(
  legacy: AnnualReportTrackItem[],
  play: AnnualReportTrackItem[],
): AnnualReportTrackItem[] {
  const map = new Map<string, AnnualReportTrackItem>();
  for (const item of [...legacy, ...play]) {
    const key = entityTrackKey(item);
    const existing = map.get(key);
    if (!existing) {
      map.set(key, { ...item, listenMs: item.listenMs ?? 0 });
      continue;
    }
    const merged: AnnualReportTrackItem = {
      ...existing,
      artist: existing.artist ?? item.artist,
      album: existing.album ?? item.album,
      cover: existing.cover ?? item.cover,
      duration: existing.duration ?? item.duration,
      plays: existing.plays + item.plays,
      completedCount: existing.completedCount + item.completedCount,
      listenMs: (existing.listenMs ?? 0) + (item.listenMs ?? 0),
      lastPlayedAt:
        Date.parse(item.lastPlayedAt) > Date.parse(existing.lastPlayedAt)
          ? item.lastPlayedAt
          : existing.lastPlayedAt,
    };
    if (Date.parse(item.lastPlayedAt) >= Date.parse(existing.lastPlayedAt)) {
      merged.name = item.name;
      merged.artist = item.artist ?? merged.artist;
      merged.album = item.album ?? merged.album;
      merged.cover = item.cover ?? merged.cover;
      merged.type = item.type;
      merged.duration = item.duration ?? merged.duration;
    }
    map.set(key, merged);
  }
  return Array.from(map.values()).sort(
    (a, b) =>
      (b.listenMs ?? 0) - (a.listenMs ?? 0) ||
      b.plays - a.plays ||
      Date.parse(b.lastPlayedAt) - Date.parse(a.lastPlayedAt),
  );
}

function mergeAlbumMaps(
  legacy: AnnualReportAlbumItem[],
  play: AnnualReportAlbumItem[],
): AnnualReportAlbumItem[] {
  const map = new Map<string, AnnualReportAlbumItem>();
  for (const item of [...legacy, ...play]) {
    const key = entityAlbumKey(item);
    const existing = map.get(key);
    if (!existing) {
      map.set(key, { ...item });
      continue;
    }
    map.set(key, {
      ...existing,
      artist: existing.artist ?? item.artist,
      cover: existing.cover ?? item.cover,
      listenMs: existing.listenMs + item.listenMs,
      plays: existing.plays + item.plays,
      firstListenedAt:
        Date.parse(item.firstListenedAt) < Date.parse(existing.firstListenedAt)
          ? item.firstListenedAt
          : existing.firstListenedAt,
      lastListenedAt:
        Date.parse(item.lastListenedAt) > Date.parse(existing.lastListenedAt)
          ? item.lastListenedAt
          : existing.lastListenedAt,
    });
  }
  return Array.from(map.values()).sort(
    (a, b) => b.listenMs - a.listenMs || b.plays - a.plays,
  );
}

function mergeArtistMaps(
  legacy: AnnualReportArtistItem[],
  play: AnnualReportArtistItem[],
): AnnualReportArtistItem[] {
  const map = new Map<string, AnnualReportArtistItem>();
  for (const item of [...legacy, ...play]) {
    const key = entityArtistKey(item);
    const existing = map.get(key);
    if (!existing) {
      map.set(key, { ...item });
      continue;
    }
    map.set(key, {
      ...existing,
      avatar: existing.avatar ?? item.avatar,
      plays: existing.plays + item.plays,
      completedCount: existing.completedCount + item.completedCount,
      // 两段日期互斥，但同一本书可能跨段出现；这里取上界，避免额外保存 track 集合
      distinctTracks: existing.distinctTracks + item.distinctTracks,
      listenMs: (existing.listenMs ?? 0) + (item.listenMs ?? 0),
    });
  }
  return Array.from(map.values()).sort(
    (a, b) => (b.listenMs ?? 0) - (a.listenMs ?? 0) || b.plays - a.plays,
  );
}

/**
 * 设计文档 6.4：legacy 与 playEvent 负责的日期互斥，可直接相加；
 * 榜单按实体 key 合并，再统一按 topLimit 截断。
 */
export function mergeReports(
  legacy: AnnualReport,
  play: AnnualReport,
  tzOffsetMinutes: number,
  topLimit: number,
): AnnualReport {
  const mergedAlbums = mergeAlbumMaps(legacy.topAlbums, play.topAlbums);
  const mergedArtists = mergeArtistMaps(legacy.topArtists, play.topArtists);
  const mergedTracks = mergeTrackMaps(legacy.topTracks, play.topTracks);

  const monthly = play.monthly.map((m, i) => ({
    month: m.month,
    listenMs: m.listenMs + (legacy.monthly[i]?.listenMs ?? 0),
    activeDays: m.activeDays + (legacy.monthly[i]?.activeDays ?? 0),
  }));
  const hourly = play.hourly.map((h, i) => ({
    hour: h.hour,
    listenMs: h.listenMs + (legacy.hourly[i]?.listenMs ?? 0),
  }));
  const weekday = play.weekday.map((w, i) => ({
    weekday: w.weekday,
    listenMs: w.listenMs + (legacy.weekday[i]?.listenMs ?? 0),
    activeDays: w.activeDays + (legacy.weekday[i]?.activeDays ?? 0),
  }));

  const typeMap = new Map<string, { type: string; listenMs: number; plays: number }>();
  for (const item of [...legacy.byType, ...play.byType]) {
    const entry = typeMap.get(item.type) ?? { type: item.type, listenMs: 0, plays: 0 };
    entry.listenMs += item.listenMs;
    entry.plays += item.plays;
    typeMap.set(item.type, entry);
  }

  const deviceMap = new Map<
    string,
    { deviceName: string; plays: number; completedCount: number; listenMs: number | null }
  >();
  for (const item of [...legacy.byDevice, ...play.byDevice]) {
    const entry = deviceMap.get(item.deviceName) ?? {
      deviceName: item.deviceName,
      plays: 0,
      completedCount: 0,
      listenMs: 0,
    };
    entry.plays += item.plays;
    entry.completedCount += item.completedCount;
    if (item.listenMs === null || entry.listenMs === null) {
      entry.listenMs = null;
    } else {
      entry.listenMs += item.listenMs;
    }
    deviceMap.set(item.deviceName, entry);
  }

  const listenMs = play.totals.listenMs + legacy.totals.listenMs;
  const firstAlbum = (() => {
    const a = legacy.extremes.firstAlbum;
    const b = play.extremes.firstAlbum;
    if (!a) return b;
    if (!b) return a;
    return Date.parse(a.firstListenedAt) <= Date.parse(b.firstListenedAt) ? a : b;
  })();

  const coverage = (
    a: AnnualReportCoverage,
    b: AnnualReportCoverage,
  ): AnnualReportCoverage => {
    const fromCandidates = [a.from, b.from].filter((x): x is string => !!x);
    const toCandidates = [a.to, b.to].filter((x): x is string => !!x);
    const from = fromCandidates.length
      ? fromCandidates.reduce((x, y) => (Date.parse(y) < Date.parse(x) ? y : x))
      : null;
    const to = toCandidates.length
      ? toCandidates.reduce((x, y) => (Date.parse(y) > Date.parse(x) ? y : x))
      : null;
    return {
      from,
      to,
      rows: a.rows + b.rows,
      activeDays: a.activeDays + b.activeDays,
    };
  };

  const notes = Array.from(
    new Set([
      ...play.notes,
      ...legacy.notes,
      '本年度数据按天合并：有播放事件埋点的日期使用端上实测时长，其余日期使用阅读会话记录（ReadingSession）。',
    ]),
  );

  return {
    year: play.year,
    generatedAt: play.generatedAt,
    timezoneOffsetMinutes: tzOffsetMinutes,
    dataSource: 'mixed',
    notes,
    coverage: {
      listen: coverage(legacy.coverage.listen, play.coverage.listen),
      track: coverage(legacy.coverage.track, play.coverage.track),
    },
    totals: {
      listenMs,
      listenHours: roundHours(listenMs),
      segments: play.totals.segments + legacy.totals.segments,
      activeDays: play.totals.activeDays + legacy.totals.activeDays,
      distinctAlbums: mergedAlbums.length,
      distinctArtists: mergedArtists.length,
      distinctTracks: mergedTracks.length,
      completedCount: play.totals.completedCount + legacy.totals.completedCount,
    },
    monthly,
    hourly,
    weekday,
    topAlbums: mergedAlbums.slice(0, topLimit),
    topArtists: mergedArtists.slice(0, topLimit),
    topTracks: mergedTracks.slice(0, topLimit),
    tracksUnordered: play.tracksUnordered || legacy.tracksUnordered,
    byType: Array.from(typeMap.values()).sort((a, b) => b.listenMs - a.listenMs),
    byDevice: Array.from(deviceMap.values()).sort((a, b) => b.plays - a.plays),
    extremes: {
      firstAlbum,
      latestNightTrack:
        play.extremes.latestNightTrack ?? legacy.extremes.latestNightTrack,
      earliestMorningTrack:
        play.extremes.earliestMorningTrack ?? legacy.extremes.earliestMorningTrack,
    },
  };
}

/** 单源报告：按 topLimit 截断榜单；totals.distinct* 已基于全量 map 计算，不受截断影响。 */
export function finalizeReport(report: AnnualReport, topLimit: number): AnnualReport {
  return {
    ...report,
    topAlbums: report.topAlbums.slice(0, topLimit),
    topArtists: report.topArtists.slice(0, topLimit),
    topTracks: report.topTracks.slice(0, topLimit),
  };
}
