import test, { describe } from "node:test";
import assert from "node:assert/strict";
import { chunkRange, createByteCache, segments, sliceChunk } from "../src/storage.js";

/*
 * Fonctions de découpage et de cache utilisées par la lecture GridFS. La
 * lecture elle-même demande MongoDB : elle a été mesurée sur Atlas
 * (premier octet en ≈ 0,1 s au lieu d'attendre tout le fichier).
 */

describe("chunkRange / sliceChunk", () => {
  const size = 10;
  /** Reconstitue les octets [start, end[ d'un fichier de `length` octets découpé en morceaux de 10. */
  const read = (length, start, end) => {
    const file = Buffer.from(Array.from({ length }, (_, i) => i));
    const { first, last } = chunkRange(start, end, size);
    const parts = [];
    for (let n = first; n <= last; n++) parts.push(sliceChunk(file.subarray(n * size, (n + 1) * size), n, size, start, end));
    return [...Buffer.concat(parts)];
  };

  test("fichier entier, plage au milieu, plage dans un seul morceau", () => {
    assert.deepEqual(read(25, 0, 25), Array.from({ length: 25 }, (_, i) => i));
    assert.deepEqual(read(25, 8, 13), [8, 9, 10, 11, 12]);
    assert.deepEqual(read(25, 21, 23), [21, 22]);
    assert.deepEqual(chunkRange(10, 20, size), { first: 1, last: 1 });
  });
});

describe("segments", () => {
  test("1 morceau, puis 4, puis le reste", () => {
    assert.deepEqual(segments(0, 19), [[0, 0], [1, 4], [5, 19]]);
  });

  test("petits fichiers et plages qui commencent plus loin", () => {
    assert.deepEqual(segments(0, 0), [[0, 0]]);
    assert.deepEqual(segments(0, 2), [[0, 0], [1, 2]]);
    assert.deepEqual(segments(7, 9), [[7, 7], [8, 9]]);
  });
});

describe("createByteCache", () => {
  const buffer = (bytes) => Buffer.alloc(bytes);

  test("retire les fichiers les moins récemment lus au-delà de la taille maximale", () => {
    const cache = createByteCache(10);
    cache.set("a", buffer(4));
    cache.set("b", buffer(4));
    cache.get("a"); // "a" devient le plus récent
    cache.set("c", buffer(4));
    assert.ok(cache.get("a"));
    assert.equal(cache.get("b"), undefined);
    assert.ok(cache.get("c"));
    assert.equal(cache.size, 8);
  });

  test("remplace une entrée, la supprime, et ignore un fichier plus gros que le cache", () => {
    const cache = createByteCache(10);
    cache.set("a", buffer(4));
    cache.set("a", buffer(6));
    assert.equal(cache.size, 6);
    cache.delete("a");
    assert.equal(cache.size, 0);
    cache.set("big", buffer(11));
    assert.equal(cache.get("big"), undefined);
  });
});
