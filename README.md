# Les Batostyles et la lecture — version publique

Jeu de cartes à partager avec tes amis par un simple lien, sur le même modèle que Batostyles, mais uniquement avec les cartes de lecture et les monstres.

- Tes amis ouvrent le lien, s'inscrivent avec leur **prénom, leur nom et un code personnel** qu'ils choisissent (il leur sert à se reconnecter et à retrouver leurs points).
- Sous chaque carte, deux boutons : **Réussite** (les points écrits sur la carte, ou les points du TL pour les cartes Obstacle) et **Tentative** (1 point). La carte apparaît à chaque validation dans les onglets Réussites ou Tentatives, même jouée plusieurs fois, et le compteur de points s'additionne.
- Chaque joueur voit son **nombre de cartes différentes collectionnées, sur 45** : une carte réussie plusieurs fois ne compte qu'une fois dans ce nombre, mais rapporte ses points à chaque réussite.
- L'onglet **🏆 Classement** montre le classement des participants selon les points gagnés (à égalité, le plus de cartes différentes collectionnées passe devant), avec pour chacun ses cartes différentes, ses réussites et ses tentatives.
- L'onglet **📜 Règles du jeu** est en haut de la page, visible aussi avant la connexion.
- Toi seul, avec ton **mot de passe administrateur**, vois le classement complet, l'historique détaillé de chaque joueur, et tu peux supprimer une validation erronée ou un joueur.

Le catalogue contient **46 cartes** : 20 cartes Lecture basique, 20 cartes Lecture spéciale et 5 cartes Obstacle (les monstres), soit **45 cartes différentes à collectionner**, plus la carte **Banco 1 Lecteur**. Le Banco se choisit sur une carte Lecture basique ou Lecture spéciale : réussi, les points de la carte lecture sont multipliés par 10 et la carte lecture rejoint la collection ; raté, les points de la carte lecture sont perdus. La carte Banco elle-même ne fait pas partie des 45 cartes à collectionner.

Les comptes et les points de ce site sont **indépendants** de ceux de Batostyles : tout repart de zéro.

## Mettre le jeu en ligne (nouveau dépôt GitHub + nouveau service Render)

Ce site est séparé de Batostyles : il lui faut son **propre dépôt GitHub** et son **propre service Render**, pour obtenir son propre lien.

1. Sur GitHub, crée un **nouveau dépôt** (par exemple `batostyles-et-la-lecture`), privé si tu veux.
2. Dépose-y le **contenu** du dossier extrait du ZIP, fichiers et dossier `public/` ensemble, en les **glissant-déposant** dans la page du dépôt (le sélecteur de fichiers aplatit le dossier `public`). Ne dépose ni le ZIP lui-même, ni le dossier extérieur. Tu dois voir à la racine du dépôt : `server.js`, `cards.json`, `package.json`, `README.md`, `.env.example`, `.gitignore` et le dossier `public/` (qui contient `index.html`, `app.js`, `style.css` et le dossier `cards/` avec les 46 images). N'envoie **jamais** de fichier `.env` ni de vrai mot de passe dans GitHub.
   - Si les fichiers se retrouvent tous à plat à la racine, ce n'est pas grave : le serveur sait aussi les servir depuis la racine.
3. Sur Render : **New → Web Service**, connecte ton nouveau dépôt GitHub `batostyles-et-la-lecture` (autorise Render sur ce dépôt si on te le demande).
4. Réglages du service :
   - **Name** : par exemple `batostyles-et-la-lecture` (ce sera le début de l'adresse du site)
   - **Language / Runtime** : Node
   - **Branch** : `main`
   - **Root Directory** : laisse vide
   - **Build Command** : `npm install`
   - **Start Command** : `npm start`
   - **Instance Type** : Free pour essayer
5. Dans **Environment Variables**, ajoute :
   - `ADMIN_PASSWORD` : le mot de passe administrateur que **tu choisis** (long et unique, ne le partage avec personne, ne l'envoie à personne).
   - `DATA_FILE` : voir le point « Données » ci-dessous.
6. Clique sur **Deploy**. Après quelques minutes, Render te donne une adresse publique du type `https://batostyles-et-la-lecture.onrender.com` : c'est **ce lien que tu envoies à tes amis**.
7. Ouvre le lien, vérifie la page d'inscription, clique sur « 📜 Règles du jeu », puis sur « Accès administrateur » en bas de la page de connexion et entre ton mot de passe : tu verras le classement et l'historique de tous les joueurs.

### ⚠️ Le point important : la conservation des données

Les joueurs et leurs points sont enregistrés dans un fichier (`data.json`). Sur le plan **gratuit** de Render, le disque est **éphémère** : les comptes et les points peuvent être **effacés à chaque redéploiement ou redémarrage** du service. Pour un essai ou une partie courte, ça peut suffire. Pour une partie durable, il faudra un plan payant avec un **disque persistant** (« Persistent Disk ») : monte le disque par exemple sur `/data` et définis la variable `DATA_FILE=/data/data.json`. Le lien du site restera le même.

À noter aussi : sur le plan gratuit de Render, le service « s'endort » après un moment sans visite ; la première ouverture du lien peut alors prendre une trentaine de secondes. C'est normal, le jeu répond ensuite immédiatement.

## Lancer le jeu sur ton ordinateur (pour essayer)

Il faut [Node.js](https://nodejs.org) 18 ou plus récent. Dans ce dossier :

```bash
ADMIN_PASSWORD=ton-mot-de-passe node server.js
```

Puis ouvre http://localhost:3000 dans ton navigateur.

## Variables d'environnement

| Variable | Rôle |
|---|---|
| `ADMIN_PASSWORD` | Mot de passe de la partie administrateur. **Obligatoire** : sans lui, l'accès administrateur est désactivé. Ne l'écris jamais dans le code ni dans GitHub. |
| `DATA_FILE` | Chemin du fichier JSON des joueurs et validations (défaut : `./data.json`). Chez l'hébergeur, pointe vers le disque persistant. |
| `PORT` | Port d'écoute. Fourni automatiquement par l'hébergeur ; en local, 3000 par défaut. |

Voir `.env.example` pour un modèle (sans aucun secret).

## Sécurité, en résumé

- Codes personnels des joueurs hachés (scrypt), jamais stockés en clair.
- Mot de passe administrateur lu uniquement depuis la variable d'environnement, comparé en temps constant.
- Sessions par cookie `httpOnly`, limitation des tentatives de connexion (10 échecs en 10 minutes maximum).
- Le classement est visible par les joueurs connectés ; un joueur ne peut ni valider à la place d'un autre, ni accéder aux routes administrateur.
- Si un ami oublie son code personnel, il ne peut pas le récupérer tout seul : supprime son compte depuis l'administration (il perdra ses points) ou laisse-le se réinscrire sous un nom légèrement différent.
