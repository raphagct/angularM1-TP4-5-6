import { Component, DestroyRef, ElementRef, computed, inject, signal, viewChild } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { NgIcon, provideIcons } from '@ng-icons/core';
import {
  lucideCheck,
  lucideCircleCheck,
  lucideCircleX,
  lucideCrown,
  lucideDisc3,
  lucideFlame,
  lucideMusic,
  lucidePlay,
  lucideRotateCcw,
  lucideSettings2,
  lucideSkipForward,
  lucideTimer,
  lucideTrophy,
  lucideX,
} from '@ng-icons/lucide';
import { Track } from '@/shared/models/track.model';
import { TrackService } from '@/shared/services/track.service';
import { ZardButtonComponent } from '@/shared/components/button';
import { TrackCoverComponent } from '@/shared/components/track-cover';
import {
  BLINDTEST_MIN_TRACKS,
  BlindtestResult,
  BlindtestRound,
  buildRounds,
  clipStart,
  scoreAnswer,
  uniqueTracks,
} from '@/shared/utils/blindtest';
import { isInstrumental } from '@/shared/utils/track-kind';
import { toGameRecord } from '@/shared/utils/blindtest-stats';
import { BlindtestHistoryService } from '@/shared/services/blindtest-history.service';

export type BlindtestPhase = 'setup' | 'playing' | 'revealed' | 'finished';

export const ROUND_OPTIONS = [5, 10, 20];
export const CLIP_OPTIONS = [5, 10, 20];
const DEFAULT_ROUNDS = 10;
const DEFAULT_CLIP = 10;
/** Best score per number of rounds, kept in this browser only. */
export const BEST_SCORE_KEY = 'mash.blindtest.best';

@Component({
  selector: 'app-blindtest-page',
  imports: [DecimalPipe, RouterLink, NgIcon, ZardButtonComponent, TrackCoverComponent],
  templateUrl: './blindtest-page.html',
  styleUrl: './blindtest-page.css',
  host: { '(document:keydown)': 'onKey($event)' },
  viewProviders: [
    provideIcons({
      lucideCheck,
      lucideCircleCheck,
      lucideCircleX,
      lucideCrown,
      lucideDisc3,
      lucideFlame,
      lucideMusic,
      lucidePlay,
      lucideRotateCcw,
      lucideSettings2,
      lucideSkipForward,
      lucideTimer,
      lucideTrophy,
      lucideX,
    }),
  ],
})
export class BlindtestPageComponent {
  private readonly service = inject(TrackService);
  private readonly history = inject(BlindtestHistoryService);
  private readonly player = viewChild.required<ElementRef<HTMLAudioElement>>('player');

  readonly minTracks = BLINDTEST_MIN_TRACKS;
  readonly clipOptions = CLIP_OPTIONS;

  /** Source of randomness; replaced in tests for reproducible games. */
  random: () => number = Math.random;

  readonly library = signal<Track[]>([]);
  readonly loading = signal(true);
  readonly error = signal<string | null>(null);
  /** The same song uploaded twice counts once. */
  /** Songs only: an instrumental would be a guess on the beat, not on the song. */
  readonly songs = computed(() => this.library().filter((track) => !isInstrumental(track)));
  readonly playable = computed(() => uniqueTracks(this.songs()));
  /** 5, 10, 20 when the library is big enough, and always "all". */
  readonly roundOptions = computed(() => {
    const total = this.playable().length;
    return [...ROUND_OPTIONS.filter((option) => option < total), total];
  });

  readonly roundCount = signal(DEFAULT_ROUNDS);
  readonly clipSeconds = signal(DEFAULT_CLIP);

