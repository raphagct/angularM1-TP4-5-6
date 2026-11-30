import { ComponentFixture, TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { Track } from '@/shared/models/track.model';
import { TrackService } from '@/shared/services/track.service';
import { ExtractPlayer } from '@/shared/services/extract-player.service';
import { TournamentPageComponent } from './tournament-page';

const track = (id: string, extra: Partial<Track> = {}): Track => ({
  id,
  title: `Titre ${id}`,
  artist: `Artiste ${id}`,
  originalName: `${id}.mp3`,
  mimeType: 'audio/mpeg',
  size: 1,
  createdAt: '2026-01-01',
  duration: 180,
  ...extra,
});

const songs = 'abcdefgh'.split('').map((id) => track(id));
const beats = ['x', 'y'].map((id) => track(id, { genre: 'Instrumental' }));

describe('TournamentPageComponent', () => {
  let fixture: ComponentFixture<TournamentPageComponent>;
  let component: TournamentPageComponent;
  let player: { playing: ReturnType<typeof signal<string | null>>; play: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn> } & Record<string, unknown>;
  let listAll: ReturnType<typeof vi.fn>;

  const create = () => {
    fixture = TestBed.createComponent(TournamentPageComponent);
    component = fixture.componentInstance;
    // No shuffle: the bracket keeps the library order.
    component.random = () => 0.999;
    fixture.detectChanges();
  };
  const el = () => fixture.nativeElement as HTMLElement;
  const text = () => el().textContent ?? '';

  beforeEach(() => {
    listAll = vi.fn().mockReturnValue(of([...songs, ...beats]));
    player = {
      playing: signal<string | null>(null),
      loading: signal(false),
      needsClick: signal(false),
      error: signal(false),
      position: signal(0),
      play: vi.fn(),
      stop: vi.fn(),
      resume: vi.fn(),
    };
    TestBed.configureTestingModule({
      imports: [TournamentPageComponent],
      providers: [provideRouter([]), { provide: TrackService, useValue: { listAll, cover: vi.fn() } }],
    });
    TestBed.overrideComponent(TournamentPageComponent, { set: { providers: [{ provide: ExtractPlayer, useValue: player }] } });
  });

  it('propose les sons en jeu et les tailles que la bibliothèque peut remplir', () => {
    create();
    expect(text()).toContain('Musique 8');
    expect(text()).toContain('Instrumentals 2');
    expect(text()).toContain('Tout 10');
    // Only two instrumentals: that pool cannot make a bracket.
    const instrumentals = [...el().querySelectorAll('.segmented button')].find((b) => b.textContent?.includes('Instrumentals')) as HTMLButtonElement;
    expect(instrumentals.disabled).toBe(true);
    expect([...el().querySelectorAll('[aria-labelledby="size-label"] button')].map((b) => b.textContent?.trim())).toEqual(['4 sons', '8 sons']);
  });

  it('joue un tournoi de 4 jusqu’au champion, avec l’arbre rempli au fil des votes', () => {
    create();
    component.size.set(4);
    component.start();
    fixture.detectChanges();

    expect(text()).toContain('Demi-finales');
    expect(text()).toContain('Match 1 / 2');
    expect([...el().querySelectorAll('.contender-title')].map((t) => t.textContent)).toEqual(['Titre a', 'Titre b']);
    // The instrumentals stay out of a "Musique" tournament.
    expect(text()).not.toContain('Titre x');

    component.choose('a');
    fixture.detectChanges();
    expect(text()).toContain('Match 2 / 2');
    expect(el().querySelector('.bslot.win')?.textContent).toContain('Titre a');

    component.choose('b');
    fixture.detectChanges();
    expect(text()).toContain('Finale');

    component.choose('b');
    fixture.detectChanges();
    expect(component.phase()).toBe('finished');
    expect(el().querySelector('.champion-title')?.textContent).toBe('Titre d');
    expect(player.stop).toHaveBeenCalled();
  });

  it('annule le dernier vote, y compris après la finale', () => {
    create();
    component.size.set(4);
    component.start();
    component.choose('a');
    component.choose('a');
    component.choose('a');
    expect(component.phase()).toBe('finished');

    component.undo();
    expect(component.phase()).toBe('playing');
    expect(component.champion()).toBeNull();
    expect(component.roundTitle()).toBe('Finale');
  });

  it('vote au clavier avec les flèches', () => {
    create();
    component.size.set(4);
    component.start();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
    expect(component.bracket()[0][0].winner?.id).toBe('b');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true }));
    expect(component.bracket()[0][0].winner).toBeNull();
  });

  it('fait écouter le cœur d’un son, puis l’arrête au second clic', () => {
    create();
    component.size.set(4);
    component.start();
    const a = component.match()!.a!;
    component.listen(a);
    expect(player.play).toHaveBeenCalledWith(a, 60, 85);
    player.playing.set(a.id);
    component.listen(a);
    expect(player.stop).toHaveBeenCalled();
  });

  it('explique qu’il faut au moins 4 sons', () => {
    listAll.mockReturnValue(of(songs.slice(0, 3)));
    create();
    expect(text()).toContain('Pas assez de sons pour un tournoi');
  });
});
