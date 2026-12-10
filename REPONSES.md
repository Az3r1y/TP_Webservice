# Études de cas — Groupe : Envel, Soann et Dario

## Cas 1 — Les routes de l'intranet

| Où est le problème ? | Quel dégât ? (prix, sécurité, scalabilité) | Quel principe du cours ? |
|----------------------|---------------------------------------------|--------------------------|
| Les noms des routes mélangent ce qu'on veut récupérer et l'action qu'on veut faire. Les méthodes HTTP ne correspondent pas à l'action, et les noms ne suivent aucune règle commune (`getStudents`, `Notes_list`, `updateNote`). | **Sécurité.** La dernière route supprime des notes avec un GET. Si un navigateur charge le lien à l'avance, les notes de l'étudiant 4 disparaissent sans que personne n'ait cliqué. Sur une classe de 30 élèves, un robot qui suit tous les liens peut effacer les notes de toute la classe. | REST : l'URL désigne une ressource avec un nom au pluriel, et c'est la méthode HTTP qui dit l'action. GET ne doit jamais modifier de données. |

**Notre correction :**

```
GET     /v1/students                pour voir la liste des étudiants
DELETE  /v1/students/4              pour supprimer l'étudiant 4
GET     /v1/notes                   pour voir la liste des notes
PATCH   /v1/notes/{id}              pour modifier une note
GET     /v1/students/4/notes        pour voir les notes de l'étudiant 4
DELETE  /v1/students/4/notes        si le but est de supprimer toutes ses notes
```

La dernière route est la plus risquée parce qu'elle utilise GET pour supprimer des notes. Un navigateur peut charger le lien à l'avance et déclencher la suppression. Un robot d'indexation ou un cache peut aussi l'appeler. Pire, quelqu'un peut cacher le lien dans une image (`<img src=".../getStudentNotes?student=4&delete=true">`) : il suffit qu'un professeur connecté ouvre la page pour que les notes soient supprimées.

## Cas 2 — La place F7

| Où est le problème ? | Quel dégât ? (prix, sécurité, scalabilité) | Quel principe du cours ? |
|----------------------|---------------------------------------------|--------------------------|
| L'API renvoie 200 OK alors que la réservation a échoué. Comme l'application voit 200, elle affiche que la réservation est confirmée. | **Prix.** La deuxième personne arrive au cinéma en pensant qu'elle a une place. Deux personnes pour le siège F7 : il faut rembourser une place, gérer un client mécontent au guichet, et l'avis négatif peut coûter d'autres clients. | Utiliser le bon code de statut HTTP. Une erreur ne se cache pas dans un 200. Le format d'erreur doit être standard et compréhensible (Problem Details, RFC 9457). |

**Notre correction :**

Je renverrais 409 Conflict parce que la place F7 est déjà réservée.

```
HTTP/1.1 409 Conflict
Content-Type: application/problem+json

{
  "type": "urn:cinema:problem:seat-already-booked",
  "title": "Place déjà réservée",
  "status": 409,
  "detail": "La place F7 est déjà prise. Choisissez une autre place."
}
```

Dans cet exemple, E42 semble vouloir dire que la place est déjà prise. Le problème, c'est que seul le développeur du back le sait. L'application ne connaît pas ce code, donc elle l'a ignoré et n'a regardé que le 200. Il faut expliquer ce code dans la documentation pour que les développeurs sachent ce qu'il veut dire. Pour le client, un message clair suffit.

## Cas 3 — La page d'accueil met 9 secondes

| Où est le problème ? | Quel dégât ? (prix, sécurité, scalabilité) | Quel principe du cours ? |
|----------------------|---------------------------------------------|--------------------------|
| L'API récupère les 80 000 produits avec toutes leurs colonnes alors que la page en affiche seulement 12. | **Scalabilité.** La base et le réseau transportent environ 6 600 fois plus de produits que nécessaire. La page met 9 secondes, et plus la boutique grandit, plus elle ralentit. Avec beaucoup de visiteurs en même temps, le serveur peut tomber. | Pagination : l'API renvoie les données par morceaux, avec une limite maximale imposée par le serveur. |

**Notre correction :**

On peut demander les produits par page :

```
GET /v1/products?limit=12
```

