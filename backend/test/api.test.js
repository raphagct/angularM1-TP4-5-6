import test, { beforeEach, describe, mock } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import jwt from "jsonwebtoken";
import bcrypt from "bcryptjs";
import { createApp, redactUrl } from "../src/app.js";
import { User } from "../src/models/User.js";
import { Track } from "../src/models/Track.js";
import { Listen } from "../src/models/Listen.js";
import { Lyrics } from "../src/models/Lyrics.js";
import { LyricsUnavailableError } from "../src/lyrics.js";
import { silentMp3, withId3, TINY_PNG } from "./helpers/audio.js";
import { createMemoryStorage } from "./helpers/memory-storage.js";

/*
 * Ces tests démarrent la vraie application Express sur un port aléatoire,
 * mais remplacent les méthodes Mongoose par des simulations (mock.method) :
 * aucune base MongoDB n'est nécessaire. GridFS est remplacé par un stockage
 * en mémoire grâce à createApp({ storage }).
 */

const SECRET = process.env.JWT_SECRET || "tp1-development-secret";
const userId = new mongoose.Types.ObjectId().toString();
const trackId = new mongoose.Types.ObjectId().toString();
const bearer = (sub = userId) => ({
  Authorization: `Bearer ${jwt.sign({ sub, email: "u@test.dev" }, SECRET, { expiresIn: "1h" })}`,
});

let server, base, app;
const storage = createMemoryStorage();
// Remplace Demucs : chaque test choisit le résultat de la séparation.
const separator = { vocals: async () => Buffer.from("voix") };
// Remplace LRCLIB : chaque test choisit les paroles trouvées (mock.method).
const lyricsProvider = { find: async () => null };

/** Simule une requête Mongoose chaînable (select, sort, lean...) et awaitable. */
function query(result) {
  const q = {
    then: (resolve, reject) =>
      (result instanceof Error ? Promise.reject(result) : Promise.resolve(result)).then(resolve, reject),
  };
  for (const method of ["select", "sort", "skip", "limit", "lean"]) q[method] = () => q;
  return q;
}

const json = (body) => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

/** Contenu d'un fichier du stockage simulé. */
const stored = (id) => storage.files.get(String(id))?.data;

/** Ajoute directement un fichier au stockage simulé et retourne son identifiant. */
const seed = (data, contentType = "audio/mpeg") =>
  storage.save(Buffer.from(data), { filename: "seed", contentType });

/** Construit le multipart d'un upload. */
function uploadForm({ audio = silentMp3(), audioType = "audio/mpeg", cover, coverType = "image/png", fields = {} } = {}) {
  const form = new FormData();
  if (audio) form.append("audio", new Blob([audio], { type: audioType }), "song.mp3");
  if (cover) form.append("cover", new Blob([cover], { type: coverType }), "cover.png");
  for (const [key, value] of Object.entries(fields)) form.append(key, value);
  return form;
}

const post = (form, headers = bearer()) =>
  fetch(base + "/api/tracks", { method: "POST", headers, body: form });

test.before(async () => {
  app = createApp({ storage, separator, lyricsProvider });
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  server.close();
});

test.afterEach(() => {
  mock.restoreAll();
  storage.files.clear();
});

test("health sans dépendre de MongoDB", async () => {
  const r = await fetch(base + "/api/health");
  assert.equal(r.status, 200);
  assert.equal((await r.json()).status, "ok");
});

describe("middleware auth", () => {
  test("401 sans en-tête Authorization", async () => {
    const r = await fetch(base + "/api/users/me");
    assert.equal(r.status, 401);
    assert.equal((await r.json()).message, "Authentification requise");
  });

  test("401 sans le préfixe Bearer", async () => {
    const r = await fetch(base + "/api/users/me", { headers: { Authorization: "Token abc" } });
    assert.equal(r.status, 401);
  });

  test("401 avec un token signé par un autre secret", async () => {
    const forged = jwt.sign({ sub: userId }, "autre-secret");
    const r = await fetch(base + "/api/users/me", { headers: { Authorization: `Bearer ${forged}` } });
    assert.equal(r.status, 401);
    assert.equal((await r.json()).message, "Jeton invalide ou expiré");
  });

  test("401 avec un token expiré", async () => {
    const expired = jwt.sign({ sub: userId, exp: Math.floor(Date.now() / 1000) - 10 }, SECRET);
    const r = await fetch(base + "/api/users/me", { headers: { Authorization: `Bearer ${expired}` } });
    assert.equal(r.status, 401);
  });
});

describe("POST /api/auth/register", () => {
  test("400 si un champ manque ou si le mot de passe est trop court", async () => {
    for (const body of [{}, { name: "A", email: "a@b.c" }, { name: "Ann", email: "a@b.c", password: "short" }]) {
      const r = await fetch(base + "/api/auth/register", json(body));
      assert.equal(r.status, 400);
    }
  });

  test("409 si l'email existe déjà (recherche en minuscules)", async () => {
    const exists = mock.method(User, "exists", async () => ({ _id: userId }));
    const r = await fetch(base + "/api/auth/register", json({ name: "Ann", email: "ANN@x.io", password: "12345678" }));
    assert.equal(r.status, 409);
    assert.deepEqual(exists.mock.calls[0].arguments[0], { email: "ann@x.io" });
  });

  test("201 avec un token valide et l'utilisateur public", async () => {
    mock.method(User, "exists", async () => null);
    mock.method(User, "create", async (data) => new User(data));
    const r = await fetch(base + "/api/auth/register", json({ name: "Ann", email: "ann@x.io", password: "12345678" }));
    assert.equal(r.status, 201);
    const body = await r.json();
    assert.equal(body.user.email, "ann@x.io");
    assert.equal(body.user.passwordHash, undefined);
    assert.equal(jwt.verify(body.token, SECRET).sub, body.user.id);
  });
});