  readonly phase = signal<BlindtestPhase>('setup');
  readonly rounds = signal<BlindtestRound[]>([]);
  readonly index = signal(0);
  readonly round = computed<BlindtestRound | null>(() => this.rounds()[this.index()] ?? null);
  readonly isLastRound = computed(() => this.index() >= this.rounds().length - 1);
  readonly results = signal<BlindtestResult[]>([]);
  readonly lastResult = computed(() => (this.phase() === 'revealed' ? (this.results().at(-1) ?? null) : null));
  readonly score = computed(() => this.results().reduce((sum, result) => sum + result.points, 0));
  readonly correctCount = computed(() => this.results().filter((result) => result.correct).length);
  readonly streak = signal(0);
  readonly bestStreak = computed(() => {
    let best = 0;
    let current = 0;
    for (const result of this.results()) {
      current = result.correct ? current + 1 : 0;
      best = Math.max(best, current);
    }
    return best;
  });

  /** True once the extract of the current round has started playing. */
  readonly started = signal(false);
  readonly buffering = signal(false);
  readonly audioError = signal(false);
  /** The browser refused to play without a click (autoplay policy). */
  readonly needsClick = signal(false);
  /** Seconds of the extract heard so far, taken from the audio position. */
  readonly elapsed = signal(0);
  readonly progress = computed(() => Math.min(1, this.elapsed() / this.clipSeconds()));
  readonly remaining = computed(() => Math.max(0, Math.ceil(this.clipSeconds() - this.elapsed())));

  /** Bumped when a best score is saved, so the computed below reads the storage again. */
  private readonly savedBest = signal(0);
  readonly bestScore = computed(() => {
    this.savedBest();
    const count = this.phase() === 'setup' ? this.roundCount() : this.rounds().length;
    return readBest(count);
  });
  readonly newRecord = signal(false);

  private clipFrom: number | null = null;
  private roundId = 0;
  private triedFallback = false;
  private frame = 0;
  /** Signed links, fetched once per track (the next round is fetched in advance). */
  private readonly urls = new Map<string, Promise<string>>();
  private readonly blobUrls: string[] = [];

  constructor() {
    this.load();
    inject(DestroyRef).onDestroy(() => {
      this.roundId++;
      this.stopLoop();
      this.player().nativeElement.pause();
      for (const url of this.blobUrls) URL.revokeObjectURL(url);
    });
  }

  load(): void {
    this.loading.set(true);
    this.error.set(null);
    this.service.listAll().subscribe({
      next: (tracks) => {
        console.debug('[Blindtest] Bibliothèque chargée', tracks.length);
        this.library.set(tracks);
        this.roundCount.set(Math.min(DEFAULT_ROUNDS, this.playable().length));
        this.loading.set(false);
      },
      error: (error) => {
        console.error('[Blindtest] Chargement de la bibliothèque impossible', error);
        this.error.set('Impossible de charger votre bibliothèque.');
        this.loading.set(false);
      },
    });
  }

  /** Label of a rounds option: the whole library is shown as "All". */
  roundLabel(option: number): string {
    return option === this.playable().length && !ROUND_OPTIONS.includes(option) ? `Tout · ${option}` : `${option}`;
  }

  /** Draws new rounds with the current settings and plays the first one. */
  start(): void {
    const rounds = buildRounds(this.songs(), this.roundCount(), this.random);
    if (!rounds.length) return;
    this.rounds.set(rounds);
    this.index.set(0);
    this.results.set([]);
    this.streak.set(0);
    this.newRecord.set(false);
    this.playRound();
  }

  /**
   * Chooses an answer, or skips the round with null. Points depend on how
   * much of the extract was heard; the extract keeps playing during the reveal.
   */
  answer(choice: Track | null): void {
    const round = this.round();
    if (this.phase() !== 'playing' || !round) return;
    if (choice && !this.started()) return;
    const seconds = Math.min(this.clipSeconds(), this.heardSeconds());
    const correct = choice?.id === round.answer.id;
    const streak = correct ? this.streak() + 1 : 0;
    const { points, bonus } = scoreAnswer(correct, seconds, this.clipSeconds(), streak);
    this.streak.set(streak);
    this.results.update((results) => [...results, { round, chosenId: choice?.id ?? null, correct, seconds, points, bonus }]);
    this.stopLoop();
    this.needsClick.set(false);
    this.phase.set('revealed');
  }