L'API renvoie les 12 produits et un curseur pour demander les suivants :

```
HTTP/1.1 200 OK
Content-Type: application/json

{
  "data": [
    { "id": 1, "name": "Lampe de bureau", "price": 2990 },
    { "id": 2, "name": "Tapis de souris", "price": 990 }
  ],
  "nextCursor": "eyJpZCI6MTJ9"
}
```

Pour la page suivante, le front envoie `GET /v1/products?limit=12&cursor=eyJpZCI6MTJ9`.

Si le front demande 500 000 produits, je limiterais la réponse à 50. La limite doit être appliquée directement dans la base pour éviter de charger tous les produits avant de faire le tri. Je ne ferais pas non plus de `SELECT *` : je prendrais seulement les colonnes dont la page a besoin.

```js
const limit = Math.min(Number(req.query.limit) || 12, 50);
const products = await db.query(
  'SELECT id, name, price FROM products WHERE id > $1 ORDER BY id LIMIT $2',
  [cursorId, limit]
);
```

## Cas 4 — Trois dons de 20 €

| Où est le problème ? | Quel dégât ? (prix, sécurité, scalabilité) | Quel principe du cours ? |
|----------------------|---------------------------------------------|--------------------------|
| Le serveur traite chaque demande comme un nouveau don, même quand c'est la même demande renvoyée après une coupure réseau. | **Prix.** Léa voulait donner 20 €, mais comme l'application a renvoyé la demande plusieurs fois, elle a été débitée de 60 €. Il faut la rembourser, et elle perd confiance dans l'appli. | Idempotence : envoyer deux fois la même demande doit avoir le même effet qu'une seule fois. |

**Notre correction :**

Je ferais générer une clé d'idempotence par l'application, envoyée dans l'en-tête `Idempotency-Key`.

1. L'application crée une clé unique quand Léa valide le don.
2. Au premier envoi, le serveur enregistre la clé et traite le paiement.
3. Si le réseau coupe, l'application renvoie la même clé.
4. Au deuxième envoi, le serveur voit que la demande existe déjà. Si le paiement est terminé, il renvoie le résultat précédent. S'il est encore en cours, il l'indique sans lancer un deuxième débit.

Dans le code donné, le don est enregistré avant le débit. Si le débit échoue, le don existe quand même en base. Je le laisserais donc en attente jusqu'à la confirmation de la banque. En cas de refus, il passe au statut échoué.

```js
app.post('/v1/donations', async (req, res) => {
  const key = req.get('Idempotency-Key');
  const existing = await db.donations.findOne({ idempotencyKey: key });
  if (existing) return res.status(200).json(existing);

  const don = await db.donations.insert({
    idempotencyKey: key,
    cagnotteId: req.body.cagnotteId,
    montant: req.body.montant,
    status: 'pending',
  });
  try {
    await banque.debiter(req.user.carte, req.body.montant);
    await db.donations.update(don.id, { status: 'paid' });
  } catch (e) {
    await db.donations.update(don.id, { status: 'failed' });
    return res.status(402).json({ title: 'Paiement refusé' });
  }
  res.status(201).json({ ...don, status: 'paid' });
});
```

La colonne `idempotencyKey` doit être unique en base. Comme ça, si deux demandes arrivent exactement en même temps, la deuxième est refusée.

## Cas 5 — La fiche du conducteur

| Où est le problème ? | Quel dégât ? (prix, sécurité, scalabilité) | Quel principe du cours ? |
|----------------------|---------------------------------------------|--------------------------|
| Le passager a besoin du prénom et de la note du conducteur, mais l'API lui envoie aussi son adresse, son téléphone et d'autres données personnelles. | **Sécurité.** N'importe qui peut appeler `/v1/drivers/1`, `/v1/drivers/2`… et récupérer l'adresse, le téléphone et l'IBAN de tous les conducteurs en quelques minutes. C'est aussi une fuite de données au sens du RGPD : l'amende peut aller jusqu'à 4 % du chiffre d'affaires. | Minimisation des données : l'API renvoie seulement ce dont l'écran a besoin. On choisit les champs à envoyer, au lieu de renvoyer l'objet de la base tel quel. |

**Notre correction :**

Je classerais les champs comme ça :

