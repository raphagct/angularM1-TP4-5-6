# Contrat d’API — routes ajoutées

Ce document décrit les routes ajoutées au backend de base. Toutes exigent
`Authorization: Bearer <token>` (sauf mention contraire) et ne concernent que
les pistes de l’utilisateur connecté.

## Remix : extraction de la voix (Demucs)

La page d'une piste propose d'isoler sa voix avec [Demucs](https://github.com/adefossez/demucs)
puis de la poser sur une autre piste de la bibliothèque. Demucs tourne sur la
machine du backend (Python, 2 à 4 Go de RAM, 1 à 5 minutes par morceau sur CPU) :

```bash
pip install demucs numpy
python -m demucs --help   # vérifie l'installation
```

Le backend lance `python -m demucs` ; si Python a un autre nom (ex. `py` sous
Windows), ajouter `DEMUCS_PYTHON=py` dans `backend/.env`. Le modèle (≈ 80 Mo) est
téléchargé au premier lancement. Seule la voix est conservée, en MP3 192 kbps
(≈ 5 Mo pour 4 minutes), dans GridFS.

| Route | Rôle | Réponses |
|---|---|---|
| `POST /api/tracks/:id/vocals` | Lance la séparation en tâche de fond | `202` piste avec `vocalsStatus: "processing"` · `409` déjà en cours ou déjà extraite · `404` piste inconnue · `401` |
| `GET /api/tracks/:id/vocals` | Envoie la voix (`audio/mpeg`, `Range` accepté) | `200` / `206` · `416` · `404` piste inconnue ou voix non extraite · `401` |
| `DELETE /api/tracks/:id/vocals` | Supprime la voix, la piste est conservée | `204` · `409` séparation en cours · `404` · `401` |

Toutes ces routes exigent `Authorization: Bearer <token>` et ne concernent que
les pistes de l'utilisateur. Les pistes renvoyées par l'API ont un champ
`vocalsStatus` : `none`, `processing`, `ready` ou `failed`. Le frontend interroge
`GET /api/tracks/:id` toutes les 5 secondes tant que le statut vaut `processing`.
Une séparation interrompue par un redémarrage du backend passe à `failed`.
Supprimer une piste supprime aussi sa voix.

## Lecture en flux

Un élément `<audio>` ne peut pas envoyer l'en-tête `Authorization`. Pour ne pas
attendre le téléchargement complet du fichier avant de jouer, le lecteur demande
un **lien de lecture signé**, valable 6 heures pour l'audio d'une seule piste,
et le donne directement à `<audio>` : le navigateur lit le fichier en flux
(requêtes `Range`) et la musique démarre en une à deux secondes. Le fichier
complet est téléchargé en parallèle pour la forme d'onde. Si le lien n'est pas
disponible, le lecteur utilise le fichier téléchargé, comme avant.

| Route | Rôle | Réponses |
|---|---|---|
| `GET /api/tracks/:id/audio-url` | Crée le lien `{ url, expiresAt }` ; `url` vaut `/api/tracks/:id/audio?access=<jeton>` (Bearer exigé) | `200` · `404` piste inconnue · `401` |
| `GET /api/tracks/:id/audio` | Accepte l'en-tête `Authorization` **ou** `?access=<jeton>` du lien ; un jeton d'une autre piste, expiré ou de session est refusé | `200` / `206` · `401` · `404` · `416` |

Le jeton est masqué (`access=***`) dans les logs HTTP. Côté serveur, les
fichiers GridFS sont lus morceau par morceau (1, puis 4, puis le reste), ce qui
envoie les premiers octets en ≈ 0,1 s au lieu d'attendre tout le fichier ; les
fichiers lus en entier sont gardés en mémoire (`STORAGE_CACHE_MB`, 100 Mo par
défaut) pour que les écoutes suivantes ne repassent pas par Atlas.

## Statistiques d'écoute

Le lecteur mesure le temps réellement écouté (temps « horloge », indépendant de
la vitesse de lecture) et l'envoie à la pause, à la fin de la piste, en quittant
la page, et toutes les 30 s pendant la lecture. Une écoute de moins de 3 s n'est
pas enregistrée. La page profil affiche ces statistiques : temps total, 7 derniers
jours comparés à la semaine précédente, série de jours consécutifs, heure préférée,
historique sur 14 jours, répartition par heure, classement des artistes (par
écoute ou par nombre de pistes) et pistes les plus écoutées. Supprimer une piste
supprime aussi son historique d'écoute.

Les deux routes exigent `Authorization: Bearer <token>`.

**`POST /api/tracks/:id/listens`** enregistre une écoute d'une piste de l'utilisateur.

| Champ JSON | Type | Rôle |
|---|---|---|
| `seconds` | entier, 1 à 21600 (6 h), obligatoire | temps écouté |
| `startedAt` | date ISO, optionnelle | début de l'écoute ; une date absente, invalide, future ou de plus de 7 jours est remplacée par « maintenant moins `seconds` » |
| `continued` | booléen, optionnel (`false`) | `true` pour la suite d'une écoute déjà envoyée : le temps compte, mais pas une écoute de plus |

Réponses : `201` `{ id, trackId, startedAt, seconds, continued }` · `400` `seconds`
ou `continued` invalide · `404` piste inconnue, identifiant mal formé ou piste
d'un autre utilisateur · `401`.

**`GET /api/users/me/stats?tz=Europe/Paris`** renvoie les statistiques de
l'utilisateur. `tz` (fuseau IANA, `UTC` par défaut) place les écoutes dans les
bons jours et les bonnes heures ; le frontend envoie le fuseau du navigateur.

Réponses : `200` (ci-dessous) · `400` fuseau horaire invalide · `401`.

```json
{
  "timeZone": "Europe/Paris",
  "listening": {
    "totalSeconds": 29900, "plays": 46, "activeDays": 18,
    "streak": { "current": 4, "best": 6 },
    "days": [{ "date": "2026-10-24", "seconds": 1200 }],
    "hours": [600, 0, 0, "… 24 valeurs, de 0 h à 23 h"],
    "topArtists": [{ "artist": "John Mayer", "seconds": 7200, "plays": 11 }],
    "topTracks": [{ "id": "…", "title": "Gravity", "artist": "John Mayer", "hasCover": false, "seconds": 4100, "plays": 6 }]
  },
  "library": {
    "tracks": 23, "totalDuration": 5400, "totalSize": 100000000, "artists": 9,
    "topArtists": [{ "artist": "John Mayer", "tracks": 6 }]
  }
}
```

`days` contient toujours les 14 derniers jours (le dernier est aujourd'hui, 0 s
pour un jour sans écoute). Les classements contiennent au plus 5 entrées ; `artist`
vaut `null` pour les pistes sans artiste. `streak.current` compte encore si la
dernière écoute date d'hier. Les agrégations utilisent `$lookup` avec `pipeline`,
ce qui demande MongoDB 5.0 ou plus récent (c'est le cas sur Atlas).

## Paroles synchronisées (LRCLIB)

La page d'une piste affiche ses paroles, à la manière d'un lecteur de streaming :
la ligne chantée est mise en avant et reste au milieu du panneau, un clic sur une
ligne place la lecture à ce moment, le fond prend la couleur de la pochette, et un
mode plein écran est disponible. Les paroles viennent de
[LRCLIB](https://lrclib.net), base libre et gratuite (aucune clé) ; le backend les
cherche une seule fois par piste puis les garde en cache dans MongoDB. Si rien
n'est trouvé, l'utilisateur peut coller ses propres paroles (texte simple, ou
format LRC `[00:12.30] texte` pour les synchroniser).

La recherche nettoie le titre (préfixe « Artiste - », featurings, mentions entre
parenthèses), essaie la correspondance exacte puis une recherche, et n'accepte un
résultat que si sa durée est à 3 s près celle de la piste, pour ne jamais afficher
les paroles d'un autre morceau.

Les trois routes exigent `Authorization: Bearer <token>` et ne concernent que les
pistes de l'utilisateur. Elles renvoient toutes les paroles au format
`{ source, synced, plain, instrumental, updatedAt }` : `source` vaut `lrclib`,
`manual` (saisies par l'utilisateur) ou `none` (rien trouvé), `synced` est le texte
LRC ou `null`, `plain` le texte simple ou `null`.

| Route | Rôle | Réponses |
|---|---|---|
| `GET /api/tracks/:id/lyrics` | Paroles de la piste : cache, sinon recherche LRCLIB puis mise en cache (une absence est recherchée de nouveau après 7 jours) | `200` · `404` piste inconnue · `502` LRCLIB injoignable · `503` LRCLIB limite les requêtes · `401` |
| `PUT /api/tracks/:id/lyrics` | Enregistre des paroles saisies. Corps JSON : `synced` (texte LRC avec horodatages), `plain` (texte) et/ou `instrumental` (booléen) ; `plain` est déduit de `synced` s'il manque | `200` · `400` corps vide, mauvais types, LRC sans horodatage ou plus de 100 000 caractères · `404` · `401` |
| `DELETE /api/tracks/:id/lyrics` | Oublie les paroles : le prochain `GET` relance la recherche | `204` · `404` · `401` |

Supprimer une piste supprime aussi ses paroles.