  next(): void {
    if (this.phase() !== 'revealed') return;
    if (this.isLastRound()) {
      this.finish();
      return;
    }
    this.index.update((index) => index + 1);
    this.playRound();
  }

  /** Back to the settings; the current game is dropped. */
  quit(): void {
    this.roundId++;
    this.stopLoop();
    this.player().nativeElement.pause();
    this.phase.set('setup');
  }

  /** Plays the extract after the browser refused to start it on its own. */
  resume(): void {
    this.needsClick.set(false);
    this.player()
      .nativeElement.play()
      .catch((error: unknown) => console.error('[Blindtest] Lecture refusée', error));
  }

  /**
   * Arrow keys in the settings radio groups move the choice and the focus,
   * like native radio buttons (only the checked one is in the Tab order).
   */
  onRadioKey(event: KeyboardEvent, group: 'rounds' | 'clip'): void {
    const step = ({ ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 } as Record<string, number>)[event.key];
    if (!step) return;
    event.preventDefault();
    const options: readonly number[] = group === 'rounds' ? this.roundOptions() : this.clipOptions;
    const selected = group === 'rounds' ? this.roundCount : this.clipSeconds;
    const index = (options.indexOf(selected()) + step + options.length) % options.length;
    selected.set(options[index]);
    (event.currentTarget as HTMLElement).querySelectorAll<HTMLElement>('[role="radio"]')[index]?.focus();
  }

  onKey(event: KeyboardEvent): void {
    if (event.ctrlKey || event.metaKey || event.altKey || event.repeat) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest?.('input, textarea, select, [contenteditable="true"]')) return;

