import test, { describe } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import {
  buildStats,
  computeStreaks,
  fillDays,
  fillHours,
  isValidTimeZone,
  libraryPipeline,
  listeningPipeline,
  localDay,
  shiftDay,
  HISTORY_DAYS,
} from "../src/stats.js";

describe("dates", () => {
  test("isValidTimeZone accepte un fuseau IANA et refuse le reste", () => {
    assert.equal(isValidTimeZone("Europe/Paris"), true);
    assert.equal(isValidTimeZone("UTC"), true);
    assert.equal(isValidTimeZone("Mars/Olympus"), false);
    assert.equal(isValidTimeZone(""), false);
    assert.equal(isValidTimeZone(["Europe/Paris"]), false);
  });

  test("localDay donne le jour dans le fuseau de l'utilisateur", () => {
    const lateEvening = new Date("2026-11-06T23:30:00Z");
    assert.equal(localDay(lateEvening, "UTC"), "2026-11-06");
    assert.equal(localDay(lateEvening, "Europe/Paris"), "2026-11-07");
  });

  test("shiftDay traverse les fins de mois et d'année", () => {
    assert.equal(shiftDay("2026-03-01", -1), "2026-02-28");
    assert.equal(shiftDay("2026-12-31", 1), "2027-01-01");
  });
});

describe("computeStreaks", () => {
  test("compte la série jusqu'à aujourd'hui et la meilleure série", () => {
    const days = ["2026-10-01", "2026-10-02", "2026-10-03", "2026-10-04", "2026-11-05", "2026-11-06"];
    assert.deepEqual(computeStreaks(days, "2026-11-06"), { current: 2, best: 4 });
  });

  test("la série courante tient encore si la dernière écoute date d'hier", () => {
    assert.deepEqual(computeStreaks(["2026-11-04", "2026-11-05"], "2026-11-06"), { current: 2, best: 2 });
  });

  test("la série courante tombe à 0 après un jour entier sans écoute", () => {
    assert.deepEqual(computeStreaks(["2026-11-03", "2026-11-04"], "2026-11-06"), { current: 0, best: 2 });
  });

  test("aucune écoute : 0 et 0", () => {
    assert.deepEqual(computeStreaks([], "2026-11-06"), { current: 0, best: 0 });
  });
});

describe("remplissage", () => {
  test("fillDays renvoie les 14 derniers jours, 0 quand il n'y a pas d'écoute", () => {
    const days = fillDays([{ _id: "2026-11-06", seconds: 60 }, { _id: "2026-10-01", seconds: 99 }], "2026-11-06");
    assert.equal(days.length, HISTORY_DAYS);
    assert.deepEqual(days[0], { date: "2026-10-24", seconds: 0 });
    assert.deepEqual(days.at(-1), { date: "2026-11-06", seconds: 60 });
  });

  test("fillHours renvoie 24 heures et ignore une heure hors bornes", () => {
    const hours = fillHours([{ _id: 21, seconds: 300 }, { _id: 0, seconds: 10 }, { _id: 24, seconds: 1 }]);
    assert.equal(hours.length, 24);
    assert.equal(hours[21], 300);
    assert.equal(hours[0], 10);
    assert.equal(hours.reduce((a, b) => a + b), 310);
  });
});

describe("pipelines", () => {
  const owner = new mongoose.Types.ObjectId().toString();

  test("filtrent sur le propriétaire converti en ObjectId", () => {
    for (const pipeline of [listeningPipeline(owner, "UTC"), libraryPipeline(owner)]) {
      const match = pipeline[0].$match.ownerId;
      assert.ok(match instanceof mongoose.Types.ObjectId);
      assert.equal(String(match), owner);
    }
  });

  test("les jours et les heures utilisent le fuseau demandé", () => {
    const facet = listeningPipeline(owner, "Europe/Paris")[1].$facet;
    assert.equal(facet.days[0].$group._id.$dateToString.timezone, "Europe/Paris");
    assert.equal(facet.hours[0].$group._id.$hour.timezone, "Europe/Paris");
  });

  test("regroupe les pistes sans artiste (absent ou vide) sous null", () => {
    const library = libraryPipeline(owner)[1].$facet;
    assert.deepEqual(library.artists[0].$group._id, {
      $cond: [{ $gt: [{ $ifNull: ["$artist", ""] }, ""] }, "$artist", null],
    });
  });

  test("une écoute envoyée en plusieurs morceaux ne compte qu'une fois", () => {
    const facet = listeningPipeline(owner, "UTC")[1].$facet;
    const plays = { $sum: { $cond: ["$continued", 0, 1] } };
    assert.deepEqual(facet.totals[0].$group.plays, plays);
    assert.deepEqual(facet.tracks[0].$group.plays, plays);
    assert.deepEqual(facet.artists.find((stage) => stage.$group).$group.plays, plays);
  });
});

describe("buildStats", () => {
  const now = new Date("2026-11-06T12:00:00Z");

  test("met en forme les résultats des agrégations", () => {
    const trackId = new mongoose.Types.ObjectId();
    const stats = buildStats({
      tz: "UTC",
      now,
      listening: {
        totals: [{ seconds: 3600, plays: 3 }],
        days: [{ _id: "2026-11-05", seconds: 600 }, { _id: "2026-11-06", seconds: 3000 }],
        hours: [{ _id: 21, seconds: 3600 }],
        tracks: [{ _id: trackId, seconds: 3600, plays: 3, track: { title: "So What", artist: "Miles Davis", coverMimeType: "image/png" } }],
        artists: [{ _id: "Miles Davis", seconds: 3600, plays: 3 }],
      },
      library: {
        totals: [{ tracks: 4, duration: 800, size: 1000 }],
        artists: [{ _id: "Miles Davis", tracks: 2 }, { _id: null, tracks: 1 }, { _id: "Coltrane", tracks: 1 }],
      },
    });

    assert.equal(stats.timeZone, "UTC");
    assert.equal(stats.listening.totalSeconds, 3600);
    assert.equal(stats.listening.plays, 3);
    assert.equal(stats.listening.activeDays, 2);
    assert.deepEqual(stats.listening.streak, { current: 2, best: 2 });
    assert.equal(stats.listening.days.at(-1).seconds, 3000);
    assert.equal(stats.listening.hours[21], 3600);
    assert.deepEqual(stats.listening.topArtists, [{ artist: "Miles Davis", seconds: 3600, plays: 3 }]);
    assert.deepEqual(stats.listening.topTracks, [
      { id: String(trackId), title: "So What", artist: "Miles Davis", hasCover: true, seconds: 3600, plays: 3 },
    ]);
    // Les pistes sans artiste (null) ne comptent pas comme un artiste distinct.
    assert.deepEqual(stats.library.topArtists[1], { artist: null, tracks: 1 });
    assert.equal(stats.library.artists, 2);
    assert.deepEqual(stats.library.topArtists[0], { artist: "Miles Davis", tracks: 2 });
    assert.equal(stats.library.totalDuration, 800);
  });

  test("valeurs à zéro pour un nouvel utilisateur", () => {
    const stats = buildStats({ tz: "UTC", now, listening: { totals: [], days: [], hours: [], tracks: [], artists: [] }, library: { totals: [], artists: [] } });
    assert.equal(stats.listening.totalSeconds, 0);
    assert.equal(stats.listening.days.length, HISTORY_DAYS);
    assert.ok(stats.listening.hours.every((value) => value === 0));
    assert.equal(stats.library.tracks, 0);
    assert.deepEqual(stats.library.topArtists, []);
  });
});
