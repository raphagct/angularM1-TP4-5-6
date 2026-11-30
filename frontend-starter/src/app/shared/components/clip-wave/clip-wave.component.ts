import { afterNextRender, Component, DestroyRef, effect, ElementRef, inject, input, signal, viewChild } from '@angular/core';
import { resamplePeaks } from '@/shared/utils/audio';

/** A canvas wider than this is stretched by CSS: browsers refuse huge canvases. */
const MAX_CANVAS_WIDTH = 8192;

export interface ClipWaveContext {
  clearRect(x: number, y: number, w: number, h: number): void;
  fillRect(x: number, y: number, w: number, h: number): void;
  fillStyle: string | CanvasGradient | CanvasPattern;
}

/**
 * Draws bars centred vertically for the peaks between `from` and `to`
 * (indices). Quiet sounds are lifted a little (power 0.6) to stay visible.
 * Returns the height of each bar, for tests.
 */
export function drawClipWave(
  ctx: ClipWaveContext,
  peaks: readonly number[],
  options: { from: number; to: number; width: number; height: number; color: string; bar?: number; gap?: number },
): number[] {
  const { width, height, color, bar = 2, gap = 1 } = options;
  ctx.clearRect(0, 0, width, height);
  const slice = peaks.slice(Math.max(0, Math.floor(options.from)), Math.max(0, Math.ceil(options.to)));
  const count = Math.max(0, Math.floor((width + gap) / (bar + gap)));
  ctx.fillStyle = color;
  return resamplePeaks(slice, count).map((peak, i) => {
    const size = Math.max(1, Math.pow(Math.min(1, peak), 0.6) * (height - 2));
    ctx.fillRect(i * (bar + gap), (height - size) / 2, bar, size);
    return size;
  });
}

/**
 * Waveform of a band of the studio timeline (or of the instrumental). It
 * only draws: the timeline handles the pointer.
 */
@Component({
  selector: 'app-clip-wave',
  template: `<canvas #canvas></canvas>`,
  styles: `
    :host { display: block; overflow: hidden; pointer-events: none; }
    canvas { display: block; width: 100%; height: 100%; }
  `,
})
export class ClipWaveComponent {
  readonly peaks = input<readonly number[]>([]);
  /** Part of the peaks to draw (indices); everything by default. */
  readonly from = input(0);
  readonly to = input<number | null>(null);
  readonly color = input('oklch(1 0 0 / 0.55)');

  private readonly canvas = viewChild.required<ElementRef<HTMLCanvasElement>>('canvas');
  private readonly size = signal({ width: 0, height: 0 });

  constructor() {
    const destroyRef = inject(DestroyRef);
    afterNextRender(() => {
      const element = this.canvas().nativeElement;
      this.size.set({ width: element.clientWidth, height: element.clientHeight });
      if (typeof ResizeObserver === 'undefined') return;
      const observer = new ResizeObserver(([entry]) =>
        this.size.set({ width: entry.contentRect.width, height: entry.contentRect.height }),
      );
      observer.observe(element);
      destroyRef.onDestroy(() => observer.disconnect());
    });
    effect(() => this.draw());
  }

  private draw(): void {
    const { width, height } = this.size();
    const peaks = this.peaks();
    const from = this.from();
    const to = this.to() ?? peaks.length;
    const color = this.color();
    if (!width || !height) return;

    const element = this.canvas().nativeElement;
    const ratio = Math.min(window.devicePixelRatio || 1, MAX_CANVAS_WIDTH / width);
    const pixelWidth = Math.round(width * ratio);
    const pixelHeight = Math.round(height * (window.devicePixelRatio || 1));
    if (element.width !== pixelWidth) element.width = pixelWidth;
    if (element.height !== pixelHeight) element.height = pixelHeight;
    const ctx = element.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    drawClipWave(ctx, peaks, { from, to, width: pixelWidth, height: pixelHeight, color, bar: 2 * ratio, gap: ratio });
  }
}
