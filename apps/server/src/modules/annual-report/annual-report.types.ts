export type AnnualReportDataSource = 'playEvent' | 'legacy' | 'mixed';

export type AnnualReportTrackType = 'READING' | 'AUDIOBOOK';

export interface AnnualReportCoverage {
  from: string | null;
  to: string | null;
  rows: number;
  activeDays: number;
}

export interface AnnualReportTrackItem {
  trackId: string | null;
  name: string;
  artist: string | null;
  album: string | null;
  cover: string | null;
  type: string;
  duration: number | null;
  plays: number;
  completedCount: number;
  listenMs: number | null;
  lastPlayedAt: string;
}

export interface AnnualReportAlbumItem {
  albumId: string | null;
  name: string;
  artist: string | null;
  cover: string | null;
  type: string;
  listenMs: number;
  plays: number;
  firstListenedAt: string;
  lastListenedAt: string;
}

export interface AnnualReportArtistItem {
  artistId: string | null;
  name: string;
  avatar: string | null;
  plays: number;
  completedCount: number;
  distinctTracks: number;
  listenMs: number | null;
}

export interface AnnualReport {
  year: number;
  generatedAt: string;
  timezoneOffsetMinutes: number;
  dataSource: AnnualReportDataSource;
  notes: string[];
  coverage: {
    listen: AnnualReportCoverage;
    track: AnnualReportCoverage;
  };
  totals: {
    listenMs: number;
    listenHours: number;
    segments: number;
    activeDays: number;
    distinctAlbums: number;
    distinctArtists: number;
    distinctTracks: number;
    completedCount: number;
  };
  monthly: { month: number; listenMs: number; activeDays: number }[];
  hourly: { hour: number; listenMs: number }[];
  weekday: { weekday: number; listenMs: number; activeDays: number }[];
  topAlbums: AnnualReportAlbumItem[];
  topArtists: AnnualReportArtistItem[];
  topTracks: AnnualReportTrackItem[];
  tracksUnordered: boolean;
  byType: { type: string; listenMs: number; plays: number }[];
  byDevice: {
    deviceName: string;
    plays: number;
    completedCount: number;
    listenMs: number | null;
  }[];
  extremes: {
    firstAlbum: AnnualReportAlbumItem | null;
    latestNightTrack: AnnualReportTrackItem | null;
    earliestMorningTrack: AnnualReportTrackItem | null;
  };
}

export interface PlayEventLike {
  startedAt: Date;
  playedMs: number;
  trackId: string | null;
  albumId: string | null;
  artistId: string | null;
  trackName: string;
  artistName: string | null;
  albumName: string | null;
  trackType: string;
  duration: number | null;
  cover: string | null;
  completed: boolean;
  deviceName: string | null;
  clientType: string | null;
}

/**
 * ReadingSession 归一化行（legacy 数据源）。
 * BookDock 没有 AudioDock 的三张旧历史表，使用现有 reading_sessions 的真实时长。
 */
export interface LegacyReadingRow {
  bookId: string;
  bookTitle: string;
  authorId: string | null;
  authorName: string | null;
  collectionId: string | null;
  collectionName: string | null;
  cover: string | null;
  durationSecs: number;
  createdAt: Date;
}

export interface BuildContext {
  year: number;
  tzOffsetMinutes: number;
  topLimit: number;
  generatedAt: Date;
  avatars?: Map<string, string | null>;
}

export const MAX_BATCH = 200;
export const MAX_PLAYED_MS = 24 * 60 * 60 * 1000;
export const COMPLETION_RATIO = 0.95;
export const CACHE_TTL_MS = 5 * 60 * 1000;
export const ANNUAL_REPORT_DEFAULT_TZ = 480;
