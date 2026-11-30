import { Component, computed, inject, signal, DestroyRef } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { DatePipe, DecimalPipe } from '@angular/common';
import { HttpEventType, HttpErrorResponse } from '@angular/common/http';
import { Track } from '../../shared/models/track.model';
import { TrackService } from '../../shared/services/track.service';
import { TrackTagsService } from '../../shared/services/track-tags.service';
import { ZardButtonComponent } from '@/shared/components/button';
import { ZardProgressComponent } from '@/shared/components/progress';
import { ZardSeparatorComponent } from '@/shared/components/separator';
import { ZardDialogImports } from '@/shared/components/dialog/dialog.imports';
import { ZardSonnerService } from '@/shared/components/sonner';
import { TrackCoverComponent } from '@/shared/components/track-cover';
import { DurationPipe } from '@/shared/pipes/duration.pipe';
import { FileSizePipe } from '@/shared/pipes/file-size.pipe';
import { AudioFormatPipe } from '@/shared/pipes/audio-format.pipe';
import { formatLabel } from '@/shared/utils/file-format';
import { filterTracks } from '@/shared/utils/track-search';
import { greeting } from '@/shared/utils/library-home';
import { TrackKind, instrumentalGenre, isInstrumental, trackKind } from '@/shared/utils/track-kind';
import { LyricsService } from '@/shared/services/lyrics.service';
import { AuthService } from '@/shared/services/auth.service';
import { LibraryHomeComponent } from './library-home/library-home.component';
import { NgIcon, provideIcons } from '@ng-icons/core';
import {
  lucideUpload,
  lucidePlay,
  lucideTrash2,
  lucideRefreshCw,
  lucideMusic,
  lucideChevronLeft,
  lucideChevronRight,
  lucideFile,
  lucideFileAudio,
  lucideFolderOpen,
  lucideImageOff,
  lucideAudioLines,
  lucideCheck,
  lucideLoaderCircle,
  lucideMic,
  lucideClock,
  lucideCircleAlert,
  lucideX,
  lucideSearch,
} from '@ng-icons/lucide';

const MAX_AUDIO_SIZE = 25 * 1024 * 1024;

/** Where the details shown before upload come from. */
export type DetailsSource = 'tags' | 'filename';

/** Technical information read from the audio stream before upload. */
export interface AudioInfo {
  duration?: number;
  bitrate?: number;
  sampleRate?: number;
}

