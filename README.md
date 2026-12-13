# API Miamzy

C'est l'API de Miamzy, l'appli de livraison de repas du cours. On peut y créer un compte et se connecter, chercher un restaurant, commander, payer, suivre ses commandes et son livreur. Les livreurs marquent leurs commandes livrées, l'admin voit tout, et un partenaire peut lire les commandes d'un restaurant.

On l'a faite avec Node.js 24, Express 5 et SQLite (déjà inclus dans Node). Pour la sécurité, on a ajouté deux bibliothèques au bloc 2 : `jsonwebtoken` pour les jetons et `bcryptjs` pour les mots de passe.

## Lancer l'API

```bash
npm install        # installe Express, jsonwebtoken et bcryptjs
npm run init-env   # crée .env avec une clé de signature et un mot de passe de démo aléatoires
npm run seed       # crée miamzy.db : 20 restaurants, 200 clients, 5 000 commandes et les 5 comptes de démo
npm start          # l'API tourne sur http://localhost:3000/v1
```

`npm run init-env` ne remplace jamais un `.env` existant. Le fichier `.env` n'est pas dans Git. Son modèle, sans valeurs, est `.env.example`. Sans `JWT_SECRET` correct (32 caractères aléatoires au moins), l'API refuse de démarrer.

## Les comptes de démo

`npm run seed` crée ces 5 comptes. **Leur mot de passe est la valeur de `DEMO_PASSWORD` dans votre `.env`.** Pour en changer, modifiez `.env` puis relancez `npm run seed`.

| E-mail | Rôle | Ce qu'il a en base |
|--------|------|--------------------|
| `alice@miamzy.test` | client | une commande sur 50 (1, 51, 101…) |
| `bob@miamzy.test` | client | une commande sur 50 (2, 52, 102…) |
| `lina.livreuse@miamzy.test` | livreur | livre une commande payée sur 50 (3, 53…) |
| `malik.livreur@miamzy.test` | livreur | livre une commande payée sur 50 (4, 54…) |
| `admin@miamzy.test` | admin | voit tout, crée et révoque les partenaires |

Les 200 autres clients ont un mot de passe aléatoire que personne ne connaît. Ce sont des données, pas des comptes pour se connecter. Un administrateur ne se crée pas par l'API, seulement par le seed (voir `DECISIONS.md`, bloc 2, étape 1).

## Essayer avec curl

```bash
# Se connecter : la réponse contient accessToken, valable 15 minutes
curl -X POST http://localhost:3000/v1/auth/login -H "Content-Type: application/json" \
  -d '{"email": "alice@miamzy.test", "password": "<DEMO_PASSWORD>"}'
TOKEN=<accessToken reçu>

curl http://localhost:3000/v1/restaurants?q=piz                       # public, sans jeton
curl http://localhost:3000/v1/orders -H "Authorization: Bearer $TOKEN"  # mes commandes
curl -X POST http://localhost:3000/v1/restaurants/1/orders -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" -d '{"items": [{"dishId": 1, "quantity": 2}], "promoCode": "BIENVENUE10"}'
curl -X POST http://localhost:3000/v1/orders/5001/payments -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" -H "Idempotency-Key: $(uuidgen)" -d '{"method": "card"}'
```

Sans jeton, toutes les routes répondent 401, sauf l'inscription, la connexion et la recherche de restaurants. La liste complète des routes et de qui a le droit de faire quoi est dans `DECISIONS.md` (bloc 2, étape 1) et dans `openapi.yaml`.

## Lancer les tests

```bash
npm test
```

Une seule commande lance les 20 tests : les 9 du TP 1 (`test/api.test.js`) et les 11 de sécurité du bloc 2 (`test/security.test.js`). Il n'y a rien à préparer avant, pas même un `.env`. Chaque test démarre sa propre API sur une base en mémoire, avec sa propre clé de signature tirée au hasard et les 5 comptes de démo. Les jetons des tests sont fabriqués avec la même fonction que la route de connexion, et un test passe aussi par la vraie connexion.

**Les tests de sécurité.** Chacun rejoue une attaque du cours et vérifie le refus : le bon code d'erreur, et rien de modifié en base.

