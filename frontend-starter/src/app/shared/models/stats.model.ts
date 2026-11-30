/** Statistics returned by GET /api/users/me/stats. Durations are in seconds. */
export interface UserStats {
  /** IANA time zone used to split listens into days and hours. */
  timeZone: string;
  listening: ListeningStats;
  library: LibraryStats;
}

export interface ListeningStats {
  totalSeconds: number;
  plays: number;
  /** Number of distinct days with at least one listen. */
  activeDays: number;
  streak: { current: number; best: number };
  /** The last 14 days, oldest first, today last. */
  days: { date: string; seconds: number }[];
  /** 24 entries: listening time started at 0 h, 1 h… 23 h. */
  hours: number[];
  /** `artist` is null for the tracks without an artist. */
  topArtists: { artist: string | null; seconds: number; plays: number }[];
  topTracks: { id: string; title: string; artist?: string; hasCover: boolean; seconds: number; plays: number }[];
}

export interface LibraryStats {
  tracks: number;
  totalDuration: number;
  /** Total size in bytes. */
  totalSize: number;
  /** Distinct named artists. */
  artists: number;
  /** `artist` is null for the tracks without an artist. */
  topArtists: { artist: string | null; tracks: number }[];
}