describe("POST /api/auth/login", () => {
  const storedUser = async () => {
    const user = new User({ name: "Ann", email: "ann@x.io" });
    user.passwordHash = await bcrypt.hash("12345678", 4);
    return user;
  };

  test("200 avec de bons identifiants", async () => {
    const user = await storedUser();
    const findOne = mock.method(User, "findOne", () => query(user));
    const r = await fetch(base + "/api/auth/login", json({ email: "ANN@x.io", password: "12345678" }));
    assert.equal(r.status, 200);
    const body = await r.json();
    assert.equal(body.user.id, user.id);
    assert.ok(body.token);
    assert.deepEqual(findOne.mock.calls[0].arguments[0], { email: "ann@x.io" });
  });

  test("401 avec un mauvais mot de passe", async () => {
    const user = await storedUser();
    mock.method(User, "findOne", () => query(user));
    const r = await fetch(base + "/api/auth/login", json({ email: "ann@x.io", password: "mauvais!" }));
    assert.equal(r.status, 401);
  });

  test("401 pour un utilisateur inconnu", async () => {
    mock.method(User, "findOne", () => query(null));
    const r = await fetch(base + "/api/auth/login", json({ email: "nobody@x.io", password: "12345678" }));
    assert.equal(r.status, 401);
    assert.equal((await r.json()).message, "Identifiants incorrects");
  });
});

describe("/api/users/me", () => {
  test("GET renvoie le profil de l'utilisateur du token", async () => {
    const user = new User({ _id: userId, name: "Ann", email: "ann@x.io" });
    const findById = mock.method(User, "findById", async () => user);
    const r = await fetch(base + "/api/users/me", { headers: bearer() });
    assert.equal(r.status, 200);
    assert.equal((await r.json()).name, "Ann");
    assert.equal(findById.mock.calls[0].arguments[0], userId);
  });

  test("GET 404 si l'utilisateur n'existe plus", async () => {
    mock.method(User, "findById", async () => null);
    const r = await fetch(base + "/api/users/me", { headers: bearer() });
    assert.equal(r.status, 404);
  });

  test("PUT ne modifie que le nom", async () => {
    const update = mock.method(User, "findByIdAndUpdate", async (_id, change) =>
      new User({ _id: userId, name: change.$set.name, email: "ann@x.io" }),
    );
    const r = await fetch(base + "/api/users/me", {
      method: "PUT",
      headers: { ...bearer(), "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Bob", email: "hack@x.io" }),
    });
    assert.equal(r.status, 200);
    assert.equal((await r.json()).name, "Bob");
    assert.deepEqual(update.mock.calls[0].arguments[1], { $set: { name: "Bob" } });
  });

  test("PUT 400 si la validation Mongoose échoue", async () => {
    mock.method(User, "findByIdAndUpdate", async () => {
      throw new mongoose.Error.ValidationError();
    });
    const r = await fetch(base + "/api/users/me", {
      method: "PUT",
      headers: { ...bearer(), "Content-Type": "application/json" },
      body: JSON.stringify({ name: "" }),
    });
    assert.equal(r.status, 400);
  });
});

describe("GET /api/tracks", () => {
  const lean = (title) => ({
    _id: new mongoose.Types.ObjectId(),
    ownerId: userId,
    title,
    originalName: `${title}.mp3`,
    mimeType: "audio/mpeg",
    size: 1,
    coverMimeType: title === "A" ? "image/png" : undefined,
  });

  test("renvoie une page filtrée sur le propriétaire, au format public", async () => {
    const find = mock.method(Track, "find", () => query([lean("A"), lean("B")]));
    const count = mock.method(Track, "countDocuments", async () => 7);
    const r = await fetch(base + "/api/tracks?page=2&limit=2", { headers: bearer() });
    assert.equal(r.status, 200);
    const body = await r.json();
    assert.equal(body.page, 2);
    assert.equal(body.limit, 2);
    assert.equal(body.total, 7);
    assert.equal(body.pages, 4);
    assert.equal(body.items[0].hasCover, true);
    assert.equal(body.items[1].hasCover, false);
    assert.equal(body.items[0]._id, undefined);
    assert.equal(typeof body.items[0].id, "string");
    assert.deepEqual(find.mock.calls[0].arguments[0], { ownerId: userId });
    assert.deepEqual(count.mock.calls[0].arguments[0], { ownerId: userId });
  });

  test("borne page et limit (défaut 1 / 5, maximum 20)", async () => {
    mock.method(Track, "find", () => query([]));
    mock.method(Track, "countDocuments", async () => 0);

    let body = await (await fetch(base + "/api/tracks?page=-3&limit=abc", { headers: bearer() })).json();
    assert.equal(body.page, 1);
    assert.equal(body.limit, 5);
    assert.equal(body.pages, 1);

    body = await (await fetch(base + "/api/tracks?limit=500", { headers: bearer() })).json();
    assert.equal(body.limit, 20);
  });
});

