import mongoose from "mongoose";

/*
 * Statistiques du profil. Les agrégations MongoDB sont construites ici et
 * leurs résultats bruts sont mis en forme par des fonctions pures, testables
 * sans base de données.
 */

/** Nombre de jours affichés dans l'historique d'écoute. */
export const HISTORY_DAYS = 14;
/** Taille des classements (artistes, pistes). */
export const TOP_LIMIT = 5;
/**
 * Clé de regroupement par artiste : null pour une piste sans artiste (champ
 * absent ou vide). Le frontend choisit le libellé à afficher.
 */
export function artistKey(field) {
  return { $cond: [{ $gt: [{ $ifNull: [field, ""] }, ""] }, field, null] };
}

/** Vrai si `tz` est un fuseau IANA reconnu (ex. "Europe/Paris"). */
export function isValidTimeZone(tz) {
  if (typeof tz !== "string" || !tz || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    // Fuseau inconnu : l'appelant renvoie 400, rien à journaliser ici.
    return false;
  }
}

/** Date locale "YYYY-MM-DD" de `date` dans le fuseau `tz`. */
export function localDay(date, tz) {
  // en-CA formate les dates au format ISO (2026-11-06).
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

/** Décale un jour "YYYY-MM-DD" de `delta` jours (calcul en UTC, sans fuseau). */
export function shiftDay(day, delta) {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + delta);
  return date.toISOString().slice(0, 10);
}

/**
 * Série courante et meilleure série de jours consécutifs avec écoute.
 * La série courante compte encore si la dernière écoute date d'hier : elle
 * n'est perdue qu'à la fin d'une journée entière sans écoute.
 */
export function computeStreaks(days, today) {
  const sorted = [...new Set(days)].sort();
  let best = 0;
  let run = 0;
  let previous = null;
  for (const day of sorted) {
    run = previous && shiftDay(previous, 1) === day ? run + 1 : 1;
    best = Math.max(best, run);
    previous = day;
  }

  const active = new Set(sorted);
  let cursor = active.has(today) ? today : shiftDay(today, -1);
  let current = 0;
  while (active.has(cursor)) {
    current += 1;
    cursor = shiftDay(cursor, -1);
  }
  return { current, best };
}

/** Les `count` derniers jours jusqu'à `today`, avec 0 pour les jours sans écoute. */
export function fillDays(rows, today, count = HISTORY_DAYS) {
  const seconds = new Map(rows.map((row) => [row._id, row.seconds]));
  return Array.from({ length: count }, (_, index) => {
    const date = shiftDay(today, index - count + 1);
    return { date, seconds: seconds.get(date) ?? 0 };
  });
}

/** Tableau de 24 cases (0 h à 23 h) avec le temps d'écoute de chaque heure. */
export function fillHours(rows) {
  const hours = new Array(24).fill(0);
  for (const row of rows) {
    if (Number.isInteger(row._id) && row._id >= 0 && row._id < 24) hours[row._id] = row.seconds;
  }
  return hours;
}

/** Pipeline d'agrégation des écoutes d'un utilisateur, heures et jours dans le fuseau `tz`. */
export function listeningPipeline(ownerId, tz) {
  // Une écoute = un morceau qui n'est pas la suite d'un précédent.
  const plays = { $sum: { $cond: ["$continued", 0, 1] } };
  const byTopSeconds = [{ $sort: { seconds: -1, plays: -1 } }, { $limit: TOP_LIMIT }];
  return [
    { $match: { ownerId: new mongoose.Types.ObjectId(ownerId) } },
    {
      $facet: {
        totals: [
          { $group: { _id: null, seconds: { $sum: "$seconds" }, plays } },
        ],
        days: [
          {
            $group: {
              _id: { $dateToString: { format: "%Y-%m-%d", date: "$startedAt", timezone: tz } },
              seconds: { $sum: "$seconds" },
            },
          },
        ],
        hours: [
          {
            $group: {
              _id: { $hour: { date: "$startedAt", timezone: tz } },
              seconds: { $sum: "$seconds" },
            },
          },
        ],
        tracks: [
          { $group: { _id: "$trackId", seconds: { $sum: "$seconds" }, plays } },
          ...byTopSeconds,
          {
            $lookup: {
              from: "tracks",
              localField: "_id",
              foreignField: "_id",
              as: "track",
              pipeline: [{ $project: { title: 1, artist: 1, coverMimeType: 1 } }],
            },
          },
          { $unwind: "$track" },
        ],
        artists: [
          {
            $lookup: {
              from: "tracks",
              localField: "trackId",
              foreignField: "_id",
              as: "track",
              pipeline: [{ $project: { artist: 1 } }],
            },
          },
          { $unwind: "$track" },
          {
            $group: {
              _id: artistKey("$track.artist"),
              seconds: { $sum: "$seconds" },
              plays,
            },
          },
          ...byTopSeconds,
        ],
      },
    },
  ];
}

/** Pipeline d'agrégation de la bibliothèque : totaux et artistes les plus présents. */
export function libraryPipeline(ownerId) {
  return [
    { $match: { ownerId: new mongoose.Types.ObjectId(ownerId) } },
    {
      $facet: {
        totals: [
          {
            $group: {
              _id: null,
              tracks: { $sum: 1 },
              duration: { $sum: { $ifNull: ["$duration", 0] } },
              size: { $sum: "$size" },
            },
          },
        ],
        artists: [
          { $group: { _id: artistKey("$artist"), tracks: { $sum: 1 } } },
          { $sort: { tracks: -1, _id: 1 } },
        ],
      },
    },
  ];
}

/**
 * Met en forme les résultats bruts des deux agrégations (chacune renvoie un
 * seul document $facet) en réponse de GET /api/users/me/stats.
 */
export function buildStats({ listening = {}, library = {}, tz, now = new Date() }) {
  const today = localDay(now, tz);
  const totals = listening.totals?.[0] ?? { seconds: 0, plays: 0 };
  const days = listening.days ?? [];
  const libraryTotals = library.totals?.[0] ?? { tracks: 0, duration: 0, size: 0 };
  const libraryArtists = library.artists ?? [];

  return {
    timeZone: tz,
    listening: {
      totalSeconds: totals.seconds,
      plays: totals.plays,
      activeDays: days.length,
      streak: computeStreaks(days.map((row) => row._id), today),
      days: fillDays(days, today),
      hours: fillHours(listening.hours ?? []),
      topArtists: (listening.artists ?? []).map((row) => ({
        artist: row._id,
        seconds: row.seconds,
        plays: row.plays,
      })),
      topTracks: (listening.tracks ?? []).map((row) => ({
        id: String(row._id),
        title: row.track.title,
        artist: row.track.artist,
        hasCover: Boolean(row.track.coverMimeType),
        seconds: row.seconds,
        plays: row.plays,
      })),
    },
    library: {
      tracks: libraryTotals.tracks,
      totalDuration: libraryTotals.duration,
      totalSize: libraryTotals.size,
      artists: libraryArtists.filter((row) => row._id !== null).length,
      topArtists: libraryArtists.slice(0, TOP_LIMIT).map((row) => ({
        artist: row._id,
        tracks: row.tracks,
      })),
    },
  };
}
