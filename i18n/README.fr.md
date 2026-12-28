# Kitsune Router

**Your models. Your routes.**

Kitsune Router est une passerelle d’IA locale dont [ByKitsune](https://bykitsune.com) assure la maintenance et le financement. Vous choisissez les fournisseurs, les modèles, les comptes et l’ordre de repli. Vous n’avez besoin ni d’un compte ByKitsune ni d’un abonnement à une API hébergée. La passerelle transmet les requêtes aux fournisseurs configurés : son exécution en local ne signifie pas que l’inférence se fait hors ligne.

[English](../README.md) · [Dépôt](https://github.com/ByKitsune/kitsune-router) · [Historique](../CHANGELOG.md) · [Migration](../docs/MIGRATION.md)

## Fournisseur officiel ByKitsune

Sur `master`, le tableau de bord met ByKitsune en avant sans imposer son utilisation ni modifier l’ordre de vos routes. Dans **Providers → Connect ByKitsune**, ajoutez une clé du [tableau de bord ByKitsune](https://bykitsune.com/dashboard?tab=keys), puis sélectionnez **Fetch Models**. Utilisez les routes `bykitsune/<model-id>` du catalogue accessible avec cette clé. L’API du fournisseur (`https://api.bykitsune.com/v1`, authentification Bearer) est distincte de l’API locale à configurer dans vos clients.

## Publication et installation

**Kitsune Router 1.1.2** est paru le 23 décembre 2026 sur [GitHub](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.2). Le paquet est disponible dans le [registre npm](https://www.npmjs.com/package/@bykitsune/router/v/1.1.2). Les [changements ultérieurs sur `master`](../docs/audit/2026-12-28-upstream-reconciliation.md) ne font pas partie de ce paquet et n’ont donné lieu ni à une nouvelle publication ni à un déploiement. Pour les essayer, lancez les sources JavaScript et notez le commit : le numéro de version reste 1.1.2.

### Installation

**Vous utilisez déjà la passerelle ?** Avant l’installation ou le démarrage, arrêtez la passerelle, ses auxiliaires et tous les processus qui écrivent dans la base. Sauvegardez en lieu sûr **tout** le répertoire de données ainsi que les fichiers externes contenant des secrets. Conservez le chemin absolu de `DATA_DIR` et les valeurs effectives de `JWT_SECRET`, `API_KEY_SECRET` et `MACHINE_ID_SALT`. Suivez le [guide de migration](../docs/MIGRATION.md) ou la [procédure de mise à jour depuis les sources](../docs/audit/2026-12-22-js-router.md#updating-a-running-source-installation). Ne régénérez pas les secrets.

L’installation et l’exécution nécessitent **Bun >=1.4.4** (`bun --version`) et son module intégré `bun:sqlite`. npm est le registre, pas l’outil d’installation. Node.js n’est plus pris en charge. Par défaut, le lanceur peut écouter sur toutes les interfaces. Pour limiter l’accès à votre machine, choisissez l’une des deux méthodes suivantes :

```bash
bunx @bykitsune/router@1.1.2 --host 127.0.0.1

# Ou installez le lanceur globalement :
bun add -g @bykitsune/router@1.1.2
kitsune-router --host 127.0.0.1
```

Bun n’exécute les scripts d’installation que pour les paquets de confiance. Avant d’accorder cette autorisation, examinez `postinstall` : il prépare les données privées et le composant de la zone de notification.

### Nouvelle installation depuis les sources

Cette autre méthode démarre le serveur de développement de `master` à la racine du dépôt (shell POSIX). L’installation utilise `bun.lock` sans le modifier. L’intégration continue et la construction de l’image utilisent Bun 1.4.5. Pour la production, consultez le [guide d’installation](../docs/INSTALLATION.md#source-checkout).

`next dev` ne génère pas les secrets du lanceur. Sans `JWT_SECRET` aléatoire d’au moins 32 caractères, la connexion au tableau de bord échoue. L’exemple crée les secrets une seule fois dans `kitsune-router.source.env`, hors du dépôt. Si ce fichier existe déjà, vérifiez à quelle installation il appartient avant de continuer. Gardez-le confidentiel et réutilisez-le à chaque démarrage.

```bash
git clone https://github.com/ByKitsune/kitsune-router.git
cd kitsune-router
# Gardez les secrets hors du dépôt et des fichiers de production générés.
kitsune_env="$(dirname "$PWD")/kitsune-router.source.env"
bun - "$kitsune_env" "$PWD/.data" <<'BUN'
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
const values = {
  JWT_SECRET: randomBytes(32).toString("hex"),
  API_KEY_SECRET: randomBytes(32).toString("hex"),
  MACHINE_ID_SALT: randomBytes(32).toString("hex"),
  INITIAL_PASSWORD: randomBytes(24).toString("hex"),
  DATA_DIR: process.argv[3],
};
try {
  writeFileSync(process.argv[2], Object.entries(values).map(([key, value]) =>
    `${key}=${JSON.stringify(value)}`).join("\n") + "\n", { flag: "wx", mode: 0o600 });
} catch (error) {
  if (error.code !== "EEXIST") throw error; // Ne pas écraser une installation existante.
}
BUN
chmod 600 "$kitsune_env"
bun install --frozen-lockfile
bun run check:deps
bun --env-file="$kitsune_env" run dev --hostname 127.0.0.1
```

## Intégration

Avant tout accès à distance, définissez un `INITIAL_PASSWORD` robuste, exigez des clés d’API et utilisez HTTPS avec authentification. Ouvrez `http://127.0.0.1:20128/dashboard`. Dans **Providers**, connectez un compte dont l’utilisation via la passerelle est autorisée. Dans **Endpoint → API Keys**, créez une **clé de passerelle** pour le client. Ne lui transmettez ni clé du fournisseur ni jeton OAuth.

**Google peut suspendre ou bannir définitivement un compte** utilisé via OAuth avec Gemini CLI ou Antigravity sur une passerelle tierce. Ces deux profils sont désactivés par défaut. L’[acceptation explicite du risque](../docs/audit/2026-12-22-js-router.md#google-oauth-risk) au démarrage concerne tous les comptes du profil choisi, existants ou nouveaux. Elle ne vaut pas autorisation de Google. Les clés de l’API Gemini et l’autorisation Vertex AI sont indépendantes de ce choix.

Pour un client compatible OpenAI, utilisez l’URL de base `http://127.0.0.1:20128/v1`. Interrogez `GET /v1/models` avec la clé de passerelle comme jeton Bearer et choisissez l’identifiant exact d’un modèle de chat, ou créez le combo `my-route` de l’exemple. Ni le catalogue ni `/api/health` ne prouvent que le compte peut utiliser le modèle. Les essais de modèles peuvent être facturés.

L’exécutable est **`kitsune-router`** et l’identifiant du fournisseur dans le client est **`kitsunerouter`**. Pour Codex, intégrez ce bloc à `~/.codex/config.toml` sans écraser le reste de la configuration :

```toml
model_provider = "kitsunerouter"
model = "my-route"

[model_providers.kitsunerouter]
name = "Kitsune Router"
base_url = "http://127.0.0.1:20128/v1"
wire_api = "responses"
env_key = "KITSUNE_ROUTER_API_KEY"
```

Dans l’environnement de Codex, affectez la clé émise à `KITSUNE_ROUTER_API_KEY`. Pour Claude Code, placez cette clé dans `ANTHROPIC_AUTH_TOKEN` et définissez `ANTHROPIC_BASE_URL=http://127.0.0.1:20128` **sans** `/v1` : le client ajoute `/v1/messages`. [Exemples détaillés](../docs/INTEGRATIONS.md).

### Exploitation sur `master` après la version 1.1.2

- **Choisir l’API par modèle :** pour un modèle de chat personnalisé sur un nœud compatible OpenAI, réglez **Upstream API** sur **Chat Completions** ou **Responses API**. **Match Chat and Responses clients** conserve le protocole des clients Chat et Responses et utilise le réglage du nœud pour les autres. **Provider default** supprime la dérogation. Enregistrez avant de tester. L’URL de base et la clé du nœud restent inchangées.
- **Configurer Pi :** dans **CLI Tools → Pi**, sélectionnez les modèles un à un ou choisissez **Add all active models**. Vérifiez la destination, la clé et les limites avant d’appliquer les modifications. Sauvegardez d’abord `~/.pi/agent/models.json` ou, si `PI_CODING_AGENT_DIR` indique un répertoire absolu, le fichier `models.json` de ce répertoire. Les modifications se font sur la machine qui héberge la passerelle.
- **Connecter un client Ollama :** utilisez la clé de passerelle avec `POST /v1/api/chat`, et non `POST /api/chat`. Vous recevez par défaut un flux NDJSON ou, avec `stream: false`, un seul objet JSON.
- **Réserver un compte :** dans **Providers → Edit Connection → Pause routing until**, choisissez une heure future dans le fuseau horaire du navigateur. Videz le champ pour lever la pause plus tôt. Elle ne concerne que les nouvelles requêtes, sans annuler les envois précédents ni lever les autres restrictions.
- **Examiner un échec :** conservez le `x-request-id`. Si l’enregistrement des détails était déjà activé, recherchez cet identifiant exact dans **Console log** ou **Usage → Details** pour retrouver les tentatives et le parcours du combo. [Suivre une requête](../docs/OPERATIONS.md#trace-a-failed-request).
- **Éviter une double facturation :** le flux peut s’interrompre après un HTTP 200. Si une partie de la réponse a été produite, si des frais ont été engagés ou si l’acceptation de la requête reste incertaine, la passerelle ne relance pas la génération sur un autre compte ou membre du combo. Respectez `x-should-retry: false` et consultez l’historique et les frais du fournisseur avant tout nouvel envoi. Ne changez pas de compte pour contourner un refus d’accès.
- **Lire la consommation par clé :** dans **Usage → Select API key**, filtrez les [requêtes conservées](../docs/OPERATIONS.md#per-key-usage-reports) par `keyId`, jamais avec la clé secrète. **Custom** permet de choisir de 1 à 60 jours calendaires, dates incluses, sans dépasser la date du jour dans le fuseau de la passerelle. Si le fournisseur ne communique que le total des tokens, la répartition entre entrée et sortie reste inconnue. Une mesure nulle est différente d’une mesure absente. Distinguez les frais déclarés, les crédits et les estimations tarifaires.

## Migration et sécurité

Une fois l’ancienne passerelle et ses processus auxiliaires arrêtés, le démarrage peut migrer `~/.zenrouter` ou `~/.9router` vers `~/.kitsune-router` (répertoires correspondants sous `%APPDATA%` sous Windows). La migration vérifie un instantané cohérent de SQLite et les fichiers copiés. Les originaux restent intacts et les données existantes ne sont pas écrasées. Un `DATA_DIR` explicite reste prioritaire et n’est pas déplacé.

Incluez `db/data.sqlite`, `secrets.json`, `machine-id`, `auth/` et `mitm/` dans la sauvegarde. Ne changez pas les sels cryptographiques ni les certificats racines de confiance pour un simple changement de nom. La version 1.1.2 et `master` utilisent le [schéma 8](../docs/MIGRATION.md#schema-8-client-keys-in-usage-records). L’historique d’utilisation masque les clés, mais les fichiers privés et les sauvegardes peuvent contenir des identifiants en clair. Les nouveaux paramètres utilisent le préfixe `KITSUNE_ROUTER_*` et les en-têtes `x-kitsune-router-*`. Le port 20128 et `/v1/*` restent inchangés. Utilisez `kitsunerouter` dans le client, sans compter sur les anciens alias.

**Docker :** l’image `ghcr.io/bykitsune/kitsune-router` pour `linux/amd64` est publiée séparément. Vérifiez le tag, le condensat et vos droits de téléchargement : une publication sur GitHub ou npm ne garantit pas un accès anonyme à GHCR. Conservez le volume et montez-le au chemin effectif de `DATA_DIR` (`/app/data` par défaut ou le chemin absolu configuré). Si Linux empêche la vérification des processus, arrêtez le service, sauvegardez les données, puis conservez l’ancien chemin via `DATA_DIR` ou demandez une vérification avec les droits nécessaires. Ne contournez pas ce contrôle. [Docker](../DOCKER.md) · [Exploitation](../docs/OPERATIONS.md).

La migration ne recalcule pas les montants déjà enregistrés. Avant d’appliquer les tarifs actuels à l’historique, vérifiez **Usage → Update usage estimates → Preview changes**. Un prix inconnu n’est pas nul. Les [comparaisons facultatives avec les tarifs d’API](../docs/audit/2026-12-22-price-history.md) de Codex et Claude Code ne sont pas des factures. La compression dépend des données. Aucun gain fixe, quota illimité ou accès continu n’est garanti. Respectez les conditions et les restrictions régionales de chaque fournisseur. Il n’y a ni synchronisation automatique dans le cloud ni service hébergé par défaut.

## Versions antérieures

[GitHub Release v1.1.1](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.1) · [@bykitsune/router@1.1.1](https://www.npmjs.com/package/@bykitsune/router/v/1.1.1) · [ghcr.io/bykitsune/kitsune-router:1.1.1](https://github.com/ByKitsune/kitsune-router/blob/v1.1.1/DOCKER.md#run-111)

### Historique de novembre 2026

**La version 1.0.8** a été publiée sur npm, GitHub Releases et le GHCR canonique. Le [relevé de publication](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/33-1.0.6-publication-and-registry-verification-2026-11-05.md) consigne l’intégrité, la provenance et les essais réussis d’installation et d’exécution du paquet public. La publication et l’exécution de l’image GHCR ont été vérifiées avec authentification. La demande d’accès anonyme a reçu une réponse HTTP 401, sans établir le réglage de visibilité. Les contrôles locaux ne prouvent pas la publication.

Le correctif 1.0.8 préservait les dépendances de SQLite et du composant de la zone de notification. Dans la [procédure historique de npm 11.17](https://github.com/ByKitsune/kitsune-router/blob/v1.0.8/docs/INSTALLATION.md#npm-1117-script-review), l’autorisation du script de la CLI ne valait que pour cette installation globale.

**La version 1.0.7** a été publiée sur npm, GHCR et GitHub Releases à partir de `b7f77d07`. Les installations successives de SQLite et du composant de la zone de notification avec `--no-save` supprimaient leurs dépendances mutuelles. Lors du démarrage hors ligne observé, le contrôle de disponibilité n’a pas abouti en 30 secondes pendant la réparation. Cela ne démontrait pas une panne définitive de la base. Le tag et les fichiers publiés restent immuables.

**1.0.2 : conteneur privé, accès anonyme non confirmé et publication npm bloquée lors de cette vérification.** Source immuable `65c8b97d` : 9 041 tests réussis, 100 ignorés, aucun échec. L’exécution de récupération `40485038668` a publié `1.0.2` et `latest` sur GHCR. La lecture authentifiée a confirmé le condensat, la provenance et le document SPDX. L’image publiée a réussi un test de démarrage indépendant. Le paquet était toujours **private** : le propriétaire avait choisi Public sans confirmer et les demandes anonymes avaient reçu HTTP 401. npm a renvoyé E403 à la publication et HTTP 404 à la lecture publique. Le remplacement du jeton n’a pas été confirmé. Les options documentées à l’époque étaient les sources ou l’accès privé autorisé au conteneur. Il n’y a eu ni GitHub Release ni déploiement en production. [Preuves 1.0.2](../releases/RELEASE_NOTES_v1.0.2.md) · [Docker](../DOCKER.md).

Les tags restent immuables. `v1.0.1` à `74583402` a passé les contrôles SSH/CI, mais celui de GHCR a échoué avant la connexion et l’envoi de l’image. Il n’y a eu ni image canonique ni GitHub Release. La publication npm a échoué pour une raison non déterminée ; la lecture publique a renvoyé HTTP 404 le 2026-10-27. `v1.0.0` à `390a6567` n’a été publiée ni sur npm ni sur GHCR après l’échec du test de migration. [Tentative 1.0.1](../releases/RELEASE_NOTES_v1.0.1.md) · [Candidate 1.0.2](../releases/RELEASE_NOTES_v1.0.2.md). L’horloge de test et les diagnostics npm n’ont modifié ni le tri ni le refus en production lorsque le propriétaire ne peut pas être vérifié. Les anciens résultats ne vérifient pas la version 1.0.2 ; l’historique 0.x est conservé.

## Remerciements et licence

Merci aux auteurs/contributeurs de ZenRouter/9Router, dont Joy, ainsi qu’à [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI), [RTK](https://github.com/rtk-ai/rtk), [Caveman](https://github.com/JuliusBrussee/caveman) et [Ponytail](https://github.com/DietrichGebert/ponytail). Les mentions de copyright et la provenance historique restent conservées. Licence MIT : [LICENSE](../LICENSE).
