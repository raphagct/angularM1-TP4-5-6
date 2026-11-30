import { describe, it, expect } from 'vitest';
import { ListeningTracker, formatListeningTime } from './listening';

describe('ListeningTracker', () => {
  let clock = 0;
  const tracker = () => new ListeningTracker(() => clock);

  it('compte uniquement le temps entre play et pause', () => {
    clock = 1_000;
    const t = tracker();
    t.start();
    clock = 11_000;
    t.stop();
    clock = 60_000; // en pause : ne compte pas
    t.start();
    clock = 65_000;
    t.stop();
    expect(t.take()).toEqual({ seconds: 15, startedAt: new Date(1_000) });
    expect(t.take()).toBeNull();
  });

  it('take pendant la lecture renvoie le morceau écoulé et repart de maintenant', () => {
    clock = 0;
    const t = tracker();
    t.start();
    clock = 30_000;
    expect(t.take()).toEqual({ seconds: 30, startedAt: new Date(0) });
    clock = 40_000;
    t.stop();
    expect(t.take()).toEqual({ seconds: 10, startedAt: new Date(30_000) });
  });

  it('ignore une écoute trop courte une fois la lecture arrêtée', () => {
    clock = 0;
    const t = tracker();
    t.start();
    clock = 2_000;
    t.stop();
    expect(t.take()).toBeNull();
    // Le temps trop court ne s'ajoute pas à l'écoute suivante.
    t.start();
    clock = 4_000;
    t.stop();
    expect(t.take()).toBeNull();
  });

  it('garde un morceau trop court tant que la lecture continue', () => {
    clock = 0;
    const t = tracker();
    t.start();
    clock = 2_000;
    expect(t.take()).toBeNull();
    clock = 5_000;
    expect(t.take()).toEqual({ seconds: 5, startedAt: new Date(0) });
  });

  it('un double start ne remet pas le compteur à zéro', () => {
    clock = 0;
    const t = tracker();
    t.start();
    clock = 5_000;
    t.start();
    clock = 10_000;
    t.stop();
    expect(t.take()?.seconds).toBe(10);
  });
});

describe('formatListeningTime', () => {
  it('choisit une unité lisible', () => {
    expect(formatListeningTime(42)).toBe('42 s');
    expect(formatListeningTime(12 * 60 + 40)).toBe('12 min');
    expect(formatListeningTime(3 * 3600 + 5 * 60)).toBe('3 h 05');
    expect(formatListeningTime(128 * 3600)).toBe('128 h');
  });

  it('affiche un tiret pour une valeur inconnue', () => {
    expect(formatListeningTime(undefined)).toBe('–');
    expect(formatListeningTime(-1)).toBe('–');
  });
});
