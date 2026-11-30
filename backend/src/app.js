import express from "express";
import cors from "cors";
import multer from "multer";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import { User } from "./models/User.js";
import { Track } from "./models/Track.js";
import { Listen, MAX_LISTEN_SECONDS } from "./models/Listen.js";
import { buildStats, isValidTimeZone, libraryPipeline, listeningPipeline } from "./stats.js";
import { extractMetadata, pickText, IMAGE_EXTENSIONS } from "./metadata.js";
import { createGridFsStorage } from "./storage.js";
import { createDemucsSeparator } from "./separation.js";
import { Lyrics, NOT_FOUND_RETRY_MS } from "./models/Lyrics.js";
import {
  createLrclibProvider,
  hasTimestamps,
  LyricsUnavailableError,
  MAX_LYRICS_LENGTH,
  plainFromSynced,
} from "./lyrics.js";

// Les fichiers audio et les pochettes sont stockés dans MongoDB (GridFS) :
// tous les backends branchés sur la même base Atlas y ont accès.
// Le stockage peut être remplacé (tests) via createApp({ storage }).

// Ce secret reste côté serveur. Il ne doit jamais être copié dans Angular.
const SECRET = process.env.JWT_SECRET || "tp1-development-secret";

// La taille maximale d'un fichier audio est de 25 Mo. Les fichiers plus gros
// sont refusés par Multer avant d'être écrits sur le disque.
const MAX_FILE_SIZE = 25 * 1024 * 1024;

// Une pochette n'a pas besoin d'être aussi lourde qu'un fichier audio.
const MAX_COVER_SIZE = 5 * 1024 * 1024;

// Les types MIME autorisés correspondent aux formats demandés dans le sujet.
const allowed = new Set([
  "audio/mpeg",
  "audio/wav",
  "audio/x-wav",
  "audio/ogg",
  "audio/mp4",
  "audio/x-m4a",
]);

// Types d'image acceptés pour une pochette envoyée par l'utilisateur.
const allowedCovers = new Set(["image/jpeg", "image/png", "image/webp"]);

export const AUDIO_FORMAT_ERROR = "Format audio non accepté";
export const COVER_FORMAT_ERROR = "Format d'image non accepté";

/**
 * Crée un jeton JWT contenant uniquement l'identité nécessaire à l'API.
 * Le mot de passe n'est jamais placé dans le token. `sub` signifie subject
 * et contient l'identifiant MongoDB de l'utilisateur.
 */
function token(user) {
  console.log(`[auth] Création d'un token pour l'utilisateur ${user.id}`);
  return jwt.sign({ sub: user.id, email: user.email }, SECRET, {
    expiresIn: "2h",
  });
}

/** Middleware Express qui protège les routes privées. */
function auth(req, res, next) {
  const raw = req.headers.authorization;

  // Le token est transmis dans l'en-tête Authorization sous la forme
    // "Authorization: Bearer <token>". Le préfixe "Bearer " est obligatoire pour que
    // le middleware sache qu'il s'agit d'un JWT et non d'un autre type de jeton.
  if (!raw?.startsWith("Bearer ")) {
    console.warn(`[auth] Authorization absente pour ${req.method} ${req.path}`);
    return res.status(401).json({ message: "Authentification requise" });
  }

  try {
    // jwt.verify vérifie la signature et la date d'expiration du token.
    // On ne logue jamais sa valeur, car un JWT permettrait une usurpation.
    req.auth = jwt.verify(raw.slice(7), SECRET);
    console.log(`[auth] Token accepté pour ${req.auth.sub}`);
    next();
  } catch (error) {
    console.error("[auth] Token invalide ou expiré", error);
    return res.status(401).json({ message: "Jeton invalide ou expiré" });
  }
}

/*
 * Lien de lecture signé : un élément <audio> ne peut pas envoyer l'en-tête
 * Authorization, donc il ne pourrait lire l'audio qu'après l'avoir entièrement
 * téléchargé. Ce jeton, placé dans l'URL (?access=…), n'autorise que la
 * lecture de l'audio d'une seule piste, pendant 6 heures : le navigateur
 * peut alors lire le fichier en flux (requêtes Range) et démarrer tout de suite.
 */
const MEDIA_TOKEN_TTL = "6h";
const MEDIA_SCOPE = "audio";

function mediaToken(userId, trackId) {
  return jwt.sign({ sub: userId, tid: trackId, scope: MEDIA_SCOPE }, SECRET, { expiresIn: MEDIA_TOKEN_TTL });
}

/** Comme `auth`, mais accepte aussi un lien de lecture signé (?access=…) pour cette piste. */
function authOrMediaToken(req, res, next) {
  const access = req.query.access;
  if (access === undefined) return auth(req, res, next);
  try {
    if (typeof access !== "string") throw new Error("Jeton de lecture mal formé");
    const payload = jwt.verify(access, SECRET);
    if (payload.scope !== MEDIA_SCOPE || payload.tid !== req.params.id) {
      throw new Error("Jeton de lecture d'une autre piste");
    }
    req.auth = { sub: payload.sub };
    next();
  } catch (error) {
    console.warn(`[auth] Lien de lecture refusé pour ${req.path} : ${error.message}`);
    return res.status(401).json({ message: "Lien de lecture invalide ou expiré" });
  }
}

