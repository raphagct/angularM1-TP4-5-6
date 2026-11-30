import { describe, it, expect } from 'vitest';
import {
  Clip,
  EditHistory,
  Take,
  concatSamples,
  duplicateClip,
  formatClock,
  layoutRows,
  mixdown,
  moveClip,
  placeTake,
  projectEnd,
  rawPeaks,
  rulerStep,
  splitClip,
  trimClipEnd,
  trimClipStart,
} from './studio';

const clip = (overrides: Partial<Clip> = {}): Clip => ({ id: 'c1', takeId: 't1', start: 10, offset: 2, duration: 5, ...overrides });

const take = (id: string, samples: number[], sampleRate = 10): Take => ({
  id,
  channels: [Float32Array.from(samples)],
  sampleRate,
  duration: samples.length / sampleRate,
  peaks: [],
});

const close = (values: Float32Array | number[]) => Array.from(values, (v) => Math.round(v * 1000) / 1000);

describe('splitClip', () => {
  it('coupe une bande en deux morceaux qui se suivent', () => {
    const [left, right] = splitClip(clip(), 12, 'c2')!;
    expect(left).toEqual({ id: 'c1', takeId: 't1', start: 10, offset: 2, duration: 2 });
    expect(right).toEqual({ id: 'c2', takeId: 't1', start: 12, offset: 4, duration: 3 });
  });

  it('refuse une coupe hors de la bande ou trop près d’un bord', () => {
    expect(splitClip(clip(), 9, 'c2')).toBeNull();
    expect(splitClip(clip(), 10.01, 'c2')).toBeNull();
    expect(splitClip(clip(), 15, 'c2')).toBeNull();
  });
});

describe('trimClipStart', () => {
  it('raccourcit la bande par la gauche sans déplacer le son', () => {
    expect(trimClipStart(clip(), 11)).toEqual({ ...clip(), start: 11, offset: 3, duration: 4 });
  });

  it('peut révéler le début caché de la prise, mais pas plus', () => {
    expect(trimClipStart(clip(), 5)).toEqual({ ...clip(), start: 8, offset: 0, duration: 7 });
  });

  it('ne passe pas avant 0 sur la timeline', () => {
    expect(trimClipStart(clip({ start: 1, offset: 3 }), -5)).toMatchObject({ start: 0, offset: 2, duration: 6 });
  });

  it('garde une durée minimale', () => {
    expect(trimClipStart(clip(), 20).duration).toBeCloseTo(0.05);
  });
});

describe('trimClipEnd', () => {
  it('raccourcit ou rallonge jusqu’à la fin de la prise', () => {
    expect(trimClipEnd(clip(), 13, 10).duration).toBe(3);
    // Prise de 10 s, la bande commence à 2 s dans la prise : 8 s au plus.
    expect(trimClipEnd(clip(), 30, 10).duration).toBe(8);
    expect(trimClipEnd(clip(), 0, 10).duration).toBeCloseTo(0.05);
  });
});

describe('duplicateClip', () => {
  it('place une copie juste après la bande, sur la même prise', () => {
    expect(duplicateClip(clip(), 'c2')).toEqual({ id: 'c2', takeId: 't1', start: 15, offset: 2, duration: 5 });
  });
});

describe('moveClip', () => {
  it('déplace sans passer avant 0', () => {
    expect(moveClip(clip(), 3).start).toBe(3);
    expect(moveClip(clip(), -2).start).toBe(0);
  });
});

describe('layoutRows', () => {
  it('place les bandes qui se chevauchent sur des lignes différentes', () => {
    const clips = [
      clip({ id: 'a', start: 0, duration: 5 }),
      clip({ id: 'b', start: 3, duration: 5 }),
      clip({ id: 'c', start: 5, duration: 2 }),
      clip({ id: 'd', start: 4, duration: 1 }),
    ];
    const { rows, count } = layoutRows(clips);
    expect(Object.fromEntries(rows)).toEqual({ a: 0, b: 1, d: 2, c: 0 });
    expect(count).toBe(3);
  });

  it('garde au moins une ligne', () => {
    expect(layoutRows([]).count).toBe(1);
  });
});

describe('projectEnd', () => {
  it('prend la fin de l’instru ou de la dernière bande', () => {
    expect(projectEnd(100, [clip()])).toBe(100);
    expect(projectEnd(12, [clip()])).toBe(15);
    expect(projectEnd(0, [])).toBe(0);
  });
});

describe('rulerStep', () => {
  it('espace les graduations selon le zoom', () => {
    expect(rulerStep(100)).toBe(1);
    expect(rulerStep(20)).toBe(5);
    expect(rulerStep(4)).toBe(30);
  });
});

