import { Track } from '../models/track.model';

/**
 * Tracks whose title, artist or album contain every word of the query
 * (case-insensitive, in any order). An empty query keeps every track.
 */
export function filterTracks(tracks: readonly Track[], query: string): Track[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return tracks.filter((track) => {
    const text = `${track.title} ${track.artist ?? ''} ${track.album ?? ''}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
}