describe("POST /api/tracks", () => {
  test("401 sans token", async () => {
    const r = await post(uploadForm(), {});
    assert.equal(r.status, 401);
  });

  test("400 sans fichier audio, et la pochette seule n'est pas enregistrée", async () => {
    const r = await post(uploadForm({ audio: null, cover: TINY_PNG }));
    assert.equal(r.status, 400);
    assert.equal((await r.json()).message, "Fichier audio requis");
    assert.equal(storage.files.size, 0);
  });

  test("400 pour un format audio refusé", async () => {
    const r = await post(uploadForm({ audioType: "text/plain" }));
    assert.equal(r.status, 400);
    assert.equal((await r.json()).message, "Format audio non accepté");
  });

  test("400 pour un format de pochette refusé", async () => {
    const r = await post(uploadForm({ cover: Buffer.from("gif"), coverType: "image/gif" }));
    assert.equal(r.status, 400);
    assert.equal((await r.json()).message, "Format d'image non accepté");
  });

  test("400 si la pochette dépasse 5 Mo, sans rien enregistrer", async () => {
    const r = await post(uploadForm({ cover: Buffer.alloc(5 * 1024 * 1024 + 1) }));
    assert.equal(r.status, 400);
    assert.equal(storage.files.size, 0);
  });

  test("201 : lit les tags ID3 et extrait la pochette intégrée", async () => {
    const create = mock.method(Track, "create", async (data) => new Track(data));
    const audio = withId3(silentMp3(), {
      title: "Tag Title",
      artist: "Tag Artist",
      album: "Tag Album",
      genre: "Funk",
      year: 1987,
      picture: { mime: "image/png", data: TINY_PNG },
    });

    const r = await post(uploadForm({ audio }));
    assert.equal(r.status, 201);
    const body = await r.json();
    assert.equal(body.title, "Tag Title");
    assert.equal(body.artist, "Tag Artist");
    assert.equal(body.album, "Tag Album");
    assert.equal(body.genre, "Funk");
    assert.equal(body.year, 1987);
    assert.equal(body.hasCover, true);
    assert.ok(body.duration > 0);
    assert.equal(body.sampleRate, 44100);
    assert.equal(body.fileId, undefined);
    assert.equal(body.coverFileId, undefined);

    const saved = create.mock.calls[0].arguments[0];
    assert.equal(saved.ownerId, userId);
    assert.equal(saved.coverMimeType, "image/png");
    assert.deepEqual(stored(saved.coverFileId), TINY_PNG);
    assert.deepEqual(stored(saved.fileId), audio);
  });

  test("201 : les champs saisis et la pochette envoyée sont prioritaires sur les tags", async () => {
    const create = mock.method(Track, "create", async (data) => new Track(data));
    const audio = withId3(silentMp3(), {
      title: "Tag Title",
      artist: "Tag Artist",
      picture: { mime: "image/png", data: Buffer.from("embedded") },
    });

    const r = await post(
      uploadForm({
        audio,
        cover: TINY_PNG,
        fields: { title: "Mon titre", artist: " Moi ", album: "", genre: "Blues" },
      }),
    );
    assert.equal(r.status, 201);
    const body = await r.json();
    assert.equal(body.title, "Mon titre");
    assert.equal(body.artist, "Moi");
    assert.equal(body.genre, "Blues");

    const saved = create.mock.calls[0].arguments[0];
    assert.equal(saved.coverMimeType, "image/png");
    assert.deepEqual(stored(saved.coverFileId), TINY_PNG);
  });

  test("201 : sans titre ni tag, le nom du fichier est utilisé", async () => {
    mock.method(Track, "create", async (data) => new Track(data));
    const r = await post(uploadForm());
    const body = await r.json();
    assert.equal(r.status, 201);
    assert.equal(body.title, "song.mp3");
    assert.equal(body.artist, undefined);
    assert.equal(body.hasCover, false);
  });

  test("si la création de la piste échoue, l'audio et la pochette sont supprimés de GridFS", async () => {
    mock.method(Track, "create", async () => {
      throw new Error("Mongo down");
    });
    const audio = withId3(silentMp3(), { picture: { mime: "image/png", data: TINY_PNG } });

    const r = await post(uploadForm({ audio }));
    assert.equal(r.status, 500);
    assert.equal(storage.files.size, 0);
  });
});

describe("GET /api/tracks/:id", () => {
  test("404 pour un identifiant mal formé, sans requête MongoDB", async () => {
    const findOne = mock.method(Track, "findOne", () => query(null));
    const r = await fetch(base + "/api/tracks/pas-un-id", { headers: bearer() });
    assert.equal(r.status, 404);
    assert.equal(findOne.mock.callCount(), 0);
  });

  test("404 si la piste n'appartient pas à l'utilisateur", async () => {
    const findOne = mock.method(Track, "findOne", () => query(null));
    const r = await fetch(`${base}/api/tracks/${trackId}`, { headers: bearer() });
    assert.equal(r.status, 404);
    assert.deepEqual(findOne.mock.calls[0].arguments[0], { _id: trackId, ownerId: userId });
  });

  test("200 avec les métadonnées publiques", async () => {
    const track = new Track({
      _id: trackId,
      ownerId: userId,
      title: "One",
      artist: "Someone",
      originalName: "one.mp3",
      fileId: new mongoose.Types.ObjectId(),
      mimeType: "audio/mpeg",
      size: 10,
      duration: 61,
    });
    mock.method(Track, "findOne", () => query(track));
    const r = await fetch(`${base}/api/tracks/${trackId}`, { headers: bearer() });
    assert.equal(r.status, 200);
    const body = await r.json();
    assert.equal(body.id, trackId);
    assert.equal(body.artist, "Someone");
    assert.equal(body.duration, 61);
    assert.equal(body.fileId, undefined);
  });
});

describe("GET /api/tracks/:id/cover", () => {
  test("404 si la piste est inconnue", async () => {
    mock.method(Track, "findOne", () => query(null));
    const r = await fetch(`${base}/api/tracks/${trackId}/cover`, { headers: bearer() });
    assert.equal(r.status, 404);
    assert.equal((await r.json()).message, "Piste inconnue");
  });

  test("404 si la piste n'a pas de pochette", async () => {
    mock.method(Track, "findOne", () => query({ id: trackId }));
    const r = await fetch(`${base}/api/tracks/${trackId}/cover`, { headers: bearer() });
    assert.equal(r.status, 404);
    assert.equal((await r.json()).message, "Pochette absente");
  });

  test("404 si la pochette n'est pas dans GridFS", async () => {
    const coverFileId = new mongoose.Types.ObjectId();
    mock.method(Track, "findOne", () => query({ id: trackId, coverFileId, coverMimeType: "image/png" }));
    const r = await fetch(`${base}/api/tracks/${trackId}/cover`, { headers: bearer() });
    assert.equal(r.status, 404);
    assert.equal((await r.json()).message, "Pochette absente");
  });

  test("200 avec l'image et son type MIME", async () => {
    const coverFileId = await seed(TINY_PNG, "image/png");
    mock.method(Track, "findOne", () => query({ id: trackId, coverFileId, coverMimeType: "image/png" }));
    const r = await fetch(`${base}/api/tracks/${trackId}/cover`, { headers: bearer() });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("content-type"), "image/png");
    assert.match(r.headers.get("cache-control"), /private/);
    assert.deepEqual(Buffer.from(await r.arrayBuffer()), TINY_PNG);
  });

  test("401 sans token", async () => {
    const r = await fetch(`${base}/api/tracks/${trackId}/cover`);
    assert.equal(r.status, 401);
  });
});

