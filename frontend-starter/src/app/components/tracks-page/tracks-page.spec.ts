import { TestBed } from '@angular/core/testing';
import { Component, input, output } from '@angular/core';
import { HttpEventType, provideHttpClient, withXhr } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Router, provideRouter } from '@angular/router';
import { ZardSonnerService } from '@/shared/components/sonner';
import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
import { TracksPageComponent } from './tracks-page';
import { TrackTags, TrackTagsService } from '@/shared/services/track-tags.service';
import { LibraryHomeComponent } from './library-home/library-home.component';

/** The shelves load the whole library themselves: they have their own tests. */
@Component({ selector: 'app-library-home', template: '' })
class LibraryHomeStub {
  readonly version = input(0);
  readonly filter = output<string>();
  readonly showKind = output<string>();
}

// Le véritable service est conservé ; seul le transport HTTP est simulé.
describe('TracksPageComponent', () => {
  let component: TracksPageComponent;
  let http: HttpTestingController;
  const sonner = { success: vi.fn(), error: vi.fn() };
  // Les tags sont lus par music-metadata dans le vrai service : ils sont simulés ici.
  const tags = { read: vi.fn<(file: Blob) => Promise<TrackTags>>() };
  const track = { id: '1', title: 'Test', originalName: 'test.mp3', mimeType: 'audio/mpeg', size: 100, createdAt: '2026-01-01' };
  const page = { items: [track], total: 1, page: 1, limit: 5, pages: 1 };

  const createObjectURL = vi.fn(() => 'blob:preview');
  const revokeObjectURL = vi.fn();

  beforeEach(() => {
    createObjectURL.mockClear();
    revokeObjectURL.mockClear();
    Object.assign(URL, { createObjectURL, revokeObjectURL });
    sonner.success.mockClear();
    sonner.error.mockClear();
    tags.read.mockReset().mockResolvedValue({ cover: null });
    TestBed.configureTestingModule({
      imports: [TracksPageComponent],
      providers: [provideHttpClient(withXhr()), provideHttpClientTesting(), provideRouter([]), { provide: ZardSonnerService, useValue: sonner }, { provide: TrackTagsService, useValue: tags }],
    });
    TestBed.overrideProvider(ZardSonnerService, { useValue: sonner });
    TestBed.overrideComponent(TracksPageComponent, { remove: { imports: [LibraryHomeComponent] }, add: { imports: [LibraryHomeStub] } });
    component = TestBed.createComponent(TracksPageComponent).componentInstance;
    http = TestBed.inject(HttpTestingController);
    http.expectOne('/api/tracks?page=1&limit=10').flush(page);
  });

  afterEach(() => { http.verify(); vi.restoreAllMocks(); });

  it('supprime après confirmation, bloque un double appel et recharge la liste', () => {
    // La confirmation est maintenant gérée par le dialog, on simule l'action :
    component.confirmDelete(track);
    component.executeDelete();
    component.executeDelete();
    const req = http.expectOne('/api/tracks/1');
    expect(req.request.method).toBe('DELETE');
    expect(component.deleting().has('1')).toBe(true);
    req.flush(null, { status: 204, statusText: 'No Content' });
    http.expectOne('/api/tracks?page=1&limit=10').flush({ ...page, items: [], total: 0 });
    expect(component.tracks()).toEqual([]);
    expect(component.deleting().size).toBe(0);
    expect(sonner.success).toHaveBeenCalledWith('Morceau supprimé');
  });

  it('revient à la dernière page disponible lorsque la page courante devient vide', () => {
    component.page.set(2);
    component.load();
    http.expectOne('/api/tracks?page=2&limit=10').flush({ ...page, items: [], total: 5 });
    expect(component.page()).toBe(1);
    http.expectOne('/api/tracks?page=1&limit=10').flush({ ...page, total: 5 });
    expect(component.tracks()).toEqual([track]);
  });

  it('ne supprime pas si la confirmation est annulée', () => {
    // Si on ouvre le dialogue mais qu'on annule (ici on ne fait pas executeDelete)
    component.confirmDelete(track);
    // component.executeDelete(); n'est pas appelé
    http.expectNone('/api/tracks/1');
    expect(component.deleting().size).toBe(0);
  });

  it.each([404, 403, 401])('affiche un SnackBar et libère la suppression après une erreur %s', status => {
    component.confirmDelete(track);
    component.executeDelete();
    http.expectOne('/api/tracks/1').flush({}, { status, statusText: 'Erreur' });
    http.expectOne('/api/tracks?page=1&limit=10').flush(page);
    expect(component.deleting().size).toBe(0);
    expect(sonner.error).toHaveBeenCalledWith(status === 404 ? "Ce morceau n’existe plus ou ne vous appartient pas." : "Vous n’avez pas le droit de supprimer ce morceau.");
  });

  it('affiche la progression intermédiaire et attend la réponse pour annoncer la réussite', () => {
    component.file.set(new File(['audio'], 'test.mp3', { type: 'audio/mpeg' }));
    component.title.setValue('Mon titre');
    component.upload();
    component.upload();
    const req = http.expectOne('/api/tracks');
    expect(req.request.method).toBe('POST');
    expect(req.request.reportProgress).toBe(true);
    expect(req.request.body.get('title')).toBe('Mon titre');
    expect(req.request.body.get('audio').name).toBe('test.mp3');
    expect(component.title.disabled).toBe(true);
    req.event({ type: HttpEventType.UploadProgress, loaded: 50, total: 100 });
    expect(component.uploadProgress()).toBe(50);
    expect(component.uploading()).toBe(true);
    expect(component.uploadSuccess()).toBeNull();
    req.flush(track, { status: 201, statusText: 'Created' });
    http.expectOne('/api/tracks?page=1&limit=10').flush(page);
    expect(component.uploading()).toBe(false);
    expect(component.title.enabled).toBe(true);
    expect(sonner.success).toHaveBeenCalledWith('Morceau ajouté à votre bibliothèque');
    expect(component.file()).toBeUndefined();
    expect(component.ghostFile()).toBeNull();
  });

  it('gère un échec d’upload et permet une nouvelle tentative', () => {
    component.file.set(new File(['audio'], 'test.mp3', { type: 'audio/mpeg' }));
    component.upload();
    http.expectOne('/api/tracks').flush({}, { status: 500, statusText: 'Server Error' });
    expect(sonner.error).toHaveBeenCalledWith("Le serveur n’a pas pu enregistrer ce morceau.");
    expect(component.uploading()).toBe(false);
    expect(component.title.enabled).toBe(true);
    expect(component.file()).toBeDefined();
    expect(component.ghostFile()).toBeNull();
  });

  it('affiche une erreur de chargement dans le template', () => {
    const fixture = TestBed.createComponent(TracksPageComponent);
    http.expectOne('/api/tracks?page=1&limit=10').flush({}, { status: 500, statusText: 'Server Error' });
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Impossible de charger vos morceaux.');
  });

  const audioFile = (size = 10, type = 'audio/mpeg') => {
    const file = new File(['a'], 'song.mp3', { type });
    Object.defineProperty(file, 'size', { value: size });
    return file;
  };
  const inputEvent = (file?: File) => ({ target: { files: file ? [file] : [], value: 'C:\\fake' } }) as unknown as Event;
  const dropEvent = (file?: File) =>
    ({ preventDefault: vi.fn(), stopPropagation: vi.fn(), dataTransfer: { files: file ? [file] : [] } }) as unknown as DragEvent;

  describe('sélection du fichier audio', () => {
    it('accepte un fichier audio valide choisi au clic', () => {
      component.choose(inputEvent(audioFile()));
      expect(component.file()?.name).toBe('song.mp3');
      expect(component.uploadError()).toBeNull();
    });

    it('refuse un fichier qui n’est pas audio', () => {
      component.choose(inputEvent(audioFile(10, 'text/plain')));
      expect(component.file()).toBeUndefined();
      expect(component.uploadError()).toBe("« song.mp3 » n’est pas un fichier audio.");
    });

    it('refuse un fichier de plus de 25 Mo', () => {
      component.choose(inputEvent(audioFile(25 * 1024 * 1024 + 1)));
      expect(component.file()).toBeUndefined();
      expect(component.uploadError()).toBe('Le fichier ne doit pas dépasser 25 Mo.');
    });

    it('ignore un choix vide et un choix pendant un upload', () => {
      component.choose(inputEvent());
      expect(component.file()).toBeUndefined();
      component.uploading.set(true);
      component.choose(inputEvent(audioFile()));
      expect(component.file()).toBeUndefined();
    });

    it('gère le glisser-déposer', () => {
      component.onDragOver(dropEvent());
      expect(component.isDragging()).toBe(true);
      component.onDragLeave(dropEvent());
      expect(component.isDragging()).toBe(false);

      component.onDragOver(dropEvent());
      component.onDrop(dropEvent(audioFile()));
      expect(component.isDragging()).toBe(false);
      expect(component.file()?.name).toBe('song.mp3');
    });

    it('applique les mêmes validations au dépôt', () => {
      component.onDrop(dropEvent(audioFile(10, 'image/png')));
      expect(component.uploadError()).toBe("« song.mp3 » n’est pas un fichier audio.");
      component.uploading.set(true);
      component.onDrop(dropEvent(audioFile()));
      expect(component.file()).toBeUndefined();
    });
  });

  describe('détails lus dans les tags', () => {
    const embedded = new File(['p'], 'cover.jpg', { type: 'image/jpeg' });
    const full: TrackTags = { title: 'Song', artist: 'Band', album: 'LP', genre: 'Rock', cover: embedded };

    it('remplit les détails et l’aperçu de pochette au dépôt comme au clic', async () => {
      tags.read.mockResolvedValue(full);
      component.onDrop(dropEvent(audioFile()));
      expect(component.readingTags()).toBe(true);
      await vi.waitFor(() => expect(component.readingTags()).toBe(false));
      expect(component.form.getRawValue()).toEqual({ title: 'Song', artist: 'Band', album: 'LP' });
      expect(component.detailsSource()).toBe('tags');
      expect(createObjectURL).toHaveBeenCalledWith(embedded);
      expect(component.coverPreview()).toBe('blob:preview');

      component.choose(inputEvent(audioFile()));
      await vi.waitFor(() => expect(component.form.controls.title.value).toBe('Song'));
      expect(tags.read).toHaveBeenCalledTimes(2);
    });

    it('utilise le nom du fichier sans extension quand il n’y a pas de tags', async () => {
      component.choose(inputEvent(audioFile()));
      await vi.waitFor(() => expect(component.readingTags()).toBe(false));
      expect(component.form.getRawValue()).toEqual({ title: 'song', artist: '', album: '' });
      expect(component.detailsSource()).toBe('filename');
      expect(component.coverPreview()).toBeNull();
    });

    it('fait la même chose si les tags sont illisibles, sans bloquer l’upload', async () => {
      tags.read.mockRejectedValue(new Error('bad tags'));
      component.choose(inputEvent(audioFile()));
      await vi.waitFor(() => expect(component.readingTags()).toBe(false));
      expect(component.file()?.name).toBe('song.mp3');
      expect(component.title.value).toBe('song');
      expect(component.detailsSource()).toBe('filename');
      expect(component.uploadError()).toBeNull();
    });

    it('repart de zéro quand on choisit un autre fichier', async () => {
      tags.read.mockResolvedValueOnce(full).mockResolvedValueOnce({ title: 'Other', cover: null });
      component.choose(inputEvent(audioFile()));
      await vi.waitFor(() => expect(component.coverPreview()).toBe('blob:preview'));
      component.form.controls.artist.setValue('Modifié');
      component.form.controls.artist.markAsDirty();

      component.choose(inputEvent(audioFile()));
      expect(revokeObjectURL).toHaveBeenCalledWith('blob:preview');
      await vi.waitFor(() => expect(component.form.controls.title.value).toBe('Other'));
      expect(component.form.controls.artist.value).toBe('');
      expect(component.coverPreview()).toBeNull();
    });

    it('garde le fichier précédent si le nouveau est refusé', async () => {
      component.choose(inputEvent(audioFile()));
      component.onDrop(dropEvent(audioFile(10, 'text/plain')));
      expect(component.file()?.name).toBe('song.mp3');
      expect(component.uploadError()).toContain("n’est pas un fichier audio");
    });

    it('garde ce que l’utilisateur a tapé pendant la lecture des tags', async () => {
      let resolve!: (tags: TrackTags) => void;
      tags.read.mockReturnValue(new Promise((r) => (resolve = r)));
      component.choose(inputEvent(audioFile()));
      // Typing in a field marks it dirty, like a real keystroke.
      component.form.controls.artist.setValue('Mon artiste');
      component.form.controls.artist.markAsDirty();

      resolve(full);
      await vi.waitFor(() => expect(component.readingTags()).toBe(false));
      expect(component.form.controls.artist.value).toBe('Mon artiste');
      expect(component.form.controls.title.value).toBe(full.title);
    });

    it('retire le fichier et ses détails', async () => {
      tags.read.mockResolvedValue(full);
      component.choose(inputEvent(audioFile()));
      await vi.waitFor(() => expect(component.readingTags()).toBe(false));
      component.clearFile();
      expect(component.file()).toBeUndefined();
      expect(component.form.getRawValue()).toEqual({ title: '', artist: '', album: '' });
      expect(component.coverPreview()).toBeNull();
      expect(component.detailsSource()).toBeNull();
    });

    it('affiche les champs remplis, modifiables tout de suite, et les infos du fichier avant l’upload', async () => {
      const fixture = TestBed.createComponent(TracksPageComponent);
      http.expectOne('/api/tracks?page=1&limit=10').flush({ ...page, items: [] });
      const view = fixture.componentInstance;
      const el = fixture.nativeElement as HTMLElement;
      const titleInput = () => el.querySelector('#track-title') as HTMLInputElement;
      tags.read.mockResolvedValue({ title: 'Song', cover: embedded, duration: 180, bitrate: 160000 });

      // Sans fichier, seule la zone de dépôt est proposée : les détails viennent ensuite.
      fixture.detectChanges();
      expect(el.textContent).toContain('Parcourir les fichiers');
      expect(titleInput()).toBeNull();
      expect(el.querySelector('.info-grid')).toBeNull();

      view.choose(inputEvent(audioFile()));
      await vi.waitFor(() => expect(view.readingTags()).toBe(false));
      fixture.detectChanges();
      await fixture.whenStable();
      expect(titleInput().value).toBe('Song');
      expect(titleInput().readOnly).toBe(false);
      expect(el.querySelector('.edit-btn')).toBeNull();
      expect((el.querySelector('#track-artist') as HTMLInputElement).placeholder).toBe('Artiste inconnu');
      expect(el.querySelector('.cover-preview')?.getAttribute('src')).toBe('blob:preview');
      // La pochette n'ouvre plus l'explorateur de fichiers.
      expect(el.querySelector('.cover-box input')).toBeNull();
      expect(el.querySelector('#track-genre')).toBeNull();
      const info = el.querySelector('.info-grid')?.textContent ?? '';
      expect(info).toContain('MP3');
      expect(info).toContain('3:00');
      expect(info).toContain('160 kbit/s');
      expect(el.querySelector('.file-row-name')?.textContent).toContain('song.mp3');
    });
  });

  it('envoie les détails sans pochette ni genre, puis revient à l’étape 1', () => {
    component.file.set(audioFile());
    component.form.setValue({ title: 'T', artist: 'A', album: 'B' });
    component.upload();

    const req = http.expectOne('/api/tracks');
    const body = req.request.body as FormData;
    expect(body.get('title')).toBe('T');
    expect(body.get('artist')).toBe('A');
    expect(body.get('album')).toBe('B');
    // La pochette intégrée et le genre sont relus par l'API dans le fichier.
    expect(body.has('genre')).toBe(false);
    expect(body.has('cover')).toBe(false);
    expect(component.form.disabled).toBe(true);

    req.flush(track, { status: 201, statusText: 'Created' });
    http.expectOne('/api/tracks?page=1&limit=10').flush(page);
    expect(component.form.getRawValue()).toEqual({ title: '', artist: '', album: '' });
    expect(component.form.enabled).toBe(true);
    expect(component.file()).toBeUndefined();
  });

  it('« instrumental » coché : envoie le genre et marque le morceau sans paroles', () => {
    component.file.set(audioFile());
    component.form.setValue({ title: 'Night Drive', artist: 'Prod', album: '' });
    component.instrumental.setValue(true);
    component.upload();
    expect(component.instrumental.disabled).toBe(true);

    const req = http.expectOne('/api/tracks');
    expect((req.request.body as FormData).get('genre')).toBe('Instrumental');
    req.flush({ ...track, id: '9' }, { status: 201, statusText: 'Created' });

    const lyrics = http.expectOne('/api/tracks/9/lyrics');
    expect(lyrics.request.method).toBe('PUT');
    expect(lyrics.request.body).toEqual({ instrumental: true });
    lyrics.flush({});
    http.expectOne('/api/tracks?page=1&limit=10').flush(page);
    expect(sonner.success).toHaveBeenCalledWith('Instrumental ajouté à votre bibliothèque');
    expect(component.instrumental.value).toBe(false);
    expect(component.instrumental.enabled).toBe(true);
  });

  describe('case « instrumental »', () => {
    const named = (name: string) => new File(['a'], name, { type: 'audio/mpeg' });

    it('est cochée d’avance pour un fichier qui ressemble à un instrumental, et garde le genre du fichier', async () => {
      tags.read.mockResolvedValue({ title: 'Night Drive (Instrumental)', genre: 'Hip-Hop', cover: null });
      component.choose(inputEvent(named('night-drive.mp3')));
      await vi.waitFor(() => expect(component.readingTags()).toBe(false));
      expect(component.instrumental.value).toBe(true);

      component.upload();
      const req = http.expectOne('/api/tracks');
      expect((req.request.body as FormData).get('genre')).toBe('Hip-Hop · Instrumental');
      req.flush({}, { status: 500, statusText: 'Error' });
    });

    it('reste décochée pour une chanson, et respecte le choix fait pendant la lecture des tags', async () => {
      let resolve!: (tags: TrackTags) => void;
      tags.read.mockReturnValue(new Promise((r) => (resolve = r)));
      component.choose(inputEvent(named('beat_instrumental.mp3')));
      // The user unticks it before the tags arrive: the guess must not override it.
      component.instrumental.setValue(false);
      component.instrumental.markAsDirty();
      resolve({ title: 'Beat', cover: null });
      await vi.waitFor(() => expect(component.readingTags()).toBe(false));
      expect(component.instrumental.value).toBe(false);

      tags.read.mockResolvedValue({ title: 'Song', cover: null });
      component.choose(inputEvent(named('song.mp3')));
      await vi.waitFor(() => expect(component.readingTags()).toBe(false));
      expect(component.instrumental.value).toBe(false);
    });
  });

  it('laisse le serveur lire les tags quand les champs sont vides', () => {
    component.file.set(audioFile());
    component.upload();
    const body = http.expectOne('/api/tracks').request.body as FormData;
    expect(body.has('title')).toBe(false);
    expect(body.has('cover')).toBe(false);
  });

  it('n’envoie rien sans fichier', () => {
    component.upload();
    http.expectNone('/api/tracks');
  });

  it('ouvre la page lecteur au clic sur Play', () => {
    const router = TestBed.inject(Router);
    const navigate = vi.spyOn(router, 'navigate').mockResolvedValue(true);
    component.play(track);
    expect(navigate).toHaveBeenCalledWith(['/tracks', '1']);
  });

  it('affiche la pochette, l’artiste, l’album et la durée de chaque piste', () => {
    const fixture = TestBed.createComponent(TracksPageComponent);
    const rich = { ...track, artist: 'Miles', album: 'Kind of Blue', duration: 125, hasCover: true };
    http.expectOne('/api/tracks?page=1&limit=10').flush({ ...page, items: [rich] });
    fixture.detectChanges();
    // The row cover and the hero ambient colour both read the cover.
    for (const req of http.match('/api/tracks/1/cover')) req.flush(new Blob(['img']));
    fixture.detectChanges();

    const card = fixture.nativeElement.querySelector('.track-card') as HTMLElement;
    expect(card.querySelector('app-track-cover img')?.getAttribute('src')).toBe('blob:preview');
    expect(card.querySelector('.track-artist')?.textContent).toContain('Miles');
    expect(card.querySelector('.col-album')?.textContent).toContain('Kind of Blue');
    expect(card.textContent).toContain('2:05');
  });

  it('affiche le nom du fichier quand artiste et album sont inconnus', () => {
    const fixture = TestBed.createComponent(TracksPageComponent);
    http.expectOne('/api/tracks?page=1&limit=10').flush(page);
    fixture.detectChanges();
    const card = fixture.nativeElement.querySelector('.track-card') as HTMLElement;
    expect(card.querySelector('.track-artist')).toBeNull();
    expect(card.querySelector('.track-filename')?.textContent).toContain('test.mp3');
  });

  it('affiche un état vide et la pagination', () => {
    const fixture = TestBed.createComponent(TracksPageComponent);
    http.expectOne('/api/tracks?page=1&limit=10').flush({ ...page, items: [], total: 0 });
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Aucun morceau pour l’instant');

    const paged = TestBed.createComponent(TracksPageComponent);
    http.expectOne('/api/tracks?page=1&limit=10').flush({ ...page, total: 12 });
    paged.detectChanges();
    expect(paged.nativeElement.querySelector('.page-info').textContent).toContain('1 / 2');
  });

  it('navigue entre les pages sans sortir des bornes', () => {
    component.total.set(12);
    component.go(0);
    component.go(4);
    http.expectNone(() => true);
    component.go(2);
    http.expectOne('/api/tracks?page=2&limit=10').flush({ ...page, total: 12 });
    expect(component.page()).toBe(2);
  });

  it('recherche dans toute la bibliothèque, sans pagination, et recharge après un changement', () => {
    const fixture = TestBed.createComponent(TracksPageComponent);
    http.expectOne('/api/tracks?page=1&limit=10').flush({ ...page, total: 12 });
    const view = fixture.componentInstance;
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.pagination')).not.toBeNull();

    view.search('blue miles');
    const miles = { ...track, id: '2', title: 'So What', artist: 'Miles Davis', album: 'Kind of Blue' };
    http.expectOne('/api/tracks?page=1&limit=20').flush({ items: [track, miles], total: 2, page: 1, limit: 20, pages: 1 });
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    expect([...el.querySelectorAll('.track-card .track-title')].map((t) => t.textContent)).toEqual(['So What']);
    expect(el.querySelector('.pagination')).toBeNull();

    // Une deuxième frappe filtre sans recharger.
    view.search('nothing');
    http.expectNone('/api/tracks?page=1&limit=20');
    fixture.detectChanges();
    expect(el.textContent).toContain('Aucun morceau ne correspond à « nothing »');

    view.search('');
    fixture.detectChanges();
    expect(el.querySelector('.pagination')).not.toBeNull();
  });

  it('filtre la musique et les instrumentals sur toute la bibliothèque', () => {
    const fixture = TestBed.createComponent(TracksPageComponent);
    http.expectOne('/api/tracks?page=1&limit=10').flush({ ...page, total: 12 });
    const view = fixture.componentInstance;
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const titles = () => [...el.querySelectorAll('.track-card .track-title')].map((t) => t.textContent);

    view.setKind('instrumental');
    const beat = { ...track, id: '2', title: 'Night Drive (Instrumental)' };
    http.expectOne('/api/tracks?page=1&limit=20').flush({ items: [track, beat], total: 2, page: 1, limit: 20, pages: 1 });
    fixture.detectChanges();
    expect(titles()).toEqual(['Night Drive (Instrumental)']);
    expect(el.querySelector('.track-card .kind-tag')?.textContent).toContain('Instru');
    expect(el.querySelector('.library-title')?.textContent).toContain('Instrumentals');
    expect(el.querySelector('.pagination')).toBeNull();
    expect(el.querySelector('app-library-home')).toBeNull();

    // Le changement de filtre ne recharge pas la bibliothèque.
    view.setKind('song');
    http.expectNone('/api/tracks?page=1&limit=20');
    fixture.detectChanges();
    expect(titles()).toEqual(['Test']);

    view.setKind('all');
    fixture.detectChanges();
    expect(el.querySelector('.pagination')).not.toBeNull();
    expect(el.querySelector('app-library-home')).not.toBeNull();
  });

  it('affiche le format et la taille de façon lisible', () => {
    const fixture = TestBed.createComponent(TracksPageComponent);
    http.expectOne('/api/tracks?page=1&limit=10').flush({ ...page, items: [{ ...track, size: 3.2 * 1024 * 1024 }] });
    fixture.detectChanges();
    const meta = (fixture.nativeElement as HTMLElement).querySelector('.track-card .track-meta')?.textContent ?? '';
    expect(meta).toContain('MP3');
    expect(meta).toContain('3,2 Mo');
    expect(meta).not.toContain('audio/mpeg');
  });
});