| Test | L'attaque rejouée | Ce qu'il vérifie |
|------|-------------------|------------------|
| Sans jeton | Appeler les 14 routes protégées sans se connecter | 401 + `WWW-Authenticate` partout, base identique |
| Jeton falsifié | Incident 3 : rôle modifié à la main, `alg: none`, autre clé, jeton expiré, autre audience | 401 sur une route admin et sur un paiement, base identique |
| BOLA | Cas 1 : Bob lit, paie et consulte ce qui est à Alice | 404 identique à « n'existe pas », la liste de Bob ne contient que ses commandes, aucun paiement |
| BFLA | Cas 5 : un client appelle la route admin, livre une commande, crée un partenaire ; un livreur envoie la position d'un autre | 403, base identique ; contre-épreuve : la livreuse livre bien sa commande |
| Refus par défaut | Une route ajoutée sans garde | l'API refuse de démarrer |
| Force brute | Cas 2 : 5 mauvais mots de passe puis le bon | même message que pour un compte inconnu, 429 + `Retry-After`, Bob pas bloqué, aucun mot de passe dans les journaux |
| Mass assignment | Cas 6 : `role`, `userId`, `totalCents`, `status`, quantité négative, statut inconnu | rôle et prix inchangés en base, 422 sans rien créer |
| Injection SQL | Cas 7 : `' OR '1'='1`, `UNION SELECT`, `%`, `_` | 0 résultat, « piz » ne renvoie que des pizzerias |
| Jeton partenaire | Cas 4 : le partenaire crée, paie, lit un autre restaurant ; puis il est révoqué | 403 sans rien écrire, 401 après révocation, l'autre partenaire continue |
| Secrets | Cas 8 : démarrer sans clé, avec une clé courte, ou avec une clé de 32 fois la même lettre | l'API refuse de démarrer |
| Connexion réelle | La vraie route de connexion | jeton de 900 s avec seulement `sub`, `role`, `iat`, `exp`, `iss`, `aud` ; un jeton d'un compte supprimé est refusé |

**Les tests peuvent échouer.** `node preuves/bloc2/sabotage.js` casse les protections une par une (12 sabotages), relance les tests et remet le code. Pour chaque sabotage, c'est le test prévu qui devient rouge (`preuves/bloc2/etape11_sabotage.txt`).

## Les preuves

Celles du bloc 2 sont dans `preuves/bloc2/`, une par étape (`etape1.txt` à `etape10.txt`, puis `etape11_tests.txt` et `etape11_sabotage.txt`). Pour les refaire :

```bash
node --env-file=.env preuves/bloc2/capture.js <étape>   # étapes 1 à 10
node preuves/bloc2/sabotage.js                          # étape 11
```

Le script démarre lui-même l'API sur une base en mémoire. Il remplace le mot de passe de démo par `••••••••` et coupe les hashs bcrypt dans les captures. Les jetons affichés sont signés avec une clé tirée au hasard pour la capture, perdue à la fin du script.

Les preuves du TP 1 (`preuves/etape*.txt`) ont été faites avec la version du TP 1, sans jeton. Cette version est gardée telle quelle avec le tag `partie-1`.

## Organisation

```
REPONSES.md             nos réponses aux 10 études de cas (partie 1)
REPONSES-BLOC2.md       nos réponses aux 9 études de cas sécurité (bloc 2)
openapi.yaml            le contrat
DECISIONS.md            ce qu'on a décidé à chaque étape (TP 1, puis bloc 2)
PROMPTS.md              comment on a utilisé l'IA
.env.example            les secrets à fournir, sans valeurs
.gitleaks.toml          la recherche de secrets dans l'historique, et ses deux exceptions justifiées
src/app.js              les routes
src/auth.js             inscription, connexion, jetons, gardes, blocage après 5 échecs
src/errors.js           le format des erreurs
src/rateLimit.js        la limite de débit
src/couriers.js         la position des livreurs
src/db.js               le schéma de la base et les données de test
src/initEnv.js          crée .env avec des valeurs aléatoires
test/api.test.js        les tests du TP 1
test/security.test.js   les tests de sécurité du bloc 2
test/helpers.js         ce que les deux fichiers de tests partagent
preuves/                les captures du TP 1
preuves/bloc2/          les captures du bloc 2
```
