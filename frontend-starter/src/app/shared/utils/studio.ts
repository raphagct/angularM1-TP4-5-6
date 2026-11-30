/** Sample rate of the studio: recordings and instrumental are mixed at this rate. */
export const STUDIO_SAMPLE_RATE = 44100;
/** Shortest clip (seconds) a trim or a cut can leave. */
export const MIN_CLIP = 0.05;
/** Fade (seconds) at both ends of each clip in the export, so cuts do not click. */
export const EDGE_FADE = 0.005;
/** Waveform resolution of a recording. */
export const PEAKS_PER_SECOND = 100;

/** A microphone recording, never modified: clips only show parts of it. */
export interface Take {
  id: string;
  /** PCM samples, one array per channel. */
  channels: Float32Array[];
  sampleRate: number;
  duration: number;
  /** Loudest sample of each 1/PEAKS_PER_SECOND slice, from 0 to 1 (not normalized). */
  peaks: number[];
}

/**
 * A band on the timeline: the part of a take between `offset` and
 * `offset + duration`, played at `start`. Editing a clip never touches
 * the recorded samples, so any edit can be undone.
 */
export interface Clip {
  id: string;
  takeId: string;
  /** Position on the timeline (seconds). */
  start: number;
  /** Position in the take where the clip begins (seconds). */
  offset: number;
  duration: number;
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export const clipEnd = (clip: Clip) => clip.start + clip.duration;

/** Cuts a clip in two at a timeline position; null when the cut would leave a piece too short. */
export function splitClip(clip: Clip, at: number, newId: string): [Clip, Clip] | null {
  if (at < clip.start + MIN_CLIP || at > clipEnd(clip) - MIN_CLIP) return null;
  const left: Clip = { ...clip, duration: at - clip.start };
  const right: Clip = {
    ...clip,
    id: newId,
    start: at,
    offset: clip.offset + (at - clip.start),
    duration: clipEnd(clip) - at,
  };
  return [left, right];
}

/**
 * Moves the left edge to `time`: shortens the clip, or reveals the hidden
 * beginning of the take. The edge cannot go before the take or before 0.
 */
export function trimClipStart(clip: Clip, time: number): Clip {
  const earliest = Math.max(0, clip.start - clip.offset);
  const start = clamp(time, earliest, clipEnd(clip) - MIN_CLIP);
  const delta = start - clip.start;
  return { ...clip, start, offset: clip.offset + delta, duration: clip.duration - delta };
}

/** Moves the right edge to `time`, without going past the end of the take. */
export function trimClipEnd(clip: Clip, time: number, takeDuration: number): Clip {
  const latest = clip.start + (takeDuration - clip.offset);
  const end = clamp(time, clip.start + MIN_CLIP, Math.max(clip.start + MIN_CLIP, latest));
  return { ...clip, duration: end - clip.start };
}

/**
 * A copy of the band placed right after it, to repeat a part (a chorus, a
 * hook). It points to the same take: no sample is copied.
 */
export function duplicateClip(clip: Clip, newId: string): Clip {
  return { ...clip, id: newId, start: clipEnd(clip) };
}

export function moveClip(clip: Clip, start: number): Clip {
  return { ...clip, start: Math.max(0, start) };
}

/**
 * Puts overlapping clips on separate rows (first row with room, by start
 * time), so every band stays visible and clickable.
 */
export function layoutRows(clips: readonly Clip[]): { rows: Map<string, number>; count: number } {
  const rows = new Map<string, number>();
  const ends: number[] = [];
  const sorted = [...clips].sort((a, b) => a.start - b.start || a.id.localeCompare(b.id));
  for (const clip of sorted) {
    let row = ends.findIndex((end) => end <= clip.start + 1e-6);
    if (row === -1) row = ends.length;
    ends[row] = clipEnd(clip);
    rows.set(clip.id, row);
  }
  return { rows, count: Math.max(1, ends.length) };
}

/** End of the song: the instrumental, or the last clip if it goes further. */
export function projectEnd(instrumentalDuration: number, clips: readonly Clip[]): number {
  return Math.max(instrumentalDuration, ...clips.map(clipEnd), 0);
}

/** Interval between two labelled ticks of the ruler, at least `minSpacing` pixels apart. */
export function rulerStep(pixelsPerSecond: number, minSpacing = 70): number {
  const steps = [0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300];
  return steps.find((step) => step * pixelsPerSecond >= minSpacing) ?? 600;
}

/** m:ss.d, e.g. 1:05.3 */
export function formatClock(seconds: number): string {
  const tenths = Math.max(0, Math.floor(seconds * 10));
  const minutes = Math.floor(tenths / 600);
  const rest = ((tenths % 600) / 10).toFixed(1).padStart(4, '0');
  return `${minutes}:${rest}`;
}

/**
 * Where a new recording goes on the timeline. Playback started at the
 * context time `startedAt` from the timeline `position`; the first recorded
 * sample was captured at `firstSampleTime`. The singer hears the music
 * late (output latency) and their voice reaches the page late (input
 * latency): `latency` (both together) is taken off so the voice lands on
 * the beat. What would fall before 0 is hidden by the clip offset.
 */
export function placeTake(options: {
  position: number;
  startedAt: number;
  firstSampleTime: number;
  latency: number;
  duration: number;
}): { start: number; offset: number; duration: number } {
  const start = options.position + (options.firstSampleTime - options.startedAt) - options.latency;
  const offset = Math.max(0, -start);
  return { start: Math.max(0, start), offset, duration: Math.max(0, options.duration - offset) };
}

/** Loudest absolute sample of each slice of 1/perSecond seconds (not normalized). */
export function rawPeaks(samples: Float32Array, sampleRate: number, perSecond = PEAKS_PER_SECOND): number[] {
  const size = Math.max(1, Math.round(sampleRate / perSecond));
  const peaks: number[] = [];
  for (let i = 0; i < samples.length; i += size) {
    let max = 0;
    const end = Math.min(samples.length, i + size);
    for (let j = i; j < end; j++) {
      const value = Math.abs(samples[j]);
      if (value > max) max = value;
    }
    peaks.push(Math.min(1, max));
  }
  return peaks;
}

/** Joins recorded chunks into one array. */
export function concatSamples(chunks: readonly Float32Array[]): Float32Array {
  const out = new Float32Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

export interface MixSettings {
  instrumentalVolume: number;
  voiceVolume: number;
}

/**
 * Mixes the instrumental and the clips into a stereo track lasting until
 * the end of the song (`projectEnd`). Each clip gets a short fade at both
 * ends; the result is scaled down if it would clip.
 */
export function mixdown(
  instrumental: Float32Array[] | null,
  takes: ReadonlyMap<string, Take>,
  clips: readonly Clip[],
  sampleRate: number,
  settings: MixSettings,
): [Float32Array, Float32Array] {
  const instrumentalLength = instrumental?.[0]?.length ?? 0;
  const length = Math.max(instrumentalLength, Math.ceil(projectEnd(0, clips) * sampleRate));
  const mix = [new Float32Array(length), new Float32Array(length)] as [Float32Array, Float32Array];

  if (instrumental?.length) {
    mix.forEach((out, c) => {
      const source = instrumental[Math.min(c, instrumental.length - 1)];
      for (let i = 0; i < source.length; i++) out[i] = source[i] * settings.instrumentalVolume;
    });
  }

  for (const clip of clips) {
    const take = takes.get(clip.takeId);
    if (!take) continue;
    const start = Math.round(clip.start * sampleRate);
    const offset = Math.round(clip.offset * take.sampleRate);
    const count = Math.min(Math.round(clip.duration * sampleRate), take.channels[0].length - offset, length - start);
    const fade = Math.max(1, Math.min(Math.round(EDGE_FADE * sampleRate), Math.floor(count / 2)));
    mix.forEach((out, c) => {
      const source = take.channels[Math.min(c, take.channels.length - 1)];
      for (let i = 0; i < count; i++) {
        const gain = Math.min(1, i / fade, (count - 1 - i) / fade);
        out[start + i] += source[offset + i] * settings.voiceVolume * gain;
      }
    });
  }

  let peak = 0;
  for (const channel of mix) for (const sample of channel) peak = Math.max(peak, Math.abs(sample));
  if (peak > 1) for (const channel of mix) for (let i = 0; i < length; i++) channel[i] *= 0.98 / peak;
  return mix;
}

/** Undo / redo of immutable states. */
export class EditHistory<T> {
  private past: T[] = [];
  private future: T[] = [];

  constructor(private readonly limit = 100) {}

  get canUndo(): boolean {
    return this.past.length > 0;
  }

  get canRedo(): boolean {
    return this.future.length > 0;
  }

  /** Remembers the state before a change. */
  record(state: T): void {
    this.past.push(state);
    if (this.past.length > this.limit) this.past.shift();
    this.future = [];
  }

  undo(current: T): T | null {
    const previous = this.past.pop();
    if (previous === undefined) return null;
    this.future.push(current);
    return previous;
  }

  redo(current: T): T | null {
    const next = this.future.pop();
    if (next === undefined) return null;
    this.past.push(current);
    return next;
  }
}
