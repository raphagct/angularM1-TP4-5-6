import { DestroyRef, Injectable, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { Track } from '../models/track.model';
import { TrackService } from './track.service';

/**
 * Plays extracts of library tracks: from a time, optionally until another one.
 * Provided by each page that needs it (one audio element per page), and
 * released with the page.
 */
@Injectable()
export class ExtractPlayer {
  private readonly tracks = inject(TrackService);
  private readonly audio = new Audio();
  /** Signed links, fetched once per track. */
  private readonly urls = new Map<string, Promise<string>>();
  private readonly blobUrls: string[] = [];
  private until: number | null = null;
  /** URL loaded in the audio element (`audio.src` is made absolute by the browser). */
  private loadedUrl: string | null = null;
  private frame = 0;
  private playId = 0;

  /** Key of the extract being played (by default the track id), or null. */
  readonly playing = signal<string | null>(null);
  /** True while the audio loads. */
  readonly loading = signal(false);
  /** The browser refused to play without a click (autoplay policy). */
  readonly needsClick = signal(false);
  readonly error = signal(false);
  /** Current position in seconds, while playing. */
  readonly position = signal(0);
  /** Called when an extract reaches its end time (not when it is stopped). */
  onEnd: (() => void) | null = null;

  constructor() {
    this.audio.preload = 'auto';
    this.audio.addEventListener('ended', () => this.finish());
    inject(DestroyRef).onDestroy(() => {
      this.stop();
      this.audio.removeAttribute('src');
      for (const url of this.blobUrls) URL.revokeObjectURL(url);
    });
  }

  /** Plays `track` from `from` seconds, until `until` seconds if given. */
  async play(track: Track, from = 0, until: number | null = null, key = track.id): Promise<void> {
    const id = ++this.playId;
    this.stopLoop();
    this.audio.pause();
    this.until = until;
    this.playing.set(key);
    this.loading.set(true);
    this.needsClick.set(false);
    this.error.set(false);
    try {
      const url = await this.urlFor(track.id);
      if (id !== this.playId) return;
      if (this.loadedUrl !== url) {
        this.loadedUrl = url;
        this.audio.src = url;
        await this.whenReady(track.id, id);
        if (id !== this.playId) return;
      }
      this.audio.currentTime = from;
      this.position.set(from);
      await this.audio.play();
      if (id !== this.playId) return;
      this.loading.set(false);
      this.startLoop(id);
    } catch (error) {
      if (id !== this.playId) return;
      this.loading.set(false);
      if (error instanceof DOMException && error.name === 'NotAllowedError') {
        this.needsClick.set(true);
      } else {
        console.error('[ExtractPlayer] Lecture impossible', error);
        this.error.set(true);
        this.playing.set(null);
      }
    }
  }

  /** Resumes after the browser asked for a click. */
  resume(): void {
    this.needsClick.set(false);
    this.audio
      .play()
      .then(() => this.startLoop(this.playId))
      .catch((error: unknown) => console.error('[ExtractPlayer] Lecture refusée', error));
  }

  stop(): void {
    this.playId++;
    this.stopLoop();
    this.audio.pause();
    this.playing.set(null);
    this.loading.set(false);
    this.needsClick.set(false);
  }

  private finish(): void {
    this.stop();
    this.onEnd?.();
  }

  /** Waits for the metadata, downloading the whole file once if the signed link fails. */
  private whenReady(trackId: string, id: number): Promise<void> {
    return new Promise((resolve, reject) => {
      let fallback = false;
      const done = () => {
        this.audio.removeEventListener('loadedmetadata', done);
        this.audio.removeEventListener('error', failed);
        resolve();
      };
      const failed = () => {
        if (fallback || id !== this.playId) {
          this.audio.removeEventListener('loadedmetadata', done);
          this.audio.removeEventListener('error', failed);
          this.loadedUrl = null;
          reject(new Error('audio unavailable'));
          return;
        }
        fallback = true;
        firstValueFrom(this.tracks.audio(trackId))
          .then((blob) => {
            const url = URL.createObjectURL(blob);
            this.blobUrls.push(url);
            this.urls.set(trackId, Promise.resolve(url));
            this.loadedUrl = url;
            this.audio.src = url;
          })
          .catch(reject);
      };
      this.audio.addEventListener('loadedmetadata', done);
      this.audio.addEventListener('error', failed);
    });
  }

  private urlFor(trackId: string): Promise<string> {
    let url = this.urls.get(trackId);
    if (!url) {
      url = firstValueFrom(this.tracks.audioUrl(trackId)).then((response) => response.url);
      // A failed link is asked again next time instead of failing forever.
      url.catch(() => this.urls.delete(trackId));
      this.urls.set(trackId, url);
    }
    return url;
  }

  /** Follows the position at every frame, to stop on the exact end time. */
  private startLoop(id: number): void {
    this.stopLoop();
    if (typeof requestAnimationFrame === 'undefined') return;
    const loop = () => {
      if (id !== this.playId) return;
      const time = this.audio.currentTime;
      this.position.set(time);
      if (this.until !== null && time >= this.until) {
        this.finish();
        return;
      }
      this.frame = requestAnimationFrame(loop);
    };
    this.frame = requestAnimationFrame(loop);
  }

  private stopLoop(): void {
    if (this.frame && typeof cancelAnimationFrame !== 'undefined') cancelAnimationFrame(this.frame);
    this.frame = 0;
  }
}