describe("lien de lecture signé (GET /api/tracks/:id/audio-url)", () => {
  /** Demande un lien pour la piste et renvoie son URL. */
  const audioUrl = async () => {
    mock.method(Track, "exists", async () => ({ _id: trackId }));
    const r = await fetch(`${base}/api/tracks/${trackId}/audio-url`, { headers: bearer() });
    assert.equal(r.status, 200);
    return r.json();
  };
  const streamable = async () => {
    const fileId = await seed(silentMp3(2));
    mock.method(Track, "findOne", () => query({ id: trackId, fileId, mimeType: "audio/mpeg" }));
  };

  test("le lien suffit pour lire l'audio, sans en-tête Authorization, avec Range", async () => {
    const { url, expiresAt } = await audioUrl();
    assert.match(url, new RegExp(`^/api/tracks/${trackId}/audio\\?access=`));
    const hours = (new Date(expiresAt) - Date.now()) / 3600_000;
    assert.ok(hours > 5.9 && hours <= 6);

    await streamable();
    const r = await fetch(base + url, { headers: { Range: "bytes=0-9" } });
    assert.equal(r.status, 206);
    assert.equal((await r.arrayBuffer()).byteLength, 10);
    // Le propriétaire est vérifié avec l'utilisateur du jeton.
    assert.deepEqual(Track.findOne.mock.calls[0].arguments[0], { _id: trackId, ownerId: userId });
  });

  test("401 : lien d'une autre piste, expiré, d'une autre portée ou mal formé", async () => {
    await streamable();
    const other = new mongoose.Types.ObjectId().toString();
    const sign = (payload, options = { expiresIn: "1h" }) => jwt.sign({ sub: userId, ...payload }, SECRET, options);
    for (const access of [
      sign({ tid: other, scope: "audio" }),
      sign({ tid: trackId, scope: "audio" }, { expiresIn: -10 }),
      sign({ tid: trackId, scope: "admin" }),
      // Un JWT de session ne sert pas de lien de lecture.
      sign({ email: "u@test.dev" }),
      "pas-un-jwt",
    ]) {
      const r = await fetch(`${base}/api/tracks/${trackId}/audio?access=${access}`);
      assert.equal(r.status, 401);
    }
    assert.equal(Track.findOne.mock.callCount(), 0);
  });

  test("le lien ne donne accès qu'à l'audio, pas aux autres routes", async () => {
    const { url } = await audioUrl();
    const access = new URL(base + url).searchParams.get("access");
    const r = await fetch(`${base}/api/tracks/${trackId}?access=${access}`);
    assert.equal(r.status, 401);
  });

  test("404 pour une piste qui n'appartient pas à l'utilisateur, 401 sans token", async () => {
    mock.method(Track, "exists", async () => null);
    assert.equal((await fetch(`${base}/api/tracks/${trackId}/audio-url`, { headers: bearer() })).status, 404);
    assert.equal((await fetch(`${base}/api/tracks/${trackId}/audio-url`)).status, 401);
  });

  test("redactUrl masque le jeton dans les logs", () => {
    assert.equal(redactUrl("/api/tracks/1/audio?access=abc.def&x=1"), "/api/tracks/1/audio?access=***&x=1");
    assert.equal(redactUrl("/api/tracks/1/audio?x=1&access=abc"), "/api/tracks/1/audio?x=1&access=***");
    assert.equal(redactUrl("/api/tracks"), "/api/tracks");
  });
});

describe("GET /api/tracks/:id/audio", () => {
  test("200 avec le flux audio", async () => {
    const audio = silentMp3(4);
    const fileId = await seed(audio);
    mock.method(Track, "findOne", () => query({ id: trackId, fileId, mimeType: "audio/mpeg" }));
    const r = await fetch(`${base}/api/tracks/${trackId}/audio`, { headers: bearer() });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("content-type"), "audio/mpeg");
    assert.equal(r.headers.get("content-length"), String(audio.length));
    assert.equal(r.headers.get("accept-ranges"), "bytes");
    assert.deepEqual(Buffer.from(await r.arrayBuffer()), audio);
  });

  test("206 pour une requête Range (lecture partielle)", async () => {
    const audio = silentMp3(4);
    const fileId = await seed(audio);
    mock.method(Track, "findOne", () => query({ id: trackId, fileId, mimeType: "audio/mpeg" }));
    const r = await fetch(`${base}/api/tracks/${trackId}/audio`, { headers: { ...bearer(), Range: "bytes=5-14" } });
    assert.equal(r.status, 206);
    assert.equal(r.headers.get("content-range"), `bytes 5-14/${audio.length}`);
    assert.deepEqual(Buffer.from(await r.arrayBuffer()), audio.subarray(5, 15));
  });

  test("416 pour une plage hors du fichier", async () => {
    const fileId = await seed(silentMp3(1));
    mock.method(Track, "findOne", () => query({ id: trackId, fileId, mimeType: "audio/mpeg" }));
    const r = await fetch(`${base}/api/tracks/${trackId}/audio`, { headers: { ...bearer(), Range: "bytes=99999-" } });
    assert.equal(r.status, 416);
  });

  test("404 si le fichier n'est pas dans GridFS (piste non migrée)", async () => {
    mock.method(Track, "findOne", () => query({ id: trackId, mimeType: "audio/mpeg" }));
    const r = await fetch(`${base}/api/tracks/${trackId}/audio`, { headers: bearer() });
    assert.equal(r.status, 404);
    assert.equal((await r.json()).message, "Fichier audio indisponible");
  });

  test("404 si la piste est inconnue", async () => {
    mock.method(Track, "findOne", () => query(null));
    const r = await fetch(`${base}/api/tracks/${trackId}/audio`, { headers: bearer() });
    assert.equal(r.status, 404);
  });
});

