import { describe, it, expect } from 'vitest';
import { drawClipWave } from './clip-wave.component';

const fakeContext = () => {
  const rects: number[][] = [];
  return {
    rects,
    fillStyle: '' as string,
    clearRect: () => undefined,
    fillRect: (x: number, y: number, w: number, h: number) => rects.push([x, y, w, h]),
  };
};

describe('drawClipWave', () => {
  it('dessine une barre centrée par tranche de largeur', () => {
    const ctx = fakeContext();
    // 10 px avec des barres de 2 px espacées de 1 px : 3 barres.
    const sizes = drawClipWave(ctx, [1, 0, 1, 0, 1, 0], { from: 0, to: 6, width: 10, height: 12, color: 'red' });
    expect(sizes).toHaveLength(3);
    expect(ctx.fillStyle).toBe('red');
    expect(ctx.rects[0]).toEqual([0, 1, 2, 10]);
    expect(ctx.rects[1][0]).toBe(3);
  });

  it('ne dessine que la partie demandée des pics', () => {
    const ctx = fakeContext();
    const sizes = drawClipWave(ctx, [0, 0, 1, 1], { from: 2, to: 4, width: 5, height: 12, color: 'red' });
    expect(sizes).toEqual([10, 10]);
  });

  it('garde une barre d’un pixel pour le silence', () => {
    const ctx = fakeContext();
    expect(drawClipWave(ctx, [0, 0], { from: 0, to: 2, width: 5, height: 12, color: 'red' })).toEqual([1, 1]);
  });
});
