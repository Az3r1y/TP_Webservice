# API Miamzy

API de livraison de repas : lister et consulter les commandes, créer une commande dans un restaurant, payer une commande, consulter un profil.

Node.js 24 + Express 5 + SQLite (module `node:sqlite` intégré à Node, rien à installer).

## Lancer l'API

```bash
npm install        # installe Express (la seule dépendance)
npm run seed       # crée miamzy.db : 20 restaurants, 200 utilisateurs, 5 000 commandes
npm start          # API sur http://localhost:3000/v1
```

Exemples :

```bash
curl http://localhost:3000/v1/orders
curl http://localhost:3000/v1/orders/5000
curl http://localhost:3000/v1/users/42
curl -X POST http://localhost:3000/v1/restaurants/1/orders \
  -H "Content-Type: application/json" \
  -d '{"userId": 42, "items": [{"dishId": 1, "quantity": 2}], "promoCode": "BIENVENUE10"}'
curl -X POST http://localhost:3000/v1/orders/5001/payments \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: 7d9f2c1e-4b6a-4e8f-9c3d-2a1b0e5f6d7c" \
  -d '{"method": "card"}'
```

## Lancer les tests

```bash
npm test
```

Une seule commande, aucune base à préparer : chaque test démarre sa propre API sur une base SQLite en mémoire.

| Test | Ce qu'il vérifie, au-delà du code de statut |
|------|---------------------------------------------|
| Double paiement | 3 envois avec la même clé : 1 seule ligne dans `payments`, 3 corps de réponse identiques. Une autre clé crée bien un paiement. |
| Paiement sans clé | 400, le message parle de `Idempotency-Key`, 0 ligne dans `payments`. |
| Liste plafonnée | 20 éléments par défaut, 100 au maximum pour `limit=100000`, la page 2 commence juste après la page 1. |
| Profil sans fuite | Le profil et l'utilisateur dans la commande ont exactement les clés `id`, `firstName`, `memberSince`. Aucune trace d'e-mail, de téléphone ou de hash. |
| Erreurs | 404, 422 (avec le champ `items` à corriger) et 400 (JSON illisible) ont la même forme et le type `application/problem+json`. |
| Limite de débit | 429 + `Retry-After`, aucune requête SQL exécutée pour la requête refusée, un autre client reçoit 200. |
| Code promo | Remise de 10 % appliquée une seule fois. Sans code, total = sous-total. |
| Création de commande | 201 + `Location`. Un `totalCents` envoyé par le client est ignoré : le prix vient de la carte. |
| Livreurs (bonus) | La position est remplacée. Au-delà de 3 positions par 5 s : 429, et un autre livreur n'est pas freiné. |

`preuves/etape8_tests_rouges_sabotage.txt` montre que chaque protection retirée fait échouer son test.

## Organisation

```
openapi.yaml            le contrat (écrit avant le code)
journal_decisions.md    les décisions de chaque étape
journal_prompts.md      l'utilisation de l'IA
src/app.js              les routes
src/errors.js           le format unique des erreurs
src/rateLimit.js        la limite de débit
src/couriers.js         la position des livreurs (bonus)
src/db.js               le schéma et les données de test
test/api.test.js        les tests
preuves/                les captures de chaque étape
```

Les captures se régénèrent avec l'API lancée : `node preuves/capture.js <étape>` (étapes 1, 2, 3, 4, 5, 7), `node preuves/boucle_200.js` (étape 6) et `node preuves/livreurs.js` (étape 9). Ces deux derniers lancent l'API eux-mêmes.
