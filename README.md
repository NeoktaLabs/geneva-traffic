# Geneva Transit

Carte indépendante des transports publics genevois. Elle montre les bus des lignes **1, 5, 8, 10, 11, 22 et 25** dans les deux sens. Chaque position est une estimation entre deux arrêts. La carte n’a pas accès au GPS des véhicules.

## Utiliser la carte

- **Se situer** — Autoriser la localisation à l’ouverture pour voir sa position en bleu et les arrêts les plus proches dans la recherche. Le bouton cible recentre le plan. On peut refuser et utiliser la carte normalement.
- **Explorer** — Glisser pour se déplacer, pincer avec deux doigts pour zoomer. Sur ordinateur, la molette, les touches + et − et les flèches fonctionnent aussi. Le bouton de cadrage ramène à une vue d’ensemble.
- **Suivre une ligne** — Choisir son numéro ou « Toutes ». La couleur et le numéro identifient la ligne. La petite flèche indique le sens de circulation. Toucher un bus affiche sa destination, ses prochains arrêts, les heures et les écarts prévus. Les liens directs acceptent par exemple `?ligne=22`.
- **Voir les passages** — Toucher un point sur la carte ou rechercher l’un des 870 arrêts de l’extrait TPG, avec ou sans accents. Les arrêts des autres lignes apparaissent en zoomant. La fiche en ligne inclut les autres services disponibles à l’arrêt, même si la carte est filtrée.
- **Trouver son quai** — Dans la fiche de l’arrêt, toucher la lettre du quai à côté de la destination et de l’heure du départ pour centrer la carte. La fiche du bus et les trajets directs proposent aussi ce raccourci. La carte utilise les changements annoncés pour la même course et le même jour de service. Le GTFS fournit 1 932 positions sur 869 arrêts. Creux-de-Genthod, gare ne dispose pas de repère dans cet extrait. Un code inconnu reste indiqué hors plan. Certains départs n’ont pas de quai attribué.
- **Voir le trafic** — Les rues en rouge clair sont ralenties, celles en rouge foncé ont un trafic dense. La légende indique l’heure de la mesure la plus récente. Une rue sans couleur peut être fluide ou sans données. Toucher l’état du réseau puis décocher « Trafic routier » pour désactiver la couche et son effet sur la position des bus.
- **Préparer un trajet** — Ouvrir « Trajet » ou choisir « Partir d’ici » ou « Aller ici » dans une fiche. Sélectionner deux arrêts dans les suggestions. Le calculateur propose jusqu’à trois trajets avec durée, horaires, correspondances et marche selon les données disponibles.
- **Comprendre le direct** — Toucher l’état du réseau pour connaître le nombre de bus avec prévisions, suspendre les requêtes ou accéder à la simulation fictive dans `demo.html`. « Prévisions » donne accès au nombre de courses en attente de données. « Passer aux horaires théoriques » permet de voir aussi les courses sans correction.

## Données et confidentialité

Le navigateur peut demander la permission de géolocalisation sur HTTPS ou sur un serveur local. L’application conserve la position en mémoire sur l’appareil et calcule les distances à vol d’oiseau en coordonnées suisses MN95. Elle ne transmet pas les coordonnées GPS à l’API de transport.

Sur le site, une connexion WebSocket vers `/api/live` reçoit les prévisions communes, les moyennes et les ralentissements. Le navigateur envoie seulement l’identifiant de l’arrêt dont le tableau est ouvert. La position GPS et les recherches de noms restent dans le navigateur. Les requêtes de tuiles cartographiques indiquent à l’hébergeur la zone consultée. Les fichiers de la carte sont servis depuis le même domaine. Les tuiles ont un nom dérivé de leur contenu et peuvent être gardées un an en cache.

