import { Component, computed, DestroyRef, ElementRef, inject, signal, viewChild } from '@angular/core';
import { DatePipe, DecimalPipe } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NgIcon, provideIcons } from '@ng-icons/core';
import {
  lucideArrowLeft,
  lucideAudioLines,
  lucideMic,
  lucidePause,
  lucidePlay,
  lucideRotateCcw,
  lucideRotateCw,
  lucideSparkles,
  lucideVolume2,
  lucideVolumeX,
} from '@ng-icons/lucide';
import { Subscription } from 'rxjs';
import { ZardButtonComponent } from '@/shared/components/button';
import { TrackCoverComponent } from '@/shared/components/track-cover';
import { WaveformComponent } from '@/shared/components/waveform';
import { RemixPanelComponent } from '@/shared/components/remix-panel';
import { LyricsPanelComponent } from '@/shared/components/lyrics-panel';
import { DurationPipe } from '@/shared/pipes/duration.pipe';
import { FileSizePipe } from '@/shared/pipes/file-size.pipe';
import { Track } from '@/shared/models/track.model';
import { TrackService } from '@/shared/services/track.service';
import { AudioAnalysisService } from '@/shared/services/audio-analysis.service';
import { StatsService } from '@/shared/services/stats.service';
import { ReverbChain } from '@/shared/utils/audio-effects';
import { ListeningTracker } from '@/shared/utils/listening';
import { isInstrumental } from '@/shared/utils/track-kind';

/** While playing, the listening time is sent every 30 s so a closed tab loses little. */
const LISTEN_FLUSH_MS = 30_000;

/** Flat line used as a seek bar when the browser cannot decode the waveform. */
const FALLBACK_PEAKS = new Array<number>(200).fill(0.06);

export interface EffectPreset {
  label: string;
  speed: number;
  reverb: number;
}

export const EFFECT_PRESETS: EffectPreset[] = [
  { label: 'Original', speed: 1, reverb: 0 },
  { label: 'Speed up', speed: 1.25, reverb: 0 },
  { label: 'Slowed + reverb', speed: 0.85, reverb: 0.6 },
];

@Component({
  imports: [
    DatePipe,
    DecimalPipe,
    RouterLink,
    NgIcon,
    ZardButtonComponent,
    TrackCoverComponent,
    WaveformComponent,
    RemixPanelComponent,
    LyricsPanelComponent,
    DurationPipe,
    FileSizePipe,
  ],
  templateUrl: './track-player-page.html',
  styleUrl: './track-player-page.css',
  viewProviders: [
    provideIcons({
      lucideArrowLeft,
      lucideAudioLines,
      lucideMic,
      lucidePause,
      lucidePlay,
      lucideRotateCcw,
      lucideRotateCw,
      lucideSparkles,
      lucideVolume2,
      lucideVolumeX,
    }),
  ],
  host: { '(document:keydown.space)': 'onSpace($event)' },
})
export class TrackPlayerPageComponent {
  private readonly service = inject(TrackService);
  private readonly analysis = inject(AudioAnalysisService);
  private readonly route = inject(ActivatedRoute);
  private readonly stats = inject(StatsService);

  readonly track = signal<Track | null>(null);
  /** An instrumental has no lyrics and no vocals to extract: those panels are left out. */
  readonly instrumental = computed(() => {
    const track = this.track();
    return !!track && isInstrumental(track);
  });
  readonly loading = signal(true);
  readonly error = signal<string | null>(null);

  readonly audioUrl = signal<string | null>(null);
  readonly peaks = signal<number[]>([]);
  readonly analysing = signal(false);
  readonly waveformError = signal(false);

  readonly playing = signal(false);
  readonly currentTime = signal(0);
  readonly volume = signal(1);
  readonly muted = signal(false);
  private readonly mediaDuration = signal(0);

  readonly presets = EFFECT_PRESETS;
  /** Playback rate between 0.5 and 1.5. */
  readonly speed = signal(1);
  /** When false, speeding up also raises the pitch ("nightcore" effect). */
  readonly keepPitch = signal(false);
  /** Reverb mix between 0 (none) and 1. */
  readonly reverb = signal(0);
  readonly activePreset = computed(
    () => this.presets.find((p) => p.speed === this.speed() && p.reverb === this.reverb())?.label ?? null,
  );

  /** The real media duration wins; the API metadata is used until it is known. */
  readonly duration = computed(() => this.mediaDuration() || this.track()?.duration || 0);
  readonly progress = computed(() => {
    const duration = this.duration();
    return duration > 0 ? Math.min(1, this.currentTime() / duration) : 0;
  });
  /** e.g. "320 kbit/s · 44,1 kHz", or an empty string when unknown. */
  readonly quality = computed(() => {
    const track = this.track();
    const parts: string[] = [];
    if (track?.bitrate) parts.push(`${Math.round(track.bitrate / 1000)} kbit/s`);
    if (track?.sampleRate) parts.push(`${String(+(track.sampleRate / 1000).toFixed(1)).replace('.', ',')} kHz`);
    return parts.join(' · ');
  });
  readonly waveformPeaks = computed(() => (this.waveformError() ? FALLBACK_PEAKS : this.peaks()));

