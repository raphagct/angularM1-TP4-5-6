import { Pipe, PipeTransform } from '@angular/core';
import { formatFileSize } from '../utils/file-format';

/** Displays a size in bytes as "850 KB" or "3.2 MB". */
@Pipe({ name: 'fileSize' })
export class FileSizePipe implements PipeTransform {
  transform(bytes: number | null | undefined): string {
    return formatFileSize(bytes);
  }
}
