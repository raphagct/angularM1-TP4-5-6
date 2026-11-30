import { Pipe, PipeTransform } from '@angular/core';
import { formatListeningTime } from '../utils/listening';

/** Displays a listening time in seconds as "42 s", "12 min" or "3 h 05". */
@Pipe({ name: 'listenTime' })
export class ListenTimePipe implements PipeTransform {
  transform(seconds: number | null | undefined): string {
    return formatListeningTime(seconds);
  }
}
