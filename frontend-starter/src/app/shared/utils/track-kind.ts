import { Track } from '../models/track.model';

/** A song with vocals, or an instrumental (beat, karaoke, backing track…). */
export type TrackKind = 'song' | 'instrumental';

/** Words that mark an instrumental wherever they appear. */
// Unicode-aware word edges: \b treats "é" as a separator, so "karaoké" would not match.
const INSTRUMENTAL_WORDS = /(?<![\p{L}\p{N}])(instrumentale?s?|instrus?|type beats?|karaok[eé]|backing tracks?|playback|riddim|no vocals?|sans voix)(?![\p{L}\p{N}])/iu;
/** "Beat" only counts as a tag, e.g. "Night Drive (beat)" or "Night Drive - Beat", not in "Beat It". */
const BEAT_TAG = /[([\-–|]\s*[^)\]]*\bbeats?\b/i;
/** A vocal version made from a beat (remix, studio take) is a song again. */
const VOCAL_VERSION = /\b(remix|ma version|feat\.?|ft\.|vocals?)\b/i;

/**
 * The API has no instrumental flag: the kind is guessed from the title,
 * album, genre and file name that the user or the file tags gave.
 */
export function trackKind(track: Pick<Track, 'title' | 'album' | 'genre' | 'originalName'>): TrackKind {
  const title = track.title ?? '';
  // The genre is where the upload's "Instrumental" box is saved: an explicit choice wins.
  if (INSTRUMENTAL_WORDS.test(track.genre ?? '')) return 'instrumental';
  if (VOCAL_VERSION.test(title)) return 'song';
  const fileName = (track.originalName ?? '').replace(/\.[a-z0-9]+$/i, '').replace(/[_]+/g, ' ');
  const texts = [title, track.album ?? '', track.genre ?? '', fileName];
  if (texts.some((text) => INSTRUMENTAL_WORDS.test(text))) return 'instrumental';
  if ([title, fileName].some((text) => BEAT_TAG.test(text))) return 'instrumental';
  if (/^beats?$/i.test((track.genre ?? '').trim())) return 'instrumental';
  return 'song';
}

export const isInstrumental = (track: Track) => trackKind(track) === 'instrumental';

/**
 * Genre sent with an upload marked as instrumental: the genre of the file is
 * kept and "Instrumental" is added, which is what `trackKind` looks for.
 */
export function instrumentalGenre(genre?: string): string {
  const value = genre?.trim();
  if (!value) return 'Instrumental';
  return INSTRUMENTAL_WORDS.test(value) ? value : `${value} · Instrumental`;
}
