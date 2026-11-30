import { Routes } from '@angular/router';
import { authGuard } from './shared/guards/auth.guard';
import { LoginPageComponent } from './components/login-page/login-page';
import { ProfilePageComponent } from './components/profile-page/profile-page';
import { RegisterPageComponent } from './components/register-page/register-page';
import { TracksPageComponent } from './components/tracks-page/tracks-page';
import { TrackPlayerPageComponent } from './components/track-player-page/track-player-page';
import { BlindtestPageComponent } from './components/blindtest-page/blindtest-page';
import { leaveStudioGuard, StudioPageComponent } from './components/studio-page/studio-page';
import { TournamentPageComponent } from './components/tournament-page/tournament-page';
import { LyricsGamePageComponent } from './components/lyrics-game-page/lyrics-game-page';

export const routes: Routes = [
  { path: '', pathMatch: 'full', redirectTo: 'tracks' },
  { path: 'login', component: LoginPageComponent },
  { path: 'register', component: RegisterPageComponent },
  { path: 'profile', component: ProfilePageComponent, canActivate: [authGuard] },
  { path: 'tracks', component: TracksPageComponent, canActivate: [authGuard] },
  { path: 'tracks/:id', component: TrackPlayerPageComponent, canActivate: [authGuard] },
  { path: 'blindtest', component: BlindtestPageComponent, canActivate: [authGuard] },
  { path: 'tournoi', component: TournamentPageComponent, canActivate: [authGuard] },
  { path: 'paroles', component: LyricsGamePageComponent, canActivate: [authGuard] },
  {
    path: 'studio',
    component: StudioPageComponent,
    canActivate: [authGuard],
    canDeactivate: [leaveStudioGuard],
  },
  { path: '**', redirectTo: 'tracks' },
];
