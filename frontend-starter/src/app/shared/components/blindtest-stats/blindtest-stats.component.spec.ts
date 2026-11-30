import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { provideRouter } from '@angular/router';
import { describe, it, expect, beforeEach } from 'vitest';
import { BlindtestStatsComponent } from './blindtest-stats.component';
import { BlindtestHistoryService } from '@/shared/services/blindtest-history.service';
import { BlindtestGame } from '@/shared/utils/blindtest-stats';

const games = signal<BlindtestGame[]>([]);

const create = () => {
  const fixture = TestBed.createComponent(BlindtestStatsComponent);
  fixture.detectChanges();
  return fixture.nativeElement as HTMLElement;
};

describe('BlindtestStatsComponent', () => {
  beforeEach(() => {
    games.set([]);
    TestBed.configureTestingModule({
      imports: [BlindtestStatsComponent],
      providers: [provideRouter([]), { provide: BlindtestHistoryService, useValue: { games } }],
    });
  });

  it('sans partie : invite à jouer', () => {
    const el = create();
    expect(el.textContent).toContain('Aucune partie pour l’instant');
    expect(el.querySelector('a[href="/blindtest"]')).not.toBeNull();
    expect(el.querySelector('.tiles')).toBeNull();
  });

  it('affiche les chiffres clés, les dernières parties et les morceaux', () => {
    games.set([
      {
        playedAt: '2026-11-28T20:00:00.000Z',
        clipSeconds: 10,
        score: 1800,
        bestStreak: 2,
        rounds: [
          { trackId: 'a', title: 'So What', artist: 'Miles Davis', correct: true, seconds: 1.5 },
          { trackId: 'b', title: 'Naima', correct: true, seconds: 2.5 },
          { trackId: 'c', title: 'Giant Steps', correct: false, seconds: 10 },
        ],
      },
    ]);
    const el = create();
    const tiles = el.querySelector('.tiles')!.textContent!;
    expect(tiles).toContain('67 %');
    expect(tiles).toContain('2 / 3 morceaux trouvés');
    expect(tiles).toContain('1,800 pts');
    expect(tiles).toContain('série max 2');
    expect(tiles).toContain('2.0 s');
    expect(tiles).toContain('Record 1.5 s · So What');
    expect(el.querySelectorAll('.columns .slot')).toHaveLength(1);
    expect(el.textContent).toContain('Vos points forts');
    expect(el.textContent).toContain('Giant Steps');
    expect(el.querySelector('.track-row')?.getAttribute('href')).toBe('/tracks/a');
  });
});