describe("DELETE /api/tracks/:id", () => {
  // Sans ce mock, Listen.deleteMany attendrait une connexion MongoDB.
  let deleteListens;
  beforeEach(() => {
    deleteListens = mock.method(Listen, "deleteMany", async () => ({ deletedCount: 2 }));
    mock.method(Lyrics, "deleteMany", async () => ({ deletedCount: 1 }));
  });

  test("204 et suppression des paroles de la piste", async () => {
    const _id = new mongoose.Types.ObjectId(trackId);
    mock.method(Track, "findOneAndDelete", () => query({ _id, id: trackId }));
    const r = await fetch(`${base}/api/tracks/${trackId}`, { method: "DELETE", headers: bearer() });
    assert.equal(r.status, 204);
    assert.deepEqual(Lyrics.deleteMany.mock.calls[0].arguments[0], { trackId: _id });
  });

  test("204 et suppression de l'historique d'écoute de la piste", async () => {
    const _id = new mongoose.Types.ObjectId(trackId);
    mock.method(Track, "findOneAndDelete", () => query({ _id, id: trackId }));
    const r = await fetch(`${base}/api/tracks/${trackId}`, { method: "DELETE", headers: bearer() });
    assert.equal(r.status, 204);
    assert.deepEqual(deleteListens.mock.calls[0].arguments[0], { trackId: _id });
  });

  test("204 même si l'historique d'écoute ne peut pas être supprimé", async () => {
    deleteListens.mock.mockImplementation(async () => {
      throw new Error("MongoDB indisponible");
    });
    mock.method(Track, "findOneAndDelete", () => query({ _id: new mongoose.Types.ObjectId(trackId), id: trackId }));
    const r = await fetch(`${base}/api/tracks/${trackId}`, { method: "DELETE", headers: bearer() });
    assert.equal(r.status, 204);
  });

  test("204 et suppression de l'audio et de la pochette", async () => {
    const fileId = await seed("x");
    const coverFileId = await seed("x", "image/png");
    const remove = mock.method(Track, "findOneAndDelete", () =>
      query({ id: trackId, fileId, coverFileId }),
    );

    const r = await fetch(`${base}/api/tracks/${trackId}`, { method: "DELETE", headers: bearer() });
    assert.equal(r.status, 204);
    assert.deepEqual(remove.mock.calls[0].arguments[0], { _id: trackId, ownerId: userId });
    assert.equal(storage.files.size, 0);
  });

  test("204 et suppression de la voix extraite", async () => {
    const fileId = await seed("x");
    const vocalsFileId = await seed("voix");
    mock.method(Track, "findOneAndDelete", () => query({ id: trackId, fileId, vocalsFileId }));
    const r = await fetch(`${base}/api/tracks/${trackId}`, { method: "DELETE", headers: bearer() });
    assert.equal(r.status, 204);
    assert.equal(storage.files.size, 0);
  });

  test("204 pour une piste sans fichier GridFS (créée avant la migration)", async () => {
    mock.method(Track, "findOneAndDelete", () => query({ id: trackId }));
    const r = await fetch(`${base}/api/tracks/${trackId}`, { method: "DELETE", headers: bearer() });
    assert.equal(r.status, 204);
  });

  test("500 si le fichier audio ne peut pas être supprimé", async () => {
    mock.method(Track, "findOneAndDelete", () =>
      query({ id: trackId, fileId: new mongoose.Types.ObjectId() }),
    );
    const r = await fetch(`${base}/api/tracks/${trackId}`, { method: "DELETE", headers: bearer() });
    assert.equal(r.status, 500);
  });

  test("404 si la piste est inconnue ou l'identifiant invalide", async () => {
    mock.method(Track, "findOneAndDelete", () => query(null));
    let r = await fetch(`${base}/api/tracks/${trackId}`, { method: "DELETE", headers: bearer() });
    assert.equal(r.status, 404);
    r = await fetch(`${base}/api/tracks/nope`, { method: "DELETE", headers: bearer() });
    assert.equal(r.status, 404);
  });
});

describe("POST /api/tracks/:id/vocals", () => {
  /** Piste Mongoose en cours de séparation, telle que renvoyée par findOneAndUpdate. */
  const processingTrack = (fileId) =>
    new Track({
      _id: trackId,
      ownerId: userId,
      title: "One",
      originalName: "one.mp3",
      fileId,
      mimeType: "audio/mpeg",
      size: 10,
      vocalsStatus: "processing",
    });
  /** Attend la fin des tâches de fond lancées par la route. */
  const jobs = () => Promise.all(app.locals.vocalsJobs);

  test("202 tout de suite, puis la voix est enregistrée et la piste passe à ready", async () => {
    const fileId = await seed("mix");
    const start = mock.method(Track, "findOneAndUpdate", () => query(processingTrack(fileId)));
    const vocals = mock.method(separator, "vocals", async () => Buffer.from("voix"));

    const r = await fetch(`${base}/api/tracks/${trackId}/vocals`, { method: "POST", headers: bearer() });
    assert.equal(r.status, 202);
    assert.equal((await r.json()).vocalsStatus, "processing");
    // La première mise à jour ne vise que la piste de l'utilisateur, si elle n'est pas déjà traitée.
    assert.deepEqual(start.mock.calls[0].arguments[0], {
      _id: trackId,
      ownerId: userId,
      vocalsStatus: { $nin: ["processing", "ready"] },
    });

    await jobs();
    assert.equal(vocals.mock.calls[0].arguments[0].toString(), "mix");
    assert.equal(vocals.mock.calls[0].arguments[1], "audio/mpeg");
    const [, ready] = start.mock.calls.map((call) => call.arguments[1].$set);
    assert.equal(ready.vocalsStatus, "ready");
    assert.equal(stored(ready.vocalsFileId).toString(), "voix");
  });

  test("passe à failed si Demucs échoue, sans fichier orphelin", async () => {
    const fileId = await seed("mix");
    mock.method(Track, "findOneAndUpdate", () => query(processingTrack(fileId)));
    mock.method(separator, "vocals", async () => {
      throw new Error("Demucs a échoué");
    });
    const failed = mock.method(Track, "updateOne", () => query({}));

    const r = await fetch(`${base}/api/tracks/${trackId}/vocals`, { method: "POST", headers: bearer() });
    assert.equal(r.status, 202);
    await jobs();
    assert.deepEqual(failed.mock.calls[0].arguments[1], { $set: { vocalsStatus: "failed" } });
    assert.equal(storage.files.size, 1);
  });

  test("supprime la voix si la piste a été supprimée pendant la séparation", async () => {
    const fileId = await seed("mix");
    let calls = 0;
    mock.method(Track, "findOneAndUpdate", () => query(calls++ === 0 ? processingTrack(fileId) : null));

    await fetch(`${base}/api/tracks/${trackId}/vocals`, { method: "POST", headers: bearer() });
    await jobs();
    assert.deepEqual([...storage.files.keys()], [String(fileId)]);
  });

  test("409 si la séparation est déjà en cours ou terminée", async () => {
    mock.method(Track, "findOneAndUpdate", () => query(null));
    const findOne = mock.method(Track, "findOne", () => query({ id: trackId, vocalsStatus: "processing" }));
    let r = await fetch(`${base}/api/tracks/${trackId}/vocals`, { method: "POST", headers: bearer() });
    assert.equal(r.status, 409);
    assert.equal((await r.json()).message, "Séparation déjà en cours");

    findOne.mock.mockImplementation(() => query({ id: trackId, vocalsStatus: "ready" }));
    r = await fetch(`${base}/api/tracks/${trackId}/vocals`, { method: "POST", headers: bearer() });
    assert.equal(r.status, 409);
    assert.equal((await r.json()).message, "La voix a déjà été extraite");
    assert.equal(app.locals.vocalsJobs.size, 0);
  });

  test("404 si la piste est inconnue ou n'appartient pas à l'utilisateur", async () => {
    mock.method(Track, "findOneAndUpdate", () => query(null));
    const findOne = mock.method(Track, "findOne", () => query(null));
    const r = await fetch(`${base}/api/tracks/${trackId}/vocals`, { method: "POST", headers: bearer() });
    assert.equal(r.status, 404);
    assert.deepEqual(findOne.mock.calls[0].arguments[0], { _id: trackId, ownerId: userId });
  });

  test("401 sans token et 404 pour un identifiant mal formé", async () => {
    let r = await fetch(`${base}/api/tracks/${trackId}/vocals`, { method: "POST" });
    assert.equal(r.status, 401);
    r = await fetch(`${base}/api/tracks/nope/vocals`, { method: "POST", headers: bearer() });
    assert.equal(r.status, 404);
  });
});

