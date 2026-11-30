import { Track } from '../models/track.model';
import { shuffle, uniqueTracks } from './blindtest';

/** One duel of the bracket; a side is empty until the previous duel is decided. */
export interface TournamentMatch {
  a: Track | null;
  b: Track | null;
  winner: Track | null;
}

/** Rounds of the bracket, the first one with every track, the last one the final. */
export type Bracket = TournamentMatch[][];

/** Position of a duel in the bracket. */
export interface MatchRef {
  round: number;
  index: number;
}

/** Sizes offered: a bracket needs a power of two to pair every track. */
export const BRACKET_SIZES = [4, 8, 16, 32] as const;

/** The sizes this library can fill. */
export function availableSizes(trackCount: number): number[] {
  return BRACKET_SIZES.filter((size) => size <= trackCount);
}

/**
 * Draws `size` different tracks and pairs them for the first round; the next
 * rounds start empty and fill up as the votes come in.
 */
export function buildBracket(tracks: readonly Track[], size: number, random: () => number = Math.random): Bracket {
  const drawn = shuffle(uniqueTracks(tracks), random).slice(0, size);
  if (drawn.length < 2 || drawn.length !== size) return [];
  const rounds: Bracket = [];
  const first: TournamentMatch[] = [];
  for (let i = 0; i < size; i += 2) first.push({ a: drawn[i], b: drawn[i + 1], winner: null });
  rounds.push(first);
  for (let matches = size / 4; matches >= 1; matches /= 2) {
    rounds.push(Array.from({ length: matches }, () => ({ a: null, b: null, winner: null })));
  }
  return rounds;
}

/** The next duel to vote on, round by round, or null once the champion is known. */
export function nextMatch(bracket: Bracket): MatchRef | null {
  for (let round = 0; round < bracket.length; round++) {
    const index = bracket[round].findIndex((match) => match.a && match.b && !match.winner);
    if (index >= 0) return { round, index };
  }
  return null;
}

/**
 * Records a vote and moves the winner to its place in the next round
 * (duels 0 and 1 feed the first duel of the next round, and so on).
 * Returns a new bracket: the previous one can be kept to undo the vote.
 */
export function vote(bracket: Bracket, { round, index }: MatchRef, winner: Track): Bracket {
  const match = bracket[round]?.[index];
  if (!match || match.winner || (winner.id !== match.a?.id && winner.id !== match.b?.id)) return bracket;
  const next = bracket.map((matches) => matches.map((m) => ({ ...m })));
  next[round][index].winner = winner;
  const target = next[round + 1]?.[Math.floor(index / 2)];
  if (target) target[index % 2 === 0 ? 'a' : 'b'] = winner;
  return next;
}

/** The winner of the final, or null while the tournament goes on. */
export function champion(bracket: Bracket): Track | null {
  return bracket.at(-1)?.[0]?.winner ?? null;
}

/** Votes cast and votes needed: a bracket of n tracks has n - 1 duels. */
export function progress(bracket: Bracket): { done: number; total: number } {
  const matches = bracket.flat();
  return { done: matches.filter((match) => match.winner).length, total: matches.length };
}

/** "Finale", "Demi-finales"… counted from the end, whatever the size. */
export function roundName(round: number, roundCount: number): string {
  const fromEnd = roundCount - 1 - round;
  return ['Finale', 'Demi-finales', 'Quarts de finale', 'Huitièmes de finale', 'Seizièmes de finale'][fromEnd] ?? `Tour ${round + 1}`;
}
