import { Injectable } from '@angular/core';
import { Clip, MixSettings, Take, mixdown } from '../utils/studio';

/** Renders the studio session to an MP3 file in the browser. */
@Injectable({ providedIn: 'root' })
export class StudioRenderService {
  async render(
    instrumental: Float32Array[] | null,
    takes: ReadonlyMap<string, Take>,
    clips: readonly Clip[],
    sampleRate: number,
    settings: MixSettings,
  ): Promise<Blob> {
    // The MP3 encoder is downloaded only the first time a song is saved.
    const { encodeMp3 } = await import('../utils/remix');
    const mix = mixdown(instrumental, takes, clips, sampleRate, settings);
    const mp3 = await encodeMp3(mix, sampleRate);
    console.debug('[StudioRender] Morceau encodé', mp3.size, 'octets');
    return mp3;
  }
}