  private readonly audio = viewChild<ElementRef<HTMLAudioElement>>('audio');
  private readonly remix = viewChild(RemixPanelComponent);
  private frame = 0;
  private requests = new Subscription();
  /** Incremented on each load so a late waveform result from a previous track is ignored. */
  private loadId = 0;
  /** Created on demand: routing through Web Audio is only needed once reverb is used. */
  private reverbChain: ReverbChain | null = null;
  /** Real time spent listening to the current track, sent to the profile statistics. */
  private readonly listening = new ListeningTracker();
  private listenTimer: ReturnType<typeof setInterval> | undefined;
  /** True once a part of this visit was sent: the next parts are not new plays. */
  private listenSent = false;

  constructor() {
    this.route.paramMap.pipe(takeUntilDestroyed()).subscribe((params) => {
      const id = params.get('id');
      if (id) this.load(id);
    });

    inject(DestroyRef).onDestroy(() => {
      this.stopListening();
      this.stopLoop();
      this.requests.unsubscribe();
      this.closeReverb();
      this.setAudioUrl(null);
    });
  }

  load(id: string): void {
    // The listening time of the previous track is sent before it is replaced.
    this.stopListening();
    this.listenSent = false;
    this.requests.unsubscribe();
    this.requests = new Subscription();
    this.stopLoop();
    // The <audio> element is recreated for the next track: its chain is obsolete.
    this.closeReverb();
    this.setAudioUrl(null);
    const loadId = ++this.loadId;
    this.track.set(null);
    this.peaks.set([]);
    this.waveformError.set(false);
    this.playing.set(false);
    this.currentTime.set(0);
    this.mediaDuration.set(0);
    this.error.set(null);
    this.loading.set(true);

    this.requests.add(
      this.service.get(id).subscribe({
        next: (track) => {
          console.debug('[TrackPlayer] Piste chargée', track.id);
          this.track.set(track);
          this.loading.set(false);
        },
        error: (error: HttpErrorResponse) => {
          console.error('[TrackPlayer] Chargement impossible', error.status);
          this.error.set(error.status === 404 ? 'Morceau introuvable.' : 'Impossible de charger ce morceau.');
          this.loading.set(false);
        },
      }),
    );

    // Two requests in parallel: the signed link lets the <audio> element
    // stream the track (playback starts within a second), while the whole
    // file is downloaded for the waveform. Whichever arrives first is played.
    let failures = 0;
    const audioFailed = () => {
      // A metadata error (e.g. 404) is more precise: it is kept.
      if (++failures === 2 && !this.error()) this.error.set('Impossible de lire ce morceau.');
    };

    this.requests.add(
      this.service.audioUrl(id).subscribe({
        next: ({ url }) => {
          console.debug('[TrackPlayer] Lecture en flux', id);
          if (!this.audioUrl()) this.setAudioUrl(url);
        },
        error: (error: HttpErrorResponse) => {
          console.error('[TrackPlayer] Lien de lecture indisponible, attente du fichier complet', error.status);
          audioFailed();
        },
      }),
    );

    this.requests.add(
      this.service.audio(id).subscribe({
        next: (blob) => {
          console.debug('[TrackPlayer] Audio téléchargé', id);
          if (!this.audioUrl()) this.setAudioUrl(URL.createObjectURL(blob));
          void this.analyse(blob, loadId);
        },
        error: (error: HttpErrorResponse) => {
          console.error('[TrackPlayer] Audio indisponible', error.status);
          // The streamed playback can go on: only the waveform is missing.
          if (loadId === this.loadId) this.waveformError.set(true);
          audioFailed();
        },
      }),
    );
  }

  /** Decodes the audio to compute the waveform peaks. */
  async analyse(blob: Blob, loadId = this.loadId): Promise<void> {
    this.analysing.set(true);
    try {
      const peaks = await this.analysis.peaks(blob);
      if (loadId === this.loadId) this.peaks.set(peaks);
    } catch (error) {
      console.error('[TrackPlayer] Décodage de la forme d’onde impossible', error);
      if (loadId === this.loadId) this.waveformError.set(true);
    } finally {
      if (loadId === this.loadId) this.analysing.set(false);
    }
  }

  toggle(): void {
    const element = this.audio()?.nativeElement;
    if (!element) return;
    if (element.paused) {
      element.play().catch((error: unknown) => console.error('[TrackPlayer] Lecture refusée', error));
    } else {
      element.pause();
    }
  }

  /** Called when the remix starts: both players must not play at the same time. */
  pause(): void {
    this.audio()?.nativeElement.pause();
  }

  /** Moves the playback to a position between 0 and 1. */
  seek(fraction: number): void {
    this.seekTo(fraction * this.duration());
  }

  skip(seconds: number): void {
    this.seekTo(this.currentTime() + seconds);
  }

