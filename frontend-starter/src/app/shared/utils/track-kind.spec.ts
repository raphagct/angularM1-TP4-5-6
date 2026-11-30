import { describe, it, expect } from 'vitest';
import { instrumentalGenre, trackKind } from './track-kind';

const kind = (title: string, extra: { album?: string; genre?: string; originalName?: string } = {}) =>
  trackKind({ title, originalName: extra.originalName ?? 'track.mp3', ...extra });

describe('trackKind', () => {
  it.each([
    'Nuit blanche (Instrumental)',
    'Nuit blanche - Instru',
    'Dark Trap Type Beat',
    'Night Drive (beat)',
    'Night Drive | Beat',
    'Wonderwall [Karaoké]',
    'Hotel California (Backing Track)',
  ])('« %s » est un instrumental', (title) => {
    expect(kind(title)).toBe('instrumental');
  });

  it.each(['Beat It', 'Bohemian Rhapsody', 'Heartbeat', 'Nuit blanche (remix sur Night Drive Beat)', 'Instru (ma version)'])(
    '« %s » est une musique',
    (title) => {
      expect(kind(title)).toBe('song');
    },
  );

  it('regarde aussi l’album, le genre et le nom du fichier', () => {
    expect(kind('Song', { album: 'Instrumentals Vol. 2' })).toBe('instrumental');
    expect(kind('Song', { genre: 'Beats' })).toBe('instrumental');
    expect(kind('Song', { originalName: 'song_instrumental.mp3' })).toBe('instrumental');
    expect(kind('Song', { genre: 'Hip-Hop' })).toBe('song');
  });

  it('le genre « Instrumental » choisi à l’import l’emporte sur « feat. » dans le titre', () => {
    expect(kind('Macaroni (feat. Ninho)', { genre: 'Rap · Instrumental' })).toBe('instrumental');
  });
});

describe('instrumentalGenre', () => {
  it('ajoute « Instrumental » au genre du fichier, sans le répéter', () => {
    expect(instrumentalGenre()).toBe('Instrumental');
    expect(instrumentalGenre('  ')).toBe('Instrumental');
    expect(instrumentalGenre('Hip-Hop')).toBe('Hip-Hop · Instrumental');
    expect(instrumentalGenre('Instrumental Hip-Hop')).toBe('Instrumental Hip-Hop');
  });
});
