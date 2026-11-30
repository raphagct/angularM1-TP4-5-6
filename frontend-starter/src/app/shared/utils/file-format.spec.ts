import { describe, it, expect } from 'vitest';
import { formatFileSize, formatLabel } from './file-format';

describe('formatLabel', () => {
  it('donne un nom de format lisible à partir du type MIME', () => {
    expect(formatLabel('audio/mpeg')).toBe('MP3');
    expect(formatLabel('audio/x-wav')).toBe('WAV');
    expect(formatLabel('audio/x-m4a')).toBe('M4A');
  });

  it('se rabat sur l’extension, puis sur le type MIME', () => {
    expect(formatLabel('application/octet-stream', 'son.opus')).toBe('OPUS');
    expect(formatLabel('audio/x-aiff')).toBe('AIFF');
    expect(formatLabel('')).toBe('Audio');
  });
});

describe('formatFileSize', () => {
  it('affiche des Ko sous 1 Mo et des Mo au-delà', () => {
    expect(formatFileSize(870_400)).toBe('850 Ko');
    expect(formatFileSize(3.2 * 1024 * 1024)).toBe('3,2 Mo');
    expect(formatFileSize(10)).toBe('1 Ko');
    expect(formatFileSize(undefined)).toBe('–');
  });
});
