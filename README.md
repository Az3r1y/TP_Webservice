# API Miamzy

C'est l'API de Miamzy, l'appli de livraison de repas du cours. Elle permet de lister et consulter les commandes, de créer une commande dans un restaurant, de la payer et de consulter le profil d'un utilisateur. Il y a aussi la position des livreurs en bonus.

On l'a faite avec Node.js 24, Express 5 et SQLite. SQLite est déjà inclus dans Node, donc il n'y a rien d'autre à installer.

## Lancer l'API

```bash
npm install        # installe Express, jsonwebtoken et bcryptjs
npm run init-env   # crée .env avec une clé de signature et un mot de passe de démo aléatoires
npm run seed       # crée miamzy.db : 20 restaurants, 200 clients, 5 000 commandes et 5 comptes de démo
npm start          # l'API tourne sur http://localhost:3000/v1
```

Quelques exemples pour tester :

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

Il n'y a rien à préparer avant. Chaque test démarre sa propre API sur une base en mémoire, donc un test ne peut pas en gêner un autre.

| Test | Ce qu'il vérifie en plus du code de statut |
|------|--------------------------------------------|
| Double paiement | On envoie 3 fois le même paiement avec la même clé. Il ne doit y avoir qu'une ligne dans `payments`, et les 3 réponses doivent être identiques. Avec une autre clé, un nouveau paiement est bien créé. |
| Paiement sans clé | L'API répond 400, le message parle de `Idempotency-Key`, et rien n'est enregistré dans `payments`. |
| Liste plafonnée | Sans paramètre, on reçoit 20 commandes. Avec `limit=100000`, on en reçoit 100. La page 2 commence juste après la page 1. |
| Profil sans fuite | Le profil, et l'utilisateur dans une commande, ont exactement les champs `id`, `firstName` et `memberSince`. On ne trouve aucune trace d'e-mail, de téléphone ou de hash. |
| Erreurs | Le 404, le 422 (qui indique le champ `items` à corriger) et le 400 (JSON illisible) ont la même forme et le même `Content-Type`. |
| Limite de débit | On reçoit un 429 avec `Retry-After`, la requête refusée ne lance aucune requête SQL, et un autre client reçoit toujours 200. |
| Code promo | La remise de 10 % est appliquée une seule fois. Sans code, le total est égal au sous-total. |
| Création de commande | L'API répond 201 avec `Location`. Si le client envoie son propre `totalCents`, il est ignoré, parce que le prix vient de la carte. |
| Livreurs (bonus) | La position est remplacée à chaque envoi. Au-delà de 3 positions en 5 secondes, l'API répond 429, et un autre livreur n'est pas freiné. |

Dans `preuves/etape8_tests_rouges_sabotage.txt`, on a cassé les protections une par une. À chaque fois, le test qui correspond devient rouge.

## Organisation

```
REPONSES.md             nos réponses aux 10 études de cas (partie 1)
REPONSES-BLOC2.md       nos réponses aux 9 études de cas sécurité (bloc 2)
openapi.yaml            le contrat, écrit avant le code
DECISIONS.md            ce qu'on a décidé à chaque étape
PROMPTS.md              comment on a utilisé l'IA
src/app.js              les routes
src/errors.js           le format des erreurs
src/rateLimit.js        la limite de débit
src/couriers.js         la position des livreurs (bonus)
src/db.js               le schéma de la base et les données de test
test/api.test.js        les tests
preuves/                les captures de chaque étape
```

Pour refaire les captures, il faut lancer l'API puis `node preuves/capture.js <étape>` pour les étapes 1, 2, 3, 4, 5 et 7. `node preuves/boucle_200.js` (étape 6) et `node preuves/livreurs.js` (étape 9) lancent l'API eux-mêmes.
