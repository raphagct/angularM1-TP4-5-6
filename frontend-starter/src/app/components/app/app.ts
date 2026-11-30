import { Component, ElementRef, computed, inject } from '@angular/core';
import { Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { AuthService } from '../../shared/services/auth.service';
import { ZardSonnerComponent } from '@/shared/components/sonner';
import { NgIcon, provideIcons } from '@ng-icons/core';
import { lucideGamepad2, lucideLogOut, lucideMic, lucideMicVocal, lucideMusic, lucideSwords } from '@ng-icons/lucide';

@Component({
  selector: 'app-root',
  imports: [RouterLink, RouterLinkActive, RouterOutlet, ZardSonnerComponent, NgIcon],
  templateUrl: './app.html',
  styleUrl: './app.css',
  viewProviders: [provideIcons({ lucideGamepad2, lucideLogOut, lucideMic, lucideMicVocal, lucideMusic, lucideSwords })],
})
export class AppComponent {
  readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  /** Initials of the avatar in the top bar, e.g. "Jane Doe" -> "JD". */
  readonly initials = computed(() => {
    const words = (this.auth.currentUser()?.name ?? '').trim().split(/\s+/).filter(Boolean);
    return words.slice(0, 2).map((word) => word[0].toUpperCase()).join('') || '·';
  });

  constructor() {
    // After a page reload only the token survives: reload the user it belongs to.
    if (this.auth.token() && !this.auth.currentUser()) {
      this.auth.profile().subscribe({
        next: (user) => console.debug('[App] Utilisateur rechargé', user.id),
        error: (error) => console.error('[App] Rechargement du profil impossible', error),
      });
    }
  }

  /** Keyboard users jump over the navigation, straight to the page. */
  skipToContent(): void {
    this.host.nativeElement.querySelector<HTMLElement>('main')?.focus();
  }

  logout(): void {
    this.auth.logout();
    void this.router.navigateByUrl('/login');
  }
}
