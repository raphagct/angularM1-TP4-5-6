import { inject, Injectable } from '@angular/core';
import { HttpClient, HttpEvent } from '@angular/common/http';
import { Page } from '../models/page.model';
import { Track, TrackUploadDetails } from '../models/track.model';
import { forkJoin, map, Observable, of, switchMap } from 'rxjs';

/** Largest page the API accepts. */
const MAX_PAGE_SIZE = 20;

/** Encapsulates all HTTP operations for backing tracks. */
@Injectable({ providedIn: 'root' })
export class TrackService {
  private readonly http = inject(HttpClient);

  list(page = 1, limit = 5) {
    return this.http.get<Page<Track>>('/api/tracks', {
      params: { page, limit },
    });
  }

  /** Every track of the library: the first page tells how many others to fetch in parallel. */
  listAll(): Observable<Track[]> {
    return this.list(1, MAX_PAGE_SIZE).pipe(
      switchMap((first) => {
        const pages = Math.max(1, Math.ceil(first.total / MAX_PAGE_SIZE));
        if (pages === 1) return of(first.items);
        const rest = Array.from({ length: pages - 1 }, (_, i) => this.list(i + 2, MAX_PAGE_SIZE));
        return forkJoin(rest).pipe(map((others) => [first, ...others].flatMap((page) => page.items)));
      }),
    );
  }

  get(id: string) {
    return this.http.get<Track>(`/api/tracks/${id}`);
  }

  upload(file: File, details: TrackUploadDetails = {}): Observable<HttpEvent<Track>> {
    const body = new FormData();
    body.append('audio', file);
    // Empty fields are not sent so the API can use the tags read from the file.
    for (const key of ['title', 'artist', 'album', 'genre'] as const) {
      const value = details[key]?.trim();
      if (value) body.append(key, value);
    }
    if (details.cover) body.append('cover', details.cover);
    return this.http.post<Track>('/api/tracks', body, {
      reportProgress: true,
      observe: 'events',
    });
  }

  /**
   * Signed link to stream the audio: usable as the src of an <audio>
   * element, which cannot send the JWT header. Playback starts at once
   * instead of waiting for the whole file.
   */
  audioUrl(id: string) {
    return this.http.get<{ url: string; expiresAt: string }>(`/api/tracks/${id}/audio-url`);
  }

  audio(id: string) {
    return this.http.get(`/api/tracks/${id}/audio`, {
      responseType: 'blob',
    });
  }

  /** The cover is fetched as a blob because an <img> cannot send the JWT header. */
  cover(id: string) {
    return this.http.get(`/api/tracks/${id}/cover`, {
      responseType: 'blob',
    });
  }

  delete(id: string) {
    return this.http.delete(`/api/tracks/${id}`);
  }

  /** Starts the vocals extraction; the API answers 202 and keeps working in the background. */
  extractVocals(id: string) {
    return this.http.post<Track>(`/api/tracks/${id}/vocals`, null);
  }

  vocals(id: string) {
    return this.http.get(`/api/tracks/${id}/vocals`, {
      responseType: 'blob',
    });
  }

  deleteVocals(id: string) {
    return this.http.delete(`/api/tracks/${id}/vocals`);
  }
}
