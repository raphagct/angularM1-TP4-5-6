/*
 * Recherche de paroles dans LRCLIB (https://lrclib.net), base libre et
 * gratuite de paroles synchronisées au format LRC ("[01:23.45] texte").
 * Aucune clé n'est nécessaire, mais LRCLIB demande que le client s'identifie
 * avec un User-Agent (nom, version, page d'accueil).
 * Documentation : https://lrclib.net/docs
 *
 * Le fournisseur expose une seule fonction, find(), ce qui permet aux tests
 * de le remplacer (createApp({ lyricsProvider })).
 */

const BASE_URL = "https://lrclib.net";
const USER_AGENT = "Guitar Practice Cloud v3.0.0 (https://github.com/raphagct/angular-m1-miage)";
// Au-delà de 3 s d'écart, on considère que ce n'est pas le même enregistrement.
const DURATION_TOLERANCE = 3;
const TIMEOUT = 8000;
/** Taille maximale acceptée pour un texte de paroles (synchronisé ou non). */
export const MAX_LYRICS_LENGTH = 100_000;

/** LRCLIB est indisponible, saturé (429) ou a répondu une erreur : rien n'est mis en cache. */
export class LyricsUnavailableError extends Error {
  constructor(message, { rateLimited = false, cause } = {}) {
    super(message, { cause });
    this.name = "LyricsUnavailableError";
    this.rateLimited = rateLimited;
  }
}

/** Vrai si le texte contient au moins un horodatage LRC [mm:ss] ou [mm:ss.xx]. */
export function hasTimestamps(text) {
  return /\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]/.test(text ?? "");
}

/** Version non synchronisée d'un texte LRC : horodatages et balises [ar:…] retirés. */
export function plainFromSynced(synced) {
  return synced
    .split(/\r?\n/)
    .filter((line) => !/^\s*\[[a-z]+:.*\]\s*$/i.test(line))
    .map((line) => line.replace(/\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]/g, "").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Premier artiste d'une liste : "Leto, Ninho" -> "Leto", "A feat. B" -> "A". */
export function mainArtistOf(artist) {
  return String(artist ?? "").split(/,|&|\s+(?:feat\.?|ft\.?|featuring)\s+/i)[0].trim();
}

/**
 * Titre nettoyé pour la recherche : sans le préfixe "Artiste - ", sans
 * featurings, sans mentions entre parenthèses ou crochets (Official Video,
 * Remastered…), sans extension de fichier.
 */
export function cleanTitle(title, artist) {
  let clean = String(title ?? "").replace(/\.(mp3|wav|ogg|m4a)$/i, "");
  const first = mainArtistOf(artist);
  if (first) {
    clean = clean.replace(new RegExp(`^\\s*${escapeRegExp(first)}\\s*[-–—:]\\s*`, "i"), "");
  }
  return clean
    .replace(/\s*[([].*?[)\]]/g, "")
    .replace(/\s+(feat\.?|ft\.?|featuring)\s+.*$/i, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

/** Garde le résultat de durée la plus proche ; à écart égal, celui qui a des paroles synchronisées. */
export function pickBest(records, duration) {
  const usable = records.filter((r) => r && (r.syncedLyrics || r.plainLyrics || r.instrumental));
  if (!usable.length) return null;
  if (!duration) return usable.find((r) => r.syncedLyrics) ?? usable[0];

  const close = usable
    .map((record) => ({ record, gap: Math.abs((record.duration ?? Infinity) - duration) }))
    .filter(({ gap }) => gap <= DURATION_TOLERANCE)
    .sort((a, b) => a.gap - b.gap || Number(Boolean(b.record.syncedLyrics)) - Number(Boolean(a.record.syncedLyrics)));
  return close[0]?.record ?? null;
}

/** Convertit un enregistrement LRCLIB en paroles enregistrables. */
function toLyrics(record) {
  return {
    lrclibId: record.id,
    instrumental: Boolean(record.instrumental),
    synced: record.syncedLyrics || null,
    plain: record.plainLyrics || (record.syncedLyrics ? plainFromSynced(record.syncedLyrics) : null),
  };
}

export function createLrclibProvider({ fetch = globalThis.fetch, baseUrl = BASE_URL, userAgent = USER_AGENT } = {}) {
  /** GET JSON sur LRCLIB ; renvoie null pour un 404. */
  async function get(pathname, params) {
    const url = new URL(pathname, baseUrl);
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== null && value !== "") url.searchParams.set(key, String(value));
    }

    let response;
    try {
      response = await fetch(url, {
        headers: { "User-Agent": userAgent, Accept: "application/json" },
        signal: AbortSignal.timeout(TIMEOUT),
      });
    } catch (error) {
      throw new LyricsUnavailableError("LRCLIB injoignable", { cause: error });
    }

    if (response.status === 404) return null;
    if (response.status === 429) {
      throw new LyricsUnavailableError("LRCLIB limite le nombre de requêtes", { rateLimited: true });
    }
    if (!response.ok) throw new LyricsUnavailableError(`LRCLIB a répondu ${response.status}`);
    try {
      return await response.json();
    } catch (error) {
      throw new LyricsUnavailableError("Réponse LRCLIB illisible", { cause: error });
    }
  }

  /**
   * Cherche les paroles d'une piste : d'abord la correspondance exacte
   * (/api/get), puis une recherche filtrée sur la durée (/api/search).
   * Renvoie null si rien de fiable n'est trouvé.
   */
  async function find({ title, artist, album, duration }) {
    const trackName = cleanTitle(title, artist);
    const seconds = duration ? Math.round(duration) : undefined;
    if (!trackName) return null;

    if (artist && seconds && seconds <= 3600) {
      const exact = await get("/api/get", {
        track_name: trackName,
        artist_name: artist,
        album_name: album,
        duration: seconds,
      });
      if (exact) return toLyrics(exact);
    }

    const search = async (params) => {
      const results = await get("/api/search", params);
      return pickBest(Array.isArray(results) ? results : [], seconds);
    };
    // "Leto, Ninho" : la recherche se fait sur le premier artiste.
    const mainArtist = mainArtistOf(artist);
    let best = mainArtist ? await search({ track_name: trackName, artist_name: mainArtist }) : null;
    // Dernier recours sur le titre seul, uniquement si la durée permet de vérifier le résultat.
    if (!best && (seconds || !mainArtist)) best = await search({ q: trackName });
    return best ? toLyrics(best) : null;
  }

  return { find };
}