/** Retire les jetons des URL avant de les écrire dans les logs. */
export function redactUrl(url) {
  return url.replace(/([?&]access=)[^&]*/g, "$1***");
}

/** Middleware qui refuse un identifiant MongoDB mal formé avant toute requête. */
function validId(req, res, next) {
  if (!mongoose.isValidObjectId(req.params.id)) {
    console.warn(`[tracks] Identifiant invalide : ${req.params.id}`);
    return res.status(404).json({ message: "Piste inconnue" });
  }
  next();
}

/**
 * Envoie un flux GridFS dans la réponse HTTP. Une erreur avant le premier
 * octet (fichier absent de la base) passe au gestionnaire d'erreurs ; après,
 * la connexion est coupée car le statut HTTP est déjà parti.
 */
function sendStream(stream, res, next, label) {
  stream.on("error", (error) => {
    console.error(`[tracks] Erreur d'envoi ${label}`, error);
    if (!res.headersSent) return next(error);
    res.destroy(error);
  });
  stream.on("end", () => console.log(`[tracks] Envoi terminé : ${label}`));
  stream.pipe(res);
}

/**
 * Envoie un fichier audio GridFS de `length` octets en respectant l'en-tête
 * Range (lecture partielle, ex. pour avancer dans le morceau).
 */
function sendAudio(storage, req, res, next, { fileId, length, mimeType, label }) {
  res.type(mimeType);
  res.set("Accept-Ranges", "bytes");

  // req.range lit l'en-tête Range : -1 = plage impossible, -2 = en-tête mal formé.
  let start = 0;
  let end = length - 1;
  const ranges = req.range(length);
  if (ranges === -1) {
    res.set("Content-Range", `bytes */${length}`);
    return res.status(416).end();
  }
  if (Array.isArray(ranges) && ranges.type === "bytes") {
    ({ start, end } = ranges[0]);
    res.status(206).set("Content-Range", `bytes ${start}-${end}/${length}`);
  }
  res.set("Content-Length", String(end - start + 1));

  // Dans GridFS, `end` est exclusif, d'où le + 1.
  sendStream(storage.stream(fileId, { start, end: end + 1 }), res, next, label);
}

/** Lit entièrement un flux (fichier GridFS) dans un Buffer. */
async function readAll(stream) {
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  return Buffer.concat(chunks);
}

/*
 * Multer transforme une requête HTTP multipart/form-data en données exploitables
 * par Express et traite les fichiers envoyés par un formulaire HTML.
 * Documentation officielle : https://github.com/expressjs/multer
 *
 * memoryStorage garde le fichier dans un Buffer (file.buffer) : il est ensuite
 * copié dans GridFS par le handler, une fois les validations passées. La
 * limite de 25 Mo borne la mémoire utilisée par requête.
 */
function createUpload() {
  /*
   * limits.fileSize protège le serveur contre les fichiers trop volumineux.
   * fileFilter est appelé avant l'enregistrement : accepter le fichier appelle
   * callback(null, true), le refuser transmet une vraie Error à Express.
   */
  return multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_FILE_SIZE },
    fileFilter: (_request, file, callback) => {
      const accepted =
        file.fieldname === "cover" ? allowedCovers : allowed;
      if (accepted.has(file.mimetype)) {
        console.log(`[multer] Type accepté (${file.fieldname}) : ${file.mimetype}`);
        return callback(null, true);
      }

      const error = new Error(
        file.fieldname === "cover" ? COVER_FORMAT_ERROR : AUDIO_FORMAT_ERROR,
      );
      console.error(`[multer] Type refusé (${file.fieldname}) : ${file.mimetype}`, error);
      return callback(error);
    },
  });
}

/**
 * Construit l'application Express sans ouvrir de port.
 * Cette séparation permet au serveur réel et aux tests de créer la même
 * application. Le port est ouvert uniquement dans server.js.
 */
