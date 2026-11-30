const FORMATS: Record<string, string> = {
  'audio/mpeg': 'MP3',
  'audio/mp3': 'MP3',
  'audio/wav': 'WAV',
  'audio/wave': 'WAV',
  'audio/x-wav': 'WAV',
  'audio/ogg': 'OGG',
  'audio/mp4': 'M4A',
  'audio/x-m4a': 'M4A',
  'audio/aac': 'AAC',
  'audio/flac': 'FLAC',
  'audio/x-flac': 'FLAC',
  'audio/webm': 'WEBM',
};

/** Short format label shown to the user, e.g. "MP3" rather than "audio/mpeg". */
export function formatLabel(mimeType: string | null | undefined, fileName = ''): string {
  const known = mimeType ? FORMATS[mimeType.toLowerCase()] : undefined;
  if (known) return known;
  const extension = fileName.includes('.') ? fileName.split('.').pop() : '';
  if (extension) return extension.toUpperCase();
  return (mimeType ?? '').replace(/^audio\/(x-)?/, '').toUpperCase() || 'Audio';
}

/** Human file size: "850 KB", "3.2 MB". */
export function formatFileSize(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return '–';
  const megabytes = bytes / 1024 / 1024;
  if (megabytes >= 1) return `${megabytes.toFixed(1).replace('.', ',')} Mo`;
  return `${Math.max(1, Math.round(bytes / 1024))} Ko`;
}
