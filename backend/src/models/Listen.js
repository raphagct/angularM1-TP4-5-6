import mongoose from "mongoose";

/** Durée maximale d'une session d'écoute enregistrée en une fois (6 h). */
export const MAX_LISTEN_SECONDS = 6 * 3600;

/*
 * Une session d'écoute : le frontend envoie le temps réellement passé à
 * écouter une piste (temps "horloge", indépendant de la vitesse de lecture).
 * Ces documents alimentent les statistiques du profil. Ils sont supprimés
 * avec la piste.
 */
const schema = new mongoose.Schema(
  {
    ownerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    trackId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Track",
      required: true,
      index: true,
    },
    // Début de la session : sert à la répartition par jour et par heure.
    startedAt: { type: Date, required: true },
    seconds: { type: Number, required: true, min: 1, max: MAX_LISTEN_SECONDS },
    // Le lecteur envoie le temps par morceaux de 30 s : seul le premier morceau
    // d'une écoute compte comme une écoute ("plays" dans les statistiques).
    continued: { type: Boolean, default: false },
  },
  { timestamps: true },
);

// Les statistiques lisent toutes les écoutes d'un utilisateur.
schema.index({ ownerId: 1, startedAt: -1 });

schema.methods.toPublic = function () {
  return {
    id: this.id,
    trackId: String(this.trackId),
    startedAt: this.startedAt,
    seconds: this.seconds,
    continued: this.continued,
  };
};

export const Listen = mongoose.model("Listen", schema);
