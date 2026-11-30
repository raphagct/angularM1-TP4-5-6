import { describe, it, expect } from 'vitest';
import { Track } from '../models/track.model';
import { MAX_POINTS, normalizeWords, pickChallenge, scoreLine } from './lyrics-game';

const track = { id: 't1', title: 'Song' } as Track;
const lines = [
  { time: 10, text: 'Première ligne du couplet' },
  { time: 14, text: 'Deuxième ligne du couplet' },
  { time: 18, text: 'Et voici la ligne à trouver' },
  { time: 22, text: '' },
  { time: 25, text: 'Oh' },
];

describe('lyrics game', () => {
  it('normalise les mots sans casse, accents ni ponctuation', () => {
    expect(normalizeWords("J'ai dit : Ça va, ÉTÉ !")).toEqual(['j', 'ai', 'dit', 'ca', 'va', 'ete']);
    expect(normalizeWords('  ...  ')).toEqual([]);
  });

  it('choisit une ligne assez longue, précédée de deux lignes chantées', () => {
    const challenge = pickChallenge(track, lines, () => 0)!;
    expect(challenge.index).toBe(2);
    expect(challenge.start).toBe(9);
    expect(challenge.stop).toBe(18);
  });

  it('ne propose rien sans ligne exploitable', () => {
    expect(pickChallenge(track, lines.slice(0, 2))).toBeNull();
    expect(pickChallenge(track, [{ time: 1, text: 'a b c' }, { time: 2, text: '' }, { time: 9, text: 'trois mots ici' }])).toBeNull();
  });

  it('donne tous les points à une ligne complète, dans n’importe quelle casse', () => {
    const score = scoreLine('Et voici la ligne à trouver', 'et VOICI la ligne a trouver');
    expect(score.perfect).toBe(true);
    expect(score.points).toBe(MAX_POINTS);
  });

  it('compte les mots trouvés une seule fois et montre les manquants', () => {
    const score = scoreLine("La la la, j'ai trouvé", 'la la trouve');
    expect(score.words.map((word) => [word.word, word.found])).toEqual([
      ['La', true],
      ['la', true],
      ['la,', false],
      ["j'ai", false],
      ['trouvé', true],
    ]);
    expect(score.found).toBe(3);
    expect(score.perfect).toBe(false);
    expect(score.points).toBe(42);
  });

  it('une réponse vide ne rapporte rien', () => {
    expect(scoreLine('Trois mots ici', '').points).toBe(0);
  });
});