export function createApp({
  storage = createGridFsStorage(),
  separator = createDemucsSeparator(),
  lyricsProvider = createLrclibProvider(),
} = {}) {
  const upload = createUpload();
  const app = express();

  /** Supprime un fichier stocké en journalisant l'échec, sans interrompre la requête. */
  async function removeQuietly(id) {
    try {
      await storage.remove(id);
    } catch (error) {
      console.error(`[tracks] Impossible de supprimer le fichier ${id}`, error);
    }
  }

  /**
   * Tâche de fond lancée après la réponse 202 : extrait la voix avec Demucs,
   * l'enregistre dans GridFS puis passe la piste à "ready" (ou "failed").
   * Retourne une promesse qui ne rejette jamais : toute erreur est loguée.
   */
  async function extractVocals(track) {
    let vocalsFileId;
    try {
      const audio = await readAll(storage.stream(track.fileId));
      const vocals = await separator.vocals(audio, track.mimeType);
      vocalsFileId = await storage.save(vocals, {
        filename: "vocals.mp3",
        contentType: "audio/mpeg",
      });

      const updated = await Track.findOneAndUpdate(
        { _id: track._id, vocalsStatus: "processing" },
        { $set: { vocalsStatus: "ready", vocalsFileId } },
      );
      if (!updated) {
        // La piste a été supprimée pendant la séparation : la voix serait orpheline.
        console.warn(`[vocals] Piste supprimée pendant la séparation : ${track.id}`);
        await removeQuietly(vocalsFileId);
        return;
      }
      console.log(`[vocals] Voix prête pour la piste ${track.id}`);
    } catch (error) {
      console.error(`[vocals] Échec de la séparation pour la piste ${track.id}`, error);
      if (vocalsFileId) await removeQuietly(vocalsFileId);
      try {
        await Track.updateOne({ _id: track._id }, { $set: { vocalsStatus: "failed" } });
      } catch (updateError) {
        console.error(`[vocals] Statut "failed" non enregistré : ${track.id}`, updateError);
      }
    }
  }

  // Exposé pour que les tests puissent attendre la fin de la tâche de fond.
  app.locals.vocalsJobs = new Set();

  // Journaliser la fin de chaque requête permet de suivre méthode, URL,
  // statut et durée sans exposer les corps contenant des mots de passe.
  app.use((req, res, next) => {
    const startedAt = Date.now();
    res.on("finish", () => {
      console.log(
        `[http] ${req.method} ${redactUrl(req.originalUrl)} -> ${res.statusCode} (${Date.now() - startedAt} ms)`,
      );
    });
    next();
  });

  // CORS est nécessaire pour que le frontend Angular puisse appeler l'API.
  // C'est-à-dire que le navigateur autorise les requêtes cross-origin depuis localhost:4200.
  // Dans un vrai projet, il est recommandé de limiter les origines autorisées.
  app.use(cors());

  // Express ne gère pas nativement le JSON : ce middleware transforme le corps JSON en objet JavaScript 
  // accessible via req.body.
  // Il est placé avant les routes pour que toutes les requêtes JSON soient traitées.
  app.use(express.json());

  /** Endpoint public utilisé pour vérifier que l'API répond. */
  app.get("/api/health", (_req, res) => {
    console.log("[health] Vérification de l'API");
    res.json({ status: "ok" });
  });

  /** Requête POST pour "insertion" de donnée.
   * Inscrit un utilisateur et renvoie un token avec ses données publiques. 
   * @param {Object} req - La requête HTTP.
   * @param {Object} res - La réponse HTTP.
   * @param {Function} next - La fonction de middleware suivante.
   */
  app.post("/api/auth/register", async (req, res, next) => {
    try {
      const { name, email, password } = req.body || {};
      console.log(`[auth] Tentative d'inscription pour ${email || "email absent"}`);

      if (!name || !email || !password || password.length < 8) {
        console.warn("[auth] Inscription refusée : données invalides ou incomplètes");
        return res.status(400).json({
          message: "Nom, email et mot de passe de 8 caractères requis",
        });
      }

      // Vérifie si l'email est déjà utilisé avant de créer un nouvel utilisateur.
      if (await User.exists({ email: String(email).toLowerCase() })) {
        console.warn(`[auth] Email déjà utilisé : ${email}`);
        return res.status(409).json({ message: "Email déjà utilisé" });
      }

      // Crée l'utilisateur et le stocke dans MongoDB. Le mot de passe est haché
      // par le hook pre('validate') défini dans le schéma Mongoose.
      const user = await User.create({ name, email, password });
      console.log(`[auth] Utilisateur créé : ${user.id}`);
      res.status(201).json({ token: token(user), user: user.toPublic() });
    } catch (error) {
      console.error("[auth] Erreur pendant l'inscription", error);
      next(error);
    }
  });

  /** Vérifie les identifiants et ouvre une session JWT. Les identifiants sont envoyés dans le corps de la 
   * requête par un HTTP POST. */
  app.post("/api/auth/login", async (req, res, next) => {
    try {
        // req.body est déjà un objet JavaScript grâce au middleware express.json() placé plus haut.
        // il contient les champs email et password envoyés par le frontend Angular.
      const email = String(req.body?.email || "").toLowerCase();
      console.log(`[auth] Tentative de connexion pour ${email || "email absent"}`);

      // Sélectionne le mot de passe haché pour vérifier les identifiants.
      // User est un modèle Mongoose qui correspond au schéma défini dans models/User.js.
      // on envoie les requête à MongoDB via cet objet. Le mot de passe haché est stocké dans 
      // passwordHash, mais il n'est pas renvoyé par défaut dans les requêtes pour 
      // des raisons de sécurité.
      const user = await User.findOne({ email }).select("+passwordHash");

      if (!user || !(await user.verifyPassword(req.body?.password || ""))) {
        console.warn(`[auth] Identifiants incorrects pour ${email}`);
        return res.status(401).json({ message: "Identifiants incorrects" });
      }

      console.log(`[auth] Connexion réussie : ${user.id}`);
      res.json({ token: token(user), user: user.toPublic() });
    } catch (error) {
      console.error("[auth] Erreur pendant la connexion", error);
      next(error);
    }
  });

  /** Retourne le profil public de l'utilisateur identifié par le JWT. 
   * Les paramètres sont :
   * @param auth - Le middleware qui vérifie le JWT et ajoute req.auth. 
   * @param {Object} req - La requête HTTP.
   * @param {Object} res - La réponse HTTP.
   * @param {Function} next - La fonction de middleware suivante.
  */
  app.get("/api/users/me", auth, async (req, res, next) => {
    try {
        // req.auth.sub contient l'identifiant MongoDB de l'utilisateur 
        // extrait du JWT par le middleware auth. ici req.auth est un objet ajouté par le middleware 
        // auth à la requête, et sub est la propriété qui contient l'identifiant de l'utilisateur.
      const user = await User.findById(req.auth.sub);
      if (!user) {
        console.warn(`[user] Profil introuvable : ${req.auth.sub}`);
        return res.status(404).json({ message: "Utilisateur inconnu" });
      }

      console.log(`[user] Profil envoyé : ${user.id}`);
      res.json(user.toPublic());
    } catch (error) {
      console.error("[user] Erreur de lecture du profil", error);
      next(error);
    }
  });

  /** Modifie uniquement le nom de l'utilisateur connecté. */
  app.put("/api/users/me", auth, async (req, res, next) => {
    try {
      const user = await User.findByIdAndUpdate(
        req.auth.sub,
        { $set: { name: req.body?.name } },
        { new: true, runValidators: true },
      );

      if (!user) {
        console.warn(`[user] Mise à jour impossible : ${req.auth.sub}`);
        return res.status(404).json({ message: "Utilisateur inconnu" });
      }

      console.log(`[user] Nom mis à jour : ${user.id}`);
      res.json(user.toPublic());
    } catch (error) {
      console.error("[user] Erreur de mise à jour du profil", error);
      next(error);
    }
  });

  /**
   * Statistiques de l'utilisateur : temps d'écoute, séries de jours, écoute par
   * jour et par heure, classements des artistes et des pistes, et résumé de la
   * bibliothèque. `tz` (fuseau IANA, UTC par défaut) place les écoutes dans
   * les bons jours et les bonnes heures pour l'utilisateur.
   */
  app.get("/api/users/me/stats", auth, async (req, res, next) => {
    const tz = req.query.tz ?? "UTC";
    if (!isValidTimeZone(tz)) {
      console.warn(`[stats] Fuseau horaire refusé : ${String(tz).slice(0, 64)}`);
      return res.status(400).json({ message: "Fuseau horaire invalide" });
    }
    if (!mongoose.isValidObjectId(req.auth.sub)) {
      console.warn(`[stats] Identifiant utilisateur invalide dans le token`);
      return res.status(401).json({ message: "Jeton invalide ou expiré" });
    }

    try {
      // Les deux agrégations sont indépendantes : elles sont lancées en parallèle.
      const [[listening], [library]] = await Promise.all([
        Listen.aggregate(listeningPipeline(req.auth.sub, tz)),
        Track.aggregate(libraryPipeline(req.auth.sub)),
      ]);
      const stats = buildStats({ listening, library, tz });
      console.log(
        `[stats] Statistiques envoyées : user=${req.auth.sub}, écoutes=${stats.listening.plays}, tz=${tz}`,
      );
      res.json(stats);
    } catch (error) {
      console.error("[stats] Erreur de calcul des statistiques", error);
      next(error);
    }
  });

  /** Retourne une page des pistes appartenant exclusivement à l'utilisateur. */
  app.get("/api/tracks", auth, async (req, res, next) => {
    try {
      const page = Math.max(1, Number(req.query.page) || 1);
      const limit = Math.min(20, Math.max(1, Number(req.query.limit) || 5));
      const filter = { ownerId: req.auth.sub };

      console.log(`[tracks] Lecture page=${page}, limit=${limit}, user=${req.auth.sub}`);

      // La lecture des pistes et le comptage total sont parallélisés pour réduire la latence.
      // on utilise Promise.all pour exécuter les deux opérations en parallèle. 
      // Track.find() récupère les pistes de l'utilisateur avec pagination, 
      // tandis que Track.countDocuments() compte le nombre total de pistes pour cet utilisateur.
      // Promise.all attend que les deux opérations soient terminées avant de continuer et les résultats
        // sont stockés dans les variables items et total.
      const [items, total] = await Promise.all([
        Track.find(filter)
          .sort({ createdAt: -1 })
          .skip((page - 1) * limit)
          .limit(limit)
          .select("-storedName")
          .lean(),
        Track.countDocuments(filter),
      ]);

      // Track.publicFrom transforme chaque piste pour inclure uniquement les champs
      // nécessaires à l'API : _id devient id et les noms de stockage disparaissent.
      const publicItems = items.map((track) => Track.publicFrom(track));

      console.log(`[tracks] ${publicItems.length} piste(s) envoyée(s) sur ${total}`);

      // envoi de la réponse JSON avec les pistes publiques, la page actuelle, la limite par page, 
      // le nombre total de pistes et le nombre total de pages.
      res.json({
        items: publicItems,
        page,
        limit,
        total,
        pages: Math.max(1, Math.ceil(total / limit)),
      });
    } catch (error) {
      console.error("[tracks] Erreur de pagination", error);
      next(error);
    }
  });

  /**
   * Reçoit le champ multipart audio, une pochette optionnelle (champ cover) et
   * les champs texte title, artist, album et genre.
   * upload.fields place les fichiers dans req.files.audio et req.files.cover,
   * tandis que req.body contient les champs texte associés.
   * Le middleware auth vérifie le JWT avant d'accepter l'upload.
   * Avant l'écriture dans GridFS, music-metadata lit les tags du fichier :
   * une valeur saisie par l'utilisateur est prioritaire sur le tag.
   * La pochette envoyée est prioritaire sur celle intégrée au fichier.
   */
  app.post(
    "/api/tracks",
    auth,
    upload.fields([
      { name: "audio", maxCount: 1 },
      { name: "cover", maxCount: 1 },
    ]),
    async (req, res, next) => {
      const audio = req.files?.audio?.[0];
      const coverFile = req.files?.cover?.[0];
      // Identifiants GridFS écrits pendant cette requête, à nettoyer en cas d'échec.
      const written = [];

      try {
        // Les fichiers sont encore en mémoire : un refus n'écrit rien en base.
        if (!audio) {
          console.warn(`[tracks] Upload sans fichier par ${req.auth.sub}`);
          return res.status(400).json({ message: "Fichier audio requis" });
        }

        if (coverFile && coverFile.size > MAX_COVER_SIZE) {
          console.warn(`[tracks] Pochette trop lourde : ${coverFile.size} octets`);
          return res.status(400).json({ message: "La pochette ne doit pas dépasser 5 Mo" });
        }

        const metadata = await extractMetadata(audio.buffer, audio.mimetype);

        const fileId = await storage.save(audio.buffer, {
          filename: audio.originalname,
          contentType: audio.mimetype,
        });
        written.push(fileId);

        // La pochette envoyée est prioritaire sur celle intégrée au fichier.
        const cover = coverFile
          ? { data: coverFile.buffer, mimeType: coverFile.mimetype }
          : metadata.picture;
        let coverFileId;
        if (cover) {
          coverFileId = await storage.save(cover.data, {
            filename: "cover" + IMAGE_EXTENSIONS[cover.mimeType],
            contentType: cover.mimeType,
          });
          written.push(coverFileId);
        }

        const body = req.body || {};
        const track = await Track.create({
          ownerId: req.auth.sub,
          title: pickText(body.title, metadata.title, audio.originalname),
          artist: pickText(body.artist, metadata.artist),
          album: pickText(body.album, metadata.album),
          genre: pickText(body.genre, metadata.genre),
          year: metadata.year,
          duration: metadata.duration,
          bitrate: metadata.bitrate,
          sampleRate: metadata.sampleRate,
          originalName: audio.originalname,
          fileId,
          mimeType: audio.mimetype,
          size: audio.size,
          coverFileId,
          coverMimeType: cover?.mimeType,
        });

        console.log(`[tracks] Upload enregistré : ${track.id}`);
        res.status(201).json(track.toPublic());
      } catch (error) {
        console.error("[tracks] Erreur pendant l'enregistrement de la piste", error);

        // Si la création de la piste échoue après l'écriture dans GridFS, on
        // tente de nettoyer les fichiers orphelins. L'erreur de nettoyage est
        // elle aussi loguée.
        await Promise.all(written.map(removeQuietly));
        next(error);
      }
    },
  );

  /** Retourne les métadonnées d'une seule piste de l'utilisateur. */
  app.get("/api/tracks/:id", auth, validId, async (req, res, next) => {
    try {
      const track = await Track.findOne({
        _id: req.params.id,
        ownerId: req.auth.sub,
      });

      if (!track) {
        console.warn(`[tracks] Piste introuvable ou interdite : ${req.params.id}`);
        return res.status(404).json({ message: "Piste inconnue" });
      }

      console.log(`[tracks] Piste envoyée : ${track.id}`);
      res.json(track.toPublic());
    } catch (error) {
      console.error("[tracks] Erreur de lecture d'une piste", error);
      next(error);
    }
  });

  /**
   * Enregistre une session d'écoute envoyée par le lecteur : `seconds` est le
   * temps réellement écouté (entier, 1 s à 6 h), `startedAt` (optionnel) le
   * début de la session et `continued` (booléen optionnel) indique la suite
   * d'une écoute déjà envoyée. Une date absente, invalide ou future est
   * remplacée par "maintenant moins la durée".
   */
  app.post("/api/tracks/:id/listens", auth, validId, async (req, res, next) => {
    const seconds = req.body?.seconds;
    if (!Number.isInteger(seconds) || seconds < 1 || seconds > MAX_LISTEN_SECONDS) {
      console.warn(`[listens] Durée refusée pour la piste ${req.params.id} : ${seconds}`);
      return res.status(400).json({
        message: `seconds doit être un entier entre 1 et ${MAX_LISTEN_SECONDS}`,
      });
    }
    const continued = req.body?.continued ?? false;
    if (typeof continued !== "boolean") {
      console.warn(`[listens] continued refusé pour la piste ${req.params.id} : ${continued}`);
      return res.status(400).json({ message: "continued doit être un booléen" });
    }

    const now = Date.now();
    const fallback = new Date(now - seconds * 1000);
    const received = new Date(req.body?.startedAt);
    // Une date future (horloge du navigateur décalée) ou de plus de 7 jours est ignorée.
    const startedAt =
      Number.isFinite(received.getTime()) &&
      received.getTime() <= now &&
      received.getTime() >= now - 7 * 24 * 3600 * 1000
        ? received
        : fallback;

    try {
      const owned = await Track.exists({ _id: req.params.id, ownerId: req.auth.sub });
      if (!owned) {
        console.warn(`[listens] Piste introuvable ou interdite : ${req.params.id}`);
        return res.status(404).json({ message: "Piste inconnue" });
      }

      const listen = await Listen.create({
        ownerId: req.auth.sub,
        trackId: req.params.id,
        startedAt,
        seconds,
        continued,
      });
      console.log(`[listens] ${seconds} s enregistrées pour la piste ${req.params.id}`);
      res.status(201).json(listen.toPublic());
    } catch (error) {
      console.error("[listens] Erreur d'enregistrement d'une écoute", error);
      next(error);
    }
  });

  /**
   * Paroles d'une piste. Au premier appel, elles sont cherchées dans LRCLIB
   * puis mises en cache (même quand rien n'est trouvé). Une absence est
   * recherchée de nouveau après 7 jours.
   */
  app.get("/api/tracks/:id/lyrics", auth, validId, async (req, res, next) => {
    try {
      const track = await Track.findOne({ _id: req.params.id, ownerId: req.auth.sub })
        .select("title artist album duration")
        .lean();
      if (!track) {
        console.warn(`[lyrics] Piste introuvable ou interdite : ${req.params.id}`);
        return res.status(404).json({ message: "Piste inconnue" });
      }

      const cached = await Lyrics.findOne({ trackId: track._id }).lean();
      const stale =
        cached?.source === "none" && Date.now() - new Date(cached.updatedAt).getTime() > NOT_FOUND_RETRY_MS;
      if (cached && !stale) {
        console.log(`[lyrics] Paroles en cache (${cached.source}) pour la piste ${req.params.id}`);
        return res.json(Lyrics.publicFrom(cached));
      }

      let found;
      try {
        found = await lyricsProvider.find(track);
      } catch (error) {
        if (!(error instanceof LyricsUnavailableError)) throw error;
        console.error(`[lyrics] LRCLIB indisponible pour la piste ${req.params.id}`, error);
        // Une ancienne absence vaut mieux qu'une erreur.
        if (cached) return res.json(Lyrics.publicFrom(cached));
        return res
          .status(error.rateLimited ? 503 : 502)
          .json({ message: "Service de paroles indisponible, réessayez plus tard" });
      }

      const data = found
        ? { source: "lrclib", ...found }
        : { source: "none", synced: null, plain: null, instrumental: false, lrclibId: null };
      const saved = await Lyrics.findOneAndUpdate(
        { trackId: track._id },
        { $set: { ...data, ownerId: req.auth.sub } },
        { upsert: true, new: true, runValidators: true },
      ).lean();
      console.log(
        `[lyrics] Recherche LRCLIB pour la piste ${req.params.id} : ${found ? (found.synced ? "synchronisées" : found.instrumental ? "instrumental" : "texte seul") : "rien trouvé"}`,
      );
      res.json(Lyrics.publicFrom(saved));
    } catch (error) {
      console.error("[lyrics] Erreur de lecture des paroles", error);
      next(error);
    }
  });

  /**
   * Enregistre des paroles saisies par l'utilisateur : `synced` (texte LRC),
   * `plain` (texte simple) et/ou `instrumental: true`. Elles remplacent celles
   * de LRCLIB et ne sont plus recherchées automatiquement.
   */
  app.put("/api/tracks/:id/lyrics", auth, validId, async (req, res, next) => {
    const body = req.body ?? {};
    const text = (value) => (typeof value === "string" ? value.trim() : value);
    const synced = text(body.synced) || null;
    const plain = text(body.plain) || null;
    const instrumental = body.instrumental ?? false;

    const invalid =
      (body.synced != null && typeof body.synced !== "string") ||
      (body.plain != null && typeof body.plain !== "string") ||
      typeof instrumental !== "boolean";
    if (invalid) {
      console.warn(`[lyrics] Corps invalide pour la piste ${req.params.id}`);
      return res.status(400).json({ message: "synced et plain doivent être du texte, instrumental un booléen" });
    }
    if (!synced && !plain && !instrumental) {
      return res.status(400).json({ message: "Paroles vides : saisissez un texte ou cochez instrumental" });
    }
    if ((synced?.length ?? 0) > MAX_LYRICS_LENGTH || (plain?.length ?? 0) > MAX_LYRICS_LENGTH) {
      return res.status(400).json({ message: `Paroles trop longues (${MAX_LYRICS_LENGTH} caractères maximum)` });
    }
    if (synced && !hasTimestamps(synced)) {
      return res.status(400).json({ message: "Les paroles synchronisées doivent contenir des horodatages [mm:ss.xx]" });
    }

    try {
      const owned = await Track.exists({ _id: req.params.id, ownerId: req.auth.sub });
      if (!owned) {
        console.warn(`[lyrics] Enregistrement impossible, piste inconnue : ${req.params.id}`);
        return res.status(404).json({ message: "Piste inconnue" });
      }

      const data = instrumental
        ? { synced: null, plain: null, instrumental: true }
        : { synced, plain: plain ?? plainFromSynced(synced), instrumental: false };
      const saved = await Lyrics.findOneAndUpdate(
        { trackId: req.params.id },
        { $set: { ...data, source: "manual", lrclibId: null, ownerId: req.auth.sub } },
        { upsert: true, new: true, runValidators: true },
      ).lean();
      console.log(`[lyrics] Paroles saisies pour la piste ${req.params.id}`);
      res.json(Lyrics.publicFrom(saved));
    } catch (error) {
      console.error("[lyrics] Erreur d'enregistrement des paroles", error);
      next(error);
    }
  });

  /** Oublie les paroles d'une piste : le prochain GET relance la recherche LRCLIB. */
  app.delete("/api/tracks/:id/lyrics", auth, validId, async (req, res, next) => {
    try {
      const owned = await Track.exists({ _id: req.params.id, ownerId: req.auth.sub });
      if (!owned) {
        console.warn(`[lyrics] Suppression impossible, piste inconnue : ${req.params.id}`);
        return res.status(404).json({ message: "Piste inconnue" });
      }
      await Lyrics.deleteOne({ trackId: req.params.id });
      console.log(`[lyrics] Paroles oubliées pour la piste ${req.params.id}`);
      res.status(204).end();
    } catch (error) {
      console.error("[lyrics] Erreur de suppression des paroles", error);
      next(error);
    }
  });

  /** Envoie la pochette d'une piste après vérification de sa propriété. */
  app.get("/api/tracks/:id/cover", auth, validId, async (req, res, next) => {
    try {
      const track = await Track.findOne({
        _id: req.params.id,
        ownerId: req.auth.sub,
      }).select("+coverFileId");

      if (!track) {
        console.warn(`[tracks] Pochette introuvable ou interdite : ${req.params.id}`);
        return res.status(404).json({ message: "Piste inconnue" });
      }
      if (!track.coverFileId || !(await storage.info(track.coverFileId))) {
        console.log(`[tracks] Piste sans pochette : ${track.id}`);
        return res.status(404).json({ message: "Pochette absente" });
      }

      res.type(track.coverMimeType);
      res.set("Cache-Control", "private, max-age=3600");
      sendStream(storage.stream(track.coverFileId), res, next, `pochette ${track.id}`);
    } catch (error) {
      console.error("[tracks] Erreur de préparation de la pochette", error);
      next(error);
    }
  });

  /**
   * Lien de lecture en flux de l'audio d'une piste, utilisable directement
   * comme `src` d'un élément <audio> (voir authOrMediaToken).
   */
  app.get("/api/tracks/:id/audio-url", auth, validId, async (req, res, next) => {
    try {
      const owned = await Track.exists({ _id: req.params.id, ownerId: req.auth.sub });
      if (!owned) {
        console.warn(`[tracks] Lien de lecture refusé, piste inconnue : ${req.params.id}`);
        return res.status(404).json({ message: "Piste inconnue" });
      }
      const access = mediaToken(req.auth.sub, req.params.id);
      console.log(`[tracks] Lien de lecture créé pour la piste ${req.params.id}`);
      res.json({
        url: `/api/tracks/${req.params.id}/audio?access=${encodeURIComponent(access)}`,
        expiresAt: new Date(jwt.decode(access).exp * 1000),
      });
    } catch (error) {
      console.error("[tracks] Erreur de création du lien de lecture", error);
      next(error);
    }
  });

  /**
   * Envoie le contenu binaire d'une piste après vérification de sa propriété.
   * Accepte l'en-tête Authorization ou un lien de lecture signé (?access=…).
   */
  app.get("/api/tracks/:id/audio", authOrMediaToken, validId, async (req, res, next) => {
    try {
      const track = await Track.findOne({
        _id: req.params.id,
        ownerId: req.auth.sub,
      }).select("+fileId");

      if (!track) {
        console.warn(`[tracks] Audio introuvable ou interdit : ${req.params.id}`);
        return res.status(404).json({ message: "Piste inconnue" });
      }

      const file = track.fileId && (await storage.info(track.fileId));
      if (!file) {
        // Cas d'une piste créée avant GridFS dont le fichier n'a pas été migré.
        console.warn(`[tracks] Fichier audio absent de la base : ${track.id}`);
        return res.status(404).json({ message: "Fichier audio indisponible" });
      }

      sendAudio(storage, req, res, next, {
        fileId: track.fileId,
        length: file.length,
        mimeType: track.mimeType,
        label: `audio ${track.id}`,
      });
    } catch (error) {
      console.error("[tracks] Erreur de préparation du flux audio", error);
      next(error);
    }
  });

  /**
   * Lance l'extraction de la voix avec Demucs. La séparation dure plusieurs
   * minutes : la réponse 202 part tout de suite et le frontend suit
   * vocalsStatus avec GET /api/tracks/:id.
   */
  app.post("/api/tracks/:id/vocals", auth, validId, async (req, res, next) => {
    try {
      const owned = { _id: req.params.id, ownerId: req.auth.sub };
      // La condition sur le statut rend l'opération atomique : deux clics
      // rapprochés ne lancent pas deux séparations.
      const track = await Track.findOneAndUpdate(
        { ...owned, vocalsStatus: { $nin: ["processing", "ready"] } },
        { $set: { vocalsStatus: "processing" } },
        { new: true },
      ).select("+fileId");

      if (!track) {
        const existing = await Track.findOne(owned);
        if (!existing) {
          console.warn(`[vocals] Piste introuvable ou interdite : ${req.params.id}`);
          return res.status(404).json({ message: "Piste inconnue" });
        }
        console.warn(`[vocals] Séparation déjà ${existing.vocalsStatus} : ${existing.id}`);
        return res.status(409).json({
          message:
            existing.vocalsStatus === "ready"
              ? "La voix a déjà été extraite"
              : "Séparation déjà en cours",
        });
      }

      console.log(`[vocals] Séparation demandée pour la piste ${track.id}`);
      const job = extractVocals(track).finally(() => app.locals.vocalsJobs.delete(job));
      app.locals.vocalsJobs.add(job);
      res.status(202).json(track.toPublic());
    } catch (error) {
      console.error("[vocals] Erreur au lancement de la séparation", error);
      next(error);
    }
  });

  /** Envoie la voix isolée (MP3) d'une piste après vérification de sa propriété. */
  app.get("/api/tracks/:id/vocals", auth, validId, async (req, res, next) => {
    try {
      const track = await Track.findOne({
        _id: req.params.id,
        ownerId: req.auth.sub,
      }).select("+vocalsFileId");

      if (!track) {
        console.warn(`[vocals] Voix introuvable ou interdite : ${req.params.id}`);
        return res.status(404).json({ message: "Piste inconnue" });
      }

      const file = track.vocalsFileId && (await storage.info(track.vocalsFileId));
      if (!file) {
        console.log(`[vocals] Pas de voix extraite pour la piste ${track.id}`);
        return res.status(404).json({ message: "Voix non extraite" });
      }

      sendAudio(storage, req, res, next, {
        fileId: track.vocalsFileId,
        length: file.length,
        mimeType: "audio/mpeg",
        label: `voix ${track.id}`,
      });
    } catch (error) {
      console.error("[vocals] Erreur de préparation du flux de la voix", error);
      next(error);
    }
  });

  /** Supprime la voix extraite pour libérer de la place ; la piste est conservée. */
  app.delete("/api/tracks/:id/vocals", auth, validId, async (req, res, next) => {
    try {
      const owned = { _id: req.params.id, ownerId: req.auth.sub };
      // Une séparation en cours écrirait sa voix après la suppression : elle est refusée.
      const track = await Track.findOneAndUpdate(
        { ...owned, vocalsStatus: { $ne: "processing" } },
        { $set: { vocalsStatus: "none" }, $unset: { vocalsFileId: 1 } },
      ).select("+vocalsFileId");

      if (!track) {
        if (await Track.exists(owned)) {
          console.warn(`[vocals] Suppression refusée pendant la séparation : ${req.params.id}`);
          return res.status(409).json({ message: "Séparation en cours" });
        }
        console.warn(`[vocals] Suppression impossible : ${req.params.id}`);
        return res.status(404).json({ message: "Piste inconnue" });
      }

      if (track.vocalsFileId) await removeQuietly(track.vocalsFileId);
      console.log(`[vocals] Voix supprimée pour la piste ${track.id}`);
      res.status(204).end();
    } catch (error) {
      console.error("[vocals] Erreur de suppression de la voix", error);
      next(error);
    }
  });

  /** Supprime la métadonnée et le fichier physique correspondant. */
  app.delete("/api/tracks/:id", auth, validId, async (req, res, next) => {
    try {
      const track = await Track.findOneAndDelete({
        _id: req.params.id,
        ownerId: req.auth.sub,
      }).select("+fileId +coverFileId +vocalsFileId");

      if (!track) {
        console.warn(`[tracks] Suppression impossible : ${req.params.id}`);
        return res.status(404).json({ message: "Piste inconnue" });
      }

      // La pochette et la voix sont secondaires : un échec est logué sans bloquer la suppression.
      if (track.coverFileId) {
        await removeQuietly(track.coverFileId);
      }
      if (track.vocalsFileId) {
        await removeQuietly(track.vocalsFileId);
      }
      // L'historique d'écoute de la piste disparaît avec elle (statistiques comprises).
      try {
        const { deletedCount } = await Listen.deleteMany({ trackId: track._id });
        console.log(`[listens] ${deletedCount} écoute(s) supprimée(s) avec la piste ${track.id}`);
      } catch (error) {
        console.error(`[listens] Écoutes de la piste ${track.id} non supprimées`, error);
      }
      try {
        await Lyrics.deleteMany({ trackId: track._id });
      } catch (error) {
        console.error(`[lyrics] Paroles de la piste ${track.id} non supprimées`, error);
      }

      if (!track.fileId) {
        // Piste créée avant GridFS : il n'y a aucun fichier à supprimer en base.
        console.warn(`[tracks] Piste sans fichier GridFS supprimée : ${track.id}`);
        return res.status(204).end();
      }

      try {
        await storage.remove(track.fileId);
      } catch (error) {
        // L'exception n'est volontairement pas ignorée : l'administrateur doit
        // voir ce fichier orphelin si sa suppression échoue.
        console.error(`[tracks] Fichier audio non supprimé : ${track.fileId}`, error);
        return res.status(500).json({
          message: "Métadonnée supprimée, mais fichier audio non supprimé",
        });
      }

      res.status(204).end();
    } catch (error) {
      console.error("[tracks] Erreur de suppression", error);
      next(error);
    }
  });

  /** Gestionnaire central des erreurs connues de l'application. */
  app.use((error, _req, res, next) => {
    console.error("[error] Erreur reçue par le gestionnaire central", error);

    if (
      error instanceof multer.MulterError ||
      error?.message === AUDIO_FORMAT_ERROR ||
      error?.message === COVER_FORMAT_ERROR
    ) {
      return res.status(400).json({ message: error.message });
    }
    if (error?.name === "ValidationError") {
      return res.status(400).json({ message: error.message });
    }
    if (error?.name === "CastError") {
      return res.status(404).json({ message: "Ressource inconnue" });
    }

    next(error);
  });

  return app;
}
