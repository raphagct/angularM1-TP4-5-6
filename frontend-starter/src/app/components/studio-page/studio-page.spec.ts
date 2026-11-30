import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Track } from '@/shared/models/track.model';
import { StudioEngine } from '@/shared/services/studio-engine.service';
import { StudioRenderService } from '@/shared/services/studio-render.service';
import { leaveStudioGuard, StudioPageComponent } from './studio-page';

const track = (id: string, title: string, artist?: string, genre?: string): Track => ({
  id,
  title,
  artist,
  genre,
  originalName: `${id}.mp3`,
  mimeType: 'audio/mpeg',
  size: 1,
  createdAt: '2026-01-01T00:00:00.000Z',
  duration: 20,
});

const library = [
  track('a', 'Beat chill', 'Prod A', 'Instrumental'),
  track('b', 'Boom bap', 'Prod B', 'Hip-Hop · Instrumental'),
  // A song with vocals: the studio does not offer it.
  track('c', 'Ma chanson', 'Moi'),
];

/** Moteur simulé : 10 échantillons par seconde, horloge figée à 100 s au lancement. */
class FakeEngine {
  sampleRate = 10;
  latency = 0;
  livePeaks: number[] = [];
  current = 0;
  resume = vi.fn(async () => undefined);
  decode = vi.fn(async () => ({ duration: 20, numberOfChannels: 1, getChannelData: () => new Float32Array(200) }) as unknown as AudioBuffer);
  setVolumes = vi.fn();
  play = vi.fn((position: number) => {
    this.current = position;
    return 100;
  });
  stop = vi.fn();
  position = vi.fn(() => this.current);
  openMic = vi.fn(async () => undefined);
  closeMic = vi.fn();
  inputLevel = vi.fn(() => 0.5);
  startRecording = vi.fn();
  stopRecording = vi.fn(async () => ({ samples: new Float32Array(30).fill(0.5), firstSampleTime: 100 }));
  dispose = vi.fn();
}

const settle = () => new Promise((resolve) => setTimeout(resolve));