describe('formatClock', () => {
  it('affiche minutes, secondes et dixièmes', () => {
    expect(formatClock(0)).toBe('0:00.0');
    expect(formatClock(65.37)).toBe('1:05.3');
    expect(formatClock(-1)).toBe('0:00.0');
  });
});

describe('placeTake', () => {
  it('compense la latence pour caler la voix sur la musique', () => {
    const placed = placeTake({ position: 30, startedAt: 100, firstSampleTime: 99.98, latency: 0.05, duration: 10 });
    expect(placed.start).toBeCloseTo(29.93);
    expect(placed.offset).toBe(0);
    expect(placed.duration).toBe(10);
  });

  it('masque ce qui tomberait avant le début', () => {
    const placed = placeTake({ position: 0, startedAt: 100, firstSampleTime: 99.98, latency: 0.02, duration: 10 });
    expect(placed.start).toBe(0);
    expect(placed.offset).toBeCloseTo(0.04);
    expect(placed.duration).toBeCloseTo(9.96);
  });
});

describe('rawPeaks / concatSamples', () => {
  it('garde le plus fort échantillon de chaque tranche, sans normaliser', () => {
    expect(rawPeaks(Float32Array.from([0.1, -0.4, 0.2, 0.05]), 4, 2)).toEqual([0.4, 0.2].map(Math.fround));
  });

  it('assemble les morceaux enregistrés', () => {
    expect(Array.from(concatSamples([Float32Array.from([1, 2]), Float32Array.from([3])]))).toEqual([1, 2, 3]);
  });
});

describe('mixdown', () => {
  const settings = { instrumentalVolume: 0.5, voiceVolume: 1 };

  it('pose la voix sur l’instru à la bonne position, en stéréo', () => {
    const instrumental = [new Float32Array(10).fill(0.2), new Float32Array(10).fill(0.4)];
    const takes = new Map([['t1', take('t1', [0, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0])]]);
    // 4 échantillons de la prise (à partir du 2e) joués à partir de 0,5 s.
    const clips = [clip({ start: 0.5, offset: 0.1, duration: 0.4 })];
    const [left, right] = mixdown(instrumental, takes, clips, 10, settings);

    expect(left).toHaveLength(10);
    // Fondu d'un échantillon aux deux bouts de la bande.
    expect(close(left)).toEqual([0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.6, 0.6, 0.1, 0.1]);
    expect(close(right)).toEqual([0.2, 0.2, 0.2, 0.2, 0.2, 0.2, 0.7, 0.7, 0.2, 0.2]);
  });

  it('dure jusqu’à la dernière bande si elle dépasse l’instru', () => {
    const takes = new Map([['t1', take('t1', new Array(10).fill(0.1))]]);
    const [left] = mixdown([new Float32Array(5)], takes, [clip({ start: 1, offset: 0, duration: 1 })], 10, settings);
    expect(left).toHaveLength(20);
  });

  it('fonctionne sans instru et ignore les bandes d’une prise inconnue', () => {
    const [left] = mixdown(null, new Map(), [clip({ start: 0, offset: 0, duration: 1 })], 10, settings);
    expect(left).toHaveLength(10);
    expect(left.every((v) => v === 0)).toBe(true);
  });

  it('réduit le volume s’il saturerait', () => {
    const takes = new Map([['t1', take('t1', new Array(10).fill(0.9))]]);
    const [left] = mixdown([new Float32Array(10).fill(1)], takes, [clip({ start: 0, offset: 0, duration: 1 })], 10, {
      instrumentalVolume: 1,
      voiceVolume: 1,
    });
    expect(Math.max(...left)).toBeCloseTo(0.98);
  });
});

describe('EditHistory', () => {
  it('annule et rétablit les changements', () => {
    const history = new EditHistory<number>();
    history.record(1);
    history.record(2);
    expect(history.undo(3)).toBe(2);
    expect(history.undo(2)).toBe(1);
    expect(history.undo(1)).toBeNull();
    expect(history.redo(1)).toBe(2);
    expect(history.canRedo).toBe(true);
  });

  it('oublie les états rétablissables après un nouveau changement', () => {
    const history = new EditHistory<number>();
    history.record(1);
    history.undo(2);
    history.record(1);
    expect(history.canRedo).toBe(false);
  });

  it('limite la taille de l’historique', () => {
    const history = new EditHistory<number>(2);
    [1, 2, 3].forEach((n) => history.record(n));
    expect(history.undo(4)).toBe(3);
    expect(history.undo(3)).toBe(2);
    expect(history.undo(2)).toBeNull();
  });
});
