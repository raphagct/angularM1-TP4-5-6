import { Component, computed, DestroyRef, ElementRef, inject, signal } from '@angular/core';
import type { CanDeactivateFn } from '@angular/router';
import { DecimalPipe } from '@angular/common';
import { HttpErrorResponse, HttpEventType } from '@angular/common/http';
import { RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { NgIcon, provideIcons } from '@ng-icons/core';
import {
  lucideArrowLeftRight,
  lucideAudioLines,
  lucideCheck,
  lucideCircle,
  lucideCircleAlert,
  lucideCopyPlus,
  lucideHeadphones,
  lucideLibrary,
  lucideLoaderCircle,
  lucideMic,
  lucideMicOff,
  lucidePause,
  lucidePlay,
  lucideRedo2,
  lucideScissors,
  lucideSearch,
  lucideSkipBack,
  lucideSquare,
  lucideTrash2,
  lucideUndo2,
  lucideZoomIn,
  lucideZoomOut,
} from '@ng-icons/lucide';
import { Track } from '@/shared/models/track.model';
import { TrackService } from '@/shared/services/track.service';
import { AuthService } from '@/shared/services/auth.service';
import { StudioEngine } from '@/shared/services/studio-engine.service';
import { StudioRenderService } from '@/shared/services/studio-render.service';
import { ZardButtonComponent } from '@/shared/components/button';
import { ZardSonnerService } from '@/shared/components/sonner';
import { TrackCoverComponent } from '@/shared/components/track-cover';
import { DurationPipe } from '@/shared/pipes/duration.pipe';
import { computePeaks } from '@/shared/utils/audio';
import { filterTracks } from '@/shared/utils/track-search';
import { isInstrumental } from '@/shared/utils/track-kind';
import {
  Clip,
  EditHistory,
  Take,
  duplicateClip,
  formatClock,
  moveClip,
  placeTake,
  projectEnd,
  rawPeaks,
  splitClip,
} from '@/shared/utils/studio';
import { StudioTimelineComponent, TimelineInstrumental } from './studio-timeline/studio-timeline.component';

export type MicState = 'off' | 'opening' | 'on' | 'denied' | 'missing' | 'error';

/** Upload limit of the API. */
const MAX_UPLOAD = 25 * 1024 * 1024;
/** Empty space after the end of the song, to record further. */
const TAIL_SECONDS = 10;
const MIN_ZOOM = 2;
const MAX_ZOOM = 200;
const ZOOM_STEP = 1.5;
/** A shorter recording (a click on record then stop) is dropped. */
const MIN_TAKE_SECONDS = 0.2;
/** Instrumental waveform resolution. */
const INSTRUMENTAL_PEAKS_PER_SECOND = 50;

/**
 * Studio: records the microphone over an instrumental of the library. Each
 * recording becomes a band of the timeline that can be moved, trimmed, cut
 * or deleted (with undo); the song is then mixed in the browser and added
 * to the library as a new track.
 */
@Component({
  selector: 'app-studio-page',
  imports: [DecimalPipe, RouterLink, NgIcon, ZardButtonComponent, TrackCoverComponent, DurationPipe, StudioTimelineComponent],
  templateUrl: './studio-page.html',
  styleUrl: './studio-page.css',
  providers: [StudioEngine],
  host: {
    '(document:keydown)': 'onKey($event)',
    '(window:beforeunload)': 'onBeforeUnload($event)',
  },
  viewProviders: [
    provideIcons({
      lucideArrowLeftRight,
      lucideAudioLines,
      lucideCheck,
      lucideCircle,
      lucideCircleAlert,
      lucideCopyPlus,
      lucideHeadphones,
      lucideLibrary,
      lucideLoaderCircle,
      lucideMic,
      lucideMicOff,
      lucidePause,
      lucidePlay,
      lucideRedo2,
      lucideScissors,
      lucideSearch,
      lucideSkipBack,
      lucideSquare,
      lucideTrash2,
      lucideUndo2,
      lucideZoomIn,
      lucideZoomOut,
    }),
  ],
})
export class StudioPageComponent {
  private readonly service = inject(TrackService);
  private readonly auth = inject(AuthService);
  private readonly engine = inject(StudioEngine);
  private readonly renderer = inject(StudioRenderService);
  private readonly sonner = inject(ZardSonnerService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  // ── Library ──
  readonly library = signal<Track[]>([]);
  readonly loadingLibrary = signal(true);
  readonly libraryError = signal<string | null>(null);
  readonly query = signal('');
  /** Only instrumentals are offered: recording over a song with vocals makes no sense. */
  readonly instrumentals = computed(() => this.library().filter(isInstrumental));
  readonly filtered = computed(() => filterTracks(this.instrumentals(), this.query()));
  /** The picker is shown until an instrumental is chosen, and again to change it. */
  readonly picking = signal(true);

  // ── Instrumental ──
  readonly instrumentalTrack = signal<Track | null>(null);
  readonly loadingInstrumental = signal<string | null>(null);
  readonly instrumental = signal<TimelineInstrumental | null>(null);
  private instrumentalBuffer: AudioBuffer | null = null;

  // ── Session ──
  readonly takes = signal<ReadonlyMap<string, Take>>(new Map());
  readonly clips = signal<Clip[]>([]);
  readonly selectedId = signal<string | null>(null);
  readonly position = signal(0);
  readonly playing = signal(false);
  /** Timeline position where the current recording started, null when not recording. */
  readonly recordingFrom = signal<number | null>(null);
  readonly livePeaks = signal<number[]>([]);
  readonly micState = signal<MicState>('off');
  readonly level = signal(0);
  /** Without headphones, echo cancellation keeps the instrumental out of the mic. */
  readonly noHeadphones = signal(false);
  readonly instrumentalVolume = signal(0.8);
  readonly voiceVolume = signal(1);
  readonly pixelsPerSecond = signal(20);
  /** Unsaved changes: leaving the page asks first. */
  readonly dirty = signal(false);

  // ── Export ──
  readonly title = signal('');
  readonly saving = signal<'rendering' | 'uploading' | null>(null);
  readonly uploadProgress = signal(0);
  readonly saved = signal<Track | null>(null);
  readonly saveError = signal<string | null>(null);

  readonly recording = computed(() => this.recordingFrom() !== null);
  readonly songEnd = computed(() => projectEnd(this.instrumental()?.duration ?? 0, this.clips()));
  readonly timelineDuration = computed(() => Math.max(this.songEnd(), this.position()) + TAIL_SECONDS);
  readonly clock = computed(() => formatClock(this.position()));
  readonly endClock = computed(() => formatClock(this.songEnd()));
  readonly selectedClip = computed(() => this.clips().find((clip) => clip.id === this.selectedId()) ?? null);
  /** The band cut by "Split": the selected one, or the one under the playhead. */
  readonly splitTarget = computed(() => {
    const at = this.position();
    const selected = this.selectedClip();
    if (selected) return splitClip(selected, at, 'x') ? selected : null;
    return this.clips().find((clip) => splitClip(clip, at, 'x')) ?? null;
  });
  readonly live = computed(() => {
    const start = this.recordingFrom();
    return start === null ? null : { start, peaks: this.livePeaks() };
  });
  readonly defaultTitle = computed(() => `${this.instrumentalTrack()?.title ?? 'Studio'} (ma version)`);
  readonly canSave = computed(() => this.clips().length > 0 && !this.recording() && !this.saving());

  private readonly history = new EditHistory<Clip[]>();
  readonly canUndo = signal(false);
  readonly canRedo = signal(false);

  private nextId = 0;
  private recordingStartedAt = 0;
  private frame = 0;
  private loadId = 0;

  constructor() {
    this.loadLibrary();
    inject(DestroyRef).onDestroy(() => {
      this.stopLoop();
      this.engine.dispose();
    });
  }

  loadLibrary(): void {
    this.loadingLibrary.set(true);
    this.libraryError.set(null);
    this.service.listAll().subscribe({
      next: (tracks) => {
        this.library.set(tracks);
        this.loadingLibrary.set(false);
      },
      error: (error) => {
        console.error('[Studio] Chargement de la bibliothèque impossible', error);
        this.libraryError.set('Impossible de charger votre bibliothèque.');
        this.loadingLibrary.set(false);
      },
    });
  }

  /** Downloads and decodes the instrumental; the recorded bands are kept. */
  async choose(track: Track): Promise<void> {
    const id = ++this.loadId;
    this.pause();
    this.loadingInstrumental.set(track.id);
    try {
      const blob = await firstValueFrom(this.service.audio(track.id));
      const buffer = await this.engine.decode(blob);
      if (id !== this.loadId) return;
      const channels = Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i));
      this.instrumentalBuffer = buffer;
      this.instrumental.set({
        title: track.title,
        duration: buffer.duration,
        peaks: computePeaks(channels, Math.ceil(buffer.duration * INSTRUMENTAL_PEAKS_PER_SECOND)),
      });
      this.instrumentalTrack.set(track);
      this.picking.set(false);
      this.saved.set(null);
      this.zoomToFit();
      console.debug('[Studio] Instru chargée', track.id, buffer.duration.toFixed(1), 's');
    } catch (error) {
      console.error('[Studio] Instru illisible', error);
      if (id === this.loadId) this.sonner.error('Impossible de lire ce morceau.', { description: track.title });
    } finally {
      if (id === this.loadId) this.loadingInstrumental.set(null);
    }
  }

  changeInstrumental(): void {
    this.pause();
    this.picking.set(true);
  }

  // ── Transport ──

  async togglePlay(): Promise<void> {
    if (this.recording()) return this.stopRecording();
    if (this.playing()) return this.pause();
    await this.engine.resume();
    if (this.position() >= this.songEnd()) this.position.set(0);
    this.startPlayback();
  }

  pause(): void {
    if (this.recording()) {
      void this.stopRecording();
      return;
    }
    if (!this.playing()) return;
    this.position.set(this.engine.position());
    this.engine.stop();
    this.playing.set(false);
  }

  goToStart(): void {
    if (this.recording()) return;
    this.seek(0);
  }

  seek(time: number): void {
    if (this.recording()) return;
    this.position.set(Math.max(0, time));
    if (this.playing()) this.startPlayback();
  }

  /** Records from the playhead while the song plays; a second press stops. */
  async toggleRecord(): Promise<void> {
    if (this.recording()) return this.stopRecording();
    if (this.micState() !== 'on' && !(await this.openMic())) return;
    await this.engine.resume();
    if (this.playing()) this.position.set(this.engine.position());
    this.engine.stop();
    this.engine.startRecording();
    this.recordingFrom.set(this.position());
    this.livePeaks.set([]);
    this.selectedId.set(null);
    this.recordingStartedAt = this.startPlayback();
  }

  async stopRecording(): Promise<void> {
    const from = this.recordingFrom();
    if (from === null) return;
    const end = this.engine.position();
    this.engine.stop();
    this.playing.set(false);
    this.recordingFrom.set(null);
    this.position.set(end);
    const recording = await this.engine.stopRecording();
    const sampleRate = this.engine.sampleRate;
    const duration = recording.samples.length / sampleRate;
    if (duration < MIN_TAKE_SECONDS) return;

    const take: Take = {
      id: `take-${++this.nextId}`,
      channels: [recording.samples],
      sampleRate,
      duration,
      peaks: rawPeaks(recording.samples, sampleRate),
    };
    const placed = placeTake({
      position: from,
      startedAt: this.recordingStartedAt,
      firstSampleTime: recording.firstSampleTime,
      latency: this.engine.latency,
      duration,
    });
    const clip: Clip = { id: `clip-${++this.nextId}`, takeId: take.id, ...placed };
    this.takes.update((takes) => new Map(takes).set(take.id, take));
    this.commit([...this.clips(), clip]);
    this.selectedId.set(clip.id);
    console.debug('[Studio] Prise enregistrée', duration.toFixed(2), 's à', placed.start.toFixed(2));
  }

  async openMic(): Promise<boolean> {
    this.micState.set('opening');
    try {
      await this.engine.openMic(this.noHeadphones());
      this.micState.set('on');
      this.startLoop();
      return true;
    } catch (error) {
      console.error('[Studio] Micro indisponible', error);
      const name = error instanceof DOMException ? error.name : '';
      this.micState.set(
        name === 'NotAllowedError' || name === 'SecurityError' ? 'denied' : name === 'NotFoundError' ? 'missing' : 'error',
      );
      return false;
    }
  }

  closeMic(): void {
    if (this.recording()) return;
    this.engine.closeMic();
    this.micState.set('off');
    this.level.set(0);
  }

  /** The echo cancellation is a microphone setting: the mic is opened again. */
  async toggleHeadphones(): Promise<void> {
    this.noHeadphones.update((value) => !value);
    if (this.micState() === 'on' && !this.recording()) await this.openMic();
  }

  setVolume(which: 'instrumental' | 'voice', event: Event): void {
    const value = Number((event.target as HTMLInputElement).value);
    (which === 'instrumental' ? this.instrumentalVolume : this.voiceVolume).set(value);
    this.engine.setVolumes(this.instrumentalVolume(), this.voiceVolume());
  }

  // ── Editing ──

  split(): void {
    const target = this.splitTarget();
    if (!target || this.recording()) return;
    const parts = splitClip(target, this.position(), `clip-${++this.nextId}`);
    if (!parts) return;
    this.commit(this.clips().flatMap((clip) => (clip.id === target.id ? parts : [clip])));
    this.selectedId.set(parts[1].id);
  }

  deleteSelected(): void {
    const id = this.selectedId();
    if (!id || this.recording()) return;
    this.commit(this.clips().filter((clip) => clip.id !== id));
    this.selectedId.set(null);
  }

  /** Copies the selected band right after itself and selects the copy. */
  duplicateSelected(): void {
    const selected = this.selectedClip();
    if (!selected || this.recording()) return;
    const copy = duplicateClip(selected, `clip-${++this.nextId}`);
    this.commit([...this.clips(), copy]);
    this.selectedId.set(copy.id);
  }

  /** Moves the selected band by a few milliseconds, to fix its timing by ear. */
  nudge(seconds: number): void {
    const selected = this.selectedClip();
    if (!selected || this.recording()) return;
    this.commit(this.clips().map((clip) => (clip.id === selected.id ? moveClip(clip, clip.start + seconds) : clip)));
  }

  undo(): void {
    const previous = this.history.undo(this.clips());
    if (previous) this.restore(previous);
  }

  redo(): void {
    const next = this.history.redo(this.clips());
    if (next) this.restore(next);
  }

  /** A drag on the timeline: one undo step for the whole gesture. */
  onEditStart(): void {
    this.history.record(this.clips());
    this.updateHistoryState();
  }

  onClipChange(changed: Clip): void {
    this.clips.update((clips) => clips.map((clip) => (clip.id === changed.id ? changed : clip)));
  }

  onEditEnd(): void {
    this.dirty.set(true);
    this.refreshPlayback();
  }

  zoomIn(): void {
    this.pixelsPerSecond.update((value) => Math.min(MAX_ZOOM, value * ZOOM_STEP));
  }

  zoomOut(): void {
    this.pixelsPerSecond.update((value) => Math.max(MIN_ZOOM, value / ZOOM_STEP));
  }

  // ── Export ──

  async save(): Promise<void> {
    if (!this.canSave()) return;
    this.pause();
    this.saveError.set(null);
    this.saved.set(null);
    const title = this.title().trim() || this.defaultTitle();
    const buffer = this.instrumentalBuffer;
    try {
      this.saving.set('rendering');
      const channels = buffer ? Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i)) : null;
      const mp3 = await this.renderer.render(channels, this.takes(), this.clips(), this.engine.sampleRate, {
        instrumentalVolume: this.instrumentalVolume(),
        voiceVolume: this.voiceVolume(),
      });
      if (mp3.size > MAX_UPLOAD) {
        this.saveError.set('Le morceau dépasse 25 Mo : raccourcissez-le avant d’enregistrer.');
        return;
      }

      this.saving.set('uploading');
      this.uploadProgress.set(0);
      const file = new File([mp3], `${title}.mp3`, { type: 'audio/mpeg' });
      const details = { title, artist: this.auth.currentUser()?.name };
      const track = await new Promise<Track>((resolve, reject) => {
        this.service.upload(file, details).subscribe({
          next: (event) => {
            if (event.type === HttpEventType.UploadProgress && event.total) {
              this.uploadProgress.set(Math.round((100 * event.loaded) / event.total));
            } else if (event.type === HttpEventType.Response && event.body) {
              resolve(event.body);
            }
          },
          error: reject,
        });
      });
      console.debug('[Studio] Morceau ajouté à la bibliothèque', track.id);
      this.saved.set(track);
      this.dirty.set(false);
      this.library.update((tracks) => [track, ...tracks]);
      this.sonner.success('Morceau ajouté à votre bibliothèque', { description: track.title });
    } catch (error) {
      console.error('[Studio] Enregistrement impossible', error);
      this.saveError.set(
        error instanceof HttpErrorResponse
          ? (error.error?.message ?? 'Impossible d’envoyer le morceau.')
          : 'Impossible de créer le morceau dans le navigateur.',
      );
    } finally {
      this.saving.set(null);
    }
  }

  /** Used by the route guard. */
  canLeave(): boolean {
    if (!this.dirty() || this.clips().length === 0) return true;
    return window.confirm('Vos enregistrements ne sont pas sauvegardés. Quitter le studio quand même ?');
  }

  onBeforeUnload(event: BeforeUnloadEvent): void {
    if (this.dirty() && this.clips().length) event.preventDefault();
  }

  onKey(event: KeyboardEvent): void {
    if (this.picking() || this.saving()) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest?.('input, textarea, select, [contenteditable="true"]')) return;
    const mod = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();

    if (mod && key === 'z') {
      event.preventDefault();
      if (event.shiftKey) this.redo();
      else this.undo();
      return;
    }
    if (mod && key === 'd') {
      event.preventDefault();
      this.duplicateSelected();
      return;
    }
    if (mod && key === 'y') {
      event.preventDefault();
      this.redo();
      return;
    }
    if (mod || event.altKey) return;

    // On a focused button, Space and Enter already click it.
    const onButton = !!target?.closest?.('button, a');
    switch (key) {
      case ' ':
        if (onButton) return;
        event.preventDefault();
        void this.togglePlay();
        break;
      case 'r':
        if (event.repeat) return;
        event.preventDefault();
        void this.toggleRecord();
        break;
      case 's':
        event.preventDefault();
        this.split();
        break;
      case 'd':
        event.preventDefault();
        this.duplicateSelected();
        break;
      case 'delete':
      case 'backspace':
        event.preventDefault();
        this.deleteSelected();
        break;
      case 'home':
        event.preventDefault();
        this.goToStart();
        break;
      case 'arrowleft':
      case 'arrowright':
        if (!this.selectedClip()) return;
        event.preventDefault();
        this.nudge((key === 'arrowleft' ? -1 : 1) * (event.shiftKey ? 0.1 : 0.01));
        break;
      case 'escape':
        this.selectedId.set(null);
        break;
    }
  }

  /** Refreshes the timeline at each frame while playing and shows the mic level. */
  tick(): void {
    if (this.playing()) {
      const position = this.engine.position();
      this.position.set(position);
      if (this.recording()) {
        this.livePeaks.set([...this.engine.livePeaks]);
      } else if (position >= this.songEnd()) {
        this.engine.stop();
        this.playing.set(false);
        this.position.set(this.songEnd());
      }
    }
    if (this.micState() === 'on') this.level.set(this.engine.inputLevel());
  }

  private startPlayback(): number {
    this.engine.setVolumes(this.instrumentalVolume(), this.voiceVolume());
    const at = this.engine.play(this.position(), this.instrumentalBuffer, this.clips(), this.takes());
    this.playing.set(true);
    this.startLoop();
    return at;
  }

  /** Edits made while playing are heard at once. */
  private refreshPlayback(): void {
    if (!this.playing() || this.recording()) return;
    this.position.set(this.engine.position());
    this.startPlayback();
  }

  private commit(next: Clip[]): void {
    this.history.record(this.clips());
    this.clips.set(next);
    this.dirty.set(true);
    this.updateHistoryState();
    this.refreshPlayback();
  }

  private restore(clips: Clip[]): void {
    this.clips.set(clips);
    if (!clips.some((clip) => clip.id === this.selectedId())) this.selectedId.set(null);
    this.dirty.set(true);
    this.updateHistoryState();
    this.refreshPlayback();
  }

  private updateHistoryState(): void {
    this.canUndo.set(this.history.canUndo);
    this.canRedo.set(this.history.canRedo);
  }

  private zoomToFit(): void {
    const width = (this.host.nativeElement.clientWidth || 900) - 80;
    const duration = Math.max(10, this.songEnd() + TAIL_SECONDS);
    this.pixelsPerSecond.set(Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, width / duration)));
  }

  private startLoop(): void {
    if (this.frame || typeof requestAnimationFrame === 'undefined') return;
    const loop = () => {
      this.tick();
      this.frame = this.playing() || this.micState() === 'on' ? requestAnimationFrame(loop) : 0;
    };
    this.frame = requestAnimationFrame(loop);
  }

  private stopLoop(): void {
    if (this.frame && typeof cancelAnimationFrame !== 'undefined') cancelAnimationFrame(this.frame);
    this.frame = 0;
  }
}

/** Route guard: asks before leaving the studio with unsaved recordings. */
export const leaveStudioGuard: CanDeactivateFn<StudioPageComponent> = (component) => component.canLeave();

