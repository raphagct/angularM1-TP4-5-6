import test, { describe } from "node:test";
import assert from "node:assert/strict";
import {
  cleanTitle,
  createLrclibProvider,
  hasTimestamps,
  LyricsUnavailableError,
  mainArtistOf,
  pickBest,
  plainFromSynced,
} from "../src/lyrics.js";

/*
 * Aucun appel réseau : fetch est remplacé par une fonction qui répond selon
 * l'URL demandée et garde la trace des requêtes.
 */
function fakeFetch(routes) {
  const calls = [];
  const fetch = async (url, options) => {
    calls.push({ url: new URL(url), options });
    const handler = routes[new URL(url).pathname];
    const answer = typeof handler === "function" ? handler(new URL(url)) : handler;
    if (answer instanceof Error) throw answer;
    const { status = 200, body = null } = answer ?? { status: 404 };
    return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  };
  return { fetch, calls };
}

const record = (overrides = {}) => ({
  id: 1,
  trackName: "Macaroni",
  artistName: "Leto",
  duration: 223,
  instrumental: false,
  plainLyrics: "La rue c'est bizarre",
  syncedLyrics: "[00:09.91] La rue c'est bizarre",
  ...overrides,
});

describe("texte LRC", () => {
  test("hasTimestamps reconnaît [mm:ss], [mm:ss.xx] et [mm:ss.xxx]", () => {
    assert.equal(hasTimestamps("[00:09.91] La rue"), true);
    assert.equal(hasTimestamps("[01:02] x"), true);
    assert.equal(hasTimestamps("[01:02.123] x"), true);
    assert.equal(hasTimestamps("Pas d'horodatage"), false);
    assert.equal(hasTimestamps("[ar:Leto]"), false);
  });

  test("plainFromSynced retire horodatages et balises", () => {
    const lrc = "[ar:Leto]\n[ti:Macaroni]\n[00:09.91] La rue\n[00:14.14][01:20.00] Refrain\n[00:20.00]\n";
    assert.equal(plainFromSynced(lrc), "La rue\nRefrain");
  });
});

describe("nettoyage du titre", () => {
  test("mainArtistOf garde le premier artiste", () => {
    assert.equal(mainArtistOf("Leto, Ninho"), "Leto");
    assert.equal(mainArtistOf("Dinos feat. Jolagreen23"), "Dinos");
    assert.equal(mainArtistOf("Simon & Garfunkel"), "Simon");
    assert.equal(mainArtistOf(undefined), "");
  });

  test("cleanTitle retire préfixe artiste, featurings, mentions et extension", () => {
    assert.equal(cleanTitle("DINOS - D BLOCK AFRIQUE feat JOLAGREEN23 feat LA MANO 1.9", "Dinos"), "D BLOCK AFRIQUE");
    assert.equal(cleanTitle("Macaroni (feat. Ninho)", "Leto, Ninho"), "Macaroni");
    assert.equal(cleanTitle("Song [Official Video].mp3", "X"), "Song");
    assert.equal(cleanTitle("SoulChef - Write This Down ( Instrumental )", "Drops152"), "SoulChef - Write This Down");
  });
});

describe("pickBest", () => {
  test("garde la durée la plus proche, à 3 s près, puis préfère les paroles synchronisées", () => {
    const plainOnly = record({ id: 2, duration: 223, syncedLyrics: null });
    const synced = record({ id: 3, duration: 224 });
    const far = record({ id: 4, duration: 260 });
    assert.equal(pickBest([far, plainOnly, synced], 223).id, 2);
    assert.equal(pickBest([far, record({ id: 5, duration: 223, syncedLyrics: null }), record({ id: 6, duration: 223 })], 223).id, 6);
    assert.equal(pickBest([far], 223), null);
  });

  test("sans durée connue : le premier résultat synchronisé", () => {
    assert.equal(pickBest([record({ id: 1, syncedLyrics: null }), record({ id: 2 })]).id, 2);
  });

  test("ignore les résultats vides", () => {
    assert.equal(pickBest([record({ syncedLyrics: null, plainLyrics: null })], 223), null);
  });
});

