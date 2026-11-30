import mongoose from "mongoose";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

/*
 * Les octets des fichiers (audio et pochettes) sont stockés dans MongoDB avec
 * GridFS, et non plus sur le disque du serveur : ainsi, tous les backends
 * connectés à la même base Atlas peuvent lire les fichiers des autres.
 * GridFS découpe chaque fichier en morceaux de 255 Ko (collection
 * <bucket>.chunks) et garde sa description dans <bucket>.files.
 * Documentation : https://www.mongodb.com/docs/drivers/node/current/crud/gridfs/
 *
 * Le stockage expose quatre fonctions, ce qui permet aux tests de le
 * remplacer par une version en mémoire (createApp({ storage })).
 */

/*
 * Lecture progressive : openDownloadStream() de GridFS demande tous les
 * morceaux en un seul lot (jusqu'à 16 Mo) et n'envoie rien avant d'avoir tout
 * reçu d'Atlas (4 s en médiane pour un MP3 de 5 Mo, jusqu'à 12 s mesurées).
 * Le fichier est donc lu en trois requêtes : 1 morceau (≈ 10 s de musique,
 * reçu en ≈ 0,2 s), puis 4, puis le reste en un lot. La lecture démarre
 * aussitôt, pour un temps total identique.
 */
export const CHUNK_SEGMENTS = [1, 4, Infinity];

/** Découpe les morceaux first..last en segments successifs [from, to] de tailles `sizes`. */
export function segments(first, last, sizes = CHUNK_SEGMENTS) {
  const result = [];
  let from = first;
  for (const size of sizes) {
    if (from > last) break;
    const to = Math.min(last, from + size - 1);
    result.push([from, to]);
    from = to + 1;
  }
  return result;
}

/*
 * Cache mémoire des fichiers lus en entier : une deuxième écoute, la forme
 * d'onde ou le remix ne repassent pas par Atlas. Les moins récemment lus sont
 * retirés au-delà de STORAGE_CACHE_MB (100 Mo par défaut).
 */
const DEFAULT_CACHE_BYTES = (Number(process.env.STORAGE_CACHE_MB) || 100) * 1024 * 1024;
const MAX_CACHED_FILE = 30 * 1024 * 1024;

/** Cache LRU de Buffers borné en octets (Map garde l'ordre d'insertion). */
export function createByteCache(maxBytes = DEFAULT_CACHE_BYTES) {
  const entries = new Map();
  let bytes = 0;

  return {
    get size() {
      return bytes;
    },
    get(key) {
      const value = entries.get(key);
      if (!value) return undefined;
      // Remis en fin de Map : c'est maintenant le plus récent.
      entries.delete(key);
      entries.set(key, value);
      return value;
    },
    set(key, buffer) {
      if (buffer.length > maxBytes) return;
      this.delete(key);
      entries.set(key, buffer);
      bytes += buffer.length;
      for (const [oldKey, oldValue] of entries) {
        if (bytes <= maxBytes) break;
        entries.delete(oldKey);
        bytes -= oldValue.length;
      }
    },
    delete(key) {
      const value = entries.get(key);
      if (!value) return;
      entries.delete(key);
      bytes -= value.length;
    },
  };
}

/**
 * Morceaux GridFS à lire pour les octets [start, end[ (end exclusif) d'un
 * fichier découpé en morceaux de chunkSize octets.
 */
export function chunkRange(start, end, chunkSize) {
  return { first: Math.floor(start / chunkSize), last: Math.floor((end - 1) / chunkSize) };
}

/** Partie du morceau n qui appartient à l'intervalle [start, end[. */
export function sliceChunk(data, n, chunkSize, start, end) {
  const offset = n * chunkSize;
  return data.subarray(Math.max(0, start - offset), Math.min(data.length, end - offset));
}

export function createGridFsStorage(bucketName = "uploads", { cache = createByteCache() } = {}) {
  // Le bucket est créé à la demande : server.js ouvre la connexion MongoDB
  // avant d'accepter la première requête.
  const bucket = () =>
    new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName });
  const collection = (suffix) => mongoose.connection.db.collection(`${bucketName}.${suffix}`);

  /** Lit les octets [start, end[ morceau par morceau ; garde le fichier en cache s'il est lu en entier. */
  async function* read(id, start, end) {
    const file = await collection("files").findOne({ _id: id });
    if (!file) {
      const error = new Error(`FileNotFound: file ${id} was not found`);
      error.code = "ENOENT";
      throw error;
    }
    const stop = Math.min(end ?? file.length, file.length);
    if (start >= stop) return;

    const whole = start === 0 && stop === file.length && file.length <= MAX_CACHED_FILE;
    const parts = [];
    const { first, last } = chunkRange(start, stop, file.chunkSize);
    let expected = first;
    for (const [from, to] of segments(first, last)) {
      const cursor = collection("chunks").find(
        { files_id: file._id, n: { $gte: from, $lte: to } },
        { sort: { n: 1 } },
      );
      for await (const chunk of cursor) {
        if (chunk.n !== expected) throw new Error(`ChunkIsMissing: chunk ${expected} of file ${id}`);
        expected += 1;
        const view = chunk.data.buffer;
        const data = Buffer.from(view.buffer, view.byteOffset, view.byteLength);
        const part = sliceChunk(data, chunk.n, file.chunkSize, start, stop);
        if (whole) parts.push(part);
        yield part;
      }
    }
    if (expected !== last + 1) throw new Error(`ChunkIsMissing: chunk ${expected} of file ${id}`);
    if (whole) {
      cache.set(String(id), Buffer.concat(parts));
      console.log(`[storage] Fichier gardé en cache : ${id} (${Math.round(cache.size / 1024 / 1024)} Mo en cache)`);
    }
  }

  return {
    /** Enregistre un Buffer et retourne l'identifiant GridFS du fichier. */
    async save(buffer, { filename, contentType }) {
      const upload = bucket().openUploadStream(filename, {
        metadata: { contentType },
      });
      await pipeline(Readable.from([buffer]), upload);
      console.log(`[storage] Fichier enregistré dans GridFS : ${upload.id}`);
      return upload.id;
    },

    /** Retourne la taille du fichier, ou null s'il n'existe pas. */
    async info(id) {
      const cached = cache.get(String(id));
      if (cached) return { length: cached.length };
      const [file] = await bucket().find({ _id: id }).limit(1).toArray();
      return file ? { length: file.length } : null;
    },

    /** Ouvre un flux de lecture ; `end` est exclusif, comme dans GridFS. */
    stream(id, { start = 0, end } = {}) {
      const cached = cache.get(String(id));
      if (cached) return Readable.from([cached.subarray(start, end ?? cached.length)]);
      return Readable.from(read(id, start, end));
    },

    /** Supprime le fichier ; lève une erreur s'il n'existe pas. */
    async remove(id) {
      cache.delete(String(id));
      await bucket().delete(id);
      console.log(`[storage] Fichier supprimé de GridFS : ${id}`);
    },
  };
}
