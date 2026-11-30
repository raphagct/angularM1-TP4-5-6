import { Injectable, computed, inject, signal } from '@angular/core';
import { AuthService } from './auth.service';
import { BlindtestGame, MAX_GAMES, parseGames } from '../utils/blindtest-stats';

/** Finished games are kept per user, in this browser (the API has no blind test route). */
export const HISTORY_KEY = 'mash.blindtest.history';

/** History of the blind test games of the signed-in user. */
@Injectable({ providedIn: 'root' })
export class BlindtestHistoryService {
  private readonly auth = inject(AuthService);
  /** Bumped on each write, so `games` reads the storage again. */
  private readonly version = signal(0);

  private readonly key = computed(() => `${HISTORY_KEY}.${this.auth.currentUser()?.id ?? 'guest'}`);

  /** Games of the current user, oldest first. */
  readonly games = computed<BlindtestGame[]>(() => {
    this.version();
    try {
      return parseGames(localStorage.getItem(this.key()));
    } catch {
      return [];
    }
  });

  add(game: BlindtestGame): void {
    try {
      localStorage.setItem(this.key(), JSON.stringify([...this.games(), game].slice(-MAX_GAMES)));
    } catch (error) {
      // Storage blocked or full: the game is simply not counted.
      console.warn('[Blindtest] Historique non enregistré', error);
    }
    this.version.update((version) => version + 1);
  }
}
