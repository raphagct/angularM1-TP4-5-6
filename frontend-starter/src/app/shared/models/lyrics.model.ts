/** Where the lyrics of a track come from. "none": nothing was found. */
export type LyricsSource = 'lrclib' | 'manual' | 'none';

/** Lyrics returned by GET /api/tracks/:id/lyrics. */
export interface Lyrics {
  source: LyricsSource;
  /** LRC text, one "[mm:ss.xx] line" per verse, or null when not synced. */
  synced: string | null;
  plain: string | null;
  instrumental: boolean;
  updatedAt?: string;
}

/** Body of PUT /api/tracks/:id/lyrics. */
export interface LyricsInput {
  synced?: string | null;
  plain?: string | null;
  instrumental?: boolean;
}
