# Service de sauvegarde

Ce serveur Express reçoit les arbres modifiés sur `POST /api/family-data` et crée un commit dans le dépôt GitHub. Le site GitHub Pages et ce service, hébergé notamment sur Render, sont déployés séparément.

## Configuration

Copier `backend/.env.example` vers `backend/.env`, puis renseigner les variables :

| Variable | Rôle |
| --- | --- |
| `GITHUB_TOKEN` | Jeton GitHub avec le droit `contents:write` sur le dépôt. |
| `GITHUB_OWNER`, `GITHUB_REPO` | Propriétaire et nom du dépôt. |
| `GITHUB_BRANCH` | Branche modifiée, `dev` par défaut. |
| `DATA_SOURCES` | Liste autorisée `id:chemin`, relative à la racine du dépôt. |
| `DEFAULT_DATA_SOURCE` | Source utilisée si le client n’en précise pas ; première source par défaut. |
| `TARGET_DATA_FILES` | Ancienne configuration optionnelle ; préférer `DATA_SOURCES`. |
| `API_AUTH_TOKEN` | Valeur optionnelle attendue dans l’en-tête `x-api-key`. |
| `CORS_ALLOW_ORIGIN` | Origine autorisée, `*` par défaut. |
| `PORT` | Port du serveur, `8788` par défaut. |

Sans configuration explicite des sources, les chemins sont :

```text
principal:site/data/principal.json,racine:site/data/racine.json,montfort:site/data/montfort.json
```

Le navigateur envoie uniquement l’identifiant de source ; le serveur choisit le chemin autorisé. `GET /health` expose les sources effectivement configurées pour vérifier le déploiement.

`montfort` est une source compilée en consultation. Une tentative de sauvegarde renvoie HTTP 403, même si elle figure dans `DATA_SOURCES`. Sa régénération est documentée dans le README principal ; les deux arbres d’origine restent éditables.

Le journal de recherche dispose de routes séparées : `GET /api/research-notes` lit la version courante ; `POST /api/research-notes`, avec la même authentification que les arbres, met à jour un dossier dans `site/data/research-notes.json`. Le corps contient `entry` et `expectedRevision` (révision du dossier). Le serveur valide le contenu, conserve l’historique et refuse HTTP 409 si ce dossier a changé ; une mise à jour concurrente du Git reste également protégée par `updateRef` sans force. Les données des arbres ne sont pas écrites par cette route. La prérequête CORS est prise en charge.

## Exécution

Depuis la racine du dépôt :

```bash
npm ci
npm run backend
```

Les dépendances du backend sont des dépendances de production ; une installation `npm ci --omit=dev` fonctionne aussi. Le serveur charge `backend/.env`, puis le `.env` du répertoire de lancement, sans remplacer les variables déjà définies dans l’environnement.

Pour utiliser ce backend depuis le site, renseigner `window.GENEA_API_CONFIG.baseUrl` dans `site/index.html` et, si nécessaire, `apiKey`. Le serveur de développement `npm run edit` utilise ses propres sauvegardes locales.

## Corrections de l’atelier

Redéployer le service sur Render avant d’activer l’édition en ligne. Vérifier la branche de destination avant tout essai en écriture.

- `GET /api/research-corrections?personId=8` renvoie les fiches comparables de `principal` et `racine` et leur historique.
- `POST /api/research-corrections` reçoit `personId`, `caseId`, `source`, `reason` et `changes`. Chaque changement contient `field`, `before` par arbre, `targets` et `value`. Les dates acceptent JJ/MM/AAAA ou AAAA.
- Pour annuler, envoyer `personId` et `undoId` au même point d’entrée. En cas de conflit, relire les fiches avant toute nouvelle validation.

Une écriture enregistre les arbres concernés et le journal dans un même commit GitHub. Le journal est publié avec le site. Les sauvegardes complètes de l’éditeur transmettent aussi `baseVersion` pour détecter les modifications concurrentes. Recharger les anciens onglets pour bénéficier de cette protection.

## Migration sur Render

Le point d’entrée reste `backend/server.js` et la commande de démarrage reste `npm run backend`. Le répertoire de travail doit être la racine du dépôt.

Mettre les variables à jour avec :

```text
DATA_SOURCES=principal:site/data/principal.json,racine:site/data/racine.json,montfort:site/data/montfort.json
DEFAULT_DATA_SOURCE=principal
```

Le module `data-sources.js` convertit également les anciennes valeurs `index/data_db.json`, `deschampsberger/index/data_db.json` et `data_db.json` vers les nouveaux chemins, y compris dans `TARGET_DATA_FILES`. Cette compatibilité évite de recréer les anciens fichiers après déplacement.

Redéployer le backend avec cette version avant de reprendre l’édition en ligne : une ancienne instance du serveur ne connaît pas les nouveaux chemins. La branche configurée doit contenir elle aussi la nouvelle arborescence. GitHub Pages ne redéploie pas le service Render.
