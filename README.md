# Geneva Transit

Application indépendante de suivi des TPG à Genève. La carte s’ouvre sur la ligne 22 entre Jardin Botanique et Carouge, Rondeau. La ligne 10 reste disponible entre Genève-Aéroport et Rive. Les positions sont **estimées à partir des prévisions de passage** lorsqu’elles sont disponibles et de l’horaire local sinon. Aucun relevé GPS n’est utilisé.

## Sur Mac

Double-cliquer sur `index.html` dans le Finder. La carte, les horaires et les pictogrammes fonctionnent hors ligne sans serveur, compte, clé ou installation. Garder le dossier entier, y compris `data/`. Les prévisions en direct nécessitent Internet. Aucune publication ni aucun serveur local ne sont nécessaires.

- Le bouton de prévisions en haut active ou désactive les requêtes en ligne. Elles sont activées à l’ouverture si le navigateur est connecté. Les écarts en minutes comparent le passage prévu à l’horaire initial. « À l’heure » correspond à un écart annoncé nul. « Horaire théorique » indique qu’aucune correction n’est appliquée au passage.
- La ligne 22 affiche par défaut les deux sens. Les bus turquoise vont vers Rondeau, les violets vers Jardin Botanique. La flèche suit la direction du tracé local et le pictogramme reste de face. Quand les bus se croisent, leurs pictogrammes peuvent être légèrement décalés pour rester sélectionnables. Les boutons de destination permettent d’isoler un sens.
- Sélectionner un petit bus pour voir ses prochains arrêts, ou un arrêt pour consulter les départs et les quais annoncés. En mode « Deux sens », les départs des deux quais sont classés par heure avec leur destination. Les services partiels affichent leur terminus effectif. Le sélecteur de ligne recharge la carte. Les liens directs acceptent `?ligne=10` et `?ligne=22`.
- Déplacer le plan par glissement ou avec les flèches. Utiliser les boutons ou la molette pour zoomer. Le repère sous le bouton moins recadre la ligne.
- Par défaut, la carte suit l’heure de Genève. Choisir une date et une heure fige la consultation à cette minute et utilise uniquement l’horaire local. « Maintenant » revient à l’horloge. Dans les tableaux, « +1 » désigne le lendemain.
- « Simulation » ouvre `demo.html` avec les huit véhicules fictifs, les filtres, la pause et le bouchon. Le schéma, les retards, les vitesses et les incertitudes de cette démo sont fictifs.

## Données intégrées et limites

