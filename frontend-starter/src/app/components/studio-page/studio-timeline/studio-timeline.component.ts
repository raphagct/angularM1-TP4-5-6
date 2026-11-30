import { Component, computed, effect, ElementRef, input, output, untracked, viewChild } from '@angular/core';
import { ClipWaveComponent } from '@/shared/components/clip-wave';
import { formatDuration } from '@/shared/utils/audio';
import {
  Clip,
  PEAKS_PER_SECOND,
  Take,
  clipEnd,
  formatClock,
  layoutRows,
  moveClip,
  rulerStep,
  trimClipEnd,
  trimClipStart,
} from '@/shared/utils/studio';

export const ROW_HEIGHT = 64;
/** Below this move (pixels), a press on a band is a click, not a drag. */
const DRAG_THRESHOLD = 3;
const LIVE_ID = '__live';

export interface TimelineInstrumental {
  title: string;
  duration: number;
  peaks: readonly number[];
}

export interface LiveRecording {
  start: number;
  peaks: readonly number[];
}

type DragMode = 'move' | 'start' | 'end' | 'scrub';

interface Drag {
  mode: DragMode;
  clip: Clip | null;
  x: number;
  moved: boolean;
}

/**
 * The studio timeline: a ruler, the instrumental and the recorded bands.
 * Bands are moved by their body and trimmed by their edges; a press on the
 * ruler or on an empty area moves the playhead. The page owns the clips:
 * the timeline only reports the changes.
 */
@Component({
  selector: 'app-studio-timeline',
  imports: [ClipWaveComponent],
  templateUrl: './studio-timeline.component.html',
  styleUrl: './studio-timeline.component.css',
  host: {
    '(document:pointermove)': 'onPointerMove($event)',
    '(document:pointerup)': 'onPointerUp()',
    '(document:pointercancel)': 'onPointerUp()',
  },
})
export class StudioTimelineComponent {
  readonly duration = input.required<number>();
  readonly pixelsPerSecond = input.required<number>();
  readonly position = input(0);
  readonly instrumental = input<TimelineInstrumental | null>(null);
  readonly clips = input<readonly Clip[]>([]);
  readonly takes = input<ReadonlyMap<string, Take>>(new Map());
  readonly selectedId = input<string | null>(null);
  readonly live = input<LiveRecording | null>(null);
  /** Keeps the playhead in view (during playback). */
  readonly follow = input(false);

  readonly seek = output<number>();
  readonly select = output<string | null>();
  /** A band starts being dragged: the page remembers the state for undo. */
  readonly editStart = output<void>();
  readonly clipChange = output<Clip>();
  readonly editEnd = output<void>();

  private readonly scroller = viewChild.required<ElementRef<HTMLElement>>('scroller');
  private readonly area = viewChild.required<ElementRef<HTMLElement>>('area');
  private drag: Drag | null = null;
  private previousScale = 0;

  readonly rowHeight = ROW_HEIGHT;
  readonly width = computed(() => Math.ceil(this.duration() * this.pixelsPerSecond()));
  readonly step = computed(() => rulerStep(this.pixelsPerSecond()));
  readonly ticks = computed(() => {
    const step = this.step();
    const count = Math.floor(this.duration() / step);
    return Array.from({ length: count + 1 }, (_, i) => ({ left: i * step * this.pixelsPerSecond(), label: formatDuration(i * step) }));
  });
  readonly playheadX = computed(() => this.position() * this.pixelsPerSecond());
  readonly instrumentalWidth = computed(() => (this.instrumental()?.duration ?? 0) * this.pixelsPerSecond());

  /** Bands with their place on screen; the live recording is laid out with them. */
  readonly layout = computed(() => {
    const live = this.live();
    const all: Clip[] = [...this.clips()];
    if (live) all.push({ id: LIVE_ID, takeId: '', start: live.start, offset: 0, duration: Math.max(0, this.position() - live.start) });
    const { rows, count } = layoutRows(all);
    const scale = this.pixelsPerSecond();
    return {
      height: count * ROW_HEIGHT,
      bands: this.clips().map((clip, index) => ({
        clip,
        number: index + 1,
        left: clip.start * scale,
        width: Math.max(2, clip.duration * scale),
        top: (rows.get(clip.id) ?? 0) * ROW_HEIGHT,
        from: clip.offset * PEAKS_PER_SECOND,
        to: (clip.offset + clip.duration) * PEAKS_PER_SECOND,
        label: `Take ${index + 1}, de ${formatClock(clip.start)} à ${formatClock(clipEnd(clip))}`,
      })),
      live: live
        ? {
            left: live.start * scale,
            width: Math.max(2, (this.position() - live.start) * scale),
            top: (rows.get(LIVE_ID) ?? 0) * ROW_HEIGHT,
          }
        : null,
    };
  });

  constructor() {
    // Follows the playhead: when it leaves the view, the view jumps ahead.
    effect(() => {
      const x = this.playheadX();
      if (!this.follow()) return;
      const element = this.scroller().nativeElement;
      const view = element.clientWidth;
      if (x < element.scrollLeft || x > element.scrollLeft + view * 0.9) element.scrollLeft = Math.max(0, x - view * 0.1);
    });

    // Zooming keeps the playhead at the same place on screen.
    effect(() => {
      const scale = this.pixelsPerSecond();
      const previous = this.previousScale;
      this.previousScale = scale;
      if (!previous || previous === scale) return;
      untracked(() => {
        const element = this.scroller().nativeElement;
        const onScreen = this.position() * previous - element.scrollLeft;
        element.scrollLeft = Math.max(0, this.position() * scale - onScreen);
      });
    });
  }

  /** Press on the ruler or an empty area: moves the playhead and deselects. */
  onBackgroundDown(event: PointerEvent): void {
    if (event.button !== 0) return;
    event.preventDefault();
    this.select.emit(null);
    this.seek.emit(this.timeAt(event.clientX));
    this.drag = { mode: 'scrub', clip: null, x: event.clientX, moved: false };
  }

  onClipDown(event: PointerEvent, clip: Clip, mode: Exclude<DragMode, 'scrub'>): void {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    this.select.emit(clip.id);
    this.drag = { mode, clip, x: event.clientX, moved: false };
  }

  onPointerMove(event: PointerEvent): void {
    const drag = this.drag;
    if (!drag) return;
    if (drag.mode === 'scrub') {
      this.seek.emit(this.timeAt(event.clientX));
      return;
    }
    const dx = event.clientX - drag.x;
    if (!drag.moved) {
      if (Math.abs(dx) < DRAG_THRESHOLD) return;
      drag.moved = true;
      this.editStart.emit();
    }
    const clip = drag.clip!;
    const dt = dx / this.pixelsPerSecond();
    const takeDuration = this.takes().get(clip.takeId)?.duration ?? clip.offset + clip.duration;
    const next =
      drag.mode === 'move'
        ? moveClip(clip, clip.start + dt)
        : drag.mode === 'start'
          ? trimClipStart(clip, clip.start + dt)
          : trimClipEnd(clip, clipEnd(clip) + dt, takeDuration);
    this.clipChange.emit(next);
  }

  onPointerUp(): void {
    if (this.drag?.moved) this.editEnd.emit();
    this.drag = null;
  }

  private timeAt(clientX: number): number {
    const rect = this.area().nativeElement.getBoundingClientRect();
    return Math.min(this.duration(), Math.max(0, (clientX - rect.left) / this.pixelsPerSecond()));
  }
}