| Visible par tous | Réservé au conducteur | Ne sort jamais de l'API |
|------------------|-----------------------|-------------------------|
| id, firstName, rating | phone, homeAddress, licenseNumber | iban, passwordHash |

```
GET /v1/drivers/12

HTTP/1.1 200 OK
Content-Type: application/json

{ "id": 12, "firstName": "Samir", "rating": 4.8 }
```

Je choisirais directement dans l'API les champs qu'on veut afficher. Comme ça, si on ajoute une donnée personnelle dans la base, elle ne sera pas envoyée automatiquement.

« Ce n'est pas grave, le front ne les affiche pas » : même si l'application les cache à l'écran, elles restent visibles dans la réponse de l'API. Il suffit d'ouvrir les outils du navigateur ou d'appeler l'API avec curl pour les lire. Le front n'est pas une protection.

## Cas 6 — La facture de mars

| Où est le problème ? | Quel dégât ? (prix, sécurité, scalabilité) | Quel principe du cours ? |
|----------------------|---------------------------------------------|--------------------------|
| Chaque fois qu'un visiteur demande la météo, l'API appelle le fournisseur, sans limite et sans savoir qui appelle. | **Prix.** Un appel coûte 0,002 €. Avec 100 visiteurs qui font une demande par seconde, on arrive à 6 000 appels par minute, soit 12 € par minute, environ 17 000 € par jour. | Rate limiting (limiter le nombre de demandes) et cache. |

**Notre correction :**

Je mettrais une limite de 60 demandes par minute par clé d'API pour les partenaires, et par adresse IP pour les visiteurs anonymes. Une fois la limite dépassée, l'API répond 429 avec Retry-After pour dire combien de temps attendre :

```
HTTP/1.1 429 Too Many Requests
Retry-After: 30
Content-Type: application/problem+json

{
  "title": "Trop de demandes",
  "status": 429,
  "detail": "Limite de 60 demandes par minute atteinte. Réessayez dans 30 secondes."
}
```

Le problème avec l'adresse IP, c'est que les 800 étudiants d'une école peuvent avoir la même. Ils partagent alors la limite et peuvent vite se retrouver bloqués. Pour éviter ça, l'école peut demander une clé d'API gratuite, avec une limite adaptée à son nombre d'étudiants.

Je garderais aussi la météo de chaque ville en cache pendant cinq minutes. La météo de Lyon ne change pas toutes les secondes. Si plusieurs personnes demandent la météo de Lyon, on peut leur renvoyer la même prévision sans payer un nouvel appel à chaque fois. On passe d'un appel par seconde à un appel toutes les cinq minutes par ville.

## Cas 7 — La mise à jour du 3 mars

| Où est le problème ? | Quel dégât ? (prix, sécurité, scalabilité) | Quel principe du cours ? |
|----------------------|---------------------------------------------|--------------------------|
| Des changements cassants sont sortis dans la même version que des ajouts sans risque. Les applis installées il y a six mois n'ont pas été mises à jour et ne comprennent plus les réponses. | **Prix.** Certains clients ne peuvent plus voir leur solde ou faire un virement. Les 4 000 appels au support coûtent cher (à environ 5 € l'appel, 20 000 € en une journée), et des clients peuvent quitter la banque. | Versioning d'API : on ne casse jamais une version déjà utilisée. Les changements cassants vont dans une nouvelle version. |

**Notre correction :**

| Ligne | Cassante ? | Pourquoi |
|-------|------------|----------|
| Ajout de `currency` | Non | Les anciennes applis peuvent ignorer ce nouveau champ. |
| `balance` devient `availableBalance` | Oui | Les anciennes applis cherchent toujours le champ `balance`. |
| Suppression de `iban` | Oui | Les écrans qui l'utilisent n'ont plus rien à afficher. |
| `reason` obligatoire sur les virements | Oui | Les anciennes applis n'envoient pas ce champ, donc les virements sont bloqués. |
| Ajout de la route des cartes | Non | Les routes déjà utilisées continuent de fonctionner. |

Je garderais les ajouts simples dans la v1 et je mettrais les changements cassants dans la v2 :

