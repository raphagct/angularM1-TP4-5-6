import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { ListeningStatsComponent, partOfDay, toColumns } from './listening-stats.component';
import { StatsService } from '@/shared/services/stats.service';
import { TrackService } from '@/shared/services/track.service';
import { UserStats } from '@/shared/models/stats.model';

/** 14 days (1 to 14 November), with `values` on the last days. */
function days(values: number[]): UserStats['listening']['days'] {
  const padded = [...new Array(14 - values.length).fill(0), ...values];
  return padded.map((seconds, index) => ({ date: `2026-11-${String(index + 1).padStart(2, '0')}`, seconds }));
}

function makeStats(overrides: Partial<UserStats['listening']> = {}): UserStats {
  const hours = new Array(24).fill(0);
  hours[21] = 5400;
  hours[8] = 600;
  return {
    timeZone: 'Europe/Paris',
    listening: {
      totalSeconds: 6000,
      plays: 5,
      activeDays: 3,
      streak: { current: 2, best: 4 },
      days: Array.from({ length: 14 }, (_, i) => ({
        date: `2026-${i < 7 ? '10' : '11'}-${String(i < 7 ? 24 + i : i - 6).padStart(2, '0')}`,
        // previous week: 600 s, last 7 days: 900 s
        seconds: i === 3 ? 600 : i === 12 ? 300 : i === 13 ? 600 : 0,
      })),
      hours,
      topArtists: [
        { artist: 'Miles Davis', seconds: 4000, plays: 3 },
        { artist: 'John Coltrane', seconds: 2000, plays: 1 },
        { artist: null, seconds: 600, plays: 1 },
      ],
      topTracks: [{ id: 't1', title: 'So What', artist: 'Miles Davis', hasCover: false, seconds: 4000, plays: 3 }],
      ...overrides,
    },
    library: {
      tracks: 6,
      totalDuration: 1500,
      totalSize: 1000,
      artists: 3,
      topArtists: [
        { artist: 'John Coltrane', tracks: 4 },
        { artist: 'Miles Davis', tracks: 2 },
      ],
    },
  };
}

describe('toColumns / partOfDay', () => {
  it('met à l’échelle sur la plus haute colonne et ne marque qu’un pic', () => {
    const cols = toColumns([
      { key: 'a', tick: '', name: 'a', seconds: 50 },
      { key: 'b', tick: '', name: 'b', seconds: 100 },
      { key: 'c', tick: '', name: 'c', seconds: 100 },
    ]);
    expect(cols.map((c) => c.height)).toEqual([50, 100, 100]);
    expect(cols.map((c) => c.peak)).toEqual([false, true, false]);
  });

  it('aucune colonne ni pic quand tout vaut 0', () => {
    const cols = toColumns([{ key: 'a', tick: '', name: 'a', seconds: 0 }]);
    expect(cols[0]).toMatchObject({ height: 0, peak: false });
  });

  it('décrit le moment de la journée', () => {
    expect(partOfDay(8)).toBe('Plutôt du matin');
    expect(partOfDay(14)).toBe('Plutôt l’après-midi');
    expect(partOfDay(21)).toBe('Plutôt du soir');
    expect(partOfDay(2)).toBe('Oiseau de nuit');
  });
});

