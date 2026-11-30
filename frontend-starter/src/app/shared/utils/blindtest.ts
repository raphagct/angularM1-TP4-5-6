import { Track } from '../models/track.model';

/** Number of answers proposed in each round (fewer if the library is smaller). */
export const BLINDTEST_CHOICES = 4;
/** A blind test needs at least two different tracks to propose a choice. */
export const BLINDTEST_MIN_TRACKS = 2;
/** Points for an instant right answer, and for a right answer at the last moment. */
export const MAX_POINTS = 1000;
export const MIN_POINTS = 200;
/** Bonus per consecutive right answer after the first one, capped. */
export const STREAK_BONUS = 100;
export const MAX_STREAK_BONUS = 500;

/** One round: the track to find and the proposed answers (the right one included). */
export interface BlindtestRound {
  answer: Track;
  choices: Track[];
}

/** What happened in a round once it is over. */
export interface BlindtestResult {
  round: BlindtestRound;
  /** Id of the chosen track, null when the player skipped or ran out of time. */
  chosenId: string | null;
  correct: boolean;
  /** Seconds of the extract heard before answering. */
  seconds: number;
  points: number;
  bonus: number;
}

/** Fisher–Yates shuffle; returns a new array. */
export function shuffle<T>(items: readonly T[], random: () => number = Math.random): T[] {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

const normalize = (value: string | undefined) =>
  (value ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/** Two tracks with the same key would show the same answer twice. */
export function trackKey(track: Track): string {
  return `${normalize(track.title)}|${normalize(track.artist)}`;
}

/** Keeps the first track of each title + artist (the same song uploaded twice). */
export function uniqueTracks(tracks: readonly Track[]): Track[] {
  const seen = new Set<string>();
  return tracks.filter((track) => {
    const key = trackKey(track);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * Draws `count` rounds: each track is to be found at most once, and the other
 * answers are drawn from the rest of the library.
 */
export function buildRounds(
  tracks: readonly Track[],
  count: number,
  random: () => number = Math.random,
  choices = BLINDTEST_CHOICES,
): BlindtestRound[] {
  const pool = uniqueTracks(tracks);
  if (pool.length < BLINDTEST_MIN_TRACKS) return [];
  return shuffle(pool, random)
    .slice(0, Math.max(0, count))
    .map((answer) => {
      const others = shuffle(
        pool.filter((track) => track !== answer),
        random,
      ).slice(0, choices - 1);
      return { answer, choices: shuffle([answer, ...others], random) };
    });
}

/**
 * Where the extract starts: somewhere between 15 % and 55 % of the track, to
 * skip the intro (often silent or too easy) and stay away from the end. The
 * extract always fits in the track; a short or unknown track starts at 0.
 */
export function clipStart(duration: number | undefined, clipSeconds: number, random: () => number = Math.random): number {
  if (!duration || !Number.isFinite(duration) || duration <= clipSeconds) return 0;
  const start = duration * 0.15 + random() * duration * 0.4;
  return Math.round(Math.min(start, duration - clipSeconds) * 10) / 10;
}

/**
 * Points of an answer: from MAX_POINTS (instant) down to MIN_POINTS (at the
 * end of the extract), plus a bonus for consecutive right answers. `streak`
 * counts this answer: the first right answer of a series has no bonus.
 */
export function scoreAnswer(
  correct: boolean,
  seconds: number,
  clipSeconds: number,
  streak: number,
): { points: number; bonus: number } {
  if (!correct) return { points: 0, bonus: 0 };
  const ratio = clipSeconds > 0 ? Math.min(1, Math.max(0, seconds / clipSeconds)) : 1;
  const base = Math.round(MAX_POINTS - (MAX_POINTS - MIN_POINTS) * ratio);
  const bonus = Math.min(MAX_STREAK_BONUS, Math.max(0, streak - 1) * STREAK_BONUS);
  return { points: base + bonus, bonus };
}
