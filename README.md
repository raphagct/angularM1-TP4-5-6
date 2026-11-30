# mash

**Votre bibliothèque musicale, version studio.** mash est une application web
pour importer ses sons, les écouter, les remixer, s'enregistrer dessus et jouer
avec. Elle a été réalisée en Angular et Express pendant les TP du M1.

Ce n'est pas un simple lecteur : chaque morceau importé peut devenir une instru,
une base de remix ou une manche de jeu.

▶️ **[Voir la vidéo de présentation](https://youtu.be/CjBYzHzOFcA)**

## Ce qui rend mash différent

- **Extraction de la voix par IA.** [Demucs](https://github.com/adefossez/demucs)
  isole la voix d'un morceau, qu'on pose ensuite sur une autre instru de la
  bibliothèque. Le remix se fait en deux clics.
- **Un vrai studio dans le navigateur.** On choisit une instru, on enregistre
  sa voix ou sa guitare au micro, on coupe, déplace et duplique ses prises sur
  une timeline, puis on exporte le mix en MP3 dans sa bibliothèque. Les prises
  sont calées à l'échantillon près, avec la latence compensée.
- **Musique et instrumentals séparés.** L'application distingue les chansons
  des beats et des instrus, et propose les bons sons au bon endroit : des
  instrumentals dans le Studio, des chansons dans les jeux.
- **Paroles synchronisées.** Les paroles sont trouvées automatiquement sur
  [LRCLIB](https://lrclib.net) et défilent en karaoké pendant la lecture. Un clic
  sur une ligne amène la lecture à ce moment.
- **Lecture instantanée.** Les morceaux sont lus en flux grâce à des liens
  signés, au lieu d'attendre le téléchargement complet. Les presets
  *Speed up* et *Slowed + reverb* sont disponibles en un clic.
- **Des statistiques d'écoute.** Temps réellement écouté, séries de jours,
  artistes favoris et heures d'écoute préférées s'affichent sur le profil.

## Trois façons de jouer avec sa musique

| Mode | Principe |
|---|---|
| **Blind test** | Un extrait, quatre titres, le plus rapide gagne le plus de points. Les stats de chaque partie s'ajoutent au profil. |
| **Tournoi** | 4 à 32 sons s'affrontent en duels dans un arbre à élimination directe, et on vote à chaque match jusqu'au champion. |
| **N'oubliez pas les paroles** | La musique s'arrête au milieu de la chanson et il faut écrire la ligne suivante. La réponse est corrigée mot à mot. |

## Stack

- **Frontend** : Angular 22 (composants standalone, Signals, nouveau control
  flow), Tailwind CSS 4, Web Audio API, tests Vitest.
- **Backend** : Node.js, Express 5, MongoDB Atlas (fichiers dans GridFS),
  authentification JWT.
- **Services** : Demucs (Python) pour la séparation des voix, LRCLIB pour les
  paroles.

## Architecture (stack MEAN)

```
Angular (SPA, :4200) ──HTTP + JWT──▶ Express (API REST, :3000) ──Mongoose──▶ MongoDB Atlas
                                          │                                 ├─ collections : users, tracks, listens, lyrics
                                          ├─ Demucs (processus Python)       └─ GridFS : audio, pochettes, voix extraites
                                          └─ LRCLIB (API externe, paroles)
```

### MongoDB

- **Quatre modèles Mongoose** : `User`, `Track`, `Listen` (une écoute) et
  `Lyrics` (le cache des paroles). Chaque document porte un `ownerId` qui fait
  référence à l'utilisateur, et toutes les requêtes filtrent dessus.
- **Fichiers dans GridFS** plutôt que sur le disque du serveur : l'audio, les
  pochettes et les voix extraites sont stockés dans la base, découpés en
  morceaux. Le serveur reste ainsi sans état local.
- **Statistiques par agrégation** : `$match`, `$group` et `$lookup` calculent
  côté base le temps d'écoute par jour et par heure, et les classements
  d'artistes et de morceaux, dans le fuseau horaire de l'utilisateur.

### Express

- **API REST** : `/api/auth`, `/api/users/me` et `/api/tracks/:id/...` (audio,
  pochette, paroles, voix, écoutes). Les routes sont détaillées dans
  [API_CONTRACT.md](API_CONTRACT.md).
- **Authentification JWT** : les mots de passe sont hachés avec bcrypt et un
  middleware vérifie le jeton `Bearer` sur chaque route protégée.
- **Upload** : Multer reçoit le fichier en mémoire, `music-metadata` en lit le
  titre, l'artiste, la durée et la pochette, puis le tout part dans GridFS.
- **Lecture en flux** : la route audio gère les requêtes HTTP `Range` (réponse
  `206`). Comme une balise `<audio>` ne peut pas envoyer d'en-tête
  `Authorization`, l'API délivre un **lien signé** : un JWT court, limité à une
  seule piste, passé dans l'URL.
- **Tâche de fond** : l'extraction de la voix lance Demucs avec `child_process`.
  La route répond tout de suite `202 Accepted` et le frontend interroge le statut
  jusqu'à ce que la voix soit prête.

### Angular

- **Angular 22 moderne** : composants standalone, `inject()`, Signals
  (`signal`, `computed`, `effect`) pour l'état, Reactive Forms, et control flow
  natif `@if` / `@for`.
- **Organisation** : une page par dossier dans `components/`. Ce qui est partagé
  (services HTTP, modèles, pipes, guard, interceptor, composants d'interface)
  est dans `shared/`.
- **Sécurité côté client** : un `HttpInterceptor` ajoute le jeton à chaque
  requête et renvoie vers la connexion en cas de `401`, et un guard protège les
  routes.
- **Audio dans le navigateur** : le studio utilise la Web Audio API, avec un
  `AudioWorklet` pour enregistrer le micro sur la même horloge que l'instru.
  Le mix est encodé en MP3 côté client (lamejs) puis envoyé comme une piste
  ordinaire. Le serveur ne fait donc aucun traitement audio pour le studio.
- **Jeux sans backend dédié** : le blind test, le tournoi et le jeu des paroles
  réutilisent les routes existantes (liste des pistes, liens signés, paroles).
  Toute la logique de jeu est en TypeScript pur dans `shared/utils`, testée à
  part avec Vitest.

## Lancer le projet

Prérequis : Node.js 22 ou plus récent et une base MongoDB Atlas
(voir [ATLAS_SETUP.md](ATLAS_SETUP.md)).

```bash
# Backend : renseigner l'URI MongoDB et le secret JWT dans .env
cd backend
cp .env.example .env
npm install
npm start          # http://localhost:3000

# Frontend, dans un autre terminal
cd frontend-starter
npm install
npm start          # http://localhost:4200
```

Compte de démonstration : `demo@example.com` / `Demo1234!`

Pour l'extraction de la voix, Demucs doit être installé sur la machine du
backend (`pip install demucs numpy`). Le reste de l'application fonctionne sans.

## Pour aller plus loin

- [API_CONTRACT.md](API_CONTRACT.md) : les routes ajoutées au backend (voix,
  lecture en flux, statistiques, paroles) ;
- `backend/AGENTS.md` et `frontend-starter/AGENTS.md` : les conventions de code
  de chaque partie.

## Auteurs

Projet réalisé par **Raphaël Guichet** et **Badr Otarid**.