    const choices = this.round()?.choices ?? [];
    const number = Number(event.key);
    if (this.phase() === 'playing' && Number.isInteger(number) && number >= 1 && number <= choices.length) {
      event.preventDefault();
      this.answer(choices[number - 1]);
      return;
    }
    // On a focused button, Enter and Space already click it.
    if (this.phase() === 'revealed' && (event.key === 'Enter' || event.key === ' ') && !target?.closest?.('button, a')) {
      event.preventDefault();
      this.next();
    }
  }

  /** Once the duration is known, jumps to the extract and plays it. */
  onMetadata(): void {
    const round = this.round();
    if (this.phase() !== 'playing' || !round || this.clipFrom !== null) return;
    const element = this.player().nativeElement;
    const duration = Number.isFinite(element.duration) && element.duration > 0 ? element.duration : round.answer.duration;
    this.clipFrom = clipStart(duration, this.clipSeconds(), this.random);
    element.currentTime = this.clipFrom;
    element.play().catch((error: unknown) => {
      console.error('[Blindtest] Lecture automatique refusée', error);
      if (error instanceof DOMException && error.name === 'NotAllowedError') {
        this.needsClick.set(true);
        this.buffering.set(false);
      }
    });
  }

  onPlaying(): void {
    if (this.phase() !== 'playing') return;
    this.buffering.set(false);
    this.needsClick.set(false);
    this.started.set(true);
    this.startLoop();
  }

  onWaiting(): void {
    if (this.phase() === 'playing') this.buffering.set(true);
  }

  /** A track shorter than the extract: the round ends with it. */
  onEnded(): void {
    if (this.phase() === 'playing' && this.started()) this.timeUp();
  }

  /** The signed link failed: the whole file is downloaded instead, once. */
  onError(): void {
    const round = this.round();
    if (this.phase() !== 'playing' || !round || !this.player().nativeElement.getAttribute('src')) return;
    if (this.triedFallback) {
      this.failAudio();
      return;
    }
    this.triedFallback = true;
    const id = this.roundId;
    console.warn('[Blindtest] Lecture en flux impossible, téléchargement du fichier', round.answer.id);
    firstValueFrom(this.service.audio(round.answer.id))
      .then((blob) => {
        if (id !== this.roundId) return;
        const url = URL.createObjectURL(blob);
        this.blobUrls.push(url);
        this.player().nativeElement.src = url;
      })
      .catch(() => {
        if (id === this.roundId) this.failAudio();
      });
  }

  /** Reads the audio position; ends the round when the extract is over. */
  tick(): void {
    if (this.phase() !== 'playing' || this.clipFrom === null) return;
    const heard = this.heardSeconds();
    this.elapsed.set(heard);
    if (heard >= this.clipSeconds()) this.timeUp();
  }

  /** Classes of an answer button once the round is revealed. */
  choiceState(choice: Track): 'correct' | 'wrong' | 'dim' | null {
    const result = this.lastResult();
    if (!result) return null;
    if (choice.id === result.round.answer.id) return 'correct';
    return choice.id === result.chosenId ? 'wrong' : 'dim';
  }

  /** "Time's up" when the whole extract was heard, "Skipped" otherwise. */
  timedOut(result: BlindtestResult): boolean {
    return !result.chosenId && result.seconds >= this.clipSeconds();
  }

  /** Seconds of the extract heard, read from the audio position (a stalled stream does not count). */
  private heardSeconds(): number {
    if (this.clipFrom === null) return this.elapsed();
    return Math.max(this.elapsed(), this.player().nativeElement.currentTime - this.clipFrom);
  }

  private timeUp(): void {
    this.elapsed.set(this.clipSeconds());
    this.answer(null);
  }

  private playRound(): void {
    const round = this.round();
    if (!round) return;
    const id = ++this.roundId;
    this.stopLoop();
    this.phase.set('playing');
    this.started.set(false);
    this.buffering.set(true);
    this.audioError.set(false);
    this.needsClick.set(false);
    this.elapsed.set(0);
    this.clipFrom = null;
    this.triedFallback = false;

    const element = this.player().nativeElement;
    element.pause();
    this.urlFor(round.answer.id)
      .then((url) => {
        if (id === this.roundId) element.src = url;
      })
      .catch((error: unknown) => {
        console.error('[Blindtest] Lien de lecture indisponible', error);
        if (id === this.roundId) this.failAudio();
      });

    // The next extract is ready as soon as the player clicks "Next".
    const following = this.rounds()[this.index() + 1];
    if (following) this.urlFor(following.answer.id).catch(() => undefined);
  }

  private finish(): void {
    this.roundId++;
    this.stopLoop();
    this.player().nativeElement.pause();
    const count = this.rounds().length;
    const previous = readBest(count);
    if (this.score() > 0 && this.score() > (previous ?? 0)) {
      this.newRecord.set(previous !== null);
      writeBest(count, this.score());
      this.savedBest.update((version) => version + 1);
    }
    this.history.add(toGameRecord(this.results(), this.clipSeconds(), this.bestStreak()));
    this.phase.set('finished');
  }

  private failAudio(): void {
    this.audioError.set(true);
    this.buffering.set(false);
  }

  private urlFor(trackId: string): Promise<string> {
    let url = this.urls.get(trackId);
    if (!url) {
      url = firstValueFrom(this.service.audioUrl(trackId)).then((response) => response.url);
      // A failed link is asked again next time instead of failing forever.
      url.catch(() => this.urls.delete(trackId));
      this.urls.set(trackId, url);
    }
    return url;
  }

  private startLoop(): void {
    this.stopLoop();
    if (typeof requestAnimationFrame === 'undefined') return;
    const loop = () => {
      this.tick();
      this.frame = this.phase() === 'playing' ? requestAnimationFrame(loop) : 0;
    };
    this.frame = requestAnimationFrame(loop);
  }

  private stopLoop(): void {
    if (this.frame && typeof cancelAnimationFrame !== 'undefined') cancelAnimationFrame(this.frame);
    this.frame = 0;
  }
}

/** Storage can be missing or blocked (private window): the game works without it. */
function readBest(rounds: number): number | null {
  try {
    const value = Number(localStorage.getItem(`${BEST_SCORE_KEY}.${rounds}`));
    return Number.isFinite(value) && value > 0 ? value : null;
  } catch {
    return null;
  }
}

function writeBest(rounds: number, score: number): void {
  try {
    localStorage.setItem(`${BEST_SCORE_KEY}.${rounds}`, String(score));
  } catch {
    // The record is simply not kept.
  }
}
