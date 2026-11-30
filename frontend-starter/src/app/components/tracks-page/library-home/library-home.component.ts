import { Component, ElementRef, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { Router } from '@angular/router';
import { NgTemplateOutlet } from '@angular/common';
import { NgIcon, provideIcons } from '@ng-icons/core';
import { lucideAudioLines, lucideChevronLeft, lucideChevronRight, lucidePlay } from '@ng-icons/lucide';
import { Track } from '@/shared/models/track.model';
import { TrackService } from '@/shared/services/track.service';
import { StatsService } from '@/shared/services/stats.service';
import { TrackCoverComponent } from '@/shared/components/track-cover';
import { groupArtists, quickAccess, recentTracks } from '@/shared/utils/library-home';
import { TrackKind, isInstrumental } from '@/shared/utils/track-kind';

/**
 * Home of the library: quick access to the most played tracks, then shelves
 * of songs, instrumentals and artists. It loads the whole library itself;
 * the parent bumps `version` when a track is added or deleted.
 */
@Component({
  selector: 'app-library-home',
  imports: [NgIcon, NgTemplateOutlet, TrackCoverComponent],
  templateUrl: './library-home.component.html',
  styleUrl: './library-home.component.css',
  viewProviders: [provideIcons({ lucideAudioLines, lucideChevronLeft, lucideChevronRight, lucidePlay })],
})
export class LibraryHomeComponent {
  private readonly tracksService = inject(TrackService);
  private readonly stats = inject(StatsService);
  private readonly router = inject(Router);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  /** Bumped by the parent when the library changes. */
  readonly version = input(0);
  /** An artist was chosen: the parent searches for it. */
  readonly filter = output<string>();
  /** "Tout afficher" on a shelf: the parent filters the tracklist on this kind. */
  readonly showKind = output<TrackKind>();

  readonly tracks = signal<Track[] | null>(null);
  private readonly mostPlayedIds = signal<string[]>([]);

  readonly loading = computed(() => this.tracks() === null);
  readonly quick = computed(() => quickAccess(this.tracks() ?? [], this.mostPlayedIds()));
  /** Songs with vocals, newest first. */
  readonly songs = computed(() => recentTracks((this.tracks() ?? []).filter((track) => !isInstrumental(track))));
  /** Beats, karaoke and backing tracks, newest first. */
  readonly instrumentals = computed(() => recentTracks((this.tracks() ?? []).filter(isInstrumental)));
  /** Number of tracks of a kind in the whole library (the shelves stop at 12). */
  count(kind: TrackKind): number {
    return (this.tracks() ?? []).filter((track) => isInstrumental(track) === (kind === 'instrumental')).length;
  }

  /** Artists of the songs: the producers of the beats are left out. */
  readonly artists = computed(() => groupArtists((this.tracks() ?? []).filter((track) => !isInstrumental(track))));

  constructor() {
    effect(() => {
      this.version();
      untracked(() => this.load());
    });
  }

  load(): void {
    this.tracksService.listAll().subscribe({
      next: (tracks) => {
        console.debug('[LibraryHome] Bibliothèque chargée', tracks.length);
        this.tracks.set(tracks);
      },
      error: (error) => {
        // The tracklist below shows its own error: the shelves just stay hidden.
        console.error('[LibraryHome] Chargement impossible', error);
        this.tracks.set([]);
      },
    });
    this.stats.get().subscribe({
      next: (stats) => this.mostPlayedIds.set(stats.listening.topTracks.map((track) => track.id)),
      error: (error) => console.warn('[LibraryHome] Statistiques indisponibles, accès rapide par date', error),
    });
  }

  play(track: Track): void {
    void this.router.navigate(['/tracks', track.id]);
  }

  /** Scrolls a shelf by most of its visible width. */
  scroll(shelf: HTMLElement, direction: 1 | -1): void {
    const reduced = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    shelf.scrollBy({ left: direction * shelf.clientWidth * 0.85, behavior: reduced ? 'auto' : 'smooth' });
  }

  /** Shows the tracks of an artist: the parent searches for it, the results replace the shelves. */
  choose(value: string): void {
    this.filter.emit(value);
    this.host.nativeElement.ownerDocument.defaultView?.scrollTo?.({ top: 0 });
  }
}
