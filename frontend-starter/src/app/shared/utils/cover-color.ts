/** RGB channels between 0 and 255. */
export type Rgb = [number, number, number];

/**
 * Average colour of the vivid pixels of an image, ignoring the near-black,
 * near-white and grey pixels that would make every cover look brown.
 * Falls back to the plain average when the image has no vivid pixel.
 */
export function averageVividColor(data: Uint8ClampedArray): Rgb | null {
  const vivid = [0, 0, 0, 0];
  const all = [0, 0, 0, 0];
  for (let i = 0; i + 3 < data.length; i += 4) {
    const [r, g, b, a] = [data[i], data[i + 1], data[i + 2], data[i + 3]];
    if (a < 128) continue;
    all[0] += r;
    all[1] += g;
    all[2] += b;
    all[3] += 1;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    if (max > 40 && min < 225 && max - min > 40) {
      vivid[0] += r;
      vivid[1] += g;
      vivid[2] += b;
      vivid[3] += 1;
    }
  }
  const source = vivid[3] > 0 ? vivid : all;
  if (!source[3]) return null;
  return [source[0], source[1], source[2]].map((sum) => Math.round(sum / source[3])) as Rgb;
}

/**
 * Same hue, but dark and saturated enough for white text on top of it
 * (lightness at most 26 %, so even a yellow keeps a contrast above 4.5:1
 * with white), like the lyrics background of a music player.
 */
export function toLyricsBackground([r, g, b]: Rgb): string {
  const [red, green, blue] = [r / 255, g / 255, b / 255];
  const max = Math.max(red, green, blue);
  const min = Math.min(red, green, blue);
  const lightness = (max + min) / 2;
  const delta = max - min;
  let hue = 0;
  if (delta) {
    if (max === red) hue = ((green - blue) / delta) % 6;
    else if (max === green) hue = (blue - red) / delta + 2;
    else hue = (red - green) / delta + 4;
  }
  const saturation = delta ? delta / (1 - Math.abs(2 * lightness - 1)) : 0;
  const h = Math.round((hue * 60 + 360) % 360);
  const s = Math.round(Math.min(70, Math.max(saturation ? 35 : 0, saturation * 100)));
  const l = Math.round(Math.min(26, Math.max(16, lightness * 100)));
  return `hsl(${h} ${s}% ${l}%)`;
}

/** Background colour of the lyrics for a cover image, or null if it cannot be read. */
export async function lyricsBackgroundFromCover(blob: Blob): Promise<string | null> {
  if (typeof createImageBitmap === 'undefined' || typeof document === 'undefined') return null;
  try {
    const bitmap = await createImageBitmap(blob);
    // 32×32 pixels are enough for an average and cost nothing.
    const canvas = document.createElement('canvas');
    canvas.width = 32;
    canvas.height = 32;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) return null;
    context.drawImage(bitmap, 0, 0, 32, 32);
    bitmap.close();
    const color = averageVividColor(context.getImageData(0, 0, 32, 32).data);
    return color ? toLyricsBackground(color) : null;
  } catch (error) {
    console.error('[cover-color] Couleur de pochette illisible', error);
    return null;
  }
}
