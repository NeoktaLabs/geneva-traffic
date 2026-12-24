# Geneva Transit

Carte indépendante des transports publics genevois. Elle montre les bus des lignes **1, 10, 11, 22 et 25** dans les deux sens. Chaque position est une estimation entre deux arrêts. La carte n’a pas accès au GPS des véhicules.

## Utiliser la carte

- **Se situer** — Autoriser la localisation à l’ouverture pour voir sa position en bleu et les arrêts les plus proches dans la recherche. Le bouton cible recentre le plan. On peut refuser et utiliser la carte normalement.
- **Explorer** — Glisser pour se déplacer, pincer avec deux doigts pour zoomer. Sur ordinateur, la molette, les touches + et − et les flèches fonctionnent aussi. Le bouton de cadrage ramène à une vue d’ensemble.
- **Suivre une ligne** — Choisir son numéro ou « Toutes ». La couleur et le numéro identifient la ligne. La petite flèche indique le sens de circulation. Toucher un bus affiche sa destination, ses prochains arrêts, les heures et les écarts prévus. Les liens directs acceptent par exemple `?ligne=22`.
- **Voir les passages** — Toucher un point sur la carte ou rechercher l’un des 870 arrêts de l’extrait TPG, avec ou sans accents. Les arrêts des autres lignes apparaissent en zoomant. La fiche en ligne inclut les autres services disponibles à l’arrêt, même si la carte est filtrée.
- **Préparer un trajet** — Ouvrir « Trajet » ou choisir « Partir d’ici » ou « Aller ici » dans une fiche. Sélectionner deux arrêts dans les suggestions. Le calculateur propose jusqu’à trois trajets avec durée, horaires, correspondances et marche selon les données disponibles.
- **Comprendre le direct** — Toucher l’état du réseau pour connaître le nombre de bus avec prévisions, suspendre les requêtes ou accéder à la simulation fictive dans `demo.html`. « Prévisions » donne accès au nombre de courses en attente de données. « Passer aux horaires théoriques » permet de voir aussi les courses sans correction.

## Données et confidentialité

Le navigateur peut demander la permission de géolocalisation sur HTTPS ou sur un serveur local. L’application conserve la position en mémoire sur l’appareil et calcule les distances à vol d’oiseau en coordonnées suisses MN95. Elle ne transmet pas les coordonnées GPS à l’API de transport.

