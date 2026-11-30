import { describe, it, expect } from 'vitest';
import { Track } from '../models/track.model';
import { BlindtestResult } from './blindtest';
import { BlindtestGame, BlindtestRoundRecord, MAX_GAMES, RECENT_GAMES, parseGames, summarizeGames, toGameRecord } from './blindtest-stats';

const round = (trackId: string, correct: boolean, seconds = 2): BlindtestRoundRecord => ({
  trackId,
  title: `Titre ${trackId}`,
  artist: `Artiste ${trackId}`,
  correct,
  seconds,
});

const game = (rounds: BlindtestRoundRecord[], score: number, bestStreak = 0, playedAt = '2026-11-01T10:00:00.000Z'): BlindtestGame => ({
  playedAt,
  clipSeconds: 10,
  score,
  bestStreak,
  rounds,
});

describe('toGameRecord', () => {
  it('garde le score, la série et le résultat de chaque manche', () => {
    const track = { id: 'a', title: 'So What', artist: 'Miles Davis', hasCover: true } as Track;
    const results: BlindtestResult[] = [
      { round: { answer: track, choices: [track] }, chosenId: 'a', correct: true, seconds: 1.234, points: 900, bonus: 0 },
      { round: { answer: track, choices: [track] }, chosenId: null, correct: false, seconds: 10, points: 0, bonus: 0 },
    ];
    const record = toGameRecord(results, 10, 1, new Date('2026-11-29T20:00:00.000Z'));
    expect(record).toEqual({
      playedAt: '2026-11-29T20:00:00.000Z',
      clipSeconds: 10,
      score: 900,
      bestStreak: 1,
      rounds: [
        { trackId: 'a', title: 'So What', artist: 'Miles Davis', hasCover: true, correct: true, seconds: 1.23 },
        { trackId: 'a', title: 'So What', artist: 'Miles Davis', hasCover: true, correct: false, seconds: 10 },
      ],
    });
  });
});

describe('summarizeGames', () => {
  it('sans partie : tout est à zéro', () => {
    const summary = summarizeGames([]);
    expect(summary).toMatchObject({ games: 0, rounds: 0, accuracy: 0, bestGame: null, meanAnswerSeconds: null, fastest: null, bestStreak: 0 });
    expect(summary.recent).toEqual([]);
  });

  it('calcule la précision, le meilleur score et les temps de réponse', () => {
    const games = [
      game([round('a', true, 3), round('b', false, 10)], 800, 1, '2026-11-01T10:00:00.000Z'),
      game([round('a', true, 1), round('c', true, 2), round('b', false, 4)], 2500, 2, '2026-11-02T10:00:00.000Z'),
    ];
    const summary = summarizeGames(games);
    expect(summary.games).toBe(2);
    expect(summary.rounds).toBe(5);
    expect(summary.correct).toBe(3);
    expect(summary.accuracy).toBe(60);
    expect(summary.bestGame).toEqual({ score: 2500, rounds: 3, playedAt: '2026-11-02T10:00:00.000Z' });
    expect(summary.pointsPerRound).toBe(660);
    expect(summary.meanAnswerSeconds).toBe(2);
    expect(summary.fastest).toEqual({ seconds: 1, title: 'Titre a', artist: 'Artiste a' });
    expect(summary.bestStreak).toBe(2);
    expect(summary.recent.map((g) => g.accuracy)).toEqual([50, 67]);
  });

  it('classe les morceaux les mieux reconnus et les plus ratés', () => {
    const summary = summarizeGames([
      game([round('a', true, 3), round('b', false), round('c', true, 1)], 1000),
      game([round('a', true, 3), round('b', false), round('c', false)], 1000),
    ]);
    expect(summary.bestKnown.map((t) => [t.trackId, t.found, t.meanSeconds])).toEqual([
      ['a', 2, 3],
      ['c', 1, 1],
    ]);
    expect(summary.nemesis.map((t) => [t.trackId, t.missed, t.found])).toEqual([
      ['b', 2, 0],
      ['c', 1, 1],
    ]);
  });

  it('ne garde que les dernières parties pour le graphique', () => {
    const games = Array.from({ length: RECENT_GAMES + 3 }, (_, i) => game([round('a', true)], i + 1));
    const recent = summarizeGames(games).recent;
    expect(recent).toHaveLength(RECENT_GAMES);
    expect(recent.at(-1)?.score).toBe(RECENT_GAMES + 3);
  });

  it('une partie à zéro point n’est pas un record', () => {
    expect(summarizeGames([game([round('a', false)], 0)]).bestGame).toBeNull();
  });
});

describe('parseGames', () => {
  it('ignore un stockage vide, illisible ou mal formé', () => {
    expect(parseGames(null)).toEqual([]);
    expect(parseGames('{oops')).toEqual([]);
    expect(parseGames('{"a":1}')).toEqual([]);
    expect(parseGames(JSON.stringify([game([], 10), { score: 'x' }, null]))).toHaveLength(1);
  });

  it('borne l’historique', () => {
    expect(MAX_GAMES).toBeGreaterThanOrEqual(100);
  });
});
