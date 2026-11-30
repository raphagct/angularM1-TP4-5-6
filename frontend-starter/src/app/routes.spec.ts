import { describe, it, expect } from 'vitest';
import { routes } from './routes';
import { authGuard } from './shared/guards/auth.guard';
import { TrackPlayerPageComponent } from './components/track-player-page/track-player-page';
import { TracksPageComponent } from './components/tracks-page/tracks-page';
import { BlindtestPageComponent } from './components/blindtest-page/blindtest-page';
import { leaveStudioGuard, StudioPageComponent } from './components/studio-page/studio-page';

describe('routes', () => {
  const find = (path: string) => routes.find((route) => route.path === path);

  it('redirige la racine et les URL inconnues vers /tracks', () => {
    expect(find('')?.redirectTo).toBe('tracks');
    expect(find('**')?.redirectTo).toBe('tracks');
  });

  it('protège la bibliothèque, le lecteur et le profil', () => {
    for (const path of ['tracks', 'tracks/:id', 'profile', 'blindtest', 'studio']) {
      expect(find(path)?.canActivate).toContain(authGuard);
    }
  });

  it('associe /tracks/:id à la page lecteur', () => {
    expect(find('tracks')?.component).toBe(TracksPageComponent);
    expect(find('tracks/:id')?.component).toBe(TrackPlayerPageComponent);
  });

  it('associe /blindtest à la page du blind test', () => {
    expect(find('blindtest')?.component).toBe(BlindtestPageComponent);
  });

  it('associe /studio au studio et demande avant d’en partir', () => {
    expect(find('studio')?.component).toBe(StudioPageComponent);
    expect(find('studio')?.canDeactivate).toContain(leaveStudioGuard);
  });

  it('laisse login et register publics', () => {
    expect(find('login')?.canActivate).toBeUndefined();
    expect(find('register')?.canActivate).toBeUndefined();
  });
});
