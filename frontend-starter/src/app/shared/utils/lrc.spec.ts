import { describe, it, expect } from 'vitest';
import { activeLineIndex, hasTimestamps, parseLrc } from './lrc';

describe('parseLrc', () => {
  it('lit les horodatages [mm:ss.xx], [mm:ss] et [mm:ss.xxx]', () => {
    expect(parseLrc('[00:09.91] La rue\n[01:02] Deux\n[01:03.250] Trois')).toEqual([
      { time: 9.91, text: 'La rue' },
      { time: 62, text: 'Deux' },
      { time: 63.25, text: 'Trois' },
    ]);
  });

  it('ignore les balises et les lignes sans horodatage', () => {
    expect(parseLrc('[ar:Leto]\n[ti:Macaroni]\nTexte libre\n[00:01.00] Oui')).toEqual([{ time: 1, text: 'Oui' }]);
  });

  it('duplique une ligne à plusieurs horodatages et trie par temps', () => {
    expect(parseLrc('[00:30.00][00:10.00] Refrain\n[00:20.00] Couplet')).toEqual([
      { time: 10, text: 'Refrain' },
      { time: 20, text: 'Couplet' },
      { time: 30, text: 'Refrain' },
    ]);
  });

  it('garde les pauses instrumentales comme lignes vides', () => {
    expect(parseLrc('[00:05.00] Un\n[00:08.00]\n[00:12.00] Deux')[1]).toEqual({ time: 8, text: '' });
  });

  it('applique [offset:] (positif = paroles plus tôt) sans descendre sous 0', () => {
    expect(parseLrc('[offset:+500]\n[00:10.00] A\n[00:00.20] B').map((l) => l.time)).toEqual([0, 9.5]);
    expect(parseLrc('[offset:-1000]\n[00:10.00] A')[0].time).toBe(11);
  });

  it('retire les horodatages de mots (LRC enrichi) et les espaces superflus', () => {
    expect(parseLrc('[00:01.00] <00:01.00>Bonjour   <00:01.50>toi')[0].text).toBe('Bonjour toi');
  });

  it('accepte \\r\\n et un texte vide ou nul', () => {
    expect(parseLrc('[00:01.00] A\r\n[00:02.00] B')).toHaveLength(2);
    expect(parseLrc('')).toEqual([]);
    expect(parseLrc(null)).toEqual([]);
  });
});

describe('activeLineIndex', () => {
  const lines = parseLrc('[00:05.00] A\n[00:10.00] B\n[00:15.00] C');

  it('renvoie la dernière ligne commencée', () => {
    expect(activeLineIndex(lines, 0)).toBe(-1);
    expect(activeLineIndex(lines, 5)).toBe(0);
    expect(activeLineIndex(lines, 12.3)).toBe(1);
    expect(activeLineIndex(lines, 999)).toBe(2);
    expect(activeLineIndex([], 3)).toBe(-1);
  });
});

describe('hasTimestamps', () => {
  it('détecte un texte LRC', () => {
    expect(hasTimestamps('[00:12.30] Hello')).toBe(true);
    expect(hasTimestamps('Hello')).toBe(false);
    expect(hasTimestamps(null)).toBe(false);
  });
});