describe("GET /api/tracks/:id/vocals", () => {
  test("200 avec la voix en MP3", async () => {
    const vocalsFileId = await seed("voix");
    mock.method(Track, "findOne", () => query({ id: trackId, vocalsFileId }));
    const r = await fetch(`${base}/api/tracks/${trackId}/vocals`, { headers: bearer() });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("content-type"), "audio/mpeg");
    assert.equal(Buffer.from(await r.arrayBuffer()).toString(), "voix");
  });

  test("206 pour une requête Range", async () => {
    const vocalsFileId = await seed("voix isolée");
    mock.method(Track, "findOne", () => query({ id: trackId, vocalsFileId }));
    const r = await fetch(`${base}/api/tracks/${trackId}/vocals`, { headers: { ...bearer(), Range: "bytes=0-3" } });
    assert.equal(r.status, 206);
    assert.equal(Buffer.from(await r.arrayBuffer()).toString(), "voix");
  });

  test("404 si la voix n'a pas été extraite ou si la piste est inconnue", async () => {
    const findOne = mock.method(Track, "findOne", () => query({ id: trackId }));
    let r = await fetch(`${base}/api/tracks/${trackId}/vocals`, { headers: bearer() });
    assert.equal(r.status, 404);
    assert.equal((await r.json()).message, "Voix non extraite");

    findOne.mock.mockImplementation(() => query(null));
    r = await fetch(`${base}/api/tracks/${trackId}/vocals`, { headers: bearer() });
    assert.equal(r.status, 404);
    assert.equal((await r.json()).message, "Piste inconnue");
  });
});

describe("DELETE /api/tracks/:id/vocals", () => {
  test("204, supprime le fichier et remet le statut à none", async () => {
    const vocalsFileId = await seed("voix");
    const update = mock.method(Track, "findOneAndUpdate", () => query({ id: trackId, vocalsFileId }));
    const r = await fetch(`${base}/api/tracks/${trackId}/vocals`, { method: "DELETE", headers: bearer() });
    assert.equal(r.status, 204);
    assert.equal(storage.files.size, 0);
    assert.deepEqual(update.mock.calls[0].arguments[0], {
      _id: trackId,
      ownerId: userId,
      vocalsStatus: { $ne: "processing" },
    });
    assert.deepEqual(update.mock.calls[0].arguments[1], {
      $set: { vocalsStatus: "none" },
      $unset: { vocalsFileId: 1 },
    });
  });

  test("409 pendant une séparation, 404 si la piste est inconnue", async () => {
    mock.method(Track, "findOneAndUpdate", () => query(null));
    const exists = mock.method(Track, "exists", () => query({ _id: trackId }));
    let r = await fetch(`${base}/api/tracks/${trackId}/vocals`, { method: "DELETE", headers: bearer() });
    assert.equal(r.status, 409);

    exists.mock.mockImplementation(() => query(null));
    r = await fetch(`${base}/api/tracks/${trackId}/vocals`, { method: "DELETE", headers: bearer() });
    assert.equal(r.status, 404);
  });
});

