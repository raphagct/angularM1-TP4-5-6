import { inject, Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Lyrics, LyricsInput } from '../models/lyrics.model';

/** Lyrics of a track: found by the API in LRCLIB, or typed by the user. */
@Injectable({ providedIn: 'root' })
export class LyricsService {
  private readonly http = inject(HttpClient);

  /** The first call can take a few seconds: the API searches LRCLIB. */
  get(trackId: string) {
    return this.http.get<Lyrics>(`/api/tracks/${trackId}/lyrics`);
  }

  save(trackId: string, lyrics: LyricsInput) {
    return this.http.put<Lyrics>(`/api/tracks/${trackId}/lyrics`, lyrics);
  }

  /** Forgets the saved lyrics: the next get() searches LRCLIB again. */
  reset(trackId: string) {
    return this.http.delete<void>(`/api/tracks/${trackId}/lyrics`);
  }
}
