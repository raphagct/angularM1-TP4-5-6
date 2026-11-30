import mongoose from "mongoose";
import { MAX_LYRICS_LENGTH } from "../lyrics.js";

/*
 * Paroles d'une piste, mises en cache pour ne pas interroger LRCLIB à chaque
 * lecture. source vaut "lrclib" (trouvées automatiquement), "manual" (saisies
 * par l'utilisateur) ou "none" (rien trouvé : la recherche est retentée après
 * NOT_FOUND_RETRY_MS, car LRCLIB s'enrichit avec le temps).
 */
export const NOT_FOUND_RETRY_MS = 7 * 24 * 3600 * 1000;

const schema = new mongoose.Schema(
  {
    ownerId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    trackId: { type: mongoose.Schema.Types.ObjectId, ref: "Track", required: true, unique: true },
    source: { type: String, enum: ["lrclib", "manual", "none"], required: true },
    // Texte LRC : une ligne "[mm:ss.xx] paroles" par vers.
    synced: { type: String, maxlength: MAX_LYRICS_LENGTH, default: null },
    plain: { type: String, maxlength: MAX_LYRICS_LENGTH, default: null },
    instrumental: { type: Boolean, default: false },
    lrclibId: { type: Number },
  },
  { timestamps: true },
);

/** Format renvoyé au frontend. */
schema.statics.publicFrom = function (doc) {
  return {
    source: doc.source,
    synced: doc.synced ?? null,
    plain: doc.plain ?? null,
    instrumental: Boolean(doc.instrumental),
    updatedAt: doc.updatedAt,
  };
};

export const Lyrics = mongoose.model("Lyrics", schema);
