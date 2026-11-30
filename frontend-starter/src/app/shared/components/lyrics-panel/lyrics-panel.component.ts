import {
  afterRenderEffect,
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  input,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { NgIcon, provideIcons } from '@ng-icons/core';
import {
  lucideCrosshair,
  lucideMaximize2,
  lucideMicVocal,
  lucideMinimize2,
  lucidePencil,
  lucideRefreshCw,
  lucideSearch,
} from '@ng-icons/lucide';
import { Subscription } from 'rxjs';
import { ZardButtonComponent } from '@/shared/components/button';
import { Track } from '@/shared/models/track.model';
import { Lyrics } from '@/shared/models/lyrics.model';
import { LyricsService } from '@/shared/services/lyrics.service';
import { TrackService } from '@/shared/services/track.service';
import { activeLineIndex, hasTimestamps, parseLrc } from '@/shared/utils/lrc';
import { lyricsBackgroundFromCover } from '@/shared/utils/cover-color';

/** Lines light up a little before their timestamp, as singers start on the beat. */
const LEAD_SECONDS = 0.25;
/** After a manual scroll, the panel stops following the song for this long. */
const MANUAL_SCROLL_MS = 4000;
const DEFAULT_BACKGROUND = 'hsl(150 45% 18%)';

/**
 * Lyrics of the track being played: the current line is highlighted and kept
 * in the middle of the panel, a click on a line moves the playback there.
 * The background takes the colour of the cover.
 */
@Component({
  selector: 'app-lyrics-panel',
  imports: [ReactiveFormsModule, NgIcon, ZardButtonComponent],
  templateUrl: './lyrics-panel.component.html',
  styleUrl: './lyrics-panel.component.css',
  viewProviders: [
    provideIcons({
      lucideCrosshair,
      lucideMaximize2,
      lucideMicVocal,
      lucideMinimize2,
      lucidePencil,
      lucideRefreshCw,
      lucideSearch,
    }),
  ],
  host: { '[style.--lyrics-bg]': 'background()' },
})
export class LyricsPanelComponent {
  private readonly service = inject(LyricsService);
  private readonly tracks = inject(TrackService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  readonly track = input.required<Track>();
  /** Playback position in seconds. */
  readonly currentTime = input(0);
  /** Emits the time (seconds) of a clicked line. */
  readonly seek = output<number>();

  readonly lyrics = signal<Lyrics | null>(null);
  readonly loading = signal(false);
  /** Message shown when the lyrics cannot be loaded, null otherwise. */
  readonly error = signal<string | null>(null);
  readonly editing = signal(false);
  readonly saving = signal(false);
  readonly background = signal(DEFAULT_BACKGROUND);
  readonly fullscreen = signal(false);
  /** False while the user scrolls the lyrics by hand. */
  readonly following = signal(true);

  readonly form = new FormGroup({
    text: new FormControl('', { nonNullable: true }),
    instrumental: new FormControl(false, { nonNullable: true }),
  });

  readonly lines = computed(() => parseLrc(this.lyrics()?.synced));
  readonly synced = computed(() => this.lines().length > 0);
  /** Lines of the unsynced lyrics, shown as plain text. */
  readonly plainLines = computed(() => (this.lyrics()?.plain ?? '').split(/\r?\n/));
  readonly activeIndex = computed(() => activeLineIndex(this.lines(), this.currentTime() + LEAD_SECONDS));
  readonly hasText = computed(() => {
    const lyrics = this.lyrics();
    return !!lyrics && !lyrics.instrumental && !!(lyrics.synced || lyrics.plain);
  });

  private readonly scroller = viewChild<ElementRef<HTMLElement>>('scroller');
  private request = new Subscription();
  private manualScrollTimer: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    // A new track: new lyrics and a new background colour.
    effect(() => {
      const track = this.track();
      untracked(() => {
        this.load(track.id);
        this.loadBackground(track);
      });
    });

    // The current line stays in the middle of the panel (after rendering, so the line exists).
    afterRenderEffect(() => {
      const index = this.activeIndex();
      if (!this.following() || this.editing() || !this.synced()) return;
      untracked(() => this.scrollToLine(Math.max(0, index)));
    });

    const onFullscreenChange = () => this.fullscreen.set(document.fullscreenElement === this.host.nativeElement);
    document.addEventListener('fullscreenchange', onFullscreenChange);

    inject(DestroyRef).onDestroy(() => {
      this.request.unsubscribe();
      clearTimeout(this.manualScrollTimer);
      document.removeEventListener('fullscreenchange', onFullscreenChange);
    });
  }

  load(trackId = this.track().id): void {
    this.request.unsubscribe();
    this.lyrics.set(null);
    this.error.set(null);
    this.editing.set(false);
    this.following.set(true);
    this.loading.set(true);
    this.request = this.service.get(trackId).subscribe({
      next: (lyrics) => {
        console.debug('[LyricsPanel] Paroles chargées', trackId, lyrics.source);
        this.lyrics.set(lyrics);
        this.loading.set(false);
      },
      error: (error: HttpErrorResponse) => {
        console.error('[LyricsPanel] Paroles indisponibles', error.status);
        this.error.set(
          error.status === 502 || error.status === 503
            ? 'Le service de paroles ne répond pas. Réessayez dans un instant.'
            : 'Impossible de charger les paroles.',
        );
        this.loading.set(false);
      },
    });
  }

  /** Forgets the saved lyrics and searches LRCLIB again. */
  searchAgain(): void {
    const id = this.track().id;
    this.request.unsubscribe();
    this.loading.set(true);
    this.error.set(null);
    this.request = this.service.reset(id).subscribe({
      next: () => this.load(id),
      error: (error: HttpErrorResponse) => {
        console.error('[LyricsPanel] Réinitialisation impossible', error.status);
        this.error.set('Impossible de relancer la recherche des paroles.');
        this.loading.set(false);
      },
    });
  }

  startEditing(): void {
    const lyrics = this.lyrics();
    this.form.reset({
      text: lyrics?.synced || lyrics?.plain || '',
      instrumental: lyrics?.instrumental ?? false,
    });
    this.editing.set(true);
  }

  cancelEditing(): void {
    this.editing.set(false);
    this.following.set(true);
  }

  /** Lines with [mm:ss.xx] timestamps are saved as synced lyrics, anything else as plain text. */
  save(): void {
    const { text, instrumental } = this.form.getRawValue();
    const value = text.trim();
    if ((!value && !instrumental) || this.saving()) return;
    const body = instrumental ? { instrumental: true } : hasTimestamps(value) ? { synced: value } : { plain: value };

    this.saving.set(true);
    this.service.save(this.track().id, body).subscribe({
      next: (lyrics) => {
        console.debug('[LyricsPanel] Paroles enregistrées', this.track().id);
        this.lyrics.set(lyrics);
        this.saving.set(false);
        this.editing.set(false);
        this.following.set(true);
      },
      error: (error: HttpErrorResponse) => {
        console.error('[LyricsPanel] Enregistrement impossible', error.status);
        this.error.set(error.error?.message ?? 'Impossible d’enregistrer les paroles.');
        this.saving.set(false);
      },
    });
  }

  onLineClick(time: number): void {
    this.seek.emit(time);
    this.resumeFollowing();
  }

  /** Wheel, touch or keyboard scrolling pauses the automatic scrolling for a few seconds. */
  onManualScroll(): void {
    this.following.set(false);
    clearTimeout(this.manualScrollTimer);
    this.manualScrollTimer = setTimeout(() => this.following.set(true), MANUAL_SCROLL_MS);
  }

  resumeFollowing(): void {
    clearTimeout(this.manualScrollTimer);
    this.following.set(true);
  }

  async toggleFullscreen(): Promise<void> {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await this.host.nativeElement.requestFullscreen();
    } catch (error) {
      console.error('[LyricsPanel] Plein écran indisponible', error);
    }
  }

  /** Scrolls the panel (never the page) so that the line is in the middle. */
  private scrollToLine(index: number): void {
    const container = this.scroller()?.nativeElement;
    const line = container?.querySelector<HTMLElement>(`[data-line="${index}"]`);
    if (!container || !line) return;
    const top = line.offsetTop - container.clientHeight / 2 + line.clientHeight / 2;
    container.scrollTo?.({ top: Math.max(0, top), behavior: 'smooth' });
  }

  private loadBackground(track: Track): void {
    this.background.set(DEFAULT_BACKGROUND);
    if (!track.hasCover) return;
    this.tracks.cover(track.id).subscribe({
      next: async (blob) => {
        const color = await lyricsBackgroundFromCover(blob);
        // The track may have changed while the cover was decoded.
        if (color && this.track().id === track.id) this.background.set(color);
      },
      error: (error: HttpErrorResponse) => console.error('[LyricsPanel] Pochette indisponible', error.status),
    });
  }
}
