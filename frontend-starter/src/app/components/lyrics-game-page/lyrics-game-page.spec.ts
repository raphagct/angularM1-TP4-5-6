import { ComponentFixture, TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { Track } from '@/shared/models/track.model';
import { TrackService } from '@/shared/services/track.service';
import { LyricsService } from '@/shared/services/lyrics.service';
import { ExtractPlayer } from '@/shared/services/extract-player.service';
import { LyricsGamePageComponent } from './lyrics-game-page';

const track = (id: string, extra: Partial<Track> = {}): Track => ({
  id,
  title: `Titre ${id}`,
  artist: `Artiste ${id}`,
  originalName: `${id}.mp3`,
  mimeType: 'audio/mpeg',
  size: 1,
  createdAt: '2026-01-01',
  ...extra,
});

const LRC = '[00:10.00] Première ligne du couplet\n[00:14.00] Deuxième ligne du couplet\n[00:18.00] Et voici la ligne à trouver\n[00:23.00] Fin';

describe('LyricsGamePageComponent', () => {
  let fixture: ComponentFixture<LyricsGamePageComponent>;
  let component: LyricsGamePageComponent;
  let lyricsGet: ReturnType<typeof vi.fn>;
  let player: Record<string, any>;

  const el = () => fixture.nativeElement as HTMLElement;
  const text = () => el().textContent ?? '';

  beforeEach(() => {
    lyricsGet = vi.fn((id: string) => {
      if (id === 'a') return of({ source: 'lrclib', synced: LRC, plain: null, instrumental: false });
      if (id === 'b') return of({ source: 'none', synced: null, plain: null, instrumental: false });
      return throwError(() => new Error('offline'));
    });
    player = {
      playing: signal<string | null>(null),
      loading: signal(false),
      needsClick: signal(false),
      error: signal(false),
      position: signal(0),
      onEnd: null,
      play: vi.fn(),
      stop: vi.fn(),
      resume: vi.fn(),
    };
    TestBed.configureTestingModule({
      imports: [LyricsGamePageComponent],
      providers: [
        provideRouter([]),
        // An instrumental in the library: it must never be looked up.
        { provide: TrackService, useValue: { listAll: () => of([track('a'), track('b'), track('c'), track('z', { genre: 'Instrumental' })]), cover: vi.fn() } },
        { provide: LyricsService, useValue: { get: lyricsGet } },
      ],
    });
    TestBed.overrideComponent(LyricsGamePageComponent, { set: { providers: [{ provide: ExtractPlayer, useValue: player }] } });
    fixture = TestBed.createComponent(LyricsGamePageComponent);
    component = fixture.componentInstance;
    component.random = () => 0;
    fixture.detectChanges();
  });

  it('cherche des paroles synchronisées parmi les chansons, puis lance l’extrait', async () => {
    expect(text()).toContain('3 chansons');
    await component.start();
    fixture.detectChanges();

    expect(lyricsGet).not.toHaveBeenCalledWith('z');
    // Only "a" has synced lyrics: one round, whatever the setting.
    expect(component.challenges()).toHaveLength(1);
    expect(component.phase()).toBe('playing');
    expect(player['play']).toHaveBeenCalledWith(expect.objectContaining({ id: 'a' }), 9, 18, 'extract');
    expect(text()).toContain('Première ligne du couplet');
    expect(text()).toContain('Deuxième ligne du couplet');
    expect(text()).not.toContain('Et voici la ligne à trouver');
    expect(el().querySelectorAll('.gap')).toHaveLength(6);
    expect((el().querySelector('#answer-input') as HTMLInputElement).disabled).toBe(true);
  });

  it('note la réponse une fois l’extrait entendu, puis affiche le résultat', async () => {
    await component.start();
    component.submit();
    expect(component.phase()).toBe('playing');

    player['onEnd']();
    fixture.detectChanges();
    expect((el().querySelector('#answer-input') as HTMLInputElement).disabled).toBe(false);

    component.answer.set('et voici la ligne a trouver');
    component.submit();
    fixture.detectChanges();
    expect(component.phase()).toBe('answered');
    expect(text()).toContain('Parfait !');
    expect(text()).toContain('+100 pts');
    expect(el().querySelectorAll('.word.found')).toHaveLength(6);

    component.listenAnswer();
    expect(player['play']).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'a' }), 18, 23, 'answer');

    component.next();
    fixture.detectChanges();
    expect(component.phase()).toBe('finished');
    expect(text()).toContain('100 / 100 pts');
  });

  it('montre les mots manqués', async () => {
    await component.start();
    player['onEnd']();
    component.answer.set('voici la ligne');
    component.submit();
    fixture.detectChanges();
    expect(text()).toContain('3 mots sur 6');
    expect([...el().querySelectorAll('.word.missed')].map((w) => w.textContent)).toEqual(['Et', 'à', 'trouver']);
  });

  it('prévient quand aucune chanson n’a de paroles synchronisées', async () => {
    lyricsGet.mockReturnValue(of({ source: 'none', synced: null, plain: null, instrumental: false }));
    await component.start();
    fixture.detectChanges();
    expect(component.phase()).toBe('setup');
    expect(text()).toContain('Aucun de vos morceaux n’a de paroles synchronisées');
  });
});