describe("POST /api/tracks/:id/listens", () => {
  const listen = (body, id = trackId, headers = bearer()) =>
    fetch(`${base}/api/tracks/${id}/listens`, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

  test("201 : enregistre la durée et la date de début envoyées", async () => {
    const exists = mock.method(Track, "exists", async () => ({ _id: trackId }));
    const create = mock.method(Listen, "create", async (data) => new Listen(data));
    const startedAt = new Date(Date.now() - 60_000).toISOString();

    const r = await listen({ seconds: 42, startedAt });
    assert.equal(r.status, 201);
    const body = await r.json();
    assert.equal(body.seconds, 42);
    assert.equal(body.trackId, trackId);
    assert.equal(body.startedAt, startedAt);
    assert.equal(body.continued, false);
    assert.deepEqual(exists.mock.calls[0].arguments[0], { _id: trackId, ownerId: userId });
    assert.equal(String(create.mock.calls[0].arguments[0].ownerId), userId);
  });

  test("201 : enregistre la suite d'une écoute", async () => {
    mock.method(Track, "exists", async () => ({ _id: trackId }));
    mock.method(Listen, "create", async (data) => new Listen(data));
    const r = await listen({ seconds: 30, continued: true });
    assert.equal(r.status, 201);
    assert.equal((await r.json()).continued, true);
  });

  test("400 si continued n'est pas un booléen", async () => {
    mock.method(Track, "exists", async () => ({ _id: trackId }));
    assert.equal((await listen({ seconds: 30, continued: "yes" })).status, 400);
  });

  test("201 : une date future est remplacée par maintenant moins la durée", async () => {
    mock.method(Track, "exists", async () => ({ _id: trackId }));
    const create = mock.method(Listen, "create", async (data) => new Listen(data));
    const before = Date.now();
    const r = await listen({ seconds: 30, startedAt: "2999-01-01T00:00:00Z" });
    assert.equal(r.status, 201);
    const startedAt = create.mock.calls[0].arguments[0].startedAt.getTime();
    assert.ok(startedAt <= Date.now() - 30_000 && startedAt >= before - 31_000);
  });

  test("400 pour une durée absente, décimale, nulle ou trop longue", async () => {
    const exists = mock.method(Track, "exists", async () => ({ _id: trackId }));
    for (const seconds of [undefined, "42", 1.5, 0, 6 * 3600 + 1]) {
      const r = await listen({ seconds });
      assert.equal(r.status, 400, `seconds=${seconds}`);
    }
    assert.equal(exists.mock.callCount(), 0);
  });

  test("404 si la piste n'appartient pas à l'utilisateur ou si l'identifiant est invalide", async () => {
    mock.method(Track, "exists", async () => null);
    const create = mock.method(Listen, "create", async () => assert.fail("ne doit pas être appelé"));
    assert.equal((await listen({ seconds: 10 })).status, 404);
    assert.equal((await listen({ seconds: 10 }, "nope")).status, 404);
    assert.equal(create.mock.callCount(), 0);
  });

  test("401 sans token", async () => {
    assert.equal((await listen({ seconds: 10 }, trackId, {})).status, 401);
  });
});

describe("GET /api/users/me/stats", () => {
  const stats = (query = "", headers = bearer()) => fetch(`${base}/api/users/me/stats${query}`, { headers });

  test("200 : combine écoutes et bibliothèque dans le fuseau demandé", async () => {
    const listening = mock.method(Listen, "aggregate", async () => [
      {
        totals: [{ seconds: 5400, plays: 4 }],
        days: [{ _id: "2026-01-01", seconds: 5400 }],
        hours: [{ _id: 21, seconds: 5400 }],
        tracks: [],
        artists: [{ _id: "Miles Davis", seconds: 5400, plays: 4 }],
      },
    ]);
    const library = mock.method(Track, "aggregate", async () => [
      { totals: [{ tracks: 3, duration: 600, size: 99 }], artists: [{ _id: "Miles Davis", tracks: 3 }] },
    ]);

    const r = await stats("?tz=Europe/Paris");
    assert.equal(r.status, 200);
    const body = await r.json();
    assert.equal(body.timeZone, "Europe/Paris");
    assert.equal(body.listening.totalSeconds, 5400);
    assert.equal(body.listening.hours[21], 5400);
    assert.deepEqual(body.listening.topArtists, [{ artist: "Miles Davis", seconds: 5400, plays: 4 }]);
    assert.equal(body.library.tracks, 3);

    // Chaque agrégation ne lit que les données de l'utilisateur du token.
    const listenMatch = listening.mock.calls[0].arguments[0][0].$match.ownerId;
    const libraryMatch = library.mock.calls[0].arguments[0][0].$match.ownerId;
    assert.equal(String(listenMatch), userId);
    assert.equal(String(libraryMatch), userId);
  });

  test("UTC par défaut", async () => {
    mock.method(Listen, "aggregate", async () => [{}]);
    mock.method(Track, "aggregate", async () => [{}]);
    const r = await stats();
    assert.equal(r.status, 200);
    assert.equal((await r.json()).timeZone, "UTC");
  });

  test("400 pour un fuseau horaire inconnu, sans requête MongoDB", async () => {
    const aggregate = mock.method(Listen, "aggregate", async () => [{}]);
    const r = await stats("?tz=Mars/Olympus");
    assert.equal(r.status, 400);
    assert.equal(aggregate.mock.callCount(), 0);
  });

  test("401 sans token", async () => {
    assert.equal((await stats("", {})).status, 401);
  });
});

describe("/api/tracks/:id/lyrics", () => {
  const url = (id = trackId) => `${base}/api/tracks/${id}/lyrics`;
  const trackDoc = { _id: new mongoose.Types.ObjectId(trackId), title: "Macaroni", artist: "Leto", duration: 223 };
  const found = { lrclibId: 42, instrumental: false, synced: "[00:09.91] La rue", plain: "La rue" };
  /** Simule findOneAndUpdate(upsert) : renvoie le document tel qu'il serait enregistré. */
  const upsert = () =>
    mock.method(Lyrics, "findOneAndUpdate", (_filter, update) => query({ ...update.$set, updatedAt: new Date() }));
  const put = (body, id = trackId) =>
    fetch(url(id), { method: "PUT", headers: { ...bearer(), "Content-Type": "application/json" }, body: JSON.stringify(body) });

  describe("GET", () => {
    test("premier appel : cherche dans LRCLIB et met en cache", async () => {
      const findTrack = mock.method(Track, "findOne", () => query(trackDoc));
      mock.method(Lyrics, "findOne", () => query(null));
      const find = mock.method(lyricsProvider, "find", async () => found);
      const save = upsert();

      const r = await fetch(url(), { headers: bearer() });
      assert.equal(r.status, 200);
      const body = await r.json();
      assert.equal(body.source, "lrclib");
      assert.equal(body.synced, "[00:09.91] La rue");
      assert.equal(body.instrumental, false);
      assert.deepEqual(findTrack.mock.calls[0].arguments[0], { _id: trackId, ownerId: userId });
      assert.equal(find.mock.calls[0].arguments[0].title, "Macaroni");
      const [filter, update, options] = save.mock.calls[0].arguments;
      assert.deepEqual(filter, { trackId: trackDoc._id });
      assert.equal(update.$set.lrclibId, 42);
      assert.equal(String(update.$set.ownerId), userId);
      assert.equal(options.upsert, true);
    });

    test("en cache : LRCLIB n'est pas appelé", async () => {
      mock.method(Track, "findOne", () => query(trackDoc));
      mock.method(Lyrics, "findOne", () => query({ source: "manual", plain: "Mes paroles", updatedAt: new Date() }));
      const find = mock.method(lyricsProvider, "find", async () => found);
      const body = await (await fetch(url(), { headers: bearer() })).json();
      assert.equal(body.source, "manual");
      assert.equal(body.synced, null);
      assert.equal(body.plain, "Mes paroles");
      assert.equal(body.instrumental, false);
      assert.equal(find.mock.callCount(), 0);
    });

    test("rien trouvé : mis en cache comme « none »", async () => {
      mock.method(Track, "findOne", () => query(trackDoc));
      mock.method(Lyrics, "findOne", () => query(null));
      mock.method(lyricsProvider, "find", async () => null);
      const save = upsert();
      const body = await (await fetch(url(), { headers: bearer() })).json();
      assert.equal(body.source, "none");
      assert.equal(body.synced, null);
      assert.equal(save.mock.calls[0].arguments[1].$set.source, "none");
    });

    test("une absence vieille de plus de 7 jours est recherchée de nouveau", async () => {
      mock.method(Track, "findOne", () => query(trackDoc));
      mock.method(Lyrics, "findOne", () => query({ source: "none", updatedAt: new Date(Date.now() - 8 * 24 * 3600 * 1000) }));
      const find = mock.method(lyricsProvider, "find", async () => found);
      upsert();
      const body = await (await fetch(url(), { headers: bearer() })).json();
      assert.equal(find.mock.callCount(), 1);
      assert.equal(body.source, "lrclib");
    });

    test("LRCLIB indisponible : 502, ou 503 s'il limite les requêtes, sans rien mettre en cache", async () => {
      mock.method(Track, "findOne", () => query(trackDoc));
      mock.method(Lyrics, "findOne", () => query(null));
      const save = upsert();
      const find = mock.method(lyricsProvider, "find", async () => {
        throw new LyricsUnavailableError("injoignable");
      });
      assert.equal((await fetch(url(), { headers: bearer() })).status, 502);
      find.mock.mockImplementation(async () => {
        throw new LyricsUnavailableError("429", { rateLimited: true });
      });
      assert.equal((await fetch(url(), { headers: bearer() })).status, 503);
      assert.equal(save.mock.callCount(), 0);
    });

    test("LRCLIB indisponible mais ancienne absence en cache : 200 avec le cache", async () => {
      mock.method(Track, "findOne", () => query(trackDoc));
      mock.method(Lyrics, "findOne", () => query({ source: "none", updatedAt: new Date(0) }));
      mock.method(lyricsProvider, "find", async () => {
        throw new LyricsUnavailableError("injoignable");
      });
      const r = await fetch(url(), { headers: bearer() });
      assert.equal(r.status, 200);
      assert.equal((await r.json()).source, "none");
    });

    test("404 pour une piste inconnue ou un identifiant invalide, 401 sans token", async () => {
      mock.method(Track, "findOne", () => query(null));
      assert.equal((await fetch(url(), { headers: bearer() })).status, 404);
      assert.equal((await fetch(url("nope"), { headers: bearer() })).status, 404);
      assert.equal((await fetch(url())).status, 401);
    });
  });

  describe("PUT", () => {
    test("enregistre des paroles synchronisées et en déduit le texte simple", async () => {
      mock.method(Track, "exists", async () => ({ _id: trackId }));
      const save = upsert();
      const r = await put({ synced: "  [00:01.00] Bonjour\n[00:03.50] Salut  " });
      assert.equal(r.status, 200);
      const body = await r.json();
      assert.equal(body.source, "manual");
      assert.equal(body.synced, "[00:01.00] Bonjour\n[00:03.50] Salut");
      assert.equal(body.plain, "Bonjour\nSalut");
      assert.equal(save.mock.calls[0].arguments[0].trackId, trackId);
    });

    test("texte simple seul, ou instrumental (le texte est alors ignoré)", async () => {
      mock.method(Track, "exists", async () => ({ _id: trackId }));
      upsert();
      let body = await (await put({ plain: "Juste le texte" })).json();
      assert.deepEqual([body.synced, body.plain, body.instrumental], [null, "Juste le texte", false]);
      body = await (await put({ plain: "ignoré", instrumental: true })).json();
      assert.deepEqual([body.synced, body.plain, body.instrumental], [null, null, true]);
    });

    test("400 : vide, sans horodatage, mauvais types ou trop long", async () => {
      const exists = mock.method(Track, "exists", async () => ({ _id: trackId }));
      for (const body of [
        {},
        { plain: "   " },
        { synced: "Pas d'horodatage" },
        { synced: 42 },
        { plain: ["a"] },
        { plain: "a", instrumental: "oui" },
        { plain: "a".repeat(100_001) },
      ]) {
        assert.equal((await put(body)).status, 400, JSON.stringify(body).slice(0, 60));
      }
      assert.equal(exists.mock.callCount(), 0);
    });

    test("404 si la piste n'appartient pas à l'utilisateur", async () => {
      mock.method(Track, "exists", async () => null);
      const save = upsert();
      assert.equal((await put({ plain: "x" })).status, 404);
      assert.equal(save.mock.callCount(), 0);
    });
  });

  describe("DELETE", () => {
    test("204 : oublie les paroles pour relancer la recherche", async () => {
      mock.method(Track, "exists", async () => ({ _id: trackId }));
      const remove = mock.method(Lyrics, "deleteOne", async () => ({ deletedCount: 1 }));
      const r = await fetch(url(), { method: "DELETE", headers: bearer() });
      assert.equal(r.status, 204);
      assert.deepEqual(remove.mock.calls[0].arguments[0], { trackId });
    });

    test("404 si la piste est inconnue", async () => {
      mock.method(Track, "exists", async () => null);
      assert.equal((await fetch(url(), { method: "DELETE", headers: bearer() })).status, 404);
    });
  });
});
