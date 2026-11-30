import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Track } from '@/shared/models/track.model';
import { BlindtestHistoryService } from '@/shared/services/blindtest-history.service';
import { BEST_SCORE_KEY, BlindtestPageComponent } from './blindtest-page';

const track = (id: string): Track => ({
  id,
  title: `Titre ${id}`,
  artist: `Artiste ${id}`,
  originalName: `${id}.mp3`,
  mimeType: 'audio/mpeg',
  size: 1,
  createdAt: '2026-01-01T00:00:00.000Z',
  duration: 200,
});

const library = ['a', 'b', 'c', 'd', 'e'].map(track);

/** Laisse passer les promesses (lien signé → src de l'élément audio). */
const settle = () => new Promise((resolve) => setTimeout(resolve));

describe('BlindtestPageComponent', () => {
  let fixture: ComponentFixture<BlindtestPageComponent>;
  let component: BlindtestPageComponent;
  let http: HttpTestingController;
  let play: ReturnType<typeof vi.spyOn>;
  let pause: ReturnType<typeof vi.spyOn>;
  let position = 0;

  beforeEach(() => {
    localStorage.clear();
    position = 0;
    // jsdom n'implémente pas la lecture : on simule play/pause.
    play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
    Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:audio'), revokeObjectURL: vi.fn() });

    TestBed.configureTestingModule({
      imports: [BlindtestPageComponent],
      providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])],
    });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(BlindtestPageComponent);
    component = fixture.componentInstance;
    // Tirage déterministe : l'extrait démarre à 15 % de la piste (30 s sur 200 s).
    component.random = () => 0;

    const audio = element();
    Object.defineProperty(audio, 'duration', { configurable: true, get: () => 200 });
    Object.defineProperty(audio, 'currentTime', {
      configurable: true,
      get: () => position,
      set: (value: number) => (position = value),
    });
    fixture.detectChanges();
  });

  afterEach(() => {
    // Détruit avant de restaurer les mocks : la page met la lecture en pause en partant.
    fixture.destroy();
    http.verify();
    vi.restoreAllMocks();
  });

  const element = () => fixture.nativeElement.querySelector('audio') as HTMLAudioElement;
  const text = () => (fixture.nativeElement as HTMLElement).textContent ?? '';
  const choiceButtons = () => [...fixture.nativeElement.querySelectorAll('.choice')] as HTMLButtonElement[];
  const buttonFor = (trackId: string) => choiceButtons()[component.round()!.choices.findIndex((c) => c.id === trackId)];
  const wrongChoice = () => component.round()!.choices.find((c) => c.id !== component.round()!.answer.id)!;

  const loadLibrary = (tracks: Track[] = library) => {
    http
      .expectOne('/api/tracks?page=1&limit=20')
      .flush({ items: tracks, page: 1, limit: 20, total: tracks.length, pages: 1 });
    fixture.detectChanges();
  };

  /** Répond aux liens signés demandés (manche en cours et suivante). */
  const flushUrls = () => {
    for (const req of http.match((r) => r.url.endsWith('/audio-url'))) {
      const id = req.request.url.split('/')[3];
      req.flush({ url: `/api/tracks/${id}/audio?access=${id}`, expiresAt: '' });
    }
  };

  /** Démarre la manche en cours : lien signé, métadonnées puis lecture. */
  const startExtract = async () => {
    flushUrls();
    await settle();
    element().dispatchEvent(new Event('loadedmetadata'));
    element().dispatchEvent(new Event('playing'));
    fixture.detectChanges();
  };

  const startGame = async (rounds = 3) => {
    loadLibrary();
    component.roundCount.set(rounds);
    (fixture.nativeElement.querySelector('.start-btn') as HTMLButtonElement).click();
    fixture.detectChanges();
    await startExtract();
  };

  it('charge la bibliothèque et propose les réglages', () => {
    loadLibrary();
    expect(text()).toContain('5 morceaux en jeu');
    // 5 pistes : « 5 » est toute la bibliothèque, 10 et 20 ne sont pas proposés.
    expect(component.roundOptions()).toEqual([5]);
    expect(component.roundCount()).toBe(5);
  });

  it('demande au moins deux pistes différentes', () => {
    loadLibrary([track('a')]);
    expect(text()).toContain('Pas assez de morceaux pour jouer');
    expect(fixture.nativeElement.querySelector('.start-btn')).toBeNull();
  });

  it('ne fait deviner que des musiques, jamais des instrumentals', () => {
    const beat = { ...track('z'), title: 'Night Drive (Instrumental)' };
    loadLibrary([track('a'), track('b'), track('c'), beat]);
    expect(text()).toContain('3 morceaux en jeu');
    component.roundCount.set(3);
    component.start();
    const ids = component.rounds().flatMap((round) => [round.answer.id, ...round.choices.map((choice) => choice.id)]);
    expect(ids).not.toContain('z');
    // Stops the round so afterEach finds no pending request it does not expect.
    for (const req of http.match((r) => r.url.endsWith('/audio-url'))) req.flush({ url: '/x', expiresAt: '' });
  });

  it('les instrumentals ne comptent pas pour atteindre le minimum', () => {
    loadLibrary([track('a'), { ...track('z'), genre: 'Instrumental' }]);
    expect(text()).toContain('Pas assez de morceaux pour jouer');
    expect(text()).toContain('les instrumentals ne comptent pas');
  });

  it('affiche une erreur si la bibliothèque ne se charge pas', () => {
    http.expectOne('/api/tracks?page=1&limit=20').flush(null, { status: 500, statusText: 'Error' });
    fixture.detectChanges();
    expect(text()).toContain('Impossible de charger votre bibliothèque.');
  });

  it('lit l’extrait à partir du milieu de la piste via le lien signé', async () => {
    loadLibrary();
    component.roundCount.set(3);
    component.start();
    fixture.detectChanges();

    const answer = component.round()!.answer;
    const next = component.rounds()[1].answer;
    // La manche suivante est préparée en avance.
    http.expectOne(`/api/tracks/${answer.id}/audio-url`).flush({ url: `/api/tracks/${answer.id}/audio?access=x`, expiresAt: '' });
    http.expectOne(`/api/tracks/${next.id}/audio-url`).flush({ url: `/api/tracks/${next.id}/audio?access=y`, expiresAt: '' });
    await settle();
    expect(element().getAttribute('src')).toBe(`/api/tracks/${answer.id}/audio?access=x`);

    // Réponses visibles mais inactives tant que l'extrait n'a pas démarré.
    fixture.detectChanges();
    expect(choiceButtons()).toHaveLength(4);
    expect(choiceButtons().every((b) => b.disabled)).toBe(true);

    element().dispatchEvent(new Event('loadedmetadata'));
    expect(position).toBe(30);
    expect(play).toHaveBeenCalled();

    element().dispatchEvent(new Event('playing'));
    fixture.detectChanges();
    expect(choiceButtons().every((b) => !b.disabled)).toBe(true);
  });

  it('donne plus de points à une bonne réponse rapide', async () => {
    await startGame();
    position = 30 + 2.5; // 2,5 s entendues sur 10 s
    buttonFor(component.round()!.answer.id).click();
    fixture.detectChanges();

    expect(component.phase()).toBe('revealed');
    expect(component.score()).toBe(800);
    expect(component.streak()).toBe(1);
    expect(buttonFor(component.round()!.answer.id).classList).toContain('correct');
    expect(text()).toContain('Bravo !');
    expect(text()).toContain(component.round()!.answer.title);
  });

  it('une mauvaise réponse ne rapporte rien et casse la série', async () => {
    await startGame();
    component.answer(component.round()!.answer);
    component.next();
    await startExtract();

    const wrong = wrongChoice();
    buttonFor(wrong.id).click();
    fixture.detectChanges();

    expect(component.streak()).toBe(0);
    expect(component.results()[1]).toMatchObject({ chosenId: wrong.id, correct: false, points: 0 });
    expect(buttonFor(wrong.id).classList).toContain('wrong');
    expect(buttonFor(component.round()!.answer.id).classList).toContain('correct');
    expect(text()).toContain('Raté');
  });

  it('ajoute le bonus de série à partir de la deuxième bonne réponse', async () => {
    await startGame();
    position = 30;
    component.answer(component.round()!.answer);
    component.next();
    await startExtract();
    position = 30;
    component.answer(component.round()!.answer);

    expect(component.results()[1]).toMatchObject({ points: 1100, bonus: 100 });
    expect(component.score()).toBe(2100);
  });

  it('termine la manche quand l’extrait est fini', async () => {
    await startGame();
    position = 30 + 10;
    component.tick();
    fixture.detectChanges();

    expect(component.phase()).toBe('revealed');
    expect(component.results()[0]).toMatchObject({ chosenId: null, correct: false, points: 0, seconds: 10 });
    expect(text()).toContain('Temps écoulé');
  });

  it('permet de passer une manche', async () => {
    await startGame();
    position = 33;
    component.answer(null);
    fixture.detectChanges();
    expect(component.results()[0]).toMatchObject({ chosenId: null, seconds: 3 });
    expect(text()).toContain('Passé');
  });

  it('se joue au clavier : 1–4 pour répondre, Entrée pour continuer', async () => {
    await startGame();
    const index = component.round()!.choices.findIndex((c) => c.id === component.round()!.answer.id);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: String(index + 1) }));
    expect(component.results()[0].correct).toBe(true);

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(component.index()).toBe(1);
    expect(component.phase()).toBe('playing');
    flushUrls();
  });

  it('affiche les résultats et garde le meilleur score', async () => {
    localStorage.setItem(`${BEST_SCORE_KEY}.2`, '500');
    await startGame(2);
    position = 30;
    component.answer(component.round()!.answer);
    component.next();
    await startExtract();
    component.answer(wrongChoice());
    component.next();
    fixture.detectChanges();

    expect(component.phase()).toBe('finished');
    expect(pause).toHaveBeenCalled();
    expect(text()).toContain('1 / 2 morceaux trouvés');
    expect(text()).toContain('Nouveau record !');
    expect(localStorage.getItem(`${BEST_SCORE_KEY}.2`)).toBe('1000');
    expect(fixture.nativeElement.querySelectorAll('.recap-row')).toHaveLength(2);
    // The game goes into the history shown on the profile.
    const [game] = TestBed.inject(BlindtestHistoryService).games();
    expect(game).toMatchObject({ score: 1000, clipSeconds: 10, bestStreak: 1 });
    expect(game.rounds.map((r) => r.correct)).toEqual([true, false]);
  });

  it('ne remplace pas un meilleur score plus élevé', async () => {
    localStorage.setItem(`${BEST_SCORE_KEY}.2`, '5000');
    await startGame(2);
    component.answer(wrongChoice());
    component.next();
    await startExtract();
    component.answer(null);
    component.next();
    fixture.detectChanges();

    expect(component.newRecord()).toBe(false);
    expect(localStorage.getItem(`${BEST_SCORE_KEY}.2`)).toBe('5000');
    expect(text()).toContain('5,000');
  });

  it('télécharge le fichier si la lecture en flux échoue', async () => {
    loadLibrary();
    component.roundCount.set(2);
    component.start();
    flushUrls();
    await settle();

    element().dispatchEvent(new Event('error'));
    http.expectOne(`/api/tracks/${component.round()!.answer.id}/audio`).flush(new Blob(['mp3']));
    await settle();
    expect(element().getAttribute('src')).toBe('blob:audio');

    // Deuxième échec : la manche ne peut pas être jouée, on propose de passer.
    element().dispatchEvent(new Event('error'));
    fixture.detectChanges();
    expect(component.audioError()).toBe(true);
    expect(text()).toContain('Cet extrait ne peut pas être lu');
  });

  it('propose de lancer l’extrait si le navigateur bloque la lecture automatique', async () => {
    play.mockRejectedValueOnce(new DOMException('blocked', 'NotAllowedError'));
    loadLibrary();
    component.roundCount.set(2);
    component.start();
    flushUrls();
    await settle();
    element().dispatchEvent(new Event('loadedmetadata'));
    await settle();
    fixture.detectChanges();

    expect(component.needsClick()).toBe(true);
    (fixture.nativeElement.querySelector('.status button') as HTMLButtonElement).click();
    expect(play).toHaveBeenCalledTimes(2);
  });

  it('Quit revient aux réglages et coupe le son', async () => {
    await startGame();
    component.quit();
    fixture.detectChanges();
    expect(component.phase()).toBe('setup');
    expect(pause).toHaveBeenCalled();
    expect(fixture.nativeElement.querySelector('.start-btn')).not.toBeNull();
  });
});