**Plan et tracés.** Données SITG extraites le 24 décembre 2026, en [accès libre de niveau A](https://sitg.ge.ch/ressources/conditions-utilisation-donnees). Le [plan SITG](https://sitg.ge.ch/donnee-rgeo/ge-1212) est limité au secteur des deux lignes, environ 13 × 8,7 km. Les couches vectorielles sont sélectionnées, arrondies au mètre, réassemblées en MN95 et restylées dans les couleurs de l’application. Les noms de quartiers sont positionnés manuellement.

Les [géométries TPG du SITG](https://sitg.ge.ch/jeudonnees/tpg-lignes) du 17 décembre 2026 sont découpées entre quais. L’ordre des arrêts vient du GTFS. La ligne 22 suit les deux tracés du SITG entre Jardin Botanique et Rondeau. Pour la ligne 10, le SITG passe par les Charmilles dans les deux sens. L’horaire vers Rive passe par Servette. Les pointillés indiquent une reconstitution à partir de la ligne 14 entre Bouchet et Cornavin ou de la ligne 2 depuis Jonction vers Bel-Air. Des raccords locaux entre tracés et quais restent approximatifs. Voir aussi la [fiche TPG de la ligne 10](https://www.tpg.ch/fr/lignes/10).

**Arrêts et courses.** Source [opentransportdata.swiss, horaire 2027](https://data.opentransportdata.swiss/fr/dataset/timetable-2027-gtfs2020), fichier GTFS du 19 décembre 2026, valable du 13 décembre 2026 au 11 décembre 2027. [Conditions d’utilisation](https://opentransportdata.swiss/fr/terms-of-use/). L’extrait annuel comprend les calendriers et exceptions, y compris les heures après 24 h. La ligne 22 compte 549 courses distinctes et 32 arrêts sur chaque parcours complet. La ligne 10 compte 1 151 courses distinctes, avec 16 arrêts vers Rive et 19 vers l’aéroport. Les quais peuvent différer d’une course à l’autre. Si le quai manque, la position utilise le quai le plus fréquent pour cet arrêt, ce sens et cette destination, sans annoncer de lettre de quai.

L’agence GTFS est `881`, les routes sont `92-22-I-j27-1` et `92-10-H-j27-1` pour cette édition. L’import conserve le `trip_id`, le `service_id`, le `direction_id`, le SJYID (`original_trip_id`) et les identifiants d’arrêt. Une course n’identifie pas un véhicule physique. L’application interpole à vitesse constante entre le départ et l’arrivée suivante et respecte les attentes prévues. Deux passages à la même minute peuvent produire un saut. Les changements d’heure sont affichés en heure civile de Genève, sans distinction des deux occurrences d’une heure répétée.

## Prévisions en temps réel

La [Transport API suisse](https://transport.opendata.ch/docs.html#trip) permet de lire gratuitement une course entière via `GET https://transport.opendata.ch/v1/trip`. L’application transmet uniquement l’identifiant GTFS de la course et son jour de service, sans clé, cookie ni référent. Le service reçoit aussi les informations réseau habituelles, dont l’adresse IP. Aucun compte n’est nécessaire. L’interface [GTFS-RT nationale](https://opentransportdata.swiss/fr/cookbook/realtime-prediction-cookbook/gtfs-rt/) exige quant à elle une clé et ne publie pas de positions GPS.

- `realtime.js` interroge les courses de la ligne et des sens affichés. Il couvre les courses dont le départ est prévu dans les six prochaines minutes ou déjà passé et dont l’arrivée théorique remonte à douze minutes au maximum. Les courses encore en retard restent suivies au-delà si elles ont été détectées. Pour un arrêt sélectionné, jusqu’à quatre départs sont aussi recherchés dans les 90 prochaines minutes.
- Deux requêtes au maximum sont simultanées. Une course est relue après environ 45 secondes. Les appels sont suspendus dans un onglet masqué et en consultation à heure fixe. En cas de limitation HTTP 429, pause d’au moins deux minutes. Le cache reste en mémoire et expire après 90 secondes. L’heure affichée est celle de réception par l’application, pas celle d’un relevé du véhicule.
- La correspondance vérifie la course, la date de service, l’opérateur, le numéro, la destination, l’ordre des arrêts et les heures planifiées. Les prévisions d’arrivée et de départ sont traitées séparément, avec le retard en minutes comme solution de repli. La position est interpolée sur les tronçons existants avec ces horaires corrigés. Une course annulée reconnue disparaît de la carte et est indiquée comme supprimée dans les départs de l’arrêt.
- La couverture est variable. Les passages sans prévision restent théoriques. En cas de coupure détectée, de réponse incompatible ou de données périmées, l’application utilise les horaires locaux. Les courses ajoutées à la dernière minute, les déviations et les changements de parcours sont hors périmètre. Un décalage de prévision ne prouve pas l’immobilité d’un bus. Si les identifiants changent lors d’une nouvelle édition GTFS, renouveler l’extrait.

## Développement local

Projet sur la branche Git `main`, sans dépôt distant. Échanger en français et conserver les petits pictogrammes de face sans fond ni contour. Les fichiers fournis se suffisent à eux-mêmes pour utiliser l’application.

- `index.html`, `line.js`, `schedule.js` et `map.js` gèrent la vue horaire, les calculs et le plan. `styles.css` est partagé avec la démo, dont le moteur reste dans `app.js`.
- `data/geneva.js`, `data/line22.js` et `data/line10.js` contiennent les extraits locaux. Des scripts classiques permettent de les lire en ouvrant directement le fichier HTML.
- Les outils de développement utilisent Node.js, Python 3.11 ou supérieur, curl et Chrome. Versions testées sur ce Mac avec Node.js 26 et Python 3.15. Les dépendances npm sont réservées au développement.

### GitHub Desktop et Worker local

Ce dossier est déjà un dépôt Git. Dans GitHub Desktop, choisir « Ajouter un dépôt local » et sélectionner le dossier `geneva-transit` existant. Les fichiers à synchroniser comprennent les scripts, les trois extraits de `data/`, les tests, la configuration Wrangler et le verrou de dépendances. Les sources brutes, les dépendances installées, les fichiers d’environnement et les dossiers de travail sont ignorés par Git.

- `npm run build` prépare un répertoire `dist/` contenant uniquement les onze fichiers publics de l’application.
- `npm run dev` lance Wrangler en mode local sur `127.0.0.1` et exécute la préparation des fichiers. Arrêter avec Ctrl+C. Après modification des fichiers sources, relancer la commande pour reconstruire le dossier.
- `wrangler.jsonc` configure un Worker statique nommé `geneva-transit`. La synchronisation du dépôt ne déclenche aucun déploiement par elle-même. Une future [connexion à Workers Builds](https://developers.cloudflare.com/workers/ci-cd/builds/) se configure séparément. Le dépôt ne contient ni jeton ni workflow de publication.

### Tests

Après installation des outils par `npm ci`, lancer `npm test`. Les tests vérifient les itinéraires, les calendriers, l’interpolation de chaque course, la navigation hors ligne, les thèmes et la simulation à 320, 390 et 1 250 pixels. Les tests navigateur utilisent un profil Chrome temporaire. Les tests de prévisions rejouent localement des réponses réduites de transport.opendata.ch (données opentransportdata.swiss du 24 décembre 2026, courses 166 et 455 de la ligne 22 et 869 de la ligne 10, dans `tests/fixtures/`). Ils vérifient les écarts de passage, la position, le mode hors ligne et le retour au direct. Les tests automatisés ne dépendent pas de la disponibilité de l’API.

### Régénérer les extraits

1. `npm run download` récupère seulement les sources manquantes dans `.cache/`. Cette étape et l’installation npm nécessitent Internet. Les fichiers du SITG évoluent, contrairement au lien GTFS daté.
2. `npm run data` traite les sources présentes en local et régénère les trois fichiers de données.
3. `npm test` vérifie le résultat.

Aucune mise à jour automatique. Pour renouveler l’horaire, choisir une nouvelle archive du catalogue suisse, actualiser le lien dans `scripts/download.sh`, mettre de côté l’ancien cache et vérifier les variantes, les dates, les mentions de source et les tests de référence avant de remplacer l’extrait utilisé.
