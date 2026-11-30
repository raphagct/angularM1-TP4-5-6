import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { LibraryHomeComponent } from './library-home.component';
import { TrackService } from '@/shared/services/track.service';
import { StatsService } from '@/shared/services/stats.service';
import { Track } from '@/shared/models/track.model';

const track = (id: string, createdAt: string, extra: Partial<Track> = {}): Track => ({
  id,
  title: `Titre ${id}`,
  originalName: `${id}.mp3`,
  mimeType: 'audio/mpeg',
  size: 1,
  createdAt,
  ...extra,
});

const library = [
  track('a', '2026-11-01', { artist: 'Miles Davis', album: 'Kind of Blue' }),
  track('b', '2026-11-02', { artist: 'Nina Simone' }),
  track('c', '2026-11-03'),
  track('d', '2026-11-04', { title: 'Night Drive (Instrumental)', artist: 'Prod X' }),
];

describe('LibraryHomeComponent', () => {
  let tracks: { listAll: ReturnType<typeof vi.fn>; cover: ReturnType<typeof vi.fn> };
  let stats: { get: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    tracks = { listAll: vi.fn().mockReturnValue(of(library)), cover: vi.fn() };
    stats = { get: vi.fn().mockReturnValue(of({ listening: { topTracks: [{ id: 'b' }] } })) };
    TestBed.configureTestingModule({
      imports: [LibraryHomeComponent],
      providers: [provideRouter([]), { provide: TrackService, useValue: tracks }, { provide: StatsService, useValue: stats }],
    });
  });

  const create = () => {
    const fixture = TestBed.createComponent(LibraryHomeComponent);
    fixture.detectChanges();
    return fixture;
  };

  const shelfTitles = (el: HTMLElement, id: string) =>
    [...(el.querySelector(`#${id}`)?.closest('.shelf')?.querySelectorAll('.card-title') ?? [])].map((t) => t.textContent);

  it('sépare la musique et les instrumentals, sans étagère d’albums', () => {
    const el = create().nativeElement as HTMLElement;
    const quick = [...el.querySelectorAll('.quick-title')].map((t) => t.textContent);
    expect(quick).toEqual(['Titre b', 'Night Drive (Instrumental)', 'Titre c', 'Titre a']);
    expect(shelfTitles(el, 'shelf-songs')).toEqual(['Titre c', 'Titre b', 'Titre a']);
    expect(shelfTitles(el, 'shelf-instrumentals')).toEqual(['Night Drive (Instrumental)']);
    expect(el.querySelector('#shelf-instrumentals')?.textContent).toContain('1');
    expect(el.querySelector('#shelf-instrumentals')?.closest('.shelf')?.querySelector('.kind-tag')).not.toBeNull();
    // Les producteurs des instrumentals ne sont pas dans « Vos artistes ».
    expect([...el.querySelectorAll('.card.artist .card-title')].map((t) => t.textContent)).toEqual(['Miles Davis', 'Nina Simone']);
    expect(el.textContent).not.toContain('Albums');
  });

  it('« Tout afficher » demande la liste filtrée', () => {
    const fixture = create();
    const kinds: string[] = [];
    fixture.componentInstance.showKind.subscribe((kind) => kinds.push(kind));
    const el = fixture.nativeElement as HTMLElement;
    (el.querySelector('#shelf-instrumentals')!.closest('.shelf')!.querySelector('.see-all') as HTMLButtonElement).click();
    expect(kinds).toEqual(['instrumental']);
  });

  it('ouvre le lecteur depuis une carte et filtre depuis un artiste', () => {
    const fixture = create();
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    const filters: string[] = [];
    fixture.componentInstance.filter.subscribe((value) => filters.push(value));
    const el = fixture.nativeElement as HTMLElement;

    (el.querySelector('.quick-tile') as HTMLButtonElement).click();
    expect(navigate).toHaveBeenCalledWith(['/tracks', 'b']);

    (el.querySelector('.card.artist') as HTMLButtonElement).click();
    expect(filters).toEqual(['Miles Davis']);
  });

  it('recharge quand la bibliothèque change', () => {
    const fixture = create();
    fixture.componentRef.setInput('version', 1);
    fixture.detectChanges();
    expect(tracks.listAll).toHaveBeenCalledTimes(2);
  });

  it('sans statistiques, l’accès rapide suit les derniers ajouts', () => {
    stats.get.mockReturnValue(throwError(() => new Error('offline')));
    const el = create().nativeElement as HTMLElement;
    expect([...el.querySelectorAll('.quick-title')].map((t) => t.textContent)).toEqual(['Night Drive (Instrumental)', 'Titre c', 'Titre b', 'Titre a']);
  });

  it('bibliothèque vide : n’affiche rien', () => {
    tracks.listAll.mockReturnValue(of([]));
    const el = create().nativeElement as HTMLElement;
    expect(el.querySelector('.quick')).toBeNull();
    expect(el.querySelector('.shelf')).toBeNull();
  });
});
