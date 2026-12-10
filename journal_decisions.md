# Journal de décisions — Groupe : ..............

Langage et framework choisis : JavaScript, Node.js 24 + Express 5
Base de données choisie : SQLite (module `node:sqlite` intégré à Node)

| Étape | Ce qu'on a décidé | Pourquoi | Ce qu'on a écarté |
|-------|-------------------|----------|-------------------|
| 0 | Node + Express + SQLite, un seul serveur. Ressources : `restaurants`, `orders`, `payments`, `users`. Routes : `GET /v1/orders`, `GET /v1/orders/{id}`, `POST /v1/restaurants/{id}/orders`, `POST /v1/orders/{id}/payments`, `GET /v1/users/{id}`. Prix en **centimes entiers** (`...Cents`), dates en **ISO 8601 UTC**. Toutes les erreurs au format Problem Details. Contrat écrit en OpenAPI (`openapi.yaml`) et commité avant le code. | Pour 5 routes, il faut un outil simple qu'on connaît. SQLite est un seul fichier, sans serveur à installer, et tient largement 5 000 commandes. Les centimes évitent les erreurs d'arrondi des nombres à virgule (0,1 + 0,2 ≠ 0,3). L'ISO 8601 se lit partout sans ambiguïté. Une commande est créée *dans* un restaurant, d'où la route imbriquée. Un paiement appartient à une commande, d'où `/orders/{id}/payments`. | Microservices, Kubernetes, Docker : inutiles pour 5 routes (la Lamborghini). PostgreSQL : demande un serveur à installer, pas utile à cette taille. Prix en euros à virgule (`24.9`). Dates en timestamp (`1795000000`) : illisible, et on ne sait pas si c'est en secondes ou en millisecondes. |