describe("createLrclibProvider", () => {
  const track = { title: "Macaroni (feat. Ninho)", artist: "Leto, Ninho", album: "100 visages", duration: 223.4 };

  test("correspondance exacte : un seul appel, identifié par le User-Agent", async () => {
    const { fetch, calls } = fakeFetch({ "/api/get": { body: record({ id: 42 }) } });
    const lyrics = await createLrclibProvider({ fetch }).find(track);

    assert.deepEqual(lyrics, {
      lrclibId: 42,
      instrumental: false,
      synced: "[00:09.91] La rue c'est bizarre",
      plain: "La rue c'est bizarre",
    });
    assert.equal(calls.length, 1);
    const { url, options } = calls[0];
    assert.equal(url.searchParams.get("track_name"), "Macaroni");
    assert.equal(url.searchParams.get("artist_name"), "Leto, Ninho");
    assert.equal(url.searchParams.get("album_name"), "100 visages");
    assert.equal(url.searchParams.get("duration"), "223");
    assert.match(options.headers["User-Agent"], /^Guitar Practice Cloud/);
  });

  test("404 exact : recherche sur le premier artiste, filtrée par la durée", async () => {
    const { fetch, calls } = fakeFetch({
      "/api/get": { status: 404, body: { name: "TrackNotFound" } },
      "/api/search": { body: [record({ id: 7, duration: 300 }), record({ id: 8, duration: 224, syncedLyrics: null })] },
    });
    const lyrics = await createLrclibProvider({ fetch }).find(track);
    assert.equal(lyrics.lrclibId, 8);
    // Sans version synchronisée, le texte simple est gardé tel quel.
    assert.equal(lyrics.synced, null);
    assert.equal(calls[1].url.searchParams.get("artist_name"), "Leto");
  });

  test("dernier recours : recherche sur le titre seul", async () => {
    const { fetch, calls } = fakeFetch({
      "/api/get": { status: 404 },
      "/api/search": (url) => ({ body: url.searchParams.get("q") ? [record({ id: 9, duration: 223 })] : [] }),
    });
    assert.equal((await createLrclibProvider({ fetch }).find(track)).lrclibId, 9);
    assert.equal(calls.at(-1).url.searchParams.get("q"), "Macaroni");
  });

  test("instrumental : pas de texte", async () => {
    const { fetch } = fakeFetch({ "/api/get": { body: record({ instrumental: true, syncedLyrics: null, plainLyrics: null }) } });
    assert.deepEqual(await createLrclibProvider({ fetch }).find(track), {
      lrclibId: 1,
      instrumental: true,
      synced: null,
      plain: null,
    });
  });

  test("rien de fiable : null", async () => {
    const { fetch } = fakeFetch({ "/api/get": { status: 404 }, "/api/search": { body: [record({ duration: 100 })] } });
    assert.equal(await createLrclibProvider({ fetch }).find(track), null);
  });

  test("sans artiste ni durée, recherche directe sur le titre", async () => {
    const { fetch, calls } = fakeFetch({ "/api/search": { body: [record()] } });
    await createLrclibProvider({ fetch }).find({ title: "Macaroni" });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url.searchParams.get("q"), "Macaroni");
  });

  test("429 : erreur « limitée », 500 et réseau : erreur simple", async () => {
    const provider = (answer) => createLrclibProvider({ fetch: fakeFetch({ "/api/get": answer }).fetch });
    await assert.rejects(provider({ status: 429 }).find(track), (e) => e instanceof LyricsUnavailableError && e.rateLimited);
    await assert.rejects(provider({ status: 500 }).find(track), (e) => e instanceof LyricsUnavailableError && !e.rateLimited);
    await assert.rejects(provider(new TypeError("fetch failed")).find(track), LyricsUnavailableError);
  });
});
