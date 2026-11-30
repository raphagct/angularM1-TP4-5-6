import { Pipe, PipeTransform } from '@angular/core';
import { formatLabel } from '../utils/file-format';

/** Displays a MIME type as a short format name: audio/mpeg → MP3. */
@Pipe({ name: 'audioFormat' })
export class AudioFormatPipe implements PipeTransform {
  transform(mimeType: string | null | undefined, fileName = ''): string {
    return formatLabel(mimeType, fileName);
  }
}
