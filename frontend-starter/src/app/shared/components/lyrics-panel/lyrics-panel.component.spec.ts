import { TestBed } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { LyricsPanelComponent } from './lyrics-panel.component';
import { LyricsService } from '@/shared/services/lyrics.service';
import { TrackService } from '@/shared/services/track.service';
import { Lyrics } from '@/shared/models/lyrics.model';
import { Track } from '@/shared/models/track.model';

const track: Track = {
  id: 't1',
  title: 'Macaroni',
  artist: 'Leto',
  originalName: 'm.mp3',
  mimeType: 'audio/mpeg',
  size: 1,
  createdAt: '2026-01-01',
  hasCover: false,
};

const SYNCED: Lyrics = {
  source: 'lrclib',
  synced: '[00:05.00] Première ligne\n[00:10.00]\n[00:15.00] Deuxième ligne',
  plain: 'Première ligne\n\nDeuxième ligne',
  instrumental: false,
};

describe('LyricsPanelComponent', () => {
  let service: { get: ReturnType<typeof vi.fn>; save: ReturnType<typeof vi.fn>; reset: ReturnType<typeof vi.fn> };
  let tracks: { cover: ReturnType<typeof vi.fn> };

  const create = (time = 0, data: Track = track) => {
    const fixture = TestBed.createComponent(LyricsPanelComponent);
    fixture.componentRef.setInput('track', data);
    fixture.componentRef.setInput('currentTime', time);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    return { fixture, component: fixture.componentInstance, el, text: () => el.textContent ?? '' };
  };

  beforeEach(() => {
    service = {
      get: vi.fn().mockReturnValue(of(SYNCED)),
      save: vi.fn(),
      reset: vi.fn().mockReturnValue(of(undefined)),
    };
    tracks = { cover: vi.fn() };
    TestBed.configureTestingModule({
      imports: [LyricsPanelComponent],
      providers: [
        { provide: LyricsService, useValue: service },
        { provide: TrackService, useValue: tracks },
      ],
    });
  });

  it('charge les paroles de la piste et affiche une ligne par vers', () => {
    const { el, text } = create();
    expect(service.get).toHaveBeenCalledWith('t1');
    const lines = [...el.querySelectorAll('.line')].map((line) => line.textContent?.trim());
    // La pause instrumentale devient une note.
    expect(lines).toEqual(['Première ligne', '♪', 'Deuxième ligne']);
    expect(text()).toContain('LRCLIB');
  });

  it('met en avant la ligne en cours, un peu avant son horodatage', () => {
    const { fixture, el } = create(4.8);
    const active = () => el.querySelector('.line.active')?.textContent?.trim();
    expect(active()).toBe('Première ligne');

    fixture.componentRef.setInput('currentTime', 16);
    fixture.detectChanges();
    expect(active()).toBe('Deuxième ligne');
    expect(el.querySelectorAll('.line.past')).toHaveLength(2);
    expect(el.querySelector('.line.active')?.getAttribute('aria-current')).toBe('true');
  });

  it('aucune ligne active avant le premier vers', () => {
    const { el } = create(1);
    expect(el.querySelector('.line.active')).toBeNull();
  });

  it('un clic sur une ligne demande au lecteur de s’y placer', () => {
    const { component, el } = create();
    const seek = vi.fn();
    component.seek.subscribe(seek);
    (el.querySelectorAll('.line')[2] as HTMLButtonElement).click();
    expect(seek).toHaveBeenCalledWith(15);
  });

  it('un défilement manuel suspend le suivi, le bouton le relance', () => {
    vi.useFakeTimers();
    try {
      const { fixture, component, el } = create();
      el.querySelector('.scroller')!.dispatchEvent(new Event('wheel'));
      fixture.detectChanges();
      expect(component.following()).toBe(false);

      (el.querySelector('.resync') as HTMLButtonElement).click();
      fixture.detectChanges();
      expect(component.following()).toBe(true);
      expect(el.querySelector('.resync')).toBeNull();

      // Sans action, le suivi reprend tout seul.
      component.onManualScroll();
      vi.advanceTimersByTime(4000);
      expect(component.following()).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('paroles non synchronisées : texte simple avec un avertissement', () => {
    service.get.mockReturnValue(of({ ...SYNCED, synced: null, plain: 'Ligne A\nLigne B' }));
    const { el, text } = create();
    expect(text()).toContain('pas encore synchronisées');
    expect([...el.querySelectorAll('.plain-line')].map((l) => l.textContent)).toEqual(['Ligne A', 'Ligne B']);
    expect(el.querySelector('.line')).toBeNull();
  });

  it('piste instrumentale', () => {
    service.get.mockReturnValue(of({ source: 'lrclib', synced: null, plain: null, instrumental: true }));
    expect(create().text()).toContain('Instrumental');
  });

  it('rien trouvé : propose d’ajouter les paroles', () => {
    service.get.mockReturnValue(of({ source: 'none', synced: null, plain: null, instrumental: false }));
    const { fixture, el, text } = create();
    expect(text()).toContain('Aucune parole trouvée');
    (el.querySelector('.add-btn') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(el.querySelector('textarea')).not.toBeNull();
  });

  it('enregistre un texte LRC comme paroles synchronisées', () => {
    service.get.mockReturnValue(of({ source: 'none', synced: null, plain: null, instrumental: false }));
    const saved: Lyrics = { source: 'manual', synced: '[00:01.00] Salut', plain: 'Salut', instrumental: false };
    service.save.mockReturnValue(of(saved));
    const { fixture, component, el, text } = create();

    component.startEditing();
    component.form.setValue({ text: '  [00:01.00] Salut  ', instrumental: false });
    component.save();
    fixture.detectChanges();

    expect(service.save).toHaveBeenCalledWith('t1', { synced: '[00:01.00] Salut' });
    expect(component.editing()).toBe(false);
    expect(el.querySelector('.line')?.textContent?.trim()).toBe('Salut');
    expect(text()).toContain('Paroles ajoutées par vous');
  });

  it('enregistre un texte sans horodatage comme texte simple, ou une piste instrumentale', () => {
    service.save.mockReturnValue(of(SYNCED));
    const { component } = create();
    component.startEditing();
    // L'éditeur reprend les paroles actuelles.
    expect(component.form.value.text).toBe(SYNCED.synced);

    component.form.setValue({ text: 'Juste du texte', instrumental: false });
    component.save();
    expect(service.save).toHaveBeenLastCalledWith('t1', { plain: 'Juste du texte' });

    component.startEditing();
    component.form.setValue({ text: '', instrumental: true });
    component.save();
    expect(service.save).toHaveBeenLastCalledWith('t1', { instrumental: true });
  });

  it('n’enregistre pas un texte vide', () => {
    const { component } = create();
    component.startEditing();
    component.form.setValue({ text: '   ', instrumental: false });
    component.save();
    expect(service.save).not.toHaveBeenCalled();
  });

  it('affiche le message de l’API si l’enregistrement est refusé', () => {
    service.save.mockReturnValue(throwError(() => ({ status: 400, error: { message: 'Paroles trop longues' } })));
    const { fixture, component, text } = create();
    component.startEditing();
    component.form.setValue({ text: 'x', instrumental: false });
    component.save();
    fixture.detectChanges();
    expect(component.editing()).toBe(true);
    expect(text()).toContain('Paroles trop longues');
  });

  it('« chercher à nouveau » oublie les paroles puis relance la recherche', () => {
    const { component } = create();
    component.searchAgain();
    expect(service.reset).toHaveBeenCalledWith('t1');
    expect(service.get).toHaveBeenCalledTimes(2);
  });

  it('service indisponible : message dédié et bouton pour réessayer', () => {
    service.get.mockReturnValueOnce(throwError(() => ({ status: 503 })));
    const { fixture, el, text } = create();
    expect(text()).toContain('ne répond pas');
    (el.querySelector('.state button') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(service.get).toHaveBeenCalledTimes(2);
    expect(el.querySelectorAll('.line')).toHaveLength(3);
  });

  it('recharge les paroles quand la piste change', () => {
    const { fixture } = create();
    fixture.componentRef.setInput('track', { ...track, id: 't2' });
    fixture.detectChanges();
    expect(service.get).toHaveBeenLastCalledWith('t2');
  });

  it('ne télécharge la pochette que si la piste en a une', () => {
    create();
    expect(tracks.cover).not.toHaveBeenCalled();
    tracks.cover.mockReturnValue(of(new Blob(['x'])));
    create(0, { ...track, hasCover: true });
    expect(tracks.cover).toHaveBeenCalledWith('t1');
  });
});
