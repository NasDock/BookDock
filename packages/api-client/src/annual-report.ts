export type AnnualReportDataSource = 'playEvent' | 'legacy' | 'mixed';
export type PlayEventTrackType = 'READING' | 'AUDIOBOOK';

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

/** 端上采集的曲目/书籍快照（BookDock：track=书籍、album=书单、artist=作者） */
export interface PlayEventTrackSnapshot {
  trackId: string | null;
  albumId?: string | null;
  artistId?: string | null;
  trackName: string;
  artistName?: string | null;
  albumName?: string | null;
  trackType?: PlayEventTrackType;
  /** BookDock 默认 100（进度百分比口径） */
  duration?: number | null;
  cover?: string | null;
}

export interface PlayEventContext {
  deviceId?: string | null;
  deviceName?: string | null;
  platform?: string | null;
  clientType?: string | null;
  source?: string;
  isSyncMode?: boolean;
}

export interface PlayEventInput {
  eventUuid: string;
  trackId?: string | null;
  albumId?: string | null;
  artistId?: string | null;
  trackName?: string;
  artistName?: string | null;
  albumName?: string | null;
  trackType?: PlayEventTrackType;
  duration?: number | null;
  cover?: string | null;
  playedMs: number;
  startedAt: string;
  endedAt: string;
  progressStart?: number;
  progressEnd?: number;
  completed?: boolean;
  deviceId?: string | null;
  deviceName?: string | null;
  platform?: string | null;
  clientType?: string | null;
  source?: string;
  isSyncMode?: boolean;
}

export interface PlayEventBatchResult {
  accepted: number;
  duplicated: number;
  rejected: number;
  deviceDowngraded: number;
  errors: string[];
}

export interface PlayEventStats {
  days: number;
  totalEvents: number;
  totalPlayedMs: number;
  totalPlayedHours: number;
  distinctTracks: number;
  completedCount: number;
  firstStartedAt: string | null;
  lastStartedAt: string | null;
  byDay: { date: string; events: number; playedMs: number }[];
  byClient: { clientType: string; events: number; playedMs: number }[];
  byDevice: {
    deviceId: string | null;
    deviceName: string | null;
    events: number;
    playedMs: number;
  }[];
  counters: {
    received: number;
    accepted: number;
    duplicated: number;
    rejected: number;
    deviceDowngraded: number;
    failedBatches: number;
  };
}

export interface AnnualReportQueryOptions {
  tzOffset?: number;
  excludeDeviceNames?: string[];
  topLimit?: number;
}
