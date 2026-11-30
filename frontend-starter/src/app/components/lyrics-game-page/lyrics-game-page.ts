import { Component, ElementRef, computed, effect, inject, signal, viewChild } from '@angular/core';
import { RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { NgIcon, provideIcons } from '@ng-icons/core';
import {
  lucideCheck,
  lucideMicVocal,
  lucidePlay,
  lucideRotateCcw,
  lucideSettings2,
  lucideSquare,
  lucideTrophy,
  lucideVolume2,
  lucideX,
} from '@ng-icons/lucide';
import { Track } from '@/shared/models/track.model';
import { TrackService } from '@/shared/services/track.service';
import { LyricsService } from '@/shared/services/lyrics.service';
import { ExtractPlayer } from '@/shared/services/extract-player.service';
import { ZardButtonComponent } from '@/shared/components/button';
import { TrackCoverComponent } from '@/shared/components/track-cover';
import { shuffle, uniqueTracks } from '@/shared/utils/blindtest';
import { isInstrumental } from '@/shared/utils/track-kind';
import { activeLineIndex, parseLrc } from '@/shared/utils/lrc';
import { CONTEXT_LINES, LineScore, LyricsChallenge, MAX_POINTS, pickChallenge, scoreLine } from '@/shared/utils/lyrics-game';

export type LyricsGamePhase = 'setup' | 'searching' | 'playing' | 'answered' | 'finished';

export const ROUND_OPTIONS = [3, 5, 10];
/** Lyrics are looked up a few tracks at a time: the API may have to ask LRCLIB. */
const LOOKUP_BATCH = 3;

export interface LyricsRoundResult {
  challenge: LyricsChallenge;
  typed: string;
  score: LineScore;
}

/**
 * "N'oubliez pas les paroles": an extract plays the lines before the one to
 * find, then stops; the player types the next line and scores by the words found.
 */
@Component({
  selector: 'app-lyrics-game-page',
  imports: [RouterLink, NgIcon, ZardButtonComponent, TrackCoverComponent],
  templateUrl: './lyrics-game-page.html',
  styleUrl: './lyrics-game-page.css',
  providers: [ExtractPlayer],
  viewProviders: [
    provideIcons({
      lucideCheck,
      lucideMicVocal,
      lucidePlay,
      lucideRotateCcw,
      lucideSettings2,
      lucideSquare,
      lucideTrophy,
      lucideVolume2,
      lucideX,
    }),
  ],
})
export class LyricsGamePageComponent {
  private readonly tracks = inject(TrackService);
  private readonly lyrics = inject(LyricsService);
  readonly player = inject(ExtractPlayer);
  private readonly answerInput = viewChild<ElementRef<HTMLInputElement>>('answerInput');

  /** Source of randomness; replaced in tests. */
  random: () => number = Math.random;

  readonly roundOptions = ROUND_OPTIONS;
  readonly maxPoints = MAX_POINTS;

  readonly library = signal<Track[]>([]);
  readonly loading = signal(true);
  readonly error = signal<string | null>(null);
  /** Songs only: an instrumental has no lyrics to find. */
  readonly songs = computed(() => uniqueTracks(this.library().filter((track) => !isInstrumental(track))));

  readonly roundCount = signal(5);
  readonly phase = signal<LyricsGamePhase>('setup');
  /** Tracks checked for synced lyrics while preparing the game. */
  readonly searched = signal(0);
  readonly noLyrics = signal(false);

  readonly challenges = signal<LyricsChallenge[]>([]);
  readonly index = signal(0);
  readonly challenge = computed<LyricsChallenge | null>(() => this.challenges()[this.index()] ?? null);
  readonly results = signal<LyricsRoundResult[]>([]);
  readonly lastResult = computed(() => (this.phase() === 'answered' ? (this.results().at(-1) ?? null) : null));
  readonly score = computed(() => this.results().reduce((sum, result) => sum + result.score.points, 0));
  readonly isLastRound = computed(() => this.index() >= this.challenges().length - 1);

  /** The typed answer. */
  readonly answer = signal('');
  /** The extract was heard up to the stop: the answer can be typed. */
  readonly heard = signal(false);

  /** The extract is really playing (not loading, not blocked by the browser). */
  readonly listening = computed(
    () => this.player.playing() === 'extract' && !this.player.loading() && !this.player.needsClick(),
  );
  /** Lines heard before the one to find. */
  readonly contextLines = computed(() => {
    const challenge = this.challenge();
    return challenge ? challenge.lines.slice(challenge.index - CONTEXT_LINES, challenge.index) : [];
  });
  /** Index, among the context lines, of the line being sung (-1 before the first). */
  readonly singing = computed(() => {
    const challenge = this.challenge();
    if (!challenge || this.player.playing() !== 'extract') return -1;
    return activeLineIndex(challenge.lines, this.player.position()) - (challenge.index - CONTEXT_LINES);
  });
  /** One blank per word of the line to find: the number of words is the only hint. */
  readonly gaps = computed(() => {
    const challenge = this.challenge();
    return challenge ? challenge.lines[challenge.index].text.split(/\s+/).filter(Boolean) : [];
  });

  private searchId = 0;

  constructor() {
    this.load();
    this.player.onEnd = () => {
      if (this.phase() === 'playing') this.heard.set(true);
    };
    // The answer field takes the focus as soon as it can be typed in.
    effect(() => {
      if (this.heard() && this.phase() === 'playing') queueMicrotask(() => this.answerInput()?.nativeElement.focus());
    });
  }

  load(): void {
    this.loading.set(true);
    this.error.set(null);
    this.tracks.listAll().subscribe({
      next: (tracks) => {
        this.library.set(tracks);
        this.loading.set(false);
      },
      error: (error) => {
        console.error('[LyricsGame] Chargement de la bibliothèque impossible', error);
        this.error.set('Impossible de charger votre bibliothèque.');
        this.loading.set(false);
      },
    });
  }

  /** Looks for tracks with synced lyrics, a few at a time, until there are enough rounds. */
  async start(): Promise<void> {
    const id = ++this.searchId;
    this.player.stop();
    this.phase.set('searching');
    this.noLyrics.set(false);
    this.searched.set(0);
    this.challenges.set([]);
    this.results.set([]);
    this.index.set(0);

    const queue = shuffle(this.songs(), this.random);
    const found: LyricsChallenge[] = [];
    while (queue.length && found.length < this.roundCount()) {
      const batch = queue.splice(0, LOOKUP_BATCH);
      const challenges = await Promise.all(batch.map((track) => this.challengeFor(track)));
      if (id !== this.searchId) return;
      this.searched.update((count) => count + batch.length);
      for (const challenge of challenges) if (challenge && found.length < this.roundCount()) found.push(challenge);
    }

    if (!found.length) {
      this.noLyrics.set(true);
      this.phase.set('setup');
      return;
    }
    this.challenges.set(found);
    this.startRound();
  }

  /** Plays the extract, which stops right before the line to find. */
  listen(): void {
    const challenge = this.challenge();
    if (!challenge) return;
    void this.player.play(challenge.track, challenge.start, challenge.stop, 'extract');
  }

  /** After the answer: plays the line that was to find. */
  listenAnswer(): void {
    const challenge = this.challenge();
    if (!challenge) return;
    const next = challenge.lines[challenge.index + 1]?.time;
    const end = next && next > challenge.stop ? next : challenge.stop + 6;
    void this.player.play(challenge.track, challenge.stop, end, 'answer');
  }

  setAnswer(event: Event): void {
    this.answer.set((event.target as HTMLInputElement).value);
  }

  submit(event?: Event): void {
    event?.preventDefault();
    const challenge = this.challenge();
    if (this.phase() !== 'playing' || !challenge || !this.heard()) return;
    this.player.stop();
    const typed = this.answer().trim();
    const score = scoreLine(challenge.lines[challenge.index].text, typed);
    this.results.update((results) => [...results, { challenge, typed, score }]);
    this.phase.set('answered');
  }

  next(): void {
    if (this.phase() !== 'answered') return;
    this.player.stop();
    if (this.isLastRound()) {
      this.phase.set('finished');
      return;
    }
    this.index.update((index) => index + 1);
    this.startRound();
  }

  quit(): void {
    this.searchId++;
    this.player.stop();
    this.phase.set('setup');
  }

  private startRound(): void {
    this.answer.set('');
    this.heard.set(false);
    this.phase.set('playing');
    this.listen();
  }

  /** A round for this track, or null without usable synced lyrics. */
  private async challengeFor(track: Track): Promise<LyricsChallenge | null> {
    try {
      const lyrics = await firstValueFrom(this.lyrics.get(track.id));
      if (lyrics.instrumental || !lyrics.synced) return null;
      return pickChallenge(track, parseLrc(lyrics.synced), this.random);
    } catch (error) {
      console.warn('[LyricsGame] Paroles indisponibles', track.id, error);
      return null;
    }
  }
}
