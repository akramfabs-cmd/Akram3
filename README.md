# FABS Import Manager — V4 « zéro configuration »

Application de gestion des importations : proformas fournisseurs, arrivages et
factures avec contrôle de consommation article par article, dossiers par numéro
d'autorisation, suivi des conteneurs, fournisseurs, comptes utilisateurs avec
permissions, et assistant IA (n8n / LibreChat en option).

**Nouveauté V4 : l'application démarre sans AUCUNE variable d'environnement.**
Le secret de session et le premier compte administrateur sont générés
automatiquement au premier démarrage — plus jamais d'échec de déploiement pour
cause de variable manquante.

## Déployer sur Coolify (recommandé)

1. Pousser ce dossier sur un dépôt GitHub.
2. Dans Coolify : **New Resource → Docker Compose**, sélectionner le dépôt.
3. Cliquer sur **Deploy** : c'est tout. Aucune variable à ajouter.
4. Ouvrir l'application :
   - sans domaine : `http://IP_DU_SERVEUR:3001` ;
   - avec un domaine : renseigner le domaine dans la section **Domains** de
     l'application, pointer le DNS vers le serveur, puis **Redeploy**.

### Premier connexion

- Identifiant : `admin` (ou la valeur de `ADMIN_USERNAME` si définie).
- Mot de passe : généré automatiquement au premier démarrage. Il s'affiche
  dans les **Logs** de l'application (chercher « Mot de passe : ») et est
  enregistré dans le fichier `admin-credentials.txt` du volume de données.
- Notez-le, puis supprimez le fichier `admin-credentials.txt` si vous le
  souhaitez (il est recréé uniquement si la base est remise à zéro).

## Démarrage local avec Docker

```bash
docker compose up -d --build
# puis ouvrir http://localhost:3001
```

## Démarrage local sans Docker (Node.js >= 20)

```bash
npm install
npm start
# puis ouvrir http://localhost:3000
```

## Variables d'environnement (toutes facultatives)

| Variable | Défaut | Rôle |
|---|---|---|
| `SESSION_SECRET` | généré et mémorisé dans `data/instance.json` | Clé de signature des sessions (≥ 32 caractères si définie) |
| `ADMIN_USERNAME` | `admin` | Identifiant du premier administrateur |
| `ADMIN_PASSWORD` | généré (logs + `data/admin-credentials.txt`) | Mot de passe du premier administrateur (≥ 12 caractères conseillé) |
| `PORT` | `3000` | Port d'écoute interne du conteneur |
| `HOST_PORT` | `3001` | Port publié sur le serveur (docker-compose uniquement) |
| `COOKIE_SECURE` | `false` | `true` uniquement si accès exclusivement en https |
| `TRUST_PROXY` | `0` | `1` si accès derrière un proxy/domaine |
| `APP_ORIGIN` | vide | Domaine public, ex. `https://fabs.mondomaine.com` |
| `DATA_DIR` | `./data` | Dossier des données SQLite |
| `JSON_LIMIT` | `15mb` | Taille maximale des requêtes JSON |
| `N8N_WEBHOOK_BASE_URL` | vide | URL de base n8n, ex. `https://n8n.mondomaine.com/webhook` |
| `N8N_WEBHOOK_TOKEN` | vide | Secret envoyé dans l'en-tête `X-FABS-TOKEN` |
| `LIBRECHAT_URL` | vide | URL publique de LibreChat |

## Passer au domaine https

1. DNS : enregistrement **A** (ex. `fabs.mondomaine.com`) vers l'IP du serveur.
2. Coolify : **Domains** = `https://fabs.mondomaine.com` → **Redeploy**.
3. Variables : `COOKIE_SECURE=true`, `TRUST_PROXY=1`,
   `APP_ORIGIN=https://fabs.mondomaine.com` → **Redeploy**.

## Intégration n8n

1. Créer un workflow avec un nœud **Webhook** en POST ; le chemin doit
   correspondre au « Nom du webhook » saisi dans FABS.
2. Définir `N8N_WEBHOOK_BASE_URL=https://votre-n8n/webhook`.
3. Si le workflow vérifie l'en-tête `X-FABS-TOKEN`, mettre la même valeur
   dans `N8N_WEBHOOK_TOKEN`.
4. FABS appelle `POST /api/n8n/:webhook` après authentification et transmet
   l'utilisateur connecté comme `fabsUser`.

## Données et sauvegarde

Les données (SQLite, sessions, secrets générés) sont dans le volume Docker
`fabs_data` monté sur `/app/data`. Sauvegarder ce volume régulièrement ;
l'interface propose aussi **Paramètres → Télécharger une sauvegarde JSON**.

## Fonctionnement général

- Authentification par sessions HTTP, mots de passe hachés (bcrypt),
  limitation des tentatives de connexion.
- L'administrateur crée les utilisateurs (**Gestion → Utilisateurs**) et
  coche les modules autorisés de chacun.
- Devise de facture imposée identique à celle de la proforma ; blocage en
  cas de dépassement de quantité ou de montant par article.
- Healthcheck intégré : `GET /api/health`.