- **v1** : ajout de `currency`, ajout de `availableBalance` à côté de `balance`, ajout de la route des cartes. `reason` reste optionnel.
- **v2** : `balance` disparaît, `iban` est supprimé si on le veut toujours, `reason` devient obligatoire.
- **La v1** reste disponible le temps que les utilisateurs mettent leur appli à jour. On annonce une date de fin dans les réponses (en-têtes `Deprecation` et `Sunset`) et l'appli propose la mise à jour.

Pour ajouter `availableBalance` dès maintenant, on peut garder `balance` et ajouter le nouveau champ à côté. Les anciennes applis lisent `balance`, les nouvelles lisent `availableBalance`, et rien ne casse.

## Cas 8 — La conversation

| Où est le problème ? | Quel dégât ? (prix, sécurité, scalabilité) | Quel principe du cours ? |
|----------------------|---------------------------------------------|--------------------------|
| Sarah et Tom se sont dit qu'il fallait un prix et une date, mais ils n'ont pas défini exactement ce que l'API devait renvoyer. | **Prix.** L'écran affiche 2 490 € au lieu de 24,90 € et une date invalide. Trois semaines de travail du front sont à reprendre, et si ça part en production, les clients voient des prix faux sur toutes les commandes. | Contrat d'API défini avant de coder (par exemple une spec OpenAPI), que le front et le back respectent tous les deux. |

**Notre correction :**

Il aurait fallu écrire un contrat avant de coder, avec la route, les champs, leur format, un exemple de réponse et les erreurs possibles. Pour cette route, ça donnerait :

```yaml
GET /v1/orders/{id}:
  200:
    application/json:
      amount_cents: integer   # prix en centimes, 2490 = 24,90 €
      currency:     string    # "EUR"
      created_at:   string    # date ISO 8601, ex. "2026-11-18T14:30:00Z"
    exemple: { "amount_cents": 2490, "currency": "EUR", "created_at": "2026-11-18T14:30:00Z" }
  404: commande introuvable
```

Les malentendus de la conversation :

1. « en gros » : Tom donne une idée vague, pas un format précis.
2. Le nom des champs : Sarah attendait `price` et `date`, elle a reçu `amount_cents` et `created`.
3. L'unité du prix : elle ne savait pas que le prix était en centimes.
4. Le format de la date : elle ne savait pas que la date était donnée sous forme de nombre (un timestamp), et pas sous forme de date lisible.
5. La personne prévenue : Tom avait parlé du changement à Karim alors que c'était Sarah qui utilisait la route.
6. Le changement sans prévenir : le champ a été renommé lundi sur une route déjà utilisée, sans nouvelle version.

## Cas 9 — Le test qui dit toujours oui

| Où est le problème ? | Quel dégât ? (prix, sécurité, scalabilité) | Quel principe du cours ? |
|----------------------|---------------------------------------------|--------------------------|
| Le test vérifie seulement que l'API répond 200. Il passe même si le prix est faux. | **Prix.** La remise est appliquée deux fois, donc le client paie 40,50 € au lieu de 45 €. Le site perd 4,50 € sur cette commande. Sur 1 000 commandes par mois pendant deux mois, ça fait 9 000 € perdus. | Un test doit vérifier le résultat attendu (le contenu de la réponse), pas seulement que l'API répond. |

**Notre correction :**

Je modifierais le test pour partir d'un panier à 50 €, appliquer le code BIENVENUE10 et vérifier que le total est bien de 45 €, en plus du 200 :

```js
test('le panier applique la remise de 10 % une seule fois', async () => {
  await api.put('/v1/carts/7', { items: [{ productId: 1, price: 5000, quantity: 1 }] });

  const res = await api.post('/v1/carts/7/checkout', { promoCode: 'BIENVENUE10' });

  expect(res.status).toBe(200);
  expect(res.body.total).toBe(4500);   // 45,00 €, et pas 40,50 €
});
```

Je testerais aussi deux autres cas :

```js
test('sans code promo, le total reste à 50 €', async () => {
  await api.put('/v1/carts/7', { items: [{ productId: 1, price: 5000, quantity: 1 }] });
  const res = await api.post('/v1/carts/7/checkout', {});
  expect(res.body.total).toBe(5000);
});

test('un code inconnu renvoie une erreur claire', async () => {
  const res = await api.post('/v1/carts/7/checkout', { promoCode: 'FAUXCODE' });
  expect(res.status).toBe(422);
  expect(res.body.title).toBe('Code promo invalide');
});
```