Le Worker utilise la [Transport API suisse](https://transport.opendata.ch/docs.html) pour les courses et les départs. La recherche manuelle d’itinéraire appelle encore `/v1/connections` directement depuis le navigateur avec les deux identifiants d’arrêt, sans clé, cookies ni référent. Le fournisseur voit alors l’adresse IP du visiteur. Le résultat est réutilisé pendant 45 secondes.

- Le Worker interroge `/v1/trip` et `/v1/stationboard` en lots partagés. L’objectif est une nouvelle prévision toutes les 30 secondes pour chaque course en circulation. Les dates de réception sont conservées. Un même message reçu deux fois ne confirme aucun passage.
- Un seul tableau sert aux voyageurs du même arrêt. Il contient jusqu’à 18 départs. Les consultations au terminus et les autres arrêts sont traités à tour de rôle. Si de nombreux arrêts sont consultés à la fois, les horaires locaux des sept lignes sont affichés en attendant la prochaine réponse.
- Les prévisions et tableaux expirent au bout de 90 secondes. Sans données récentes, la carte affiche « Horaires » et indique qu’il s’agit d’horaires théoriques. Elle ne redirige jamais tous les visiteurs vers les services publics en cas de défaillance du Worker. Les reconnexions sont espacées progressivement avec un délai aléatoire.
- Le dossier source contient aussi une version autonome. Ouvrir `index.html` en `file://` conserve le plan complet et le mode individuel de consultation des fournisseurs. Pour un site public, utiliser la construction `dist/` et le Worker. L’onglet peut être suspendu par le navigateur.

## Sources et limites

**Horaires.** [Extrait GTFS suisse 2027](https://data.opentransportdata.swiss/fr/dataset/timetable-2027-gtfs2020) du 19 décembre 2026, agence TPG 881, valable du 13 décembre 2026 au 11 décembre 2027. [Conditions d’utilisation](https://opentransportdata.swiss/fr/terms-of-use/). Les calendriers comprennent les exceptions et les courses après minuit. Les heures suivent le fuseau de Genève. La recherche regroupe les quais par identifiant d’arrêt.

**Carte.** [Plan vectoriel du SITG](https://sitg.ge.ch/donnee-rgeo/ge-1212) extrait le 24 décembre 2026, en [accès libre de niveau A](https://sitg.ge.ch/ressources/conditions-utilisation-donnees). Le plan régional simplifié couvre environ 35 × 35 km. Le plan urbain détaillé couvre environ 15 × 13 km. Couches sélectionnées, arrondies au mètre et restylées. Noms de quartiers placés manuellement.

**Tracés.** Les [géométries TPG du SITG](https://sitg.ge.ch/jeudonnees/tpg-lignes) du 17 décembre 2026 sont réassemblées entre les quais dans l’ordre GTFS. La ligne 1 comprend les deux branches régulières. Les pointillés signalent les tronçons approximatifs, notamment les raccords directs entre deux arrêts et les passages de la ligne 10 reconstruits à partir des lignes 14 et 2.

**Circulation routière.** [Infomobilité, OCT et SITG](https://sitg.ge.ch/applications/trafic-en-temps-reel), [service public du canton](https://app2.ge.ch/tergeoservices/rest/services/Hosted/SEGMENTS_INFOMOBILITE_LAST_RELATIONAL/FeatureServer/0). Le Worker lit les tronçons toutes les minutes et partage les changements avec les cartes ouvertes. Les mesures disparaissent de la carte après cinq minutes. Les états 2 et 3 sont recolorés en rouge clair et foncé. Les segments sans mesure exploitable sont ignorés.

**Effet sur le bus.** Le trafic routier ne donne pas la vitesse d’un bus en voie réservée. Le calcul répartit une partie du temps supplémentaire déjà prévu entre deux arrêts sur la portion ralentie, sans modifier les heures de départ et d’arrivée. Il faut deux prévisions, un tracé de la ligne, un ralentissement dans le même sens (écart maximal de 30°) à moins de 12 m sur au moins 35 m, et un indice de confiance de 50 ou plus. Ces seuils sont des choix de modélisation. Sans ces conditions, le calcul reste linéaire.

**Passages probables.** Dans la fiche du bus, le dernier départ dont l’heure prévue concorde sur deux lectures successives et est passée à la seconde lecture est indiqué comme probable. Une correction ultérieure peut déplacer ce repère et la position estimée. Le flux ne fournit pas de preuve du passage physique.

**Départ du terminus.** La carte compare la course au tableau du terminus par identifiant, date, ligne, opérateur, destination et heure théorique. Elle retient le départ le plus tardif annoncé. La disparition du tableau ne confirme pas le départ.

**Filtre en ligne.** L’API peut renvoyer un retard nul partout avant même le départ. Pour limiter les faux départs, la carte attend au moins une heure corrigée différente de l’horaire sur la course, relue à partir de l’heure corrigée. Un simple retard prévu plus loin ne suffit pas. Ce critère ne prouve pas qu’un bus a démarré. Un bus ponctuel peut rester masqué pendant toute sa course. Les horaires restent disponibles dans les fiches des arrêts. Les tests de la ligne 25 rejouent les réponses pour les courses 239 et 575 du 24 décembre 2026 autour de midi à Perle du Lac et Jardin Botanique.

**Positions.** Une course ne permet pas d’identifier un véhicule physique. Le calcul vérifie la date, l’opérateur, la ligne, la destination, la séquence des arrêts et les heures avant d’appliquer les prévisions. Une annulation reconnue retire le bus de la carte. La position est interpolée entre deux passages et tient compte des attentes et des ralentissements admissibles. Les perturbations, déviations et courses ajoutées peuvent manquer. Sélectionner un bus met en évidence le tronçon estimé. Pour éviter de superposer les bus, la carte peut écarter les pictogrammes voisins. Le bus sélectionné reste centré sur sa position calculée.

## Apprentissage des durées

Pour l’apprentissage, une tâche programmée se déclenche chaque minute, même quand la carte est fermée. Elle alterne les sept lignes et les sens de circulation. Elle consulte au plus une course terminée par minute, dont l’arrivée théorique remonte à 2 à 35 minutes, et relève le trafic du SITG. Un statut 429 du service de transport suspend les consultations pendant au moins deux minutes. Le collecteur ne reçoit aucune position d’utilisateur.

Le calcul réutilise les contrôles de la carte sur les horaires, les arrêts et les annulations. Il ignore les courses sans correction, les prévisions futures, les doublons et les segments sans deux heures prévues exploitables. Il mesure du départ au prochain arrêt, hors attente au quai. Il retient les durées de 10 à 600 secondes. Les heures sources sont souvent arrondies à la minute. Les trajets très courts et les courses ponctuelles peuvent être sous-représentés. La précision réelle reste à mesurer sur le terrain.

Les séries sont séparées par ligne, sens, tronçon, semaine ou week-end et heure de Genève (6–9 h, 9–16 h, 16–19 h et nuit). Les ralentissements sont rapprochés des relevés routiers de l’époque, gardés pendant deux heures. Un Durable Object SQLite conserve jusqu’à 20 durées par groupe. Les valeurs vieilles de 42 jours et celles d’une autre édition GTFS sont exclues. Les moyennes générales et celles avec ralentissement demandent chacune au moins cinq valeurs.

Le flux diffuse les moyennes toutes les dix minutes. La route de diagnostic `GET /api/times` expose aussi ces moyennes, les effectifs et les dates techniques, sans relevé individuel. Les durées permettent de répartir le temps entre deux prévisions quand des heures intermédiaires manquent et de limiter la part des retards attribuée à la route. Elles ne confirment jamais un départ. Sans historique disponible, la carte fonctionne comme avant.

## Développement et publication

Le dossier de travail est le dépôt GitHub Desktop `geneva-traffic`. Node.js et Chrome sont utilisés pour les tests. La régénération des données nécessite aussi Python 3.11 ou ultérieur et curl.

- `npm ci` installe les dépendances de développement.
- `npm test` vérifie les sept lignes, les calendriers, la recherche, les prévisions, les quais, les passages probables, le trafic, les trajets et le collecteur avec Miniflare. Les tests Chrome couvrent les largeurs de 320, 390 et 1 250 pixels, le geste à deux doigts et la localisation autorisée ou refusée. Ils utilisent des données locales, dont des réponses réduites de transport.opendata.ch des 24 et 27 décembre 2026 dans `tests/fixtures/`.
- `npm run test:load` ouvre localement 100, 1 000 puis 10 000 connexions WebSocket avec Node et workerd. Prévoir suffisamment de descripteurs de fichiers. Le simulateur intercepte les appels aux fournisseurs. Chaque client attend une mise à jour après la montée en charge, le trafic et les 18 lignes du tableau de son arrêt. Les 115 courses simulées empruntent les tracés des sept lignes. Les dix arrêts testés sont partagés. Ce scénario court mesure des connexions, sans simuler 10 000 navigateurs ni reproduire les limites de production.
- `npm run build` génère `dist/` avec les seuls fichiers publics. Pour Cloudflare Pages, la commande de construction est `npm run build` et le dossier de sortie est `dist`.
- `npm run dev` utilise Wrangler en local sur `127.0.0.1` avec `wrangler.worker.jsonc` et les données locales. Relancer après modification des sources.
- Pour publier depuis GitHub Desktop, inclure les sources et les huit fichiers de `data/`, puis faire un commit et synchroniser la branche reliée à Cloudflare. Les sources brutes, `node_modules/`, `.cache/`, `dist/` et les paramètres locaux sont ignorés par Git.

### Activer le collecteur sur Cloudflare

1. Synchroniser le dépôt après les tests. Créer un projet **Workers** relié à la même branche GitHub ou configurer le Worker existant. Le nom configuré est `geneva-transit` dans `wrangler.worker.jsonc`. Pour un autre nom, adapter la propriété `name` et la liaison éventuelle.
2. Garder la racine du dépôt. Pour Workers, laisser la commande de construction vide et utiliser `npm run deploy` comme commande de déploiement de production. Ce script lance Wrangler avec le fichier dédié. Wrangler exécute déjà `npm run build`, prépare les fichiers publics, crée la classe SQLite par migration et enregistre le déclencheur chaque minute. Aucune base ni clé payante à créer. Pour essayer la compilation sans publier, utiliser `npm run deploy -- --dry-run`.
3. Le Worker sert directement la carte. Pour **conserver son adresse Pages**, laisser `npm run build` et `dist` dans Pages, puis ouvrir **Settings → Bindings → Add → Service binding** du projet Pages. Ajouter `LEARNING` vers le Worker déployé en production et redéployer Pages. Les fonctions `/api/live` et `/api/times` utilisent cette liaison. Les autres chemins restent statiques grâce à `_routes.json`, généré pour Pages. Sans liaison, la carte utilise les horaires théoriques.
4. Vérifier que la connexion WebSocket `/api/live` reçoit un statut 101 puis des messages. Vérifier aussi `/api/times` sur le site. Une réponse JSON indique une liaison active. `lastSample` passe de zéro à un horodatage en millisecondes après la première course exploitable. Le cache dure dix minutes. Toucher le statut de la carte pour voir la couverture du créneau. Le premier déclenchement peut prendre jusqu’à quinze minutes. Les moyennes apparaissent progressivement selon la desserte et la qualité des prévisions.

### Capacité et budget de l’offre gratuite

Le même Durable Object SQLite distribue le direct et apprend les durées. Tant qu’il y a des connexions, une alarme lance un lot toutes les dix secondes, avec au plus 45 requêtes de transport dont au plus dix tableaux et cinq appels simultanés. Chaque arrêt demandé doit être connu du catalogue. Les connexions d’une autre origine sont refusées et une connexion peut changer d’arrêt jusqu’à 30 fois par minute. Le serveur renouvelle les données indépendamment du nombre de visiteurs. Un service lent, une forte diversité d’arrêts ou des réponses 429 réduisent la couverture. Les limites des fournisseurs restent applicables.

| Ressource | Ordre de grandeur sur une journée |
| --- | --- |
| Déclencheur d’apprentissage | 1 440 invocations |
| Alarmes du direct continu | Environ 8 640 invocations, hors reprises |
| Connexions WebSocket | Une requête à l’ouverture et à chaque reconnexion |
| Messages sortants | Sans coût de requête supplémentaire |
| Messages entrants dans le Durable Object | 20 messages pour une requête facturée |
| Durée pour un seul objet actif 24 heures | Environ 11 059 Go-s sur 13 000 inclus |

Exemple indicatif pour 10 000 ouvertures directes sans reconnexion avec chacune un choix d’arrêt. Le Worker reçoit environ 11 440 invocations et le Durable Object environ 20 580 requêtes comptabilisées, apprentissage et alarmes inclus. Prévoir une marge pour les autres routes, la liaison Pages, les nouvelles sessions, les incidents et les autres applications du compte. Le nombre d’utilisateurs simultanés ne détermine pas à lui seul le coût.

Rester sur **Workers Free** et surveiller dans Cloudflare les requêtes, la durée, les lectures et écritures SQLite, les erreurs et les reconnexions. Les plafonds gratuits incluent 100 000 requêtes Workers et 100 000 requêtes Durable Objects par jour, cinq millions de lignes lues et 100 000 lignes écrites. Les alarmes écrivent aussi dans le stockage. Une saturation peut interrompre le direct. Un seul objet a une limite indicative de 1 000 requêtes par seconde et un plafond de 32 768 connexions hibernables. La mémoire, le processeur et les rafales peuvent limiter la capacité avant ces seuils. Pour une forte exposition, appliquer les protections de trafic disponibles sur le domaine avant le Worker.

Références [limites Workers](https://developers.cloudflare.com/workers/platform/limits/), [tarification WebSocket](https://developers.cloudflare.com/workers/platform/pricing/), [quotas Durable Objects](https://developers.cloudflare.com/durable-objects/platform/pricing/), [limites par objet](https://developers.cloudflare.com/durable-objects/platform/limits/), [déclencheurs](https://developers.cloudflare.com/workers/configuration/cron-triggers/) et [liaisons Pages](https://developers.cloudflare.com/pages/functions/bindings/).

### Renouveler les données

1. Vérifier le millésime et les liens dans `scripts/download.sh`. Mettre de côté les anciennes sources si elles doivent être remplacées. La commande `npm run download` télécharge uniquement les fichiers absents de `.cache/`.
2. Exécuter `npm run data` pour produire le plan régional, les arrêts et les sept horaires. Examiner les raccords signalés. Les données SITG évoluent indépendamment du GTFS daté.
3. Vérifier la période, les destinations, les variantes et les mentions de source, puis relancer `npm test` et `npm run build`. Le déploiement normal utilise les extraits versionnés sans télécharger les archives.