describe('ListeningStatsComponent', () => {
  let get: ReturnType<typeof vi.fn>;

  const create = () => {
    const fixture = TestBed.createComponent(ListeningStatsComponent);
    fixture.detectChanges();
    return { fixture, component: fixture.componentInstance, el: fixture.nativeElement as HTMLElement };
  };

  beforeEach(() => {
    get = vi.fn().mockReturnValue(of(makeStats()));
    TestBed.configureTestingModule({
      imports: [ListeningStatsComponent],
      providers: [
        provideRouter([]),
        { provide: StatsService, useValue: { get } },
        { provide: TrackService, useValue: { cover: vi.fn() } },
      ],
    });
  });

  it('affiche les chiffres clés', () => {
    const { el } = create();
    const tiles = el.querySelector('.tiles')!.textContent!;
    expect(tiles).toContain('1 h 40'); // 6000 s
    expect(tiles).toContain('5 écoutes');
    expect(tiles).toContain('15 min'); // 900 s on the last 7 days
    expect(tiles).toContain('+50 % par rapport à la semaine dernière');
    expect(tiles).toContain('2 jours');
    expect(tiles).toContain('Record : 4 jours');
    expect(tiles).toContain('21h–22h');
    expect(tiles).toContain('Plutôt du soir');
  });

  it('compare à la semaine précédente seulement si elle a des écoutes', () => {
    get.mockReturnValue(of(makeStats({ days: days([300]) })));
    const { component, el } = create();
    expect(component.week().change).toBeNull();
    expect(el.textContent).toContain('Aucune écoute la semaine précédente');
  });

  it('trace 14 jours et 24 heures, avec le pic étiqueté', () => {
    const { el, component } = create();
    const charts = el.querySelectorAll('.chart');
    expect(charts[0].querySelectorAll('.slot')).toHaveLength(14);
    expect(charts[1].querySelectorAll('.slot')).toHaveLength(24);
    // Two days tie at 600 s: both are full height, only the first one carries the label.
    expect(component.dayColumns().at(-1)).toMatchObject({ tick: 'Aujourd’hui', height: 100, peak: false });
    expect(component.dayColumns()[3]).toMatchObject({ height: 100, peak: true });
    expect(charts[0].querySelectorAll('.cap-label')).toHaveLength(1);
    expect(charts[1].querySelector('.cap-label')?.textContent).toContain('1 h 30');
    // Only the favourite hour is drawn in the full series colour.
    expect(charts[1].querySelectorAll('.bar:not(.muted)')).toHaveLength(1);
    // A table gives the same values to screen readers.
    expect(charts[1].querySelectorAll('table tr')).toHaveLength(25);
  });

  it('classe les artistes par écoute puis par bibliothèque', () => {
    const { fixture, el } = create();
    const names = () => [...el.querySelectorAll('.artist-name')].map((n) => n.textContent);
    expect(names()).toEqual(['Miles Davis', 'John Coltrane', 'Artiste inconnu']);
    expect(el.querySelector('.artist-row')!.textContent).toContain('3 écoutes');

    (el.querySelectorAll('.toggle button')[1] as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(names()).toEqual(['John Coltrane', 'Miles Davis']);
    expect(el.querySelector('.artist-row')!.textContent).toContain('4 morceaux');
    expect(el.querySelector('.panel-foot')!.textContent).toContain('3 artistes · 6 morceaux');
  });

  it('liste les pistes les plus écoutées avec un lien vers le lecteur', () => {
    const { el } = create();
    const link = el.querySelector('.track-row') as HTMLAnchorElement;
    expect(link.getAttribute('href')).toBe('/tracks/t1');
    expect(link.textContent).toContain('So What');
    expect(link.textContent).toContain('3 écoutes');
  });

  it('sans écoute : invite à jouer une piste et montre le classement de la bibliothèque', () => {
    get.mockReturnValue(
      of(makeStats({ plays: 0, totalSeconds: 0, activeDays: 0, days: days([]), hours: new Array(24).fill(0), topArtists: [], topTracks: [] })),
    );
    const { el, component } = create();
    expect(el.textContent).toContain('Aucune écoute pour l’instant');
    expect(el.querySelector('.tiles')).toBeNull();
    expect(component.ranking()).toBe('library');
    expect((el.querySelectorAll('.toggle button')[0] as HTMLButtonElement).disabled).toBe(true);
    expect(el.querySelector('.artist-name')?.textContent).toBe('John Coltrane');
  });

  it('affiche une erreur puis recharge', () => {
    get.mockReturnValueOnce(throwError(() => ({ status: 500 })));
    const { fixture, component, el } = create();
    expect(component.error()).toBe(true);
    expect(el.textContent).toContain('Impossible de charger');

    (el.querySelector('.error-box button') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(get).toHaveBeenCalledTimes(2);
    expect(el.querySelector('.tiles')).not.toBeNull();
  });
});
