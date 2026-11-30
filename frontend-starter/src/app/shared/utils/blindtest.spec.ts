import { describe, it, expect } from 'vitest';
import { Track } from '../models/track.model';
import { buildRounds, clipStart, scoreAnswer, shuffle, uniqueTracks } from './blindtest';

const track = (id: string, title = `Titre ${id}`, artist?: string): Track => ({
  id,
  title,
  artist,
  originalName: `${id}.mp3`,
  mimeType: 'audio/mpeg',
  size: 1,
  createdAt: '2026-01-01T00:00:00.000Z',
});

/** Générateur déterministe pour des tirages reproductibles. */
const seeded = (seed = 1) => () => {
  seed = (seed * 16807) % 2147483647;
  return (seed - 1) / 2147483646;
};

describe('shuffle', () => {
  it('renvoie une permutation sans modifier le tableau d’origine', () => {
    const items = [1, 2, 3, 4, 5];
    const result = shuffle(items, seeded());
    expect(items).toEqual([1, 2, 3, 4, 5]);
    expect([...result].sort()).toEqual(items);
  });
});

describe('uniqueTracks', () => {
  it('ignore un même morceau envoyé deux fois (casse et accents compris)', () => {
    const tracks = [track('1', 'Café', 'Muse'), track('2', 'cafe', 'MUSE'), track('3', 'Café', 'Autre')];
    expect(uniqueTracks(tracks).map((t) => t.id)).toEqual(['1', '3']);
  });
});

describe('buildRounds', () => {
  const library = ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => track(id));

  it('tire des manches sans répéter la piste à trouver', () => {
    const rounds = buildRounds(library, 5, seeded());
    expect(rounds).toHaveLength(5);
    const answers = rounds.map((r) => r.answer.id);
    expect(new Set(answers).size).toBe(5);
  });

  it('propose 4 réponses distinctes dont la bonne', () => {
    for (const round of buildRounds(library, 6, seeded(7))) {
      expect(round.choices).toHaveLength(4);
      expect(round.choices).toContain(round.answer);
      expect(new Set(round.choices.map((c) => c.id)).size).toBe(4);
    }
  });

  it('limite le nombre de manches et de réponses à la taille de la bibliothèque', () => {
    const rounds = buildRounds(library.slice(0, 3), 10, seeded());
    expect(rounds).toHaveLength(3);
    for (const round of rounds) expect(round.choices).toHaveLength(3);
  });

  it('ne propose jamais deux fois la même réponse affichée', () => {
    const rounds = buildRounds([track('1', 'Même'), track('2', 'Même'), track('3')], 5, seeded());
    expect(rounds).toHaveLength(2);
    for (const round of rounds) expect(round.choices).toHaveLength(2);
  });

  it('renvoie aucune manche avec moins de deux pistes', () => {
    expect(buildRounds([track('1')], 5)).toEqual([]);
    expect(buildRounds([], 5)).toEqual([]);
  });
});

describe('clipStart', () => {
  it('commence entre 15 % et 55 % de la piste', () => {
    expect(clipStart(200, 10, () => 0)).toBe(30);
    expect(clipStart(200, 10, () => 1)).toBe(110);
  });

  it('garde tout l’extrait dans la piste', () => {
    expect(clipStart(20, 15, () => 1)).toBe(5);
  });

  it('démarre au début pour une piste courte ou de durée inconnue', () => {
    expect(clipStart(8, 10)).toBe(0);
    expect(clipStart(undefined, 10)).toBe(0);
    expect(clipStart(Number.NaN, 10)).toBe(0);
    expect(clipStart(Number.POSITIVE_INFINITY, 10)).toBe(0);
  });
});

describe('scoreAnswer', () => {
  it('donne 0 point à une mauvaise réponse', () => {
    expect(scoreAnswer(false, 1, 10, 3)).toEqual({ points: 0, bonus: 0 });
  });

  it('récompense la rapidité de 1000 à 200 points', () => {
    expect(scoreAnswer(true, 0, 10, 1).points).toBe(1000);
    expect(scoreAnswer(true, 5, 10, 1).points).toBe(600);
    expect(scoreAnswer(true, 10, 10, 1).points).toBe(200);
    expect(scoreAnswer(true, 12, 10, 1).points).toBe(200);
  });

  it('ajoute un bonus de série plafonné', () => {
    expect(scoreAnswer(true, 0, 10, 2)).toEqual({ points: 1100, bonus: 100 });
    expect(scoreAnswer(true, 0, 10, 4)).toEqual({ points: 1300, bonus: 300 });
    expect(scoreAnswer(true, 0, 10, 20)).toEqual({ points: 1500, bonus: 500 });
  });
});
