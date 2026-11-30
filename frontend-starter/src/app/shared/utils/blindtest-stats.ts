import { BlindtestResult } from './blindtest';

/** A round of a finished game, with only what the statistics need. */
export interface BlindtestRoundRecord {
  trackId: string;
  title: string;
  artist?: string;
  hasCover?: boolean;
  correct: boolean;
  /** Seconds of the extract heard before answering (or the whole extract). */
  seconds: number;
}

/** A finished game, as kept in the history. */
export interface BlindtestGame {
  playedAt: string;
  clipSeconds: number;
  score: number;
  bestStreak: number;
  rounds: BlindtestRoundRecord[];
}

/** A track of the library seen in several games. */
export interface BlindtestTrackStat {
  trackId: string;
  title: string;
  artist?: string;
  hasCover?: boolean;
  found: number;
  missed: number;
  /** Mean answer time of the right answers, null if never found. */
  meanSeconds: number | null;
}

/** One bar of the "recent games" chart. */
export interface BlindtestRecentGame {
  playedAt: string;
  score: number;
  rounds: number;
  correct: number;
  /** Share of right answers, 0–100. */
  accuracy: number;
}

export interface BlindtestSummary {
  games: number;
  rounds: number;
  correct: number;
  /** Share of right answers over all rounds, 0–100. */
  accuracy: number;
  totalScore: number;
  /** Best score of a game, with its number of rounds (scores only compare at equal length). */
  bestGame: { score: number; rounds: number; playedAt: string } | null;
  /** Mean points per round, comparable between games of different lengths. */
  pointsPerRound: number;
  /** Mean answer time of the right answers. */
  meanAnswerSeconds: number | null;
  fastest: { seconds: number; title: string; artist?: string } | null;
  bestStreak: number;
  /** Oldest first, at most `RECENT_GAMES`. */
  recent: BlindtestRecentGame[];
  /** Tracks found the most often (then the fastest). */
  bestKnown: BlindtestTrackStat[];
  /** Tracks missed the most often (then the least found). */
  nemesis: BlindtestTrackStat[];
}

export const RECENT_GAMES = 12;
export const TRACK_RANKING_SIZE = 3;
/** History kept per user; older games are dropped. */
export const MAX_GAMES = 200;

/** Turns the results of a finished game into a history record. */
export function toGameRecord(
  results: readonly BlindtestResult[],
  clipSeconds: number,
  bestStreak: number,
  playedAt: Date = new Date(),
): BlindtestGame {
  return {
    playedAt: playedAt.toISOString(),
    clipSeconds,
    score: results.reduce((sum, result) => sum + result.points, 0),
    bestStreak,
    rounds: results.map(({ round, correct, seconds }) => ({
      trackId: round.answer.id,
      title: round.answer.title,
      artist: round.answer.artist,
      hasCover: round.answer.hasCover,
      correct,
      seconds: Math.round(seconds * 100) / 100,
    })),
  };
}

const percent = (part: number, total: number) => (total ? Math.round((part / total) * 100) : 0);

/** Every statistic shown on the profile, from the game history (oldest first). */
export function summarizeGames(games: readonly BlindtestGame[]): BlindtestSummary {
  const rounds = games.flatMap((game) => game.rounds);
  const right = rounds.filter((round) => round.correct);
  const totalScore = games.reduce((sum, game) => sum + game.score, 0);

  let bestGame: BlindtestSummary['bestGame'] = null;
  for (const game of games) {
    if (game.score > 0 && (!bestGame || game.score > bestGame.score)) {
      bestGame = { score: game.score, rounds: game.rounds.length, playedAt: game.playedAt };
    }
  }

  let fastest: BlindtestSummary['fastest'] = null;
  for (const round of right) {
    if (!fastest || round.seconds < fastest.seconds) {
      fastest = { seconds: round.seconds, title: round.title, artist: round.artist };
    }
  }

  const byTrack = new Map<string, BlindtestTrackStat & { foundSeconds: number }>();
  for (const round of rounds) {
    const stat = byTrack.get(round.trackId) ?? {
      trackId: round.trackId,
      title: round.title,
      artist: round.artist,
      hasCover: round.hasCover,
      found: 0,
      missed: 0,
      meanSeconds: null,
      foundSeconds: 0,
    };
    // The latest title wins: a track renamed since is shown with its new name.
    Object.assign(stat, { title: round.title, artist: round.artist, hasCover: round.hasCover });
    if (round.correct) {
      stat.found++;
      stat.foundSeconds += round.seconds;
    } else {
      stat.missed++;
    }
    byTrack.set(round.trackId, stat);
  }
  const tracks: BlindtestTrackStat[] = [...byTrack.values()].map(({ foundSeconds, ...stat }) => ({
    ...stat,
    meanSeconds: stat.found ? foundSeconds / stat.found : null,
  }));

  return {
    games: games.length,
    rounds: rounds.length,
    correct: right.length,
    accuracy: percent(right.length, rounds.length),
    totalScore,
    bestGame,
    pointsPerRound: rounds.length ? Math.round(totalScore / rounds.length) : 0,
    meanAnswerSeconds: right.length ? right.reduce((sum, round) => sum + round.seconds, 0) / right.length : null,
    fastest,
    bestStreak: Math.max(0, ...games.map((game) => game.bestStreak)),
    recent: games.slice(-RECENT_GAMES).map((game) => {
      const correct = game.rounds.filter((round) => round.correct).length;
      return {
        playedAt: game.playedAt,
        score: game.score,
        rounds: game.rounds.length,
        correct,
        accuracy: percent(correct, game.rounds.length),
      };
    }),
    bestKnown: tracks
      .filter((track) => track.found > 0)
      .sort((a, b) => b.found - a.found || (a.meanSeconds ?? 0) - (b.meanSeconds ?? 0))
      .slice(0, TRACK_RANKING_SIZE),
    nemesis: tracks
      .filter((track) => track.missed > 0)
      .sort((a, b) => b.missed - a.missed || a.found - b.found)
      .slice(0, TRACK_RANKING_SIZE),
  };
}

/** Keeps only well-formed games: the history comes from browser storage. */
export function parseGames(raw: string | null): BlindtestGame[] {
  if (!raw) return [];
  try {
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value)) return [];
    return value.filter(
      (game): game is BlindtestGame =>
        !!game &&
        typeof game === 'object' &&
        typeof game.playedAt === 'string' &&
        typeof game.score === 'number' &&
        Array.isArray(game.rounds),
    );
  } catch {
    return [];
  }
}
