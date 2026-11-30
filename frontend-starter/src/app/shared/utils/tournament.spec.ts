import { describe, it, expect } from 'vitest';
import { Track } from '../models/track.model';
import { availableSizes, buildBracket, champion, nextMatch, progress, roundName, vote } from './tournament';

const track = (id: string): Track => ({
  id,
  title: `Titre ${id}`,
  artist: `Artiste ${id}`,
  originalName: `${id}.mp3`,
  mimeType: 'audio/mpeg',
  size: 1,
  createdAt: '2026-01-01',
});

const library = 'abcdefgh'.split('').map(track);
/** No shuffle: the draw keeps the library order. */
const noShuffle = () => 0.999;

describe('tournament', () => {
  it('ne propose que les tailles que la bibliothèque peut remplir', () => {
    expect(availableSizes(3)).toEqual([]);
    expect(availableSizes(9)).toEqual([4, 8]);
    expect(availableSizes(40)).toEqual([4, 8, 16, 32]);
  });

  it('forme les duels du premier tour, puis des tours vides jusqu’à la finale', () => {
    const bracket = buildBracket(library, 8, noShuffle);
    expect(bracket.map((round) => round.length)).toEqual([4, 2, 1]);
    expect(bracket[0].every((match) => match.a && match.b && !match.winner)).toBe(true);
    expect(bracket[1].every((match) => !match.a && !match.b)).toBe(true);
    const ids = bracket[0].flatMap((match) => [match.a!.id, match.b!.id]);
    expect(new Set(ids).size).toBe(8);
  });

  it('refuse une taille que la bibliothèque ne peut pas remplir, et compte un doublon une fois', () => {
    expect(buildBracket(library.slice(0, 3), 4)).toEqual([]);
    const twice = [...library.slice(0, 3), { ...library[0], id: 'copy' }];
    expect(buildBracket(twice, 4)).toEqual([]);
  });

  it('fait avancer les vainqueurs jusqu’au champion, sans modifier l’arbre précédent', () => {
    let bracket = buildBracket(library.slice(0, 4), 4, noShuffle);
    const start = bracket;
    expect(roundName(0, bracket.length)).toBe('Demi-finales');
    expect(progress(bracket)).toEqual({ done: 0, total: 3 });

    const first = nextMatch(bracket)!;
    expect(first).toEqual({ round: 0, index: 0 });
    const left = bracket[0][0].a!;
    bracket = vote(bracket, first, left);
    expect(start[0][0].winner).toBeNull();
    expect(bracket[1][0].a).toBe(left);

    const second = nextMatch(bracket)!;
    expect(second).toEqual({ round: 0, index: 1 });
    const right = bracket[0][1].b!;
    bracket = vote(bracket, second, right);
    expect(bracket[1][0].b).toBe(right);

    expect(nextMatch(bracket)).toEqual({ round: 1, index: 0 });
    expect(roundName(1, bracket.length)).toBe('Finale');
    bracket = vote(bracket, { round: 1, index: 0 }, right);
    expect(champion(bracket)).toBe(right);
    expect(nextMatch(bracket)).toBeNull();
    expect(progress(bracket)).toEqual({ done: 3, total: 3 });
  });

  it('ignore un vote pour un son absent du duel ou un duel déjà joué', () => {
    const bracket = buildBracket(library.slice(0, 4), 4, noShuffle);
    expect(vote(bracket, { round: 0, index: 0 }, track('zz'))).toBe(bracket);
    const voted = vote(bracket, { round: 0, index: 0 }, bracket[0][0].a!);
    expect(vote(voted, { round: 0, index: 0 }, bracket[0][0].b!)).toBe(voted);
  });

  it('nomme les tours depuis la finale', () => {
    expect([0, 1, 2, 3, 4].map((round) => roundName(round, 5))).toEqual([
      'Seizièmes de finale',
      'Huitièmes de finale',
      'Quarts de finale',
      'Demi-finales',
      'Finale',
    ]);
  });
});
