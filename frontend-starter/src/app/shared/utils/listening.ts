/** Below this, a listen is not recorded (a click on play then skip is not a listen). */
export const MIN_LISTEN_SECONDS = 3;

/**
 * Measures the real time spent listening (wall clock, so speed does not
 * matter). Call start() on play, stop() on pause, and take() to get the
 * listened time accumulated since the last take().
 */
export class ListeningTracker {
  private playingSince: number | null = null;
  private accumulated = 0;
  private chunkStart: number | null = null;

  constructor(private readonly now: () => number = () => Date.now()) {}

  get playing(): boolean {
    return this.playingSince !== null;
  }

  start(): void {
    if (this.playingSince !== null) return;
    this.playingSince = this.now();
    this.chunkStart ??= this.playingSince;
  }

  stop(): void {
    if (this.playingSince === null) return;
    this.accumulated += this.now() - this.playingSince;
    this.playingSince = null;
  }

  /**
   * Returns the time listened since the last take, or null if it is shorter
   * than `min` seconds. When the playback continues, the counting restarts now.
   */
  take(min = MIN_LISTEN_SECONDS): { seconds: number; startedAt: Date } | null {
    const now = this.now();
    const running = this.playingSince !== null ? now - this.playingSince : 0;
    const seconds = Math.round((this.accumulated + running) / 1000);
    const startedAt = this.chunkStart;

    // Too short: the time is dropped only once the playback has stopped.
    if (seconds < min || startedAt === null) {
      if (!this.playing) this.reset();
      return null;
    }

    this.accumulated = 0;
    if (this.playingSince !== null) {
      this.playingSince = now;
      this.chunkStart = now;
    } else {
      this.chunkStart = null;
    }
    return { seconds, startedAt: new Date(startedAt) };
  }

  private reset(): void {
    this.accumulated = 0;
    this.chunkStart = null;
  }
}

/** Human listening time: "42 s", "12 min", "3 h 05", "128 h". */
export function formatListeningTime(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return '–';
  const total = Math.round(seconds);
  if (total < 60) return `${total} s`;
  const minutes = Math.floor(total / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours >= 100) return `${hours} h`;
  return `${hours} h ${String(minutes % 60).padStart(2, '0')}`;
}

/** Hour of the day as shown on the clock axis, e.g. 9 -> "9h", 21 -> "21h". */
export function formatHour(hour: number): string {
  return `${hour}h`;
}
