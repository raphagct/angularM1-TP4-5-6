import { Track } from '../models/track.model';

/** An artist of the library, with a track to borrow the picture from. */
export interface ArtistShelfItem {
  name: string;
  tracks: number;
  /** A track of this artist with a cover, or the first one. */
  cover: Track;
}

const key = (value: string) => value.trim().toLocaleLowerCase('fr');
const newestFirst = (a: Track, b: Track) => b.createdAt.localeCompare(a.createdAt);

/** The latest uploads, newest first. */
export function recentTracks(tracks: readonly Track[], count = 12): Track[] {
  return [...tracks].sort(newestFirst).slice(0, count);
}

/**
 * Quick access: the most played tracks first (ids from the listening stats),
 * then the latest uploads to fill the grid. Tracks no longer in the library are skipped.
 */
export function quickAccess(tracks: readonly Track[], mostPlayedIds: readonly string[], count = 6): Track[] {
  const byId = new Map(tracks.map((track) => [track.id, track]));
  const picked = new Map<string, Track>();
  for (const id of mostPlayedIds) {
    const track = byId.get(id);
    if (track) picked.set(id, track);
    if (picked.size === count) break;
  }
  for (const track of recentTracks(tracks, tracks.length)) {
    if (picked.size === count) break;
    if (!picked.has(track.id)) picked.set(track.id, track);
  }
  return [...picked.values()];
}

/** Named artists, the most represented first. "Daft Punk" and "daft punk " are the same artist. */
export function groupArtists(tracks: readonly Track[], count = 12): ArtistShelfItem[] {
  const groups = new Map<string, { name: string; tracks: Track[] }>();
  for (const track of tracks) {
    const name = track.artist?.trim();
    if (!name) continue;
    const group = groups.get(key(name)) ?? { name, tracks: [] };
    group.tracks.push(track);
    groups.set(key(name), group);
  }
  return [...groups.values()]
    .map(({ name, tracks }) => ({
      name,
      tracks: tracks.length,
      cover: tracks.find((track) => track.hasCover) ?? tracks[0],
    }))
    .sort((a, b) => b.tracks - a.tracks || a.name.localeCompare(b.name, 'fr'))
    .slice(0, count);
}

/** "Bonjour" during the day, "Bonsoir" from 18 h. */
export function greeting(date: Date = new Date()): string {
  const hour = date.getHours();
  return hour >= 5 && hour < 18 ? 'Bonjour' : 'Bonsoir';
}
