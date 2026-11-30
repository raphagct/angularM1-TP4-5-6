import { Component, computed, inject } from '@angular/core';
import { DatePipe, DecimalPipe } from '@angular/common';
import { RouterLink } from '@angular/router';
import { NgIcon, provideIcons } from '@ng-icons/core';
import { lucideFlame, lucideGamepad2, lucideSkull, lucideTarget, lucideTimer, lucideTrophy, lucideZap } from '@ng-icons/lucide';
import { ZardButtonComponent } from '@/shared/components/button';
import { TrackCoverComponent } from '@/shared/components/track-cover';
import { BlindtestHistoryService } from '@/shared/services/blindtest-history.service';
import { summarizeGames } from '@/shared/utils/blindtest-stats';

/** Blind test statistics of the signed-in user, shown on the profile. */
@Component({
  selector: 'app-blindtest-stats',
  imports: [DatePipe, DecimalPipe, RouterLink, NgIcon, ZardButtonComponent, TrackCoverComponent],
  templateUrl: './blindtest-stats.component.html',
  styleUrl: './blindtest-stats.component.css',
  viewProviders: [provideIcons({ lucideFlame, lucideGamepad2, lucideSkull, lucideTarget, lucideTimer, lucideTrophy, lucideZap })],
})
export class BlindtestStatsComponent {
  private readonly history = inject(BlindtestHistoryService);

  readonly summary = computed(() => summarizeGames(this.history.games()));
}