@Component({
  imports: [
    ReactiveFormsModule,
    DatePipe,
    DecimalPipe,
    ZardButtonComponent,
    ZardProgressComponent,
    ...ZardDialogImports,
    NgIcon,
    TrackCoverComponent,
    LibraryHomeComponent,
    RouterLink,
    DurationPipe,
    FileSizePipe,
    AudioFormatPipe,
  ],
  templateUrl: './tracks-page.html',
  styleUrl: './tracks-page.css',
  viewProviders: [
    provideIcons({
      lucideUpload,
      lucidePlay,
      lucideTrash2,
      lucideRefreshCw,
      lucideMusic,
      lucideChevronLeft,
      lucideChevronRight,
      lucideFile,
      lucideFileAudio,
      lucideFolderOpen,
      lucideImageOff,
      lucideAudioLines,
      lucideCheck,
      lucideLoaderCircle,
      lucideMic,
      lucideClock,
      lucideCircleAlert,
      lucideX,
      lucideSearch,
    }),
  ],
})
export class TracksPageComponent {
  private readonly service = inject(TrackService);
  private readonly lyrics = inject(LyricsService);
  private readonly tags = inject(TrackTagsService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly sonner = inject(ZardSonnerService);
  private readonly router = inject(Router);
  private readonly auth = inject(AuthService);

  /** "Bonsoir, Camille.": the hero greets with the first name only. */
  readonly greetingWord = signal(greeting());
  readonly firstName = computed(() => this.auth.currentUser()?.name.trim().split(/\s+/)[0] ?? '');
  /** The four latest uploads in the hero; empty tiles fill a small library. */
  readonly mosaic = computed(() => {
    const latest: (Track | null)[] = this.tracks().slice(0, 4);
    while (latest.length < 4) latest.push(null);
    return latest;
  });
  /** Bar heights (%) of the waveform drawn in the hero: fixed, so it never jumps. */
  readonly heroWave = Array.from({ length: 96 }, (_, i) =>
    Math.round(14 + 86 * Math.abs(Math.sin(i * 0.31) * Math.cos(i * 0.093) * Math.sin(i * 0.051 + 1))),
  );
  /** Bumped when a track is added or deleted, so the shelves reload. */
  readonly libraryVersion = signal(0);

  readonly tracks = signal<Track[]>([]);
  readonly page = signal(1);
  readonly total = signal(0);
  readonly limit = signal(10);
  readonly loading = signal(false);
  readonly error = signal<string | null>(null);

  /** Search: the API has no search route, so the whole library is loaded on the first keystroke. */
  readonly query = signal('');
  private readonly allTracks = signal<Track[] | null>(null);
  readonly searching = computed(() => this.query().trim().length > 0);
  /** Songs or instrumentals only; like a search, it works on the whole library. */
  readonly kind = signal<TrackKind | 'all'>('all');
  /** A search or a kind filter: the whole library is filtered, without pagination. */
  readonly filtering = computed(() => this.searching() || this.kind() !== 'all');
  readonly searchLoading = computed(() => this.filtering() && this.allTracks() === null);
  /** The tracks shown: the current page, or every match while filtering. */
  readonly shownTracks = computed(() => {
    if (!this.filtering()) return this.tracks();
    const kind = this.kind();
    const matches = this.searching() ? filterTracks(this.allTracks() ?? [], this.query()) : (this.allTracks() ?? []);
    return kind === 'all' ? matches : matches.filter((track) => isInstrumental(track) === (kind === 'instrumental'));
  });
  readonly isInstrumental = isInstrumental;
  /** Details sent with the upload; filled from the file tags, editable on demand. */
  readonly form = new FormGroup({
    title: new FormControl('', { nonNullable: true }),
    artist: new FormControl('', { nonNullable: true }),
    album: new FormControl('', { nonNullable: true }),
  });
  readonly title = this.form.controls.title;
  /**
   * "Instrumental" box of the upload. It is sent as the genre, the only field the
   * API keeps for it; checked in advance when the file looks like an instrumental.
   */
  readonly instrumental = new FormControl(false, { nonNullable: true });
  /** Genre read from the file tags, kept when the box adds "Instrumental" to it. */
  private tagGenre: string | undefined;

  readonly uploadError = signal<string | null>(null);
  readonly uploadSuccess = signal<string | null>(null);
  readonly uploading = signal(false);
  readonly uploadProgress = signal(0);
  readonly ghostFile = signal<File | null>(null);

  /** Preview of the cover embedded in the file; the API extracts it itself. */
  readonly coverPreview = signal<string | null>(null);

  /** True while the tags of the chosen file are being read. */
  readonly readingTags = signal(false);
  /** Whether the details come from the file tags or only from its name. */
  readonly detailsSource = signal<DetailsSource | null>(null);
  /** Duration, bitrate and sample rate of the chosen file. */
  readonly audioInfo = signal<AudioInfo | null>(null);

  readonly deleting = signal<Set<string>>(new Set());

  /** Delete confirmation dialog state */
  readonly deleteDialogVisible = signal(false);
  readonly trackToDelete = signal<Track | null>(null);

  /** Drag-and-drop state */
  readonly isDragging = signal(false);

  /** Audio file chosen by click or drag-and-drop. */
  readonly file = signal<File | undefined>(undefined);

  constructor() {
    this.load();
    this.destroyRef.onDestroy(() => this.setCoverPreview(null));
  }

  choose(event: Event): void {
    if (this.uploading()) return;
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    // Resetting the value lets the user pick the same file again.
    input.value = '';
    if (file) this.selectAudio(file);
  }

  /**
   * Validates an audio file chosen by click or drag-and-drop. A rejected file
   * keeps the previously chosen one, so a wrong drop does not lose any work.
   */
  selectAudio(file: File): void {
    this.uploadProgress.set(0);
    this.uploadError.set(null);
    this.uploadSuccess.set(null);

    if (!file.type.startsWith('audio/')) {
      this.uploadError.set(`« ${file.name} » n’est pas un fichier audio.`);
      return;
    }

    if (file.size > MAX_AUDIO_SIZE) {
      this.uploadError.set('Le fichier ne doit pas dépasser 25 Mo.');
      return;
    }

    this.resetDetails();
    this.file.set(file);
    console.debug('[TracksPage] Fichier valide', file.name);
    void this.prefill(file);
  }

  /** Forgets the chosen file and its details. */
  clearFile(): void {
    if (this.uploading()) return;
    this.file.set(undefined);
    this.uploadError.set(null);
    this.resetDetails();
  }

  /** Short format label shown next to the file name, e.g. "MP3". */
  formatOf(file: File): string {
    return formatLabel(file.type, file.name);
  }

  search(value: string): void {
    this.query.set(value);
    if (this.filtering() && this.allTracks() === null) this.loadAll();
  }

  /** Shows every track, only the songs, or only the instrumentals. */
  setKind(kind: TrackKind | 'all'): void {
    if (kind === this.kind()) return;
    this.kind.set(kind);
    if (this.filtering() && this.allTracks() === null) this.loadAll();
    // The shelves appear or disappear above the list: start again from the top.
    globalThis.scrollTo?.({ top: 0 });
  }

  private loadAll(): void {
    this.service.listAll().subscribe({
      next: (tracks) => {
        console.debug('[TracksPage] Bibliothèque complète chargée pour la recherche', tracks.length);
        this.allTracks.set(tracks);
      },
      error: () => {
        console.error('[TracksPage] Recherche impossible');
        this.allTracks.set([]);
        this.error.set('Impossible de rechercher dans vos morceaux.');
      },
    });
  }

  /** The library changed: the next search reloads it. */
  private invalidateSearch(): void {
    this.libraryVersion.update((version) => version + 1);
    this.allTracks.set(null);
    if (this.filtering()) this.loadAll();
  }

  private resetDetails(): void {
    this.form.reset();
    this.instrumental.reset(false);
    this.tagGenre = undefined;
    this.detailsSource.set(null);
    this.audioInfo.set(null);
    this.readingTags.set(false);
    this.setCoverPreview(null);
  }

  /**
   * Fills the details with the file tags. Without a title tag, the file name
   * (without extension) is used, so the user sees the title that will be saved.
   */
  private async prefill(file: File): Promise<void> {
    this.readingTags.set(true);
    const fileName = file.name.replace(/\.[^.]+$/, '');
    try {
      const tags = await this.tags.read(file);
      // Another file may have been chosen while the tags were being read.
      if (this.file() !== file) return;

      this.fillUntouched({
        title: tags.title ?? fileName,
        artist: tags.artist ?? '',
        album: tags.album ?? '',
      });
      this.tagGenre = tags.genre;
      this.guessInstrumental(file, tags.genre);
      const found = Boolean(tags.title || tags.artist || tags.album || tags.cover);
      this.detailsSource.set(found ? 'tags' : 'filename');
      this.setCoverPreview(tags.cover);
      this.audioInfo.set({ duration: tags.duration, bitrate: tags.bitrate, sampleRate: tags.sampleRate });
    } catch (error) {
      // The upload still works: the API reads the tags again on its side.
      console.error('[TracksPage] Lecture des tags impossible', error);
      if (this.file() !== file) return;
      this.fillUntouched({ title: fileName, artist: '', album: '' });
      this.guessInstrumental(file);
      this.detailsSource.set('filename');
    } finally {
      if (this.file() === file) this.readingTags.set(false);
    }
  }

  /**
   * Fills the details from the file, except the fields the user already
   * typed in while the tags were being read: their text is kept.
   */
  private fillUntouched(values: { title: string; artist: string; album: string }): void {
    for (const key of ['title', 'artist', 'album'] as const) {
      const control = this.form.controls[key];
      if (!control.dirty) control.setValue(values[key]);
    }
  }

  /** Shows a cover preview and releases the previous preview URL. */
  private setCoverPreview(cover: Blob | null): void {
    const previous = this.coverPreview();
    if (previous) URL.revokeObjectURL(previous);
    this.coverPreview.set(cover ? URL.createObjectURL(cover) : null);
  }

  onDragOver(event: DragEvent): void {
    event.preventDefault();
    event.stopPropagation();
    if (!this.uploading()) this.isDragging.set(true);
  }

  onDragLeave(event: DragEvent): void {
    event.preventDefault();
    event.stopPropagation();
    // dragleave also fires when the pointer moves onto a child element.
    const zone = event.currentTarget as Node | null;
    if (zone?.contains?.(event.relatedTarget as Node | null)) return;
    this.isDragging.set(false);
  }

  onDrop(event: DragEvent): void {
    event.preventDefault();
    event.stopPropagation();
    this.isDragging.set(false);

    if (this.uploading()) return;

    const droppedFile = event.dataTransfer?.files[0];
    if (droppedFile) this.selectAudio(droppedFile);
  }

  load(): void {
    this.loading.set(true);
    this.error.set(null);
    this.service.list(this.page(), this.limit()).subscribe({
      next: (response) => {
        console.debug('[TracksPage] Pistes chargées', response.items.length);
        const lastPage = Math.max(1, Math.ceil(response.total / this.limit()));
        if (this.page() > lastPage) {
          this.page.set(lastPage);
          this.load();
          return;
        }
        this.tracks.set(response.items);
        this.total.set(response.total);
        this.loading.set(false);
      },
      error: (error) => {
        console.error('[TracksPage] Chargement impossible');
        this.error.set('Impossible de charger vos morceaux.');
        this.loading.set(false);
      },
    });
  }

  get totalPages(): number {
    return Math.max(1, Math.ceil(this.total() / this.limit()));
  }

  go(page: number): void {
    if (page < 1 || page > this.totalPages) return;
    this.page.set(page);
    this.load();
  }

  /** Ticks the box for a file named or tagged like an instrumental, unless the user already chose. */
  private guessInstrumental(file: File, genre?: string): void {
    if (this.instrumental.dirty) return;
    const { title, album } = this.form.getRawValue();
    this.instrumental.setValue(trackKind({ title, album, genre, originalName: file.name }) === 'instrumental');
  }

  upload(): void {
    const file = this.file();
    if (!file || this.uploading()) return;

    this.uploading.set(true);
    this.form.disable();
    this.instrumental.disable();
    this.uploadError.set(null);
    this.uploadSuccess.set(null);

    this.uploadProgress.set(0);
    this.ghostFile.set(file);

    const instrumental = this.instrumental.value;
    const details = { ...this.form.getRawValue(), ...(instrumental ? { genre: instrumentalGenre(this.tagGenre) } : {}) };

    this.service.upload(file, details).subscribe({
      next: (event) => {
        if (event.type === HttpEventType.UploadProgress) {
          if (event.total) {
            this.uploadProgress.set(Math.round(100 * event.loaded / event.total));
          }
        } else if (event.type === HttpEventType.Response) {
          console.debug('[TracksPage] Piste envoyée', event.body?.id);
          this.sonner.success(instrumental ? 'Instrumental ajouté à votre bibliothèque' : 'Morceau ajouté à votre bibliothèque');
          if (instrumental && event.body) this.markWithoutLyrics(event.body.id);
          this.form.enable();
          this.instrumental.enable();
          this.ghostFile.set(null);
          this.uploading.set(false);
          this.clearFile();
          this.page.set(1);
          this.load();
          this.invalidateSearch();
        }
      },
      error: (error) => {
        console.error('[TracksPage] Envoi impossible');
        this.sonner.error('Le serveur n’a pas pu enregistrer ce morceau.');
        this.uploading.set(false);
        this.form.enable();
        this.instrumental.enable();
        this.ghostFile.set(null);
      },
    });
  }

  /** An instrumental has no lyrics: the player shows it instead of searching for them. */
  private markWithoutLyrics(trackId: string): void {
    this.lyrics.save(trackId, { instrumental: true }).subscribe({
      error: (error) => console.warn('[TracksPage] Paroles « instrumental » non enregistrées', error),
    });
  }

  /** Opens the player page, which shows the cover, the details and the waveform. */
  play(track: Track): void {
    console.debug('[TracksPage] Ouverture du lecteur', track.id);
    void this.router.navigate(['/tracks', track.id]);
  }

  /** Open delete confirmation dialog */
  confirmDelete(track: Track): void {
    this.trackToDelete.set(track);
    this.deleteDialogVisible.set(true);
  }

  /** Execute deletion after confirmation */
  executeDelete(): void {
    const track = this.trackToDelete();
    if (!track) return;

    this.deleteDialogVisible.set(false);

    if (this.deleting().has(track.id)) return;

    const currentDeleting = new Set(this.deleting());
    currentDeleting.add(track.id);
    this.deleting.set(currentDeleting);

    this.service.delete(track.id).subscribe({
      next: () => {
        console.debug('[TracksPage] Piste supprimée', track.id);
        this.sonner.success('Morceau supprimé');
        const updatedDeleting = new Set(this.deleting());
        updatedDeleting.delete(track.id);
        this.deleting.set(updatedDeleting);
        this.load();
        this.invalidateSearch();
      },
      error: (err: HttpErrorResponse) => {
        console.error('[TracksPage] Suppression impossible', err.status);
        let errorMessage = 'Impossible de supprimer ce morceau.';
        if (err.status === 404) {
          errorMessage = 'Ce morceau n’existe plus ou ne vous appartient pas.';
        } else if (err.status === 403 || err.status === 401) {
          errorMessage = 'Vous n’avez pas le droit de supprimer ce morceau.';
        }
        this.sonner.error(errorMessage);

        const updatedDeleting = new Set(this.deleting());
        updatedDeleting.delete(track.id);
        this.deleting.set(updatedDeleting);
        this.load(); // Le backend renvoie aussi 404 si le propriétaire ne correspond pas.
      }
    });
  }
}
