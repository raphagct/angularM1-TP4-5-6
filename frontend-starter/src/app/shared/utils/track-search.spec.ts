import { describe, it, expect } from 'vitest';
import { Track } from '../models/track.model';
import { filterTracks } from './track-search';

const track = (title: string, artist?: string, album?: string) =>
  ({ id: title, title, artist, album, originalName: '', mimeType: 'audio/mpeg', size: 1, createdAt: '' }) as Track;

describe('filterTracks', () => {
  const tracks = [track('So What', 'Miles Davis', 'Kind of Blue'), track('Boom bap', 'Prod B')];

  it('garde les pistes qui contiennent tous les mots, sans tenir compte de la casse ni de l’ordre', () => {
    expect(filterTracks(tracks, 'blue miles').map((t) => t.title)).toEqual(['So What']);
    expect(filterTracks(tracks, 'BOOM')).toHaveLength(1);
    expect(filterTracks(tracks, 'miles boom')).toHaveLength(0);
  });

  it('garde tout avec une recherche vide', () => {
    expect(filterTracks(tracks, '  ')).toHaveLength(2);
  });
});
