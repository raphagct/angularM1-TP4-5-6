import { inject, Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { UserStats } from '../models/stats.model';

/** Listening statistics of the signed-in user. */
@Injectable({ providedIn: 'root' })
export class StatsService {
  private readonly http = inject(HttpClient);

  /** The browser time zone is sent so that "21 h" means 21 h for the user. */
  get(timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone) {
    return this.http.get<UserStats>('/api/users/me/stats', {
      params: timeZone ? { tz: timeZone } : {},
    });
  }

  /**
   * Records `seconds` of listening of a track, started at `startedAt`.
   * `continued` marks the next part of a listen already sent, so it is not
   * counted as a new play.
   */
  recordListen(trackId: string, seconds: number, startedAt: Date, continued = false) {
    return this.http.post(`/api/tracks/${trackId}/listens`, {
      seconds,
      startedAt: startedAt.toISOString(),
      continued,
    });
  }
}
