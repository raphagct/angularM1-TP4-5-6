import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { NgIcon, provideIcons } from '@ng-icons/core';
import {
  lucideCrown,
  lucideMusic,
  lucidePause,
  lucidePlay,
  lucideRotateCcw,
  lucideSettings2,
  lucideSwords,
  lucideTrophy,
  lucideUndo2,
} from '@ng-icons/lucide';
import { Track } from '@/shared/models/track.model';
import { TrackService } from '@/shared/services/track.service';
import { ExtractPlayer } from '@/shared/services/extract-player.service';
import { ZardButtonComponent } from '@/shared/components/button';
import { TrackCoverComponent } from '@/shared/components/track-cover';
import { uniqueTracks } from '@/shared/utils/blindtest';
import { isInstrumental } from '@/shared/utils/track-kind';
import {
  Bracket,
  TournamentMatch,
  availableSizes,
  buildBracket,
  champion,
  nextMatch,
  progress,
  roundName,
  vote,
} from '@/shared/utils/tournament';

export type TournamentPhase = 'setup' | 'playing' | 'finished';
export type TournamentPool = 'song' | 'instrumental' | 'all';

/** Seconds of each extract: enough to recall a track, short enough to compare two. */
export const EXTRACT_SECONDS = 25;
const DEFAULT_SIZE = 8;

/**
 * Tournament: tracks of the library meet in duels, in a bracket; at each duel
 * the user votes for the one they prefer, until a single track is left.
 */
@Component({
  selector: 'app-tournament-page',
  imports: [RouterLink, NgIcon, ZardButtonComponent, TrackCoverComponent],
  templateUrl: './tournament-page.html',
  styleUrl: './tournament-page.css',
  providers: [ExtractPlayer],
  host: { '(document:keydown)': 'onKey($event)' },
  viewProviders: [
    provideIcons({
      lucideCrown,
      lucideMusic,
      lucidePause,
      lucidePlay,
      lucideRotateCcw,
      lucideSettings2,
      lucideSwords,
      lucideTrophy,
      lucideUndo2,
    }),
  ],
})
export class TournamentPageComponent {
  private readonly tracks = inject(TrackService);
  readonly player = inject(ExtractPlayer);

  /** Source of randomness; replaced in tests for reproducible brackets. */
  random: () => number = Math.random;

  readonly library = signal<Track[]>([]);
  readonly loading = signal(true);
  readonly error = signal<string | null>(null);

  readonly poolOptions: { value: TournamentPool; label: string }[] = [
    { value: 'song', label: 'Musique' },
    { value: 'instrumental', label: 'Instrumentals' },
    { value: 'all', label: 'Tout' },
  ];
  readonly pool = signal<TournamentPool>('song');
  /** Tracks of each pool, the same song uploaded twice counted once. */
  readonly pools = computed(() => {
    const all = uniqueTracks(this.library());
    return {
      song: all.filter((track) => !isInstrumental(track)),
      instrumental: all.filter(isInstrumental),
      all,
    };
  });
  readonly poolTracks = computed(() => this.pools()[this.pool()]);
  readonly sizes = computed(() => availableSizes(this.poolTracks().length));
  readonly size = signal(DEFAULT_SIZE);

  readonly phase = signal<TournamentPhase>('setup');
  readonly bracket = signal<Bracket>([]);
  /** Brackets before each vote, to undo the last ones. */
  private readonly history = signal<Bracket[]>([]);
  readonly canUndo = computed(() => this.history().length > 0);

  readonly current = computed(() => nextMatch(this.bracket()));
  readonly match = computed<TournamentMatch | null>(() => {
    const ref = this.current();
    return ref ? this.bracket()[ref.round][ref.index] : null;
  });
  readonly roundTitle = computed(() => {
    const ref = this.current();
    return ref ? roundName(ref.round, this.bracket().length) : '';
  });
  readonly progress = computed(() => progress(this.bracket()));
  readonly champion = computed(() => champion(this.bracket()));

  constructor() {
    this.load();
    // A pool with fewer tracks keeps the biggest size it can fill.
    effect(() => {
      const sizes = this.sizes();
      const size = untracked(this.size);
      if (sizes.length && !sizes.includes(size)) this.size.set(sizes.filter((s) => s <= size).at(-1) ?? sizes[0]);
    });
  }

  load(): void {
    this.loading.set(true);
    this.error.set(null);
    this.tracks.listAll().subscribe({
      next: (tracks) => {
        this.library.set(tracks);
        // Few songs but many instrumentals: start where there is enough to play.
        if (this.pools().song.length < 4 && this.pools().all.length >= 4) this.pool.set('all');
        this.loading.set(false);
      },
      error: (error) => {
        console.error('[Tournament] Chargement de la bibliothèque impossible', error);
        this.error.set('Impossible de charger votre bibliothèque.');
        this.loading.set(false);
      },
    });
  }

  start(): void {
    const bracket = buildBracket(this.poolTracks(), this.size(), this.random);
    if (!bracket.length) return;
    this.player.stop();
    this.bracket.set(bracket);
    this.history.set([]);
    this.phase.set('playing');
  }

  /** Votes for one side of the current duel. */
  choose(side: 'a' | 'b'): void {
    const ref = this.current();
    const winner = this.match()?.[side];
    if (this.phase() !== 'playing' || !ref || !winner) return;
    this.player.stop();
    this.history.update((history) => [...history, this.bracket()]);
    this.bracket.update((bracket) => vote(bracket, ref, winner));
    if (this.champion()) this.phase.set('finished');
  }

  undo(): void {
    const history = this.history();
    if (!history.length) return;
    this.player.stop();
    this.bracket.set(history.at(-1)!);
    this.history.set(history.slice(0, -1));
    this.phase.set('playing');
  }

  /** Plays the heart of the track (from a third of it), or stops it. */
  listen(track: Track): void {
    if (this.player.playing() === track.id) {
      this.player.stop();
      return;
    }
    const from = track.duration ? Math.max(0, Math.min(track.duration / 3, track.duration - EXTRACT_SECONDS)) : 0;
    void this.player.play(track, from, from + EXTRACT_SECONDS);
  }

  quit(): void {
    this.player.stop();
    this.phase.set('setup');
  }

  /** Position of a duel in its round, e.g. "Match 2 / 4". */
  matchLabel(): string {
    const ref = this.current();
    return ref ? `Match ${ref.index + 1} / ${this.bracket()[ref.round].length}` : '';
  }

  roundLabel(round: number): string {
    return roundName(round, this.bracket().length);
  }

  isCurrent(round: number, index: number): boolean {
    const ref = this.current();
    return !!ref && ref.round === round && ref.index === index;
  }

  /** ← / → (or 1 / 2) vote for the left / right track, Ctrl+Z undoes. */
  onKey(event: KeyboardEvent): void {
    const target = event.target as HTMLElement | null;
    if (target?.closest?.('input, textarea, select, [contenteditable="true"]')) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
      event.preventDefault();
      this.undo();
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey || event.repeat || this.phase() !== 'playing') return;
    if (event.key === 'ArrowLeft' || event.key === '1') {
      event.preventDefault();
      this.choose('a');
    } else if (event.key === 'ArrowRight' || event.key === '2') {
      event.preventDefault();
      this.choose('b');
    }
  }
}