describe('StudioPageComponent', () => {
  let fixture: ComponentFixture<StudioPageComponent>;
  let component: StudioPageComponent;
  let http: HttpTestingController;
  let engine: FakeEngine;
  let render: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    engine = new FakeEngine();
    render = vi.fn(async () => new Blob(['mp3'], { type: 'audio/mpeg' }));
    TestBed.configureTestingModule({
      imports: [StudioPageComponent],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        { provide: StudioRenderService, useValue: { render } },
      ],
    });
    TestBed.overrideComponent(StudioPageComponent, { set: { providers: [{ provide: StudioEngine, useValue: engine }] } });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(StudioPageComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    http.expectOne('/api/tracks?page=1&limit=20').flush({ items: library, page: 1, limit: 20, total: 2, pages: 1 });
    fixture.detectChanges();
  });

  afterEach(() => {
    fixture.destroy();
    http.verify();
    vi.restoreAllMocks();
  });

  const text = () => (fixture.nativeElement as HTMLElement).textContent ?? '';
  const key = (key: string, options: KeyboardEventInit = {}) =>
    document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, ...options }));

  const chooseFirst = async () => {
    const pending = component.choose(library[0]);
    http.expectOne('/api/tracks/a/audio').flush(new Blob(['mp3']));
    await pending;
    fixture.detectChanges();
  };

  /** Enregistre une prise de 3 s depuis la position courante. */
  const recordTake = async () => {
    await component.toggleRecord();
    await component.stopRecording();
    fixture.detectChanges();
  };

  it('ne propose que les instrumentals, filtrés par la recherche', () => {
    expect(fixture.nativeElement.querySelectorAll('.track-row')).toHaveLength(2);
    expect(fixture.nativeElement.textContent).not.toContain('Ma chanson');
    component.query.set('boom prod');
    fixture.detectChanges();
    const rows = fixture.nativeElement.querySelectorAll('.track-row');
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toContain('Boom bap');
  });

  it('charge l’instru choisie et ouvre le studio', async () => {
    await chooseFirst();
    expect(engine.decode).toHaveBeenCalled();
    expect(component.picking()).toBe(false);
    expect(component.instrumental()).toMatchObject({ title: 'Beat chill', duration: 20 });
    expect(text()).toContain('Beat chill');
    expect(fixture.nativeElement.querySelector('app-studio-timeline')).not.toBeNull();
  });

  it('signale une instru illisible sans quitter la liste', async () => {
    engine.decode.mockRejectedValueOnce(new Error('decode'));
    const pending = component.choose(library[0]);
    http.expectOne('/api/tracks/a/audio').flush(new Blob(['x']));
    await pending;
    expect(component.picking()).toBe(true);
    expect(component.loadingInstrumental()).toBeNull();
  });

  it('enregistre une prise depuis la tête de lecture et la place sur la timeline', async () => {
    await chooseFirst();
    component.seek(5);
    engine.latency = 0.05;
    engine.stopRecording.mockResolvedValueOnce({ samples: new Float32Array(30), firstSampleTime: 99.98 });

    await component.toggleRecord();
    expect(engine.openMic).toHaveBeenCalledWith(false);
    expect(engine.startRecording).toHaveBeenCalled();
    expect(engine.play).toHaveBeenCalledWith(5, expect.anything(), [], expect.any(Map));
    expect(component.recording()).toBe(true);

    engine.current = 8;
    await component.stopRecording();
    expect(component.recording()).toBe(false);
    expect(component.position()).toBe(8);
    const [clip] = component.clips();
    expect(clip.start).toBeCloseTo(4.93);
    expect(clip.duration).toBe(3);
    expect(component.selectedId()).toBe(clip.id);
    expect(component.dirty()).toBe(true);
    // Moteur à 10 Hz : un pic par échantillon.
    expect(component.takes().get(clip.takeId)?.peaks).toHaveLength(30);
  });

  it('ignore un enregistrement trop court', async () => {
    await chooseFirst();
    engine.stopRecording.mockResolvedValueOnce({ samples: new Float32Array(1), firstSampleTime: 100 });
    await recordTake();
    expect(component.clips()).toHaveLength(0);
  });

  it('explique quand le micro est refusé', async () => {
    await chooseFirst();
    engine.openMic.mockRejectedValueOnce(new DOMException('no', 'NotAllowedError'));
    await component.toggleRecord();
    fixture.detectChanges();
    expect(component.micState()).toBe('denied');
    expect(engine.startRecording).not.toHaveBeenCalled();
    expect(text()).toContain('Le navigateur a bloqué le micro');
  });

  it('active l’annulation d’écho sans casque', async () => {
    await chooseFirst();
    await component.openMic();
    await component.toggleHeadphones();
    expect(engine.openMic).toHaveBeenLastCalledWith(true);
  });

  it('coupe une bande à la tête de lecture, puis annule et rétablit', async () => {
    await chooseFirst();
    await recordTake();
    component.selectedId.set(null);
    component.seek(1);

    key('s');
    expect(component.clips().map((c) => [c.start, c.offset, c.duration])).toEqual([
      [0, 0, 1],
      [1, 1, 2],
    ]);
    expect(component.selectedId()).toBe(component.clips()[1].id);

    key('z', { ctrlKey: true });
    expect(component.clips()).toHaveLength(1);
    key('z', { ctrlKey: true, shiftKey: true });
    expect(component.clips()).toHaveLength(2);
  });

  it('ne coupe pas hors d’une bande', async () => {
    await chooseFirst();
    await recordTake();
    component.seek(10);
    fixture.detectChanges();
    expect(component.splitTarget()).toBeNull();
    component.split();
    expect(component.clips()).toHaveLength(1);
  });

  it('supprime la bande sélectionnée et la décale au clavier', async () => {
    await chooseFirst();
    await recordTake();
    key('ArrowRight', { shiftKey: true });
    expect(component.clips()[0].start).toBeCloseTo(0.1);
    key('ArrowLeft');
    expect(component.clips()[0].start).toBeCloseTo(0.09);

    key('Delete');
    expect(component.clips()).toHaveLength(0);
    expect(component.selectedId()).toBeNull();
    component.undo();
    expect(component.clips()).toHaveLength(1);
  });

  it('duplique la bande sélectionnée juste après elle, avec annulation', async () => {
    await chooseFirst();
    await recordTake();
    const original = component.clips()[0];

    const button = [...fixture.nativeElement.querySelectorAll('button')].find((b: HTMLButtonElement) =>
      b.textContent?.includes('Dupliquer'),
    ) as HTMLButtonElement;
    button.click();
    const copy = component.clips()[1];
    expect(copy).toMatchObject({ takeId: original.takeId, start: 3, offset: 0, duration: 3 });
    expect(copy.id).not.toBe(original.id);
    expect(component.selectedId()).toBe(copy.id);
    expect(component.takes().size).toBe(1);

    key('d');
    expect(component.clips().map((c) => c.start)).toEqual([0, 3, 6]);
    component.undo();
    component.undo();
    expect(component.clips()).toHaveLength(1);
  });

  it('ne duplique rien sans sélection', async () => {
    await chooseFirst();
    await recordTake();
    component.selectedId.set(null);
    key('d');
    expect(component.clips()).toHaveLength(1);
  });

  it('un glissement sur la timeline compte pour une seule annulation', async () => {
    await chooseFirst();
    await recordTake();
    const clip = component.clips()[0];
    component.onEditStart();
    component.onClipChange({ ...clip, start: 2 });
    component.onClipChange({ ...clip, start: 4 });
    component.onEditEnd();
    expect(component.clips()[0].start).toBe(4);
    component.undo();
    expect(component.clips()[0].start).toBe(0);
  });

  it('lecture : Espace lance et met en pause, et s’arrête à la fin du morceau', async () => {
    await chooseFirst();
    key(' ');
    await settle();
    expect(component.playing()).toBe(true);
    expect(engine.play).toHaveBeenCalledWith(0, expect.anything(), [], expect.any(Map));

    engine.current = 25;
    component.tick();
    expect(component.playing()).toBe(false);
    expect(component.position()).toBe(20);
  });

  it('mixe et ajoute le morceau à la bibliothèque', async () => {
    await chooseFirst();
    await recordTake();
    const saving = component.save();
    await settle();

    expect(render).toHaveBeenCalledWith(expect.any(Array), component.takes(), component.clips(), 10, {
      instrumentalVolume: 0.8,
      voiceVolume: 1,
    });
    const req = http.expectOne('/api/tracks');
    const body = req.request.body as FormData;
    expect(body.get('title')).toBe('Beat chill (ma version)');
    expect((body.get('audio') as File).type).toBe('audio/mpeg');
    req.flush(track('new', 'Beat chill (ma version)'));
    await saving;
    fixture.detectChanges();

    expect(component.saved()?.id).toBe('new');
    expect(component.dirty()).toBe(false);
    expect(text()).toContain('Ajouté à votre bibliothèque');
  });

  it('affiche l’erreur de l’API si l’envoi échoue', async () => {
    await chooseFirst();
    await recordTake();
    component.title.set('Mon son');
    const saving = component.save();
    await settle();
    http.expectOne('/api/tracks').flush({ message: 'Fichier refusé' }, { status: 400, statusText: 'Bad Request' });
    await saving;
    expect(component.saveError()).toBe('Fichier refusé');
    expect(component.dirty()).toBe(true);
  });

  it('demande confirmation avant de quitter avec des prises non sauvegardées', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const leave = () => leaveStudioGuard(component, null!, null!, null!);
    expect(leave()).toBe(true);
    await chooseFirst();
    await recordTake();
    expect(leave()).toBe(false);
    expect(confirm).toHaveBeenCalled();
  });

  it('libère le micro et le contexte audio en quittant', () => {
    fixture.destroy();
    expect(engine.dispose).toHaveBeenCalled();
  });
});
