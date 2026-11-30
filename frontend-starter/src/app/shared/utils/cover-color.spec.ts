import { describe, it, expect } from 'vitest';
import { averageVividColor, lyricsBackgroundFromCover, toLyricsBackground } from './cover-color';

/** RGBA pixels from [r, g, b] triples, fully opaque. */
const pixels = (...colors: number[][]) => new Uint8ClampedArray(colors.flatMap(([r, g, b]) => [r, g, b, 255]));

describe('averageVividColor', () => {
  it('ignore le noir, le blanc et le gris', () => {
    expect(averageVividColor(pixels([0, 0, 0], [255, 255, 255], [128, 128, 128], [200, 40, 40], [180, 20, 60]))).toEqual([190, 30, 50]);
  });

  it('prend la moyenne de tout si rien n’est vif', () => {
    expect(averageVividColor(pixels([0, 0, 0], [100, 100, 100]))).toEqual([50, 50, 50]);
  });

  it('ignore les pixels transparents ; null si tout l’est', () => {
    expect(averageVividColor(new Uint8ClampedArray([255, 0, 0, 0]))).toBeNull();
  });
});

describe('toLyricsBackground', () => {
  /** Lightness (%) of an "hsl(h s% l%)" string. */
  const lightness = (hsl: string) => Number(/ (\d+)%\)$/.exec(hsl)![1]);

  it('garde la teinte mais assombrit assez pour du texte blanc', () => {
    expect(toLyricsBackground([255, 0, 0])).toBe('hsl(0 70% 26%)');
    expect(lightness(toLyricsBackground([255, 255, 120]))).toBeLessThanOrEqual(26);
  });

  it('ne descend pas jusqu’au noir', () => {
    expect(lightness(toLyricsBackground([5, 5, 5]))).toBe(16);
  });
});

describe('lyricsBackgroundFromCover', () => {
  it('renvoie null quand le navigateur ne sait pas décoder l’image', async () => {
    expect(await lyricsBackgroundFromCover(new Blob(['pas une image']))).toBeNull();
  });
});
