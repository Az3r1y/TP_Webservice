# Journal de décisions — Groupe : Envel, Soann et Dario

Langage et framework choisis : JavaScript, Node.js 24 avec Express 5
Base de données choisie : SQLite (le module `node:sqlite` est déjà inclus dans Node)

| Étape | Ce qu'on a décidé | Pourquoi | Ce qu'on a écarté |
|-------|-------------------|----------|-------------------|
| 0 | On part sur Node, Express et SQLite, avec un seul serveur. On a quatre ressources : `restaurants`, `orders`, `payments` et `users`. Les routes sont `GET /v1/orders`, `GET /v1/orders/{id}`, `POST /v1/restaurants/{id}/orders`, `POST /v1/orders/{id}/payments` et `GET /v1/users/{id}`. Les prix sont en centimes (les champs finissent par `Cents`) et les dates au format ISO 8601 en UTC. Toutes les erreurs ont la même forme. Le contrat est dans `openapi.yaml` et on l'a commité avant d'écrire le code. | Pour 5 routes, on voulait un outil simple qu'on connaît déjà. SQLite tient dans un seul fichier, il n'y a pas de serveur à installer, et 5 000 commandes c'est très peu pour lui. On met les prix en centimes parce que les nombres à virgule font des erreurs d'arrondi (0,1 + 0,2 ne donne pas exactement 0,3). La date ISO se lit pareil dans tous les langages. On crée une commande dans un restaurant, donc la route part du restaurant. Un paiement appartient à une commande, donc il est sous `/orders/{id}`. | Les microservices, Docker et Kubernetes, parce que c'est beaucoup trop pour 5 routes (la Lamborghini du cours). PostgreSQL, parce qu'il faut l'installer et qu'on n'en a pas besoin à cette taille. Les prix à virgule comme `24.9`. Les dates en timestamp comme `1795000000`, parce qu'on ne sait pas si c'est en secondes ou en millisecondes (le problème de Sarah dans le cas 8). |
| 1 | Les URL n'ont que des noms au pluriel : `orders`, `restaurants/{id}/orders`, `orders/{id}/payments`, `users/{id}`. La version est dans le chemin avec `/v1`. Quand on crée une commande, l'API répond 201 Created avec l'en-tête `Location`. Les données de test viennent d'un script (`npm run seed`) : 20 restaurants avec 5 plats chacun, 200 utilisateurs et 5 000 commandes. Le script tire ses valeurs au hasard, mais toujours à partir de la même graine. | Si on connaît `/v1/orders`, on devine tout seul `/v1/orders/12`. Avec la version dans le chemin, on la voit tout de suite dans les logs ou dans une URL copiée. Comme la graine ne change pas, on retrouve les mêmes données à chaque fois. Ça nous permet de refaire les captures et les tests sans surprise. Les 5 000 commandes sont insérées dans une seule transaction, donc ça prend moins d'une seconde. | Mettre la version dans un en-tête, parce qu'on ne la voit plus dans l'URL. Une bibliothèque comme Faker, parce que c'est une dépendance de plus juste pour des prénoms et des prix. Insérer les commandes une par une sans transaction, parce que c'est beaucoup plus lent. |
| 2 | Avant de coder, on a listé tout ce qui peut échouer. Un JSON illisible, un corps qui n'est pas un objet ou un id qui n'est pas un nombre donnent 400. Une commande, un restaurant, un utilisateur ou une route qui n'existe pas donnent 404. Un panier vide, un utilisateur inconnu, un plat qui n'est pas à la carte ou une quantité en dehors de 1 à 50 donnent 422, avec la liste des champs à corriger. Un moyen de paiement inconnu donne aussi 422. Une commande déjà payée donne 409. Un corps de plus de 100 ko donne 413, et un bug du serveur donne 500 sans détail technique. Toutes les erreurs suivent le format Problem Details (`type`, `title`, `status`, `detail` et parfois `errors`) avec `Content-Type: application/problem+json`. Il y a une seule fonction `sendProblem` et un seul middleware. Dans les routes, on écrit juste `throw new ApiError(404, "...")`. | Avec 400, le client sait que sa requête est mal écrite. Avec 422, il sait qu'elle est bien écrite mais que son contenu est refusé. Il sait donc s'il doit corriger sa syntaxe ou ses données. On renvoie toutes les erreurs de validation d'un coup, pour que le front puisse tout corriger en une fois. Le format standard, on l'explique une fois dans la doc et il se lit pareil partout. Express 5 envoie tout seul les erreurs des routes au middleware, donc on n'a pas besoin d'un `try/catch` dans chaque route. | Un format maison du genre `{ ok: false, error: "E42" }`, parce que seul le back le comprend (cas 2). Répondre 200 avec une erreur dans le corps. Renvoyer la stack trace dans les 500, parce que ça donne des infos à un attaquant. Copier le même bloc `res.status(...).json({...})` dans chaque route. |
| 3 | La liste renvoie 20 commandes par défaut et 100 au maximum. On pagine avec un curseur : `nextCursor` contient l'id de la dernière commande de la page, et il vaut `null` quand il n'y a plus rien. Si le client demande plus de 100, on plafonne à 100 sans erreur. Si `limit` ou `cursor` n'est pas un nombre, on répond 400. Voici la requête envoyée à la base : `SELECT id, restaurant_id, user_id, status, total_cents, created_at FROM orders WHERE id < ? ORDER BY id DESC LIMIT ?`, avec une limite égale à la taille de la page + 1. `EXPLAIN QUERY PLAN` donne `SEARCH orders USING INTEGER PRIMARY KEY (rowid<?)`. La base va donc directement au bon endroit grâce à la clé primaire. | 20 commandes, ça remplit bien un écran de téléphone. Avec 100 au maximum, la réponse reste légère (environ 13 ko). Le curseur reste rapide même très loin dans la liste, parce que la base saute directement à l'id. Avec un `OFFSET 200000`, elle lirait 200 000 lignes pour rien. En plus, avec le curseur, on ne voit pas deux fois la même commande quand de nouvelles arrivent pendant qu'on fait défiler. On a préféré plafonner plutôt que refuser : le client a quand même une réponse, et avec `nextCursor` il peut continuer. On lit une ligne de plus que la page pour savoir s'il y a une suite, ce qui évite un `COUNT(*)`. | Le numéro de page avec `OFFSET`, parce que c'est lent sur une grosse table et que la liste bouge quand des commandes arrivent. Tout lire puis découper avec `slice` en JavaScript, parce que la base aurait quand même tout lu. Refuser `limit=100000` avec un 400 : c'était possible, mais moins pratique pour le client. Renvoyer le nombre total de commandes, parce qu'il faudrait un `COUNT(*)` à chaque appel. |
| 4 | C'est le client qui fabrique la clé : un UUID par paiement, qu'il envoie dans l'en-tête `Idempotency-Key`. S'il réessaie, il renvoie la même. Le serveur range la clé dans la table `idempotency_keys` avec la demande et la réponse exacte, pendant 24 h. Au deuxième envoi, il renvoie la même réponse (même 201, même corps, même id de paiement) et ne débite rien. Sans clé, il répond 400 avec un message qui dit quoi faire. Si la même clé sert pour une autre commande, il répond 422. Si on envoie une nouvelle clé pour une commande déjà payée, il répond 409. Le paiement, le statut de la commande et la clé sont écrits dans la même transaction. En plus, un index unique dans la base empêche d'avoir deux paiements réussis pour la même commande. | Seul le client sait si deux envois sont un même paiement renvoyé après une coupure, ou deux vrais paiements. C'est donc à lui de fabriquer la clé. Si c'était le serveur, l'appli ne l'aurait jamais reçue au moment de la coupure. On renvoie la même réponse plutôt qu'une erreur, parce que l'appli qui réessaie veut juste savoir si le paiement est passé. Si elle recevait une erreur, elle croirait que le paiement a échoué alors qu'il a réussi. 24 h, c'est largement assez pour les nouveaux essais automatiques. La transaction évite d'avoir un paiement enregistré sans sa clé, sinon le prochain essai paierait une deuxième fois. On refuse les paiements sans clé parce que sans clé, on ne peut pas reconnaître un nouvel essai. Pour une nouvelle clé sur une commande déjà payée, on répond 409 au lieu de créer un deuxième paiement. Une commande ne se paie qu'une fois. Si l'appli a un bug et fabrique une nouvelle clé à chaque essai, le client serait débité deux fois, et c'est justement ce qu'on veut empêcher. Le sujet dit qu'une clé différente crée bien un nouveau paiement : c'est le cas chez nous, sur une commande qui n'est pas encore payée. C'est ce qu'on montre dans la preuve de l'étape 4. | Une clé fabriquée par le serveur. Une erreur 409 au deuxième envoi. Garder les clés pour toujours, parce que la table grossirait sans fin. Accepter un paiement sans clé, parce que ça referait le bug des trois dons de 20 € (cas 4). Se baser seulement sur « la commande est déjà payée » : ça marche pour cette route, mais pas pour une route où on peut payer plusieurs fois, comme un pourboire. |
| 5 | La table `users` contient `id`, `first_name`, `last_name`, `email`, `phone`, `password_hash`, `address` et `created_at`. Seuls `id`, `firstName` et `memberSince` (la date d'inscription) sortent de l'API. `email`, `phone`, `password_hash`, `address` et `last_name` ne sortent jamais. Pour qu'une colonne ajoutée demain ne sorte pas par accident, on choisit les champs à deux endroits. D'abord, la requête lit seulement `SELECT id, first_name, created_at FROM users`. C'est une seule requête préparée, `findPublicUser`, utilisée par le profil et par la commande. Ensuite, `toPublicUser` construit la réponse champ par champ. La liste des commandes, elle, ne renvoie que `userId`. | Le passager ou le restaurant ont juste besoin d'un prénom. Ce qu'on ne lit pas en base ne peut pas fuiter, même si quelqu'un fait `res.json(user)` par erreur. Comme la même fonction est utilisée partout, la commande ne peut pas renvoyer l'utilisateur complet si on oublie une route. On a aussi retiré le nom de famille, parce qu'avec un prénom, un nom et une ville, on retrouve souvent quelqu'un. | Faire `SELECT *` et supprimer ensuite les champs sensibles (`delete user.password_hash`), parce que toute nouvelle colonne sortirait par défaut. Cacher les champs côté front, parce qu'ils restent visibles dans la réponse (cas 5). Renvoyer l'utilisateur complet dans la commande « au cas où le front en aurait besoin ». |
| 6 | On compte par adresse IP, parce qu'il n'y a pas encore d'utilisateur connecté (ce sera le bloc 2). La limite est de 100 requêtes par minute et par IP, sur une fenêtre fixe. Au-delà, l'API répond 429 avec l'en-tête `Retry-After`, qui donne le nombre de secondes avant la fin de la fenêtre, et avec `RateLimit-Limit` et `RateLimit-Remaining`. Le contrôle passe en premier, avant la lecture du JSON et avant toute requête SQL. On l'a écrit nous-mêmes dans `src/rateLimit.js` (une trentaine de lignes). La boucle de 200 requêtes (`preuves/boucle_200.js`) donne 100 réponses 200 et 100 réponses 429, avec 0 requête SQL pour les 429. Un deuxième client reçoit 200 pendant que le premier est bloqué. Pour la question des 3 serveurs : chaque serveur aurait son propre compteur en mémoire. Un client réparti sur les 3 aurait droit à 300 requêtes au lieu de 100, et un redémarrage remettrait les compteurs à zéro. Il faudrait un compteur partagé dans Redis, avec `INCR rl:{ip}:{minute}` puis `EXPIRE` 60 secondes. `INCR` est atomique, donc les 3 serveurs voient le même total. | En usage normal, ouvrir un écran fait 2 à 4 requêtes. Un utilisateur très actif fait au pire une requête par seconde, soit 60 par minute. Avec 100, un vrai utilisateur a de la marge, mais un script qui boucle est freiné. On contrôle avant la base parce que c'est la base qui coûte cher : une requête refusée ne doit rien lui coûter. La fenêtre fixe s'explique en deux phrases. | Compter par clé d'API ou par utilisateur, parce que c'est impossible sans authentification. Ce sera le bon choix au bloc 2 (pensez à l'école de 800 étudiants derrière une seule IP, cas 6). Un en-tête `X-Client-Id` envoyé par le client, parce que n'importe qui peut le changer pour contourner la limite. La bibliothèque `express-rate-limit` : elle fait la même chose, mais une trentaine de lignes qu'on sait expliquer nous suffisent. Une fenêtre glissante ou un « token bucket » : c'est plus juste au moment où la fenêtre change, mais trop compliqué pour ce TP. |
| 7 | On fait seulement des ajouts. Il y a une nouvelle table `promo_codes` (`code`, `percent_off`, `active`). Dans la requête, le champ `promoCode` est optionnel. Dans la réponse, on ajoute trois champs : `subtotalCents`, `discountCents` et `promoCode`. `totalCents` veut toujours dire « ce qu'on paie ». On n'a pas besoin de v2 parce que rien n'est cassant. La remise est calculée une seule fois, sur le sous-total, et arrondie au centime. Un code inconnu ou expiré donne 422. Le contrat passe en version 1.1.0, avec un historique. Les anciennes applis n'envoient pas le champ optionnel, donc rien ne change pour elles. Elles ignorent les nouveaux champs de la réponse. Les nouvelles colonnes en base ont une valeur par défaut, donc les anciennes commandes restent valides. | Les 40 000 applis déjà installées envoient la même requête qu'avant et lisent toujours `totalCents`. Elles reçoivent donc exactement le même montant qu'avant. Une v2 nous obligerait à maintenir deux versions pour rien. Comme `totalCents` reste le montant payé, la route de paiement débite le bon montant sans qu'on y touche. On calcule la remise à un seul endroit, comme ça on ne peut pas l'appliquer deux fois (cas 9). | Renommer `totalCents` en `totalBeforeDiscountCents` et créer un nouveau `totalCents`, parce que ça casse les applis qui affichent le total (cas 7). Rendre `promoCode` obligatoire, même avec `null`. Créer une v2 pour un simple ajout. Ignorer un code promo inconnu sans rien dire, parce que le client croirait avoir eu sa remise. |
| 8 | On a écrit 9 tests avec `node:test`, qui est déjà inclus dans Node. On les lance tous avec `npm test`. Chaque test démarre sa propre API sur une base en mémoire. On a les 6 tests demandés et trois de plus : double paiement, paiement sans clé, liste plafonnée, profil sans fuite, erreurs (404, 422 et 400 avec la même forme), limite de débit, code promo, création de commande et livreurs. Chaque test vérifie le contenu de la réponse, pas seulement le statut : le nombre de lignes en base, des corps identiques, la liste exacte des champs renvoyés ou le nombre de requêtes SQL. On a aussi vérifié avec des sabotages (`preuves/etape8_tests_rouges_sabotage.txt`). Sans relecture de la clé, le test du double paiement devient rouge. Avec un maximum à 1 000 000, c'est celui de la liste plafonnée. Avec `SELECT *` sur users, c'est celui du profil. Sans compteur, c'est celui de la limite de débit. Avec une remise appliquée deux fois, c'est celui du code promo. À chaque fois, un seul test devient rouge, celui de la protection qu'on a cassée. | On a commencé par ce qui coûte cher si ça casse sans que personne ne le voie : l'argent (double paiement, remise), les données personnelles (profil) et la tenue en charge (liste, limite). Avec une base en mémoire par test, il n'y a aucun fichier à préparer et aucun test ne dépend des autres. Le sabotage est le seul moyen de prouver qu'un test peut échouer. Un test qui vérifie seulement le 200 serait resté vert, comme dans le cas 9. | Jest ou Mocha avec Supertest, parce que ce sont des dépendances en plus alors que Node fait déjà tout. Des tests qui ne regardent que le code de statut. Une base partagée entre les tests, parce qu'un test qui échoue en ferait échouer d'autres. |
| 9 (bonus) | La ressource, c'est la position actuelle du livreur : `/v1/couriers/{id}/location`. On utilise `PUT` (remplacer) et pas `POST` (créer), parce qu'on ne garde que la dernière position. Il y a une seule ligne par livreur (`INSERT … ON CONFLICT DO UPDATE`). Un client lit la position avec un `GET` sur la même URL. La limite est de 3 positions par fenêtre de 5 secondes, comptée par livreur. L'envoi des positions passe avant le compteur par IP, mais la lecture reste sous la limite par IP. Dans la démo (`preuves/livreurs.js`), le livreur 1 envoie 50 positions en une seconde. Il reçoit 3 réponses 200 et 47 réponses 429. Pendant ce temps, le livreur 2 envoie une position toutes les 5 secondes : il reçoit 3 réponses 200, en 5 à 12 ms. Le contrat passe en 1.2.0. | Le client veut savoir où est son livreur maintenant, pas où il était. Avec une position toutes les 5 secondes, garder tout l'historique ferait 17 280 lignes par livreur et par jour, pour rien. `PUT` veut dire « remplace cette ressource ». Si on renvoie la même position, ça ne change rien. Un téléphone normal envoie une position par fenêtre de 5 secondes, donc avec 3 il reste de la place pour un nouvel essai si le réseau coupe. On compte par livreur et pas par IP parce que plusieurs livreurs peuvent avoir la même IP sur le réseau mobile. Un téléphone qui bugue ne doit freiner que lui-même. | Un `POST /couriers/{id}/locations` qui crée une ligne à chaque envoi, parce que la table deviendrait énorme pour rien. Garder un historique : ça pourra servir un jour pour retracer un trajet, mais ce n'est pas demandé. Compter par IP, parce que ça bloquerait tous les livreurs derrière la même antenne. Il reste un problème : sans authentification, n'importe qui peut envoyer la position d'un livreur. Au bloc 2, l'id du livreur viendra de son jeton et plus de l'URL. |

---

# Journal de décisions, bloc 2 — Groupe : Envel, Soann et Dario

Bibliothèques ajoutées : `jsonwebtoken` pour les jetons et `bcryptjs` pour les mots de passe. Ce sont nos deux seules nouvelles dépendances.

## Étape 1 — Comptes et rôles
- **Ce qu'on a décidé :**
  - Trois rôles dans la colonne `users.role` : `client`, `courier` (livreur) et `admin`. La base refuse toute autre valeur (`CHECK`). Un livreur est maintenant un utilisateur avec le rôle `courier`, il n'y a plus de table `couriers` à part. Une commande a une colonne `courier_id` : le livreur qui la livre. À côté des rôles, il y a un quatrième type de jeton, le partenaire (étape 10). Ce n'est pas un compte, juste un accès limité.
  - Le tableau des droits, écrit avant de coder. « Les siennes » veut dire que la règle compare l'identité du jeton au propriétaire de la ligne en base.

    | Action | Client | Livreur | Admin | Partenaire | Appli autorisée (étape 12) | Sans jeton |
    |--------|--------|---------|-------|------------|----------------------------|------------|
    | S'inscrire, se connecter | oui | oui | oui | non | non | oui |
    | Chercher un restaurant par nom | oui | oui | oui | non | non | oui |
    | Créer une commande | oui | non | non | non | non | non |
    | Payer une commande | les siennes | non | non | non | non | non |
    | Lister « mes commandes » (`GET /orders`) | les siennes | celles qu'il livre | non (il a sa route) | non | celles du client qui l'a autorisée | non |
    | Consulter une commande | les siennes | celles qu'il livre | toutes | non | non | non |
    | Marquer une commande « livrée » | non | celles qu'il livre | non | non | non | non |
    | Lister toutes les commandes (`GET /admin/orders`) | non | non | oui | non | non | non |
    | Lire les commandes d'un restaurant | non | non | oui | son restaurant seulement | non | non |
    | Voir un profil | le sien | le sien | tous | non | non | non |
    | Modifier son profil | oui | oui | oui | non | non | non |
    | Envoyer sa position | non | la sienne | non | non | non | non |
    | Lire la position d'un livreur | celui de sa commande en cours | la sienne | toutes | non | non | non |
    | Créer ou révoquer un jeton partenaire | non | non | oui | non | non | non |
    | Autoriser une appli, puis lui retirer l'accès (étape 12) | les siennes | non | non | non | non | voir l'écran seulement |
    | Créer un administrateur | personne via l'API | | | | | |

  - `POST /v1/auth/register` crée toujours un client. Le rôle est écrit en dur dans la requête SQL (`VALUES (…, 'client')`) et on ne lit que les champs `email`, `password`, `firstName`, `lastName`, `phone` et `address`. Si on envoie `"role": "admin"` ou un `id`, c'est ignoré. Un e-mail déjà pris donne 409, et des champs invalides donnent 422 avec la liste des erreurs.
  - Les mots de passe sont hachés avec **bcrypt, coût 12**. Le mot de passe doit faire entre 10 caractères et 72 octets.
  - La réponse d'inscription renvoie le compte (`id`, nom, e-mail, téléphone, adresse, `role`, `memberSince`) mais jamais le hash. La requête SQL qui relit le compte ne sélectionne même pas la colonne `password_hash`.
  - Les données de test contiennent les 200 clients du TP 1 et 5 comptes de démo : Alice et Bob (clients), Lina et Malik (livreurs) et un admin. Leur mot de passe vient de la variable `DEMO_PASSWORD`, pas du code. Les 200 clients générés ont le hash d'un mot de passe aléatoire que personne ne connaît, donc on ne peut pas se connecter avec. Une commande sur 50 est à Alice, une sur 50 à Bob, et une sur 50 est payée et attribuée à chaque livreur.
  - **Qui crée un administrateur ?** Personne, par l'API. Un admin se crée seulement côté serveur (le script de seed ou une commande sur la base), par quelqu'un qui a déjà accès à la machine.
- **Pourquoi :**
  - Le rôle est une colonne de la base, et c'est le serveur qui le choisit. S'il venait de la requête, n'importe qui s'inscrirait admin (cas 6 du bloc 2, le mass assignment).
  - **Pourquoi pas SHA-256 :** SHA-256 est fait pour être rapide. Une carte graphique en calcule des milliards par seconde, donc après une fuite de la base tous les mots de passe courants tombent en quelques minutes. Sans sel, deux personnes qui ont le même mot de passe ont aussi le même hash, et les tables de hash précalculées marchent directement. On l'a mesuré sur notre machine : 1 million de SHA-256 en 0,6 seconde, avec un seul cœur du processeur. bcrypt est lent exprès : au coût 12, un seul hash prend 240 ms et ajoute un sel aléatoire à chaque hash. Dans la capture, Alice et Bob ont le même mot de passe de démo mais des hashs différents. Le coût est réglable : on pourra le monter quand les machines iront plus vite.
  - La limite de 72 octets vient de bcrypt, qui ignore tout ce qui dépasse sans rien dire. On préfère refuser plutôt que de laisser croire qu'un mot de passe de 100 caractères est entièrement vérifié.
  - Si l'API pouvait créer des admins, une seule faille (un jeton volé, une route oubliée) suffirait à en fabriquer d'autres. Si ça passe forcément par la machine, il faut déjà avoir le contrôle du serveur.
- **Ce qu'on a écarté, et pourquoi :**
  - SHA-256 ou MD5, même avec un sel, parce qu'ils sont trop rapides.
  - Argon2 : c'est le meilleur choix d'après l'OWASP, mais le paquet `argon2` a besoin d'un module natif à compiler. `bcryptjs` est en JavaScript pur, donc rien à compiler, et bcrypt est accepté par l'OWASP.
  - Un champ `role` accepté à l'inscription « seulement si on est admin » : c'est une règle de plus à ne pas rater. Une route d'inscription qui ne sait faire que des clients ne peut pas se tromper.
  - Répondre la même chose à l'inscription que l'e-mail existe ou non. Ce serait plus discret, mais il faudrait envoyer un e-mail de confirmation, qu'on n'a pas. On renvoie 409 et c'est la limite de débit qui freine l'énumération. On en reparle à l'étape 6.

## Étape 2 — Une connexion qui rend un jeton
- **Ce qu'on a décidé :**
  - `POST /v1/auth/login` avec `{ "email", "password" }`. Avec les bons identifiants, l'API répond 200 avec `{ accessToken, tokenType: "Bearer", expiresIn: 900 }`. Sinon, elle répond toujours 401 avec « E-mail ou mot de passe incorrect. », que le compte existe ou non.
  - **Dans le jeton**, il n'y a que `sub` (l'id), `role`, `iat`, `exp`, `iss` (`miamzy-api`) et `aud` (`miamzy-app`). **Surtout pas** le mot de passe ni son hash, l'e-mail, le téléphone ou l'adresse, ni rien de secret.
  - **Algorithme HS256**, avec une clé d'au moins 32 caractères qui vient de `JWT_SECRET`. À la vérification, on impose `algorithms: ['HS256']`, l'émetteur et l'audience.
  - **Durée de vie de 15 minutes** (900 s). Elle se règle avec `JWT_TTL_SECONDS` pour les tests, mais l'API refuse de démarrer au-delà de 900 s ou sans clé correcte. À l'expiration, l'API répond 401 « Jeton expiré : reconnectez-vous » avec l'en-tête `WWW-Authenticate: Bearer error="invalid_token"`, et l'appli renvoie l'utilisateur vers la connexion.
  - Chaque route commence par une garde, `allow(...)`. Elle lit l'en-tête `Authorization: Bearer <jeton>`, vérifie le jeton, puis **relit l'utilisateur en base** et prend son rôle dans la base. Sans jeton, l'API répond 401. Ça vaut pour les 6 routes du TP 1, y compris l'envoi de la position des livreurs.
  - Quand l'e-mail n'existe pas, on compare quand même le mot de passe avec un hash bidon. La réponse prend alors le même temps (environ 240 ms) que pour un vrai compte.
- **Pourquoi :**
  - Un JWT n'est pas chiffré, il est seulement signé : n'importe qui peut lire la partie du milieu (c'est fait dans `preuves/bloc2/etape2.txt`). Il voyage dans chaque requête et peut finir dans des logs ou dans le navigateur. On n'y met donc que ce qu'il faut pour savoir qui appelle.
  - HS256 : c'est la même API qui signe et qui vérifie. Une clé partagée suffit, et la vérification est rapide. En imposant l'algorithme, on refuse les jetons `alg: none` et les jetons signés autrement (étape 3).
  - 15 minutes : si un jeton est volé, il ne sert pas longtemps. Il n'y a pas de liste de jetons à gérer côté serveur. Et comme on relit le rôle en base à chaque requête, un compte supprimé ou rétrogradé perd ses droits tout de suite, sans attendre l'expiration.
  - Le même message et le même temps de réponse dans les deux cas : sinon, on retombe sur le cas 2 du bloc 2, où la différence entre les réponses dit quels e-mails sont inscrits.
- **Ce qu'on a écarté, et pourquoi :**
  - RS256 (une clé privée pour signer, une clé publique pour vérifier). C'est utile quand d'autres services vérifient nos jetons sans pouvoir en signer, ce qui n'est pas notre cas. Il faudrait gérer une paire de clés pour rien.
  - Un jeton valable 24 h ou plus : un vol durerait une journée.
  - Un « refresh token » pour renouveler le jeton sans redemander le mot de passe. C'est plus confortable, mais il faudrait le stocker, le révoquer et le faire tourner. Se reconnecter toutes les 15 minutes suffit pour le TP.
  - Prendre le rôle dans le jeton sans relire la base. Ça économise une requête, mais un admin rétrogradé garderait ses droits jusqu'à 15 minutes.
  - Des sessions côté serveur avec un cookie. Ça marche aussi, mais le sujet demande un jeton, et une appli mobile gère plus simplement un en-tête qu'un cookie.

## Étape 3 — Un jeton qu'on ne peut pas modifier
- **Ce qu'on a décidé :**
  - **Notre code vérifie le jeton, il ne fait pas que le lire.** La ligne est `src/auth.js:63` :
    `claims = jwt.verify(token, jwtSecret, { algorithms: [ALGORITHM], issuer: ISSUER, audience: AUDIENCE });`
    Dans tout le projet, il n'y a aucun `jwt.decode` ni aucun `atob`/`Buffer.from` sur un jeton côté API. Les seuls décodages sont dans le script de preuves, pour afficher le contenu.
  - **Un jeton sans signature** (`"alg": "none"`) est refusé : 401 « Jeton invalide. ». Comme on impose `algorithms: ['HS256']`, la bibliothèque refuse tout autre algorithme, `none` compris.
  - Toute erreur de vérification donne la même réponse, 401 « Jeton invalide. » : signature fausse, mauvais algorithme, mauvais émetteur ou mauvaise audience, jeton mal formé. Seule l'expiration a son propre message, pour que l'appli sache qu'il faut se reconnecter.
- **Pourquoi :**
  - La signature est calculée sur l'en-tête et le contenu avec notre clé. Si on change une seule lettre du contenu, la signature ne correspond plus, et sans la clé on ne peut pas en calculer une nouvelle. C'est exactement ce que la fonction de l'incident 3 (le cas 3 du bloc 2) ne vérifiait pas.
  - Si on laissait le jeton choisir son algorithme, un attaquant mettrait `none` et n'aurait plus besoin de signature du tout. C'est le serveur qui décide de l'algorithme, pas le jeton.
  - On ne dit pas pourquoi un jeton est invalide : ce serait donner des indices à celui qui essaie d'en fabriquer un.
- **Ce qu'on a écarté, et pourquoi :**
  - Décoder le jeton nous-mêmes pour « gagner une dépendance » : c'est précisément le bug de l'incident 3. La vérification est faite par une bibliothèque connue, avec l'algorithme imposé.
  - Accepter plusieurs algorithmes « au cas où » : chaque algorithme de plus est une porte de plus.

## Étape 4 — Chacun ses commandes
- **Ce qu'on a décidé :**
  - **L'identité vient uniquement du jeton** (`req.auth.id`, rempli par la garde après vérification), jamais de l'URL ni du corps. À la création d'une commande, le client est celui du jeton, et un `userId` envoyé dans le corps est ignoré.
  - **La liste `GET /v1/orders`** est filtrée dans la requête SQL elle-même : `WHERE user_id = ?` pour un client, `WHERE courier_id = ?` pour un livreur. La base ne renvoie jamais les commandes des autres, donc il n'y a rien à trier ensuite en JavaScript. Deux index (`orders(user_id, id)` et `orders(courier_id, id)`) gardent la pagination rapide.
  - **Consulter une commande** : un client voit les siennes, un livreur celles qu'il livre, un admin toutes. Sinon, l'API répond **404**, avec exactement le même message que pour une commande qui n'existe pas.
  - **Le profil** : son propre profil, ou n'importe lequel pour un admin. Sinon 404, comme pour un profil qui n'existe pas.
  - **Payer** : seulement sa propre commande. La commande d'un autre donne 404 et rien n'est écrit en base. Ce contrôle passe **avant** la lecture de la clé d'idempotence, et la clé est maintenant liée au client (`user:201|order:51|method:card`). Si Bob rejoue la clé d'Alice, il reçoit 404, pas la réponse du paiement d'Alice.
  - **Les livreurs** : un livreur n'envoie que sa propre position (403 sinon). Une position se lit par l'admin, par le livreur lui-même, ou par un client dont une commande payée est livrée par ce livreur. Sinon 404.
- **Pourquoi :**
  - Si l'identité venait de l'URL ou du corps, il suffirait de changer un nombre pour devenir quelqu'un d'autre : c'est le bulletin de Léa (cas 1 du bloc 2). Le jeton est signé, donc on ne peut pas le modifier (étape 3).
  - **404 plutôt que 403** : avec 403, l'API dirait « cette commande existe, mais elle n'est pas à toi ». Les id se suivent, donc un attaquant pourrait compter les commandes et savoir lesquelles existent. Avec 404, « pas à toi » et « n'existe pas » donnent la même réponse, et il n'apprend rien. Pour le client honnête, ça ne change rien : il n'a aucune raison de demander la commande d'un autre.
  - Pour les livreurs, on garde 403 quand on envoie la position d'un autre : la route sert à envoyer *sa* position, et le message dit clairement pourquoi c'est refusé. La lecture, elle, répond 404 comme pour les commandes.
  - La clé d'idempotence liée au client : sans ça, connaître la clé de quelqu'un suffirait à relire la réponse de son paiement. Le relecteur automatique de sécurité nous l'a fait remarquer.
- **Ce qu'on a écarté, et pourquoi :**
  - Lire toutes les commandes puis filtrer en JavaScript : il suffit d'oublier le filtre une fois, et la base ferait tout le travail pour rien.
  - Des id non devinables (UUID) à la place des contrôles : ça rend l'énumération plus difficile, mais une commande dont l'id a fuité (dans un lien partagé, une capture d'écran) serait lisible par tout le monde. Le contrôle de propriété reste indispensable, l'UUID ne serait qu'un complément.
  - 403 pour les commandes des autres : voir plus haut.

## Étape 5 — Des routes réservées
- **Ce qu'on a décidé :**
  - Les routes réservées suivent le tableau de l'étape 1 :
    - `GET /v1/admin/orders` : admin seulement. Toutes les commandes de tous les clients, avec la pagination du TP 1.
    - `POST /v1/restaurants/{id}/orders` et `POST /v1/orders/{id}/payments` : clients seulement.
    - `GET /v1/orders` : clients et livreurs (l'admin a sa propre route).
    - `GET /v1/orders/{id}` : clients, livreurs et admin, avec le contrôle de propriété de l'étape 4.
    - `PATCH /v1/orders/{id}` avec `{ "status": "delivered" }` : livreurs seulement, et uniquement pour une commande payée qu'ils livrent.
    - `PUT /v1/couriers/{id}/location` : livreurs seulement.
  - **Le contrôle est en tête de chaque route** : `v1.get('/admin/orders', allow('admin'), ...)`. La garde `allow(...)` fait l'authentification (401) puis le contrôle du rôle (403). Les routes ouvertes portent `publicRoute`, pour que ce soit écrit noir sur blanc.
  - **Refus par défaut :** à la fin de `createApp`, `assertEveryRouteGuarded` parcourt toutes les routes enregistrées dans Express. Si l'une d'elles ne commence pas par une garde, l'API **refuse de démarrer** et donne le nom de la route. On l'a vérifié en ajoutant une route sans garde (dans `etape5.txt`). `allow()` sans aucun rôle lève aussi une erreur.
  - Un client qui appelle une route de livreur ou d'admin reçoit 403. Un livreur qui veut livrer la commande d'un autre livreur reçoit 404 (étape 4). Livrer une commande déjà livrée ou pas encore payée donne 409.
  - La condition `courier_id = ? AND status = 'paid'` est aussi dans l'`UPDATE`. Si deux requêtes arrivent en même temps, une seule passe.
- **Pourquoi :**
  - 401 et 403 ne disent pas la même chose. 401 : « je ne sais pas qui tu es, connecte-toi ». 403 : « je sais qui tu es, et ton rôle n'a pas ce droit ». Pour une route admin, son existence n'est pas un secret (le front la connaît, cas 5 du bloc 2), donc 403 ne révèle rien.
  - Le contrôle est dans le serveur, sur la route elle-même. Cacher le bouton dans l'appli ne protège rien (cas 5 du bloc 2, le bouton invisible).
  - Le refus par défaut : le jour où quelqu'un ajoute une route et oublie la garde, il le voit tout de suite au démarrage ou dans les tests, pas en production après une fuite. C'est un oubli qui ne peut pas passer inaperçu.
- **Ce qu'on a écarté, et pourquoi :**
  - Un middleware global `v1.use(authenticate)` avec une liste des routes publiques à côté. Il protège tout par défaut, mais la règle de rôle reste séparée de la route, et une route publique oubliée dans la liste casse sans prévenir. Avec la garde sur chaque route, on voit la règle en lisant la route.
  - Laisser l'admin passer partout (« l'admin a tous les droits »). Notre admin *voit* tout, mais il ne commande pas, ne paie pas et ne livre pas à la place des autres. Chaque droit est donné explicitement.

## Étape 6 — Une connexion qu'on ne peut pas forcer
- **Ce qu'on a décidé :**
  - **On compte les échecs par compte ET par adresse IP.**
    - Par compte : au bout de **5 échecs en 15 minutes**, le compte est bloqué **15 minutes**.
    - Par IP : au bout de **20 échecs en 15 minutes**, tous comptes confondus, l'IP est bloquée 15 minutes.
  - Pendant le blocage, l'API répond **429** avec `Retry-After` (en secondes), **avant même de regarder le mot de passe**. Même le bon mot de passe est refusé.
  - On compte **par e-mail tapé**, que le compte existe ou non. Un e-mail inconnu se bloque exactement comme un vrai compte.
  - L'essai est compté **avant** l'attente de bcrypt. Si on envoie 100 requêtes en même temps, seules les 5 premières passent. Une connexion réussie remet le compteur du compte à zéro.
  - **Journaux :** chaque échec écrit une ligne JSON `{"event":"login_failed","email","ip","failures","at"}`, et chaque refus une ligne `login_blocked`. **Jamais le mot de passe tenté.** La preuve vérifie qu'aucun des 5 mots de passe essayés n'apparaît dans les journaux.
  - En plus : l'inscription est limitée à 10 par IP et par heure (réponse à la remarque de l'étape 1 sur le 409).
- **Pourquoi :**
  - Par compte seulement, un attaquant qui essaie un seul mot de passe sur 10 000 comptes (« password spraying ») ne serait jamais bloqué. Par IP seulement, un attaquant qui a 1 000 IP (un botnet) essaierait 20 000 mots de passe sur le même compte. Les deux compteurs couvrent les deux attaques.
  - 5 essais : un humain qui se trompe se rend compte avant le 5e essai. 15 minutes : c'est assez gênant pour un robot (au plus 480 essais par jour sur un compte, au lieu de 144 000), et pas trop pour un vrai client, qui peut attendre ou réinitialiser son mot de passe.
  - Le blocage avant la vérification : si le bon mot de passe passait pendant le blocage, l'attaquant continuerait d'essayer et saurait qu'il a trouvé en voyant le 200.
  - Compter les e-mails inconnus aussi : sinon, un 429 voudrait dire « ce compte existe » et on retomberait sur l'énumération du cas 2.
  - On note les échecs pour voir une attaque (la nuit agitée du cas 2), mais un mot de passe tenté est souvent un vrai mot de passe mal tapé, ou celui d'un autre site. Il n'a rien à faire dans des fichiers que beaucoup de gens peuvent lire.
  - **La limite du TP 1 ne suffit pas :** 100 requêtes par minute et par IP, c'est 144 000 essais par jour sur un même compte depuis une seule IP, et aucune limite si l'attaquant change d'IP. Elle protège le serveur contre la surcharge, pas les comptes contre la force brute. Les deux restent en place.
- **Ce qu'on a écarté, et pourquoi :**
  - Bloquer le compte jusqu'à une action de l'admin : n'importe qui pourrait bloquer le compte de quelqu'un d'autre en tapant 5 mauvais mots de passe (déni de service). 15 minutes limitent ce risque.
  - Un délai qui double à chaque échec : c'est plus fin, mais plus dur à expliquer et à tester. Le blocage fixe suffit.
  - Un CAPTCHA après 3 échecs : il faudrait un service extérieur et un front, ce qu'on n'a pas.
  - Le compteur dans la base : c'est mieux si on a plusieurs serveurs, mais il faudrait écrire à chaque essai. On garde la mémoire, comme au TP 1, et Redis le jour où on aura plusieurs serveurs.

## Étape 7 — Des champs et des valeurs vérifiés
- **Ce qu'on a décidé :** pour chaque route d'écriture, une liste blanche des champs lus. Tout le reste est ignoré, et ce qui est sensible est calculé par le serveur.

  | Route | Champs que le client peut envoyer, et valeurs permises | Calculé par le serveur, jamais lu dans la requête |
  |-------|--------------------------------------------------------|---------------------------------------------------|
  | `POST /auth/register` | `email` (format e-mail, 254 max), `password` (10 caractères à 72 octets), `firstName` et `lastName` (non vides, 50 max), `phone` (20 max), `address` (200 max) | `id`, `role` (toujours `client`), `password_hash`, `created_at` |
  | `PATCH /users/me` | `firstName`, `lastName` (non vides, 50 max), `phone` (20 max), `address` (200 max). Au moins un champ, sinon 422 | `id` (celui du jeton), `role`, `email`, `password_hash`, `created_at` |
  | `POST /restaurants/{id}/orders` | `items` (1 plat au moins), `dishId` (entier positif, à la carte de CE restaurant), `quantity` (entier de 1 à 50), `promoCode` (optionnel, un code actif) | `userId` (celui du jeton), `unitPriceCents` (prix de la carte), `subtotalCents`, `discountCents`, `totalCents`, `status` (`pending`), `courier_id`, `created_at` |
  | `POST /orders/{id}/payments` | `method` (seulement `card`), en-tête `Idempotency-Key` (8 à 100 caractères) | `amountCents` (le total de la commande en base), `status` |
  | `PATCH /orders/{id}` (livreur) | `status` : une valeur parmi `pending`, `paid`, `delivered` (422 sinon). Un livreur ne peut demander que `delivered` | l'heure, le livreur (celui du jeton) |
  | `PUT /couriers/{id}/location` | `lat` (nombre de -90 à 90), `lng` (nombre de -180 à 180) | `updated_at`, le livreur (celui du jeton) |

  - On ne lit que les champs prévus, avec une déstructuration ou une boucle sur la liste. Rien n'est recopié en bloc depuis `req.body`.
  - La modification du profil utilise une requête SQL fixe (`COALESCE(?, colonne)`). Le nom des colonnes n'est jamais construit à partir des clés envoyées par le client.
  - Un champ inconnu est **ignoré**. Une valeur invalide pour un champ connu donne **422** avec la liste des champs à corriger. Une requête dont aucun champ n'est modifiable (par exemple `{"role":"admin"}` seul) donne 422 avec la liste des champs acceptés.
- **Pourquoi :**
  - C'est le tarif « agent » à 0 € du cas 6 du bloc 2. Une liste déroulante dans l'appli n'empêche personne d'envoyer autre chose avec curl. Le prix, le statut et le propriétaire ne viennent donc jamais du client : ce qu'il ne peut pas envoyer, il ne peut pas le falsifier.
  - Ignorer les champs inconnus plutôt que refuser toute la requête : une appli un peu plus récente qui envoie un champ en plus ne casse pas (c'est la logique des ajouts non cassants du TP 1, étape 7). Ce qui compte, c'est que le champ n'ait aucun effet. La preuve montre que `role`, `email`, `id`, `totalCents`, `status` et `userId` envoyés n'ont rien changé en base.
  - L'e-mail ne se modifie pas par cette route : c'est l'identifiant de connexion, et le changer demanderait de confirmer la nouvelle adresse. C'est hors du TP.
- **Ce qu'on a écarté, et pourquoi :**
  - `UPDATE users SET ${clé} = ?` construit à partir des clés du corps : même avec une liste blanche à côté, la requête dépendrait de ce que le client envoie. C'est la faille du cas 9 du bloc 2.
  - Refuser tout champ inconnu avec 422 : c'est plus strict, mais ça casse les clients pour rien. On le garderait pour une API interne où on contrôle tous les clients.
  - Une bibliothèque de validation (Joi, zod) : pour 6 routes, les vérifications tiennent en quelques lignes chacune, et on les explique facilement. On la prendrait si le nombre de routes augmentait.

## Étape 8 — Une recherche sans injection
- **Ce qu'on a décidé :**
  - `GET /v1/restaurants?q=piz` cherche les restaurants dont le nom contient le texte (sans tenir compte des majuscules), 20 résultats au plus, triés par nom. La route est publique (`publicRoute`) : on regarde la carte avant de créer un compte. Elle reste sous la limite de 100 requêtes par minute et par IP.
  - **Comment la requête est construite :** une requête préparée, écrite une fois au démarrage, avec un paramètre `?` :
    `SELECT id, name, city FROM restaurants WHERE name LIKE ? ESCAPE '\' ORDER BY name LIMIT 20`
    Le texte reçu est passé comme **valeur** du paramètre (`searchRestaurants.all(pattern)`), jamais collé dans le SQL. La base reçoit d'un côté le code SQL, de l'autre la donnée, et ne peut pas confondre les deux.
  - On échappe aussi `%` et `_`, les jokers de `LIKE`. Sans ça, `?q=%` renverrait tout le catalogue, sans aucune injection.
  - `q` est obligatoire et fait de 1 à 50 caractères, sinon 400.
  - **Nous n'utilisons pas d'ORM** : on écrit le SQL nous-mêmes avec `node:sqlite`. Toutes les requêtes du projet sont paramétrées. La preuve liste les seuls `${...}` présents dans du SQL : `SUMMARY` (la liste des colonnes, une constante) et `table` dans le script de seed (les mots `restaurants`, `users` et `orders`, écrits en dur). Aucun ne vient d'une requête HTTP.
- **Pourquoi :**
  - `' OR '1'='1` est ici un nom de restaurant comme un autre. La base cherche un nom qui contient exactement ces caractères, n'en trouve pas et renvoie 0 résultat. Même chose pour le `UNION SELECT` qui essaie de lire la table `users`. C'est le cas 7 du bloc 2 (la bibliothèque), corrigé.
  - Les requêtes sont préparées une fois au démarrage : en plus d'être sûres, elles ne sont pas réanalysées à chaque appel.
- **Ce qu'on a écarté, et pourquoi :**
  - Échapper les apostrophes à la main (`q.replace("'", "''")`) : il suffit d'oublier un cas (un autre caractère, un autre encodage) pour retomber dans l'injection. Le paramètre `?` règle tout le problème d'un coup.
  - Un ORM : il protège pour ses méthodes classiques, mais pas pour le SQL brut qu'on finit toujours par écrire (`sequelize.query`, `knex.raw`, `$queryRawUnsafe`). Le danger vient de la concaténation, pas de l'outil.
  - Une recherche plein texte (FTS5) : c'est mieux pour chercher dans des descriptions, mais c'est trop pour 20 noms de restaurants.

## Étape 9 — Aucun secret dans le code
- **Ce qu'on a décidé :**
  - **Nos secrets :**

    | Secret | À quoi il sert | Où il vit |
    |--------|----------------|-----------|
    | `JWT_SECRET` | Signer et vérifier les jetons. Celui qui l'a peut fabriquer un jeton admin. | `.env` (ignoré par Git), lu par `src/server.js` |
    | `DEMO_PASSWORD` | Le mot de passe des 5 comptes de démo | `.env`, lu par `src/seed.js` |
    | Le mot de passe de la base | **Il n'existe pas** : SQLite est un fichier, sans serveur ni compte. Le fichier `miamzy.db` est protégé par les droits du système, et il est ignoré par Git (`*.db`). | Si on passait à PostgreSQL, ce serait un `DATABASE_URL` dans `.env`, rangé de la même façon. |

    Ce ne sont **pas** des secrets : `DB_PATH`, `PORT` et `JWT_TTL_SECONDS` (de la configuration), les clés d'idempotence d'exemple (le client les envoie en clair), les jetons affichés dans les preuves (signés avec une clé jetable, expirés), et le mot de passe `mot-de-passe-de-test` des tests automatiques (base en mémoire, effacée à la fin de chaque test).
  - **Où ils vivent :** dans `.env`, à la racine du projet. Ce fichier est ignoré par Git (`.env` et `.env.*`, sauf `.env.example`). `.env.example` est commité, avec les noms des variables, sans aucune valeur, et la commande pour générer une clé. Node lit `.env` tout seul (`node --env-file-if-exists=.env` dans les scripts npm), sans bibliothèque.
  - **Un nouveau membre du groupe** lance `npm run init-env`. Le script crée son `.env` avec une clé de 64 caractères et un mot de passe de démo tirés au hasard (`crypto.randomBytes`). Il ne remplace jamais un `.env` existant. En local, chacun a ses propres valeurs : il n'y a rien à se transmettre. Pour un serveur partagé (la prod), la clé serait rangée dans le gestionnaire de secrets de l'hébergeur ou dans un gestionnaire de mots de passe d'équipe. Elle ne passe jamais par Git, Discord ou un e-mail.
  - **L'API refuse de démarrer** si `JWT_SECRET` manque, fait moins de 32 caractères, ou contient moins de 10 caractères différents (`aaaa…a` est refusé).
  - **L'historique a été vérifié :** les vraies valeurs de `.env` ont été cherchées dans tous les commits de toutes les branches (0 fois), et gitleaks a parcouru tout l'historique. Il trouvait 34 alertes, qu'on a regardées une par une. Ce sont des clés d'idempotence d'exemple (des UUID publics) et des jetons des preuves. Les deux exceptions sont écrites et expliquées dans `.gitleaks.toml`, donc n'importe qui peut relancer `gitleaks git .` et vérifier. Aucune valeur de `.env` n'a jamais été commitée, donc il n'y a rien eu à changer.
- **Pourquoi :**
  - Un dépôt public est copié et parcouru par des robots en quelques minutes. Une clé qui est dans l'historique est compromise, même si on la retire au commit suivant (cas 8 du bloc 2). Si `JWT_SECRET` fuyait, n'importe qui pourrait se fabriquer un jeton admin valide.
  - Le contrôle au démarrage évite qu'un oubli (un `.env` mal copié, une variable vide) fasse tourner l'API avec une clé vide ou devinable.
  - Avec `init-env`, chacun a une clé différente, et on ne se transmet jamais de secret entre nous.
- **Ce qu'on a écarté, et pourquoi :**
  - Une valeur par défaut dans le code (`process.env.JWT_SECRET || 'dev-secret'`) : c'est la clé qui finit en production le jour où la variable manque. On préfère que l'API ne démarre pas.
  - La bibliothèque `dotenv` : Node 24 lit `.env` tout seul avec `--env-file`.
  - Commiter un `.env` « de développement » avec de fausses valeurs : on finit toujours par y mettre une vraie valeur. Seul l'exemple sans valeurs est commité.
  - Ignorer les alertes de gitleaks sans rien dire : chaque exception est écrite dans `.gitleaks.toml` avec sa raison.

## Étape 10 — Un jeton partenaire en lecture seule
- **Ce qu'on a décidé :**
  - **Le jeton dit ce qu'il autorise :** `"typ": "partner"`, `"scope": "orders:read"`, `"restaurant_id": 4` et `"sub": "partner:1"`, signé avec la même clé et le même algorithme que les jetons utilisateurs. Un jeton partenaire n'a pas de rôle d'utilisateur. La garde lui donne le rôle `partner`, qu'aucune route n'accepte sauf une.
  - **Où on vérifie ce droit :**
    - La garde de chaque route d'abord. Seule `GET /v1/restaurants/{id}/orders` accepte `partner` (`allow('admin', 'partner')`). Toutes les autres répondent 403 à un partenaire : créer ou payer une commande, la liste admin, les profils, une commande seule.
    - Puis, dans cette route, on vérifie que le scope contient `orders:read` et que le restaurant demandé est celui du jeton. Un autre restaurant donne 403.
    - Le partenaire reçoit les commandes **sans `userId`** : une appli de statistiques n'a pas besoin de savoir quel client a commandé.
  - **Émettre :** `POST /v1/admin/partners` avec `{ "name", "restaurantId" }`, réservé à l'admin. La réponse contient le partenaire et son jeton. Le scope est écrit en dur dans la requête SQL : même l'admin ne peut pas demander `orders:write` (la preuve l'envoie, et c'est ignoré). La base n'accepte que `orders:read` (`CHECK`).
  - **Retirer l'accès :** `DELETE /v1/admin/partners/{id}` remplit `revoked_at`. Comme pour les utilisateurs, la garde relit le partenaire en base à chaque requête. Un partenaire révoqué reçoit 401 tout de suite, même si son jeton n'a pas expiré. Les autres partenaires ne sont pas touchés, car chacun a sa propre ligne et son propre jeton.
  - Un jeton partenaire vit **30 jours** : c'est un serveur qui appelle, pas un humain qui peut se reconnecter. C'est la révocation en base qui permet de couper l'accès avant ces 30 jours.
- **Pourquoi :**
  - C'est le cas 4 du bloc 2 (NutriApp). Une clé globale donnait accès à tout, et la révoquer coupait tout le monde. Ici, chaque partenaire a un jeton limité à un droit et à un restaurant, révocable seul.
  - Le restaurant et le scope sont relus en base : si on réduit les droits d'un partenaire, son jeton actuel est concerné tout de suite.
  - 403 pour un autre restaurant : le partenaire sait déjà que les restaurants existent (ils sont publics avec la recherche). 403 dit clairement « pas avec ce jeton », 404 n'apporterait rien.
- **Ce qu'on a écarté, et pourquoi :**
  - Une clé d'API fixe par partenaire, stockée en clair : si la base fuit, toutes les clés fuient avec. Le jeton signé ne se stocke pas, seule sa ligne de droits est en base.
  - Faire passer le partenaire pour un utilisateur avec un rôle « partner » dans la table `users` : il aurait un mot de passe, un profil, et passerait par les routes des utilisateurs. C'est un autre type d'accès, on l'a séparé.
  - Une liste noire de jetons (par `jti`) : on révoque le partenaire entier, ce qui suffit ici et ne demande qu'une colonne. Une liste par jeton servirait si un même partenaire avait plusieurs jetons à couper séparément.
  - Tout OAuth 2 (écran d'autorisation, codes, refresh tokens) : c'est le bonus de l'étape 12.

## Étape 11 — Les tests de sécurité
- **Ce qu'on a décidé :**
  - **11 tests de sécurité** dans `test/security.test.js`. Chacun rejoue une attaque et vérifie le refus, avec au moins une attaque par règle du cours :
    - sans jeton (401) ;
    - jeton falsifié (incident 3) ;
    - BOLA (cas 1) ;
    - BFLA (cas 5) ;
    - refus par défaut ;
    - force brute (cas 2) ;
    - mass assignment (cas 6) ;
    - injection SQL (cas 7) ;
    - jeton partenaire (cas 4) ;
    - secrets (cas 8) ;
    - la vraie connexion.
  - **Un test de sécurité vérifie deux choses :** le bon code d'erreur, ET rien de modifié en base. La fonction `snapshot(db)` photographie les utilisateurs et leur rôle, les commandes (propriétaire, statut, total), le nombre de paiements et les partenaires, avant et après l'attaque. Les deux photos doivent être identiques.
  - **Les comptes et les jetons des tests :** chaque test démarre sa propre API sur une base en mémoire, avec le vrai seed (en plus petit) et les 5 comptes de démo. Le mot de passe de test est en dur dans `test/helpers.js` (`mot-de-passe-de-test`), ce n'est pas un secret : la base est effacée à la fin du test. La clé de signature est tirée au hasard pour chaque test. Les jetons sont fabriqués avec `issueUserToken`, la fonction même de la route de connexion. On évite ainsi bcrypt et la limite de débit dans chaque test, et un test dédié passe par la vraie connexion. Le coût de bcrypt est descendu à 4 dans les tests seulement, ce qui fait passer la suite de plusieurs secondes à moins d'une seconde.
  - **Une seule commande, `npm test`,** lance les 20 tests : les 9 du TP 1 et les 11 du bloc 2. Les tests du TP 1 envoient maintenant un jeton, mais vérifient toujours la même chose.
  - **On a vérifié que les tests peuvent échouer.** `preuves/bloc2/sabotage.js` casse 12 protections une par une : `jwt.decode` au lieu de `jwt.verify`, un client qui voit tout, une route admin ouverte aux clients, plus de blocage, le mot de passe dans les journaux, le SQL concaténé, un partenaire révoqué qui garde l'accès… Pour chacune, le test prévu devient rouge, et un seul. Le script remet ensuite le code d'origine.
- **Pourquoi :**
  - Un refus qui renvoie le bon code mais écrit quand même en base serait une faille, même avec un « 403 » à l'écran. La photo de la base attrape ce cas.
  - Chaque attaque du cours est maintenant rejouée automatiquement. Si quelqu'un retire une protection en modifiant le code, un test devient rouge avant que ça parte en production.
  - Le sabotage : un test de sécurité qui reste vert quoi qu'on fasse donne une fausse confiance. C'est le même piège qu'à l'étape 8 du TP 1.
- **Ce qu'on a écarté, et pourquoi :**
  - Passer par la vraie connexion dans chaque test : avec bcrypt et la limite de 5 échecs, les tests seraient lents et se gêneraient entre eux. Un seul test le fait.
  - Un outil de scan automatique (OWASP ZAP) : il trouve des failles génériques, mais il ne sait pas qu'Alice ne doit pas voir la commande de Bob. Ces règles sont propres à notre API, et c'est à nous de les tester.
  - Supertest : `fetch` est inclus dans Node et suffit pour appeler une API qui tourne sur un port au hasard.

## Le contrat OpenAPI du bloc 2
- **Ce qu'on a décidé :** `openapi.yaml` passe en **2.0.0**. Il décrit maintenant le schéma `bearerAuth` (JWT), qui s'applique à toutes les routes par défaut. Seules l'inscription, la connexion et la recherche ont `security: []`. Il ajoute les réponses 401 et 403 et les nouvelles routes (connexion, inscription, mon compte, recherche, livraison, liste admin, commandes d'un restaurant, partenaires). Il retire `userId` de la création de commande.
- **Pourquoi :** le bloc 2 casse le contrat : le jeton devient obligatoire, et `userId` n'est plus lu à la création de commande. D'où la version majeure. On garde pourtant le chemin `/v1` : aucune appli extérieure n'utilisait encore l'API, donc personne n'est à faire migrer. Avec des clients en production, on aurait ouvert `/v2` à côté de `/v1`, comme au TP 1.
- **Ce qu'on a écarté, et pourquoi :** ouvrir `/v2` et garder un `/v1` sans jeton. Ce serait garder exactement les failles que le bloc 2 corrige.

## Étape 12 (bonus) — L'écran de consentement
- **Ce qu'on a décidé :**
  - **Quelles pages, quelles redirections :** deux pages, et pas de redirection.
    - `GET /v1/consent?app=nutriapp` : l'écran.
    - `POST /v1/consent` : la réponse, « accès refusé » ou « accès autorisé » avec le jeton.

    Dans un vrai OAuth, il y aurait une redirection : NutriApp enverrait le client sur l'écran, puis Miamzy le renverrait vers l'adresse de retour déclarée par NutriApp, avec un code (voir « écarté »). Nous affichons le jeton au lieu de rediriger.
  - **L'écran :** `GET /v1/consent?app=nutriapp` renvoie une page HTML : « Cette application souhaite lire vos commandes », ce que l'appli pourra et ne pourra pas faire, un champ e-mail, un champ mot de passe, et les boutons **Refuser** / **Autoriser**. Le client tape son mot de passe chez Miamzy, jamais chez NutriApp : l'appli ne le voit pas.
  - **Refuser** ne demande rien et ne crée rien (0 autorisation en base dans la preuve).
  - **Autoriser :**
    - On vérifie l'e-mail et le mot de passe avec **la même fonction que la connexion** (`checkCredentials`), donc avec le même blocage après 5 échecs et les mêmes journaux sans mot de passe.
    - Seul un compte client peut autoriser.
    - On crée une ligne dans `app_grants` (le client, l'appli, le scope `orders:read`) et un jeton `"typ": "grant"`, `"sub": "grant:1"`, `"scope": "orders:read"`.
  - **Les preuves :** `etape12.txt` donne tous les appels. Trois captures d'écran montrent le parcours : l'écran rempli (`etape12_1_ecran.png`), la page « accès autorisé » avec le jeton (`etape12_2_autorise.png`), puis le jeton accepté, l'accès retiré par Alice et le jeton refusé (`etape12_3_revocation.png`). Les captures ont été faites sur un clone neuf du dépôt, avec un mot de passe de démo jetable.
  - **Les tests :** un 12e test de sécurité couvre l'écran de consentement, et 2 sabotages de plus le vérifient. `npm test` lance donc 21 tests, et `sabotage.js` casse 14 protections (les chiffres de l'étape 11 datent d'avant ce bonus).
  - **Ce que permet ce jeton :** la garde lui donne le rôle `app`, avec l'id du client. Seule `GET /v1/orders` accepte ce rôle, et elle renvoie les commandes de ce client. Toutes les autres routes répondent 403 : le profil, une commande seule, payer, commander.
  - **Retirer l'accès :** `GET /v1/users/me/apps` liste les applis autorisées, `DELETE /v1/users/me/apps/{id}` en retire une. Comme pour les partenaires, la garde relit l'autorisation en base à chaque requête : le jeton est refusé (401) dès la requête suivante. Bob ne peut pas retirer l'autorisation d'Alice : il reçoit 404.
  - **La page elle-même est protégée :**
    - Seules les applis connues peuvent afficher l'écran (`?app=miamzy-officiel` → 400). Sinon, n'importe qui pourrait écrire « Miamzy officiel souhaite lire vos commandes ».
    - Tout ce qui est inséré dans le HTML est échappé.
    - `frame-ancestors 'none'` et `X-Frame-Options: DENY` empêchent un autre site d'afficher la page en transparence pour faire cliquer sur « Autoriser ».
    - `Cache-Control: no-store`, parce que la page peut contenir un jeton.
- **Pourquoi :** c'est le principe d'OAuth (cas 4) : le client donne à l'appli un accès **limité** (lecture de ses commandes), **sans lui donner son mot de passe**, et **qu'il peut retirer** seul, sans changer de mot de passe ni toucher aux autres applis.
- **Ce qu'on a écarté, et pourquoi :**
  - **Le flux OAuth complet** (adresse de retour enregistrée, code à usage unique échangé de serveur à serveur avec PKCE, refresh tokens). C'est ce qu'il faudrait en production : le jeton ne passerait jamais par le navigateur. Ici, la page affiche le jeton, ce qui suffit à montrer le principe demandé par le bonus.
  - **Une table des applis :** il n'y en a qu'une, une liste en dur dans `src/consent.js` suffit.
  - **Écrire notre propre système quand des bibliothèques existent** (`oidc-provider`) : pour une vraie mise en production, on prendrait une bibliothèque ou un service (Auth0, Keycloak) plutôt que notre code.