  /** Moves the playback to a time in seconds, clamped to the track duration (e.g. a lyrics line). */
  seekTo(seconds: number): void {
    const element = this.audio()?.nativeElement;
    const duration = this.duration();
    if (!element || !duration) return;
    const time = Math.min(duration, Math.max(0, seconds));
    element.currentTime = time;
    this.currentTime.set(time);
  }

  setVolume(event: Event): void {
    const value = Number((event.target as HTMLInputElement).value);
    this.volume.set(value);
    this.muted.set(value === 0);
    const element = this.audio()?.nativeElement;
    if (element) {
      element.volume = value;
      element.muted = value === 0;
    }
  }

  toggleMute(): void {
    const muted = !this.muted();
    this.muted.set(muted);
    const element = this.audio()?.nativeElement;
    if (element) element.muted = muted;
  }

  onLoadedMetadata(): void {
    const duration = this.audio()?.nativeElement.duration ?? 0;
    if (Number.isFinite(duration)) this.mediaDuration.set(duration);
    this.applyEffects();
  }

  setSpeed(event: Event): void {
    this.speed.set(Number((event.target as HTMLInputElement).value));
    this.applyEffects();
  }

  setKeepPitch(event: Event): void {
    this.keepPitch.set((event.target as HTMLInputElement).checked);
    this.applyEffects();
  }

  setReverb(event: Event): void {
    this.reverb.set(Number((event.target as HTMLInputElement).value));
    this.applyEffects();
  }

  applyPreset(preset: EffectPreset): void {
    this.speed.set(preset.speed);
    this.reverb.set(preset.reverb);
    this.applyEffects();
  }

  /** Applies speed, pitch and reverb to the current <audio> element. */
  private applyEffects(): void {
    const element = this.audio()?.nativeElement;
    if (!element) return;
    element.preservesPitch = this.keepPitch();
    // defaultPlaybackRate survives a reload of the source, playbackRate does not.
    element.defaultPlaybackRate = this.speed();
    element.playbackRate = this.speed();

    if (this.reverb() > 0 && this.reverbChain?.element !== element) {
      if (typeof AudioContext === 'undefined') return;
      this.closeReverb();
      this.reverbChain = new ReverbChain(element);
    }
    this.reverbChain?.setMix(this.reverb());
  }

  private closeReverb(): void {
    this.reverbChain?.close();
    this.reverbChain = null;
  }

  onPlay(): void {
    this.remix()?.pause();
    this.playing.set(true);
    this.startLoop();
    this.startListening();
  }

  onPause(): void {
    this.playing.set(false);
    this.stopLoop();
    this.syncTime();
    this.stopListening();
  }

  onEnded(): void {
    this.playing.set(false);
    this.stopLoop();
    this.currentTime.set(this.duration());
    this.stopListening();
  }

  private startListening(): void {
    this.listening.start();
    clearInterval(this.listenTimer);
    this.listenTimer = setInterval(() => this.recordListening(), LISTEN_FLUSH_MS);
  }

  private stopListening(): void {
    clearInterval(this.listenTimer);
    this.listenTimer = undefined;
    this.listening.stop();
    this.recordListening();
  }

  /** Sends the time listened since the last call; short listens are ignored by the tracker. */
  private recordListening(): void {
    const id = this.track()?.id;
    const chunk = this.listening.take();
    if (!id || !chunk) return;
    // Not added to `requests`: leaving the page must not cancel this request.
    const continued = this.listenSent;
    this.listenSent = true;
    this.stats.recordListen(id, chunk.seconds, chunk.startedAt, continued).subscribe({
      next: () => console.debug('[TrackPlayer] Écoute enregistrée', id, chunk.seconds),
      error: (error: HttpErrorResponse) => console.error('[TrackPlayer] Écoute non enregistrée', error.status),
    });
  }

  /** timeupdate only fires ~4 times per second: it is the fallback for the animation loop. */
  syncTime(): void {
    const element = this.audio()?.nativeElement;
    if (element) this.currentTime.set(element.currentTime);
  }

  /** Space toggles playback, except when a form control or button has the focus. */
  onSpace(event: Event): void {
    const target = event.target;
    if (target instanceof Element && target.closest('input, textarea, select, button, a')) return;
    event.preventDefault();
    this.toggle();
  }

  /** requestAnimationFrame keeps the green progress smooth (~60 fps). */
  private startLoop(): void {
    this.stopLoop();
    if (typeof requestAnimationFrame === 'undefined') return;
    const tick = () => {
      this.syncTime();
      this.frame = requestAnimationFrame(tick);
    };
    this.frame = requestAnimationFrame(tick);
  }

  private stopLoop(): void {
    if (this.frame && typeof cancelAnimationFrame !== 'undefined') cancelAnimationFrame(this.frame);
    this.frame = 0;
  }

  private setAudioUrl(url: string | null): void {
    const previous = this.audioUrl();
    // Only the blob: URLs (fallback without streaming) hold memory to release.
    if (previous?.startsWith('blob:')) URL.revokeObjectURL(previous);
    this.audioUrl.set(url);
  }
}
