import { describe, it, expect } from 'vitest';
import { Track } from '../models/track.model';
import { greeting, groupArtists, quickAccess, recentTracks } from './library-home';

const track = (id: string, createdAt: string, extra: Partial<Track> = {}): Track => ({
  id,
  title: `Titre ${id}`,
  originalName: `${id}.mp3`,
  mimeType: 'audio/mpeg',
  size: 1,
  createdAt,
  ...extra,
});

const library = [
  track('a', '2026-11-01', { artist: 'Miles Davis', album: 'Kind of Blue', year: 1959 }),
  track('b', '2026-11-03', { artist: 'miles davis ', album: 'Kind of Blue', hasCover: true }),
  track('c', '2026-11-02', { artist: 'John Coltrane', album: 'Kind of Blue' }),
  track('d', '2026-11-04', { artist: 'Nina Simone' }),
  track('e', '2026-11-05'),
];

describe('library home', () => {
  it('trie les ajouts du plus récent au plus ancien', () => {
    expect(recentTracks(library, 3).map((t) => t.id)).toEqual(['e', 'd', 'b']);
  });

  it('accès rapide : les plus écoutés d’abord, puis les derniers ajouts, sans doublon', () => {
    expect(quickAccess(library, ['c', 'gone', 'a'], 4).map((t) => t.id)).toEqual(['c', 'a', 'e', 'd']);
    expect(quickAccess(library, [], 10)).toHaveLength(5);
  });

  it('regroupe les artistes sans tenir compte de la casse, le plus présent d’abord', () => {
    const artists = groupArtists(library);
    expect(artists.map((a) => [a.name, a.tracks])).toEqual([
      ['Miles Davis', 2],
      ['John Coltrane', 1],
      ['Nina Simone', 1],
    ]);
    // Le visuel vient d'un morceau qui a une pochette.
    expect(artists[0].cover.id).toBe('b');
  });

  it('salue selon l’heure', () => {
    expect(greeting(new Date(2026, 10, 30, 9))).toBe('Bonjour');
    expect(greeting(new Date(2026, 10, 30, 21))).toBe('Bonsoir');
    expect(greeting(new Date(2026, 10, 30, 2))).toBe('Bonsoir');
  });
});