La [Transport API suisse](https://transport.opendata.ch/docs.html) est interrogée sans clé, cookies ni référent. Le service reçoit les informations réseau habituelles dont l’adresse IP. Le navigateur envoie les identifiants de course et la date de service pour les prévisions, ou les identifiants d’arrêts pour les départs et les trajets. Le texte saisi dans les champs est recherché localement.

- `/v1/trip` fournit les heures prévues et retards. Deux requêtes de course au maximum sont simultanées pour l’ensemble des lignes. Priorité aux bus en circulation. Une course est relue environ toutes les 45 secondes, et jusqu’à toutes les 15 secondes près du départ, sur les deux derniers tronçons et pour le bus sélectionné. Les appels sont suspendus dans un onglet masqué. Les corrections expirent après 90 secondes. Une réponse HTTP 429 suspend les appels de course pendant au moins deux minutes.
- `/v1/stationboard` fournit jusqu’à 18 départs pour l’arrêt choisi. Le tableau ouvert et les contrôles au terminus partagent un cache de 20 secondes par arrêt.
- `/v1/connections` recherche les prochains trajets à partir des deux arrêts sélectionnés.
- À l’ouverture hors ligne ou après désactivation des prévisions, les cinq lignes intégrées utilisent les horaires locaux. Si la connexion se coupe en cours de consultation, la carte conserve le filtre sur les prévisions et masque les positions périmées. Les horaires et les trajets directs restent consultables. L’ouverture du site distant nécessite une connexion. Le dossier complet permet aussi d’ouvrir `index.html` directement sur ordinateur.

## Sources et limites

**Horaires.** [Extrait GTFS suisse 2027](https://data.opentransportdata.swiss/fr/dataset/timetable-2027-gtfs2020) du 19 décembre 2026, agence TPG 881, valable du 13 décembre 2026 au 11 décembre 2027. [Conditions d’utilisation](https://opentransportdata.swiss/fr/terms-of-use/). Les calendriers comprennent les exceptions et les courses après minuit. Les heures suivent le fuseau de Genève. La recherche regroupe les quais par identifiant d’arrêt.

**Carte.** [Plan vectoriel du SITG](https://sitg.ge.ch/donnee-rgeo/ge-1212) extrait le 24 décembre 2026, en [accès libre de niveau A](https://sitg.ge.ch/ressources/conditions-utilisation-donnees). Le plan régional simplifié couvre environ 35 × 35 km. Le plan urbain détaillé couvre environ 15 × 13 km. Couches sélectionnées, arrondies au mètre et restylées. Noms de quartiers placés manuellement.

**Tracés.** Les [géométries TPG du SITG](https://sitg.ge.ch/jeudonnees/tpg-lignes) du 17 décembre 2026 sont réassemblées entre les quais dans l’ordre GTFS. La ligne 1 comprend les deux branches régulières. Les pointillés signalent les tronçons approximatifs, notamment les raccords directs entre deux arrêts et les passages de la ligne 10 reconstruits à partir des lignes 14 et 2.

**Départ du terminus.** La carte compare la course au tableau du terminus par identifiant, date, ligne, opérateur, destination et heure théorique. Elle retient le départ le plus tardif annoncé. La disparition du tableau ne confirme pas le départ.

**Filtre en ligne.** L’API peut renvoyer un retard nul partout avant même le départ. Pour limiter les faux départs, la carte attend au moins une heure corrigée différente de l’horaire sur la course, relue à partir de l’heure corrigée. Un simple retard prévu plus loin ne suffit pas. Ce critère ne prouve pas qu’un bus a démarré. Un bus ponctuel peut rester masqué pendant toute sa course. Les horaires restent disponibles dans les fiches des arrêts. Les tests de la ligne 25 rejouent les réponses pour les courses 239 et 575 du 24 décembre 2026 autour de midi à Perle du Lac et Jardin Botanique.

**Positions.** Une course ne permet pas d’identifier un véhicule physique. Le calcul vérifie la date, l’opérateur, la ligne, la destination, la séquence des arrêts et les heures avant d’appliquer les prévisions. Une annulation reconnue retire le bus de la carte. La position avance à vitesse constante entre deux passages et tient compte des attentes. Les perturbations, déviations et courses ajoutées peuvent manquer. Sélectionner un bus met en évidence le tronçon estimé. Pour éviter de superposer les bus, la carte peut écarter les pictogrammes voisins. Le bus sélectionné reste centré sur sa position calculée.

## Développement et publication

Le dossier de travail est le dépôt GitHub Desktop `geneva-traffic`. Node.js et Chrome sont utilisés pour les tests. La régénération des données nécessite aussi Python 3.11 ou ultérieur et curl.

- `npm ci` installe les dépendances de développement.
- `npm test` vérifie les cinq lignes, les calendriers, la recherche, les prévisions et les trajets. Les tests Chrome couvrent les largeurs de 320, 390 et 1 250 pixels, le geste à deux doigts et la localisation autorisée ou refusée. Ils utilisent des données locales, dont des réponses réduites de transport.opendata.ch du 24 décembre 2026 dans `tests/fixtures/`.
- `npm run build` génère `dist/` avec les seuls fichiers publics. Pour Cloudflare Pages, la commande de construction est `npm run build` et le dossier de sortie est `dist`.
- `npm run dev` utilise Wrangler en local sur `127.0.0.1` avec la configuration statique de `wrangler.jsonc`. Relancer après modification des sources.
- Pour publier depuis GitHub Desktop, inclure les sources et les six fichiers de `data/`, puis faire un commit et synchroniser la branche reliée à Cloudflare. Les sources brutes, `node_modules/`, `.cache/`, `dist/` et les paramètres locaux sont ignorés par Git.

### Renouveler les données

1. Vérifier le millésime et les liens dans `scripts/download.sh`. Mettre de côté les anciennes sources si elles doivent être remplacées. La commande `npm run download` télécharge uniquement les fichiers absents de `.cache/`.
2. Exécuter `npm run data` pour produire le plan régional, les arrêts et les cinq horaires. Examiner les raccords signalés. Les données SITG évoluent indépendamment du GTFS daté.
3. Vérifier la période, les destinations, les variantes et les mentions de source, puis relancer `npm test` et `npm run build`. Le déploiement normal utilise les extraits versionnés sans télécharger les archives.