## Cas 10 — Sept lignes, combien de problèmes ?

| Où est le problème ? | Quel dégât ? (prix, sécurité, scalabilité) | Quel principe du cours ? |
|----------------------|---------------------------------------------|--------------------------|
| La route n'a aucun contrôle d'accès, renvoie toutes les données du client, plante si le client n'existe pas, charge toutes les commandes d'un coup et a un nom qui ne suit pas REST. | **Sécurité** d'abord : n'importe qui peut lire les commandes et les données privées de n'importe quel client. **Scalabilité** ensuite : un client avec 50 000 commandes ralentit toute l'API. | Plusieurs règles : authentification et droits d'accès, minimisation des données, codes de statut, pagination, validation des entrées, REST et versioning. |

**Notre correction :**

Je classerais les problèmes dans cet ordre :

| # | Problème | Principe du cours |
|---|----------|-------------------|
| 1 | Le droit d'accès. Le code ne montre aucune vérification pour savoir qui fait la demande et si cette personne a le droit de voir les commandes du client. Il suffit de changer `?id=` pour voir les commandes des autres. | Authentification et contrôle d'accès |
| 2 | Les données renvoyées. L'API envoie tout ce qu'elle récupère en base, alors que certains champs peuvent être privés (mot de passe chiffré, adresse, téléphone). | Minimisation des données |
| 3 | Le client introuvable. Le code essaie de lire `user.id` même si la recherche n'a rien trouvé. On devrait recevoir 404. | Codes de statut et gestion des erreurs |
| 4 | La pagination. Toutes les commandes sont chargées d'un coup. Ça peut ralentir l'API si le client en a beaucoup. | Pagination |
| 5 | L'identifiant. Il faudrait vérifier qu'il est valide avant de chercher le client. | Validation des entrées |
| 6 | Le nom de la route. `/getUserOrders` contient une action et ne précise pas la version de l'API. L'identifiant est dans la query au lieu d'être dans le chemin. | REST et versioning |

Je mets les deux premiers en haut parce qu'ils peuvent exposer les données d'un client à quelqu'un d'autre. Le troisième vient ensuite parce qu'il fait planter la route. Les trois derniers posent des problèmes de performance et de qualité, mais ne mettent pas de données en danger.

**Si l'identifiant n'existe pas, ligne par ligne :**

1. `db.users.findById(req.query.id)` ne trouve rien et renvoie `null`. Donc `user` vaut `null`.
2. `user.id` essaie de lire une propriété de `null`. JavaScript lance une erreur `TypeError: Cannot read properties of null`.
3. Cette erreur n'est pas attrapée. Avec Express 4, une erreur dans une fonction `async` n'est pas gérée automatiquement : la requête reste bloquée jusqu'à expirer, ou le serveur renvoie une 500 avec un message technique.
4. La ligne `res.status(200)` n'est jamais atteinte. Le client ne reçoit jamais le 404 qu'il devrait avoir.

Je ferais une route `GET /v1/users/{id}/orders`. Elle vérifie que la personne est connectée, que l'identifiant est valide et qu'elle a le droit d'accéder aux commandes. Si le client n'existe pas, elle renvoie 404. Sinon, elle renvoie les champs autorisés et une page de commandes avec un curseur pour voir la suite.

```js
app.get('/v1/users/:id/orders', requireAuth, async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ title: 'Identifiant invalide', status: 400 });
    }

    if (req.user.id !== id && req.user.role !== 'admin') {
      return res.status(403).json({ title: 'Accès refusé', status: 403 });
    }

    const user = await db.users.findById(id, { fields: ['id', 'firstName'] });
    if (!user) {
      return res.status(404).json({ title: 'Client introuvable', status: 404 });
    }

    const limit = Math.min(Number(req.query.limit) || 20, 100);
    const orders = await db.orders.find(
      { userId: id, ...(req.query.cursor && { id: { $gt: req.query.cursor } }) },
      { fields: ['id', 'amount_cents', 'created_at'], sort: { id: 1 }, limit }
    );

    res.json({
      user,
      orders,
      nextCursor: orders.length === limit ? orders[orders.length - 1].id : null,
    });
  } catch (err) {
    next(err);
  }
});
```
