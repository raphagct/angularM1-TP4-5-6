import { Component, computed, inject, signal } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { RouterLink } from '@angular/router';
import { HttpErrorResponse } from '@angular/common/http';
import { NgIcon, provideIcons } from '@ng-icons/core';
import {
  lucideArrowDownRight,
  lucideArrowUpRight,
  lucideClock,
  lucideFlame,
  lucideHeadphones,
  lucideRefreshCw,
  lucideSunMoon,
} from '@ng-icons/lucide';
import { ZardButtonComponent } from '@/shared/components/button';
import { TrackCoverComponent } from '@/shared/components/track-cover';
import { ListenTimePipe } from '@/shared/pipes/listen-time.pipe';
import { StatsService } from '@/shared/services/stats.service';
import { UserStats } from '@/shared/models/stats.model';
import { formatHour, formatListeningTime } from '@/shared/utils/listening';

/** One column of a column chart, with everything the template needs. */
export interface ChartColumn {
  key: string;
  /** Axis label, or '' when this column has no tick. */
  tick: string;
  /** Full name used by the tooltip and the table, e.g. "Mon 3 Nov". */
  name: string;
  seconds: number;
  /** Height as a percentage of the tallest column. */
  height: number;
  peak: boolean;
}

export type ArtistRanking = 'listening' | 'library';

export const UNKNOWN_ARTIST = 'Artiste inconnu';

/** Builds chart columns scaled on the tallest one; only the tallest is a peak. */
export function toColumns(values: { key: string; tick: string; name: string; seconds: number }[]): ChartColumn[] {
  const max = Math.max(0, ...values.map((value) => value.seconds));
  const peakIndex = max > 0 ? values.findIndex((value) => value.seconds === max) : -1;
  return values.map((value, index) => ({
    ...value,
    height: max > 0 ? (value.seconds / max) * 100 : 0,
    peak: index === peakIndex,
  }));
}

/** Part of the day of an hour, used to describe the favourite listening time. */
export function partOfDay(hour: number): string {
  if (hour >= 5 && hour < 12) return 'Plutôt du matin';
  if (hour >= 12 && hour < 18) return 'Plutôt l’après-midi';
  if (hour >= 18 && hour < 23) return 'Plutôt du soir';
  return 'Oiseau de nuit';
}

/** "2026-11-03" -> local Date, without the UTC shift of new Date("2026-11-03"). */
function parseDay(day: string): Date {
  const [year, month, date] = day.split('-').map(Number);
  return new Date(year, month - 1, date);
}

/**
 * Listening statistics of the profile: key figures, the last 14 days, the
 * hours of the day, and the artist and track rankings.
 */
@Component({
  selector: 'app-listening-stats',
  imports: [DecimalPipe, RouterLink, NgIcon, ZardButtonComponent, TrackCoverComponent, ListenTimePipe],
  templateUrl: './listening-stats.component.html',
  styleUrl: './listening-stats.component.css',
  viewProviders: [
    provideIcons({
      lucideArrowDownRight,
      lucideArrowUpRight,
      lucideClock,
      lucideFlame,
      lucideHeadphones,
      lucideRefreshCw,
      lucideSunMoon,
    }),
  ],
})
export class ListeningStatsComponent {
  private readonly service = inject(StatsService);

  readonly stats = signal<UserStats | null>(null);
  readonly loading = signal(false);
  readonly error = signal(false);
  /** The artist ranking can be ordered by listening time or by tracks in the library. */
  readonly ranking = signal<ArtistRanking>('listening');

  readonly hasListens = computed(() => (this.stats()?.listening.plays ?? 0) > 0);

  /** Listening time of the last 7 days and the change against the 7 days before. */
  readonly week = computed(() => {
    const days = this.stats()?.listening.days ?? [];
    const sum = (list: { seconds: number }[]) => list.reduce((total, day) => total + day.seconds, 0);
    const current = sum(days.slice(-7));
    const previous = sum(days.slice(-14, -7));
    // No percentage without a reference week: "+∞ %" would mean nothing.
    const change = previous > 0 ? Math.round(((current - previous) / previous) * 100) : null;
    return { current, previous, change };
  });

  readonly favoriteHour = computed(() => {
    const hours = this.stats()?.listening.hours ?? [];
    const max = Math.max(0, ...hours);
    if (max === 0) return null;
    const hour = hours.indexOf(max);
    return { hour, label: `${formatHour(hour)}–${formatHour((hour + 1) % 24)}`, description: partOfDay(hour) };
  });

  readonly dayColumns = computed(() => {
    const days = this.stats()?.listening.days ?? [];
    return toColumns(
      days.map((day, index) => {
        const date = parseDay(day.date);
        const today = index === days.length - 1;
        return {
          key: day.date,
          // Every other day and today, so 14 labels never collide on a phone.
          tick: today ? 'Aujourd’hui' : (days.length - 1 - index) % 2 === 0 ? String(date.getDate()) : '',
          name: today
            ? 'Aujourd’hui'
            : date.toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short' }),
          seconds: day.seconds,
        };
      }),
    );
  });

  readonly hourColumns = computed(() =>
    toColumns(
      (this.stats()?.listening.hours ?? []).map((seconds, hour) => ({
        key: String(hour),
        tick: hour % 6 === 0 ? formatHour(hour) : '',
        name: `${formatHour(hour)}–${formatHour((hour + 1) % 24)}`,
        seconds,
      })),
    ),
  );

  /** Rows of the artist ranking, with the bar length relative to the first one. */
  readonly artistRows = computed(() => {
    const stats = this.stats();
    if (!stats) return [];
    const rows =
      this.ranking() === 'listening'
        ? stats.listening.topArtists.map((row) => ({
            artist: row.artist ?? UNKNOWN_ARTIST,
            amount: row.seconds,
            value: formatListeningTime(row.seconds),
            detail: `${row.plays} ${row.plays > 1 ? 'écoutes' : 'écoute'}`,
          }))
        : stats.library.topArtists.map((row) => ({
            artist: row.artist ?? UNKNOWN_ARTIST,
            amount: row.tracks,
            value: `${row.tracks} ${row.tracks > 1 ? 'morceaux' : 'morceau'}`,
            detail: '',
          }));
    const max = Math.max(1, ...rows.map((row) => row.amount));
    return rows.map((row) => ({ ...row, width: (row.amount / max) * 100 }));
  });

  constructor() {
    this.load();
  }

  load(): void {
    this.loading.set(true);
    this.error.set(false);
    this.service.get().subscribe({
      next: (stats) => {
        console.debug('[ListeningStats] Statistiques chargées', stats.listening.plays);
        this.stats.set(stats);
        // Without any listen, the library ranking is the only one with content.
        if (stats.listening.plays === 0) this.ranking.set('library');
        this.loading.set(false);
      },
      error: (error: HttpErrorResponse) => {
        console.error('[ListeningStats] Statistiques indisponibles', error.status);
        this.error.set(true);
        this.loading.set(false);
      },
    });
  }

  setRanking(ranking: ArtistRanking): void {
    this.ranking.set(ranking);
  }
}
