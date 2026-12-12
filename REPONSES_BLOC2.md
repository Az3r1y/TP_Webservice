# Études de cas, bloc 2 — Groupe : Envel, Soann et Dario

## Cas 1 — Le bulletin de Léa

- **Le problème :** IDOR / BOLA (*Broken Object Level Authorization*, OWASP API #1). La route vérifie **qui** appelle (authentification : le jeton est valide) mais jamais **si cet utilisateur a le droit de voir CE bulletin** (autorisation). Si Léa appelle `/v1/bulletins/2088`, elle reçoit le bulletin d'un·e autre élève : `200 OK` avec les notes, les appréciations, etc.
- **Ce que l'attaquant peut faire, concrètement :** les identifiants se suivent, donc une simple boucle `for (id = 1; id < 5000; id++) fetch('/v1/bulletins/' + id)` récupère tous les bulletins de l'école. Pour 1 000 élèves à 10 requêtes/s, ça prend moins de 2 minutes. Ces données (notes, absences, remarques) peuvent ensuite servir au harcèlement ou être revendues.
- **La règle du cours :** authentifié ≠ autorisé. Chaque accès à un objet doit vérifier que l'utilisateur en est propriétaire, ou qu'il a un rôle qui l'y autorise. Cette vérification se fait côté serveur et à chaque requête.
- **Notre correction :**

```javascript
app.get('/v1/bulletins/:id', verifierJeton, async (req, res) => {
  const bulletin = await db.bulletins.findById(req.params.id);
  const autorise = bulletin && (
    bulletin.eleveId === req.user.id ||
    req.user.role === 'professeur' ||                 // à affiner : ses classes seulement
    (req.user.role === 'parent' && req.user.enfants.includes(bulletin.eleveId))
  );
  if (!autorise) return res.status(404).json({ error: 'Bulletin introuvable' });
  res.json(bulletin);
});
```

  On renvoie **404** plutôt que 403 : un 403 confirmerait que le bulletin 2088 existe, ce qui permettrait d'énumérer les identifiants. Avec 404, « il n'existe pas » et « il n'est pas à toi » donnent la même réponse, donc l'attaquant n'apprend rien. En complément (mais ce n'est pas la correction en soi) : des identifiants non devinables (UUID) et une limite de débit.

## Cas 2 — Deux réponses, une nuit agitée

- **Le problème :**
  1. **Pas de limite de tentatives :** 40 000 appels depuis une même IP entre 2 h et 5 h, c'est une **attaque par force brute** (essai de dictionnaire de mots de passe, ou *credential stuffing* avec des couples e-mail/mot de passe venant d'autres fuites).
  2. **Énumération des comptes :** les messages **et** les codes HTTP diffèrent (`401` « mot de passe incorrect pour ce compte » contre `404` « aucun compte avec cet e-mail »).
- **Ce que l'attaquant peut faire, concrètement :** en comparant les deux réponses, il sait si un e-mail est inscrit sur la boutique. Il trie d'abord sa liste pour ne garder que les comptes qui existent, puis concentre la force brute dessus. Ça lui permet aussi d'envoyer du phishing ciblé (« Votre commande sur la boutique… »). Une fois le mot de passe trouvé, il prend le contrôle du compte : adresses, commandes, moyens de paiement enregistrés.
- **La règle du cours :** une route d'authentification doit (a) donner un message d'erreur identique, avec le même code et un temps de réponse comparable, que l'e-mail existe ou non, et (b) limiter et ralentir les tentatives.
- **Notre correction :** trois protections :
  1. **Limite de débit** par IP **et** par compte, par exemple 5 essais par compte toutes les 15 minutes (`express-rate-limit` ou au niveau de la passerelle ou du WAF).
  2. **Délai progressif ou verrouillage temporaire** du compte après N échecs, avec une alerte e-mail au titulaire. On peut aussi ajouter un CAPTCHA après 3 échecs.
  3. **Message unique** et **MFA** (double authentification), plus le hachage lent des mots de passe (bcrypt/argon2) pour que la vérification prenne le même temps dans les deux cas.

  Réponses une fois la route protégée :

```http
HTTP/1.1 401 Unauthorized
{ "error": "E-mail ou mot de passe incorrect" }        ← identique que le compte existe ou non

HTTP/1.1 429 Too Many Requests
Retry-After: 900
{ "error": "Trop de tentatives, réessayez dans 15 minutes" }
```

## Cas 3 — Qui es-tu ? Je te crois sur parole

- **Le problème :** la fonction **décode** le JWT (base64 de la partie du milieu) mais **ne vérifie jamais la signature**. Elle croit tout ce qui est écrit dans le jeton. Par ailleurs, le jeton n'a **pas de date d'expiration** (`exp`) et n'est jamais renouvelé. Enfin, sans en-tête `Authorization`, la fonction plante (`undefined.split`), ce qui donne une erreur 500.
- **Ce que l'attaquant peut faire, concrètement :**
  1. Il se connecte normalement et récupère son jeton `xxxxx.yyyyy.zzzzz`.
  2. Il décode la partie `yyyyy` (base64url), ce qui donne `{ "sub": 318, "role": "membre" }`.
  3. Il la modifie en `{ "sub": 318, "role": "coach" }` (ou change `sub` pour se faire passer pour quelqu'un d'autre).
  4. Il la ré-encode en base64url et recolle `xxxxx.<nouveau>.zzzzz`. L'ancienne signature ne correspond plus, mais personne ne la vérifie.
  5. Il envoie `Authorization: Bearer <jeton forgé>`, et le serveur le considère comme coach.

  Sur l'expiration : sans `exp`, un jeton volé (fuite dans les logs, XSS, poste partagé) **reste valable pour toujours**, et on ne peut pas le révoquer.
- **La règle du cours :** un JWT se **vérifie**, il ne se contente pas d'être décodé. Ce que le client envoie n'est pas fiable tant que la signature n'a pas été contrôlée. Les jetons doivent avoir une durée de vie courte.
- **Notre correction :** les vérifications, dans l'ordre :
  1. L'en-tête `Authorization` est présent et de la forme `Bearer <jeton>`. Sinon, 401.
  2. **Vérifier la signature** avec la clé secrète du serveur, en **imposant l'algorithme** (`algorithms: ['HS256']`) pour refuser `alg: none` ou les confusions d'algorithme.
  3. Vérifier `exp` (et `nbf`), c'est-à-dire que le jeton n'est pas expiré. Vérifier aussi `iss` et `aud` : c'est bien notre appli qui l'a émis, pour notre API.
  4. Recharger l'utilisateur en base à partir de `sub` : il existe toujours, il n'est ni banni ni supprimé, et **son rôle actuel est celui de la base**.
  5. Toute erreur donne une réponse 401.

```javascript
function utilisateurCourant(req) {
  const [type, token] = (req.headers.authorization || '').split(' ');
  if (type !== 'Bearer' || !token) throw new HttpError(401);
  const contenu = jwt.verify(token, process.env.JWT_SECRET, {
    algorithms: ['HS256'], issuer: 'salle-api', audience: 'salle-app',
  }); // lève une erreur si la signature est fausse ou si exp est dépassé
  return db.users.findActiveById(contenu.sub); // le rôle vient de la base
}
// À l'émission : jwt.sign({ sub, role }, secret, { expiresIn: '15m' }) + refresh token
```

## Cas 4 — Le partenaire nutrition

- **Le problème :** une **clé d'API unique et globale** donne accès aux données de santé de **tous** les adhérents. La clé identifie NutriApp, mais pas l'adhérent ni son consentement. Aucun périmètre n'est appliqué (scope, liste d'adhérents) : c'est à la fois une autorisation défaillante et une exposition excessive de données.
- **Ce que l'attaquant peut faire, concrètement :**
  - NutriApp (ou n'importe qui détenant la clé) accède aux **12 000** adhérents en itérant sur `/members/{id}`, alors qu'il ne devrait en voir que **300**, ceux qui ont choisi d'utiliser NutriApp.
  - **Personne n'a donné son accord.** Poids, fréquence cardiaque et blessures sont des **données de santé**, donc des données sensibles au sens de l'article 9 du RGPD : leur traitement exige un **consentement explicite**, une finalité précise et le principe de **minimisation** (une appli de nutrition n'a pas besoin des blessures). La salle, responsable du traitement, est en infraction et s'expose à des sanctions de la CNIL.
  - **Si la clé fuit :** il faut la **révoquer immédiatement**, analyser les logs pour savoir ce qui a été lu, **notifier la CNIL sous 72 h** (art. 33) et prévenir les personnes concernées (art. 34), car le risque est élevé. Conséquence : comme il n'existe qu'une seule clé, la révoquer **coupe le service pour les 300 utilisateurs** jusqu'à ce que NutriApp reçoive et déploie une nouvelle clé. Et ce sont les données des 12 000 adhérents qui ont pu fuiter, pas seulement celles des 300.
- **La règle du cours :** moindre privilège, et accès délégué par l'utilisateur. Un partenaire ne reçoit jamais de « clé maîtresse » : il obtient un jeton limité à **un utilisateur** et à **des scopes** précis, que l'utilisateur peut révoquer. C'est le rôle d'OAuth 2.0.
- **Notre correction :** le flux OAuth 2.0 *Authorization Code* (avec PKCE) :
  1. Dans NutriApp, l'adhérent clique sur **« Connecter ma salle de sport »**.
  2. Il est redirigé vers la **page de connexion de la salle** (NutriApp ne voit jamais son mot de passe) et se connecte.
  3. La salle affiche un **écran de consentement** : « NutriApp souhaite accéder à : votre poids, votre fréquence cardiaque. » Il clique sur **Autoriser**.
  4. La salle redirige vers NutriApp avec un **code** à usage unique. NutriApp l'échange, côté serveur et avec son `client_secret`, contre un **access token** de courte durée (scopes `weight:read heartrate:read`, limité à **cet** adhérent) et un **refresh token**.
  5. NutriApp appelle `GET /v1/me/health-data` avec ce jeton et reçoit **seulement** les données de cet adhérent, et seulement les champs autorisés.
  6. L'adhérent peut révoquer l'accès à tout moment depuis son espace. En cas de fuite, on révoque les jetons concernés sans couper tout le monde.

## Cas 5 — Le bouton invisible

- **Le problème :** autorisation au niveau de la fonction défaillante (*Broken Function Level Authorization*, OWASP API #5). Le contrôle « admin seulement » n'existe **que dans le front**. L'API vérifie juste que l'utilisateur est connecté.
- **Ce que l'attaquant peut faire, concrètement :** oui, un vendeur connecté obtient l'export complet des clients. Il trouve l'adresse de plusieurs façons : elle figure **en clair dans le bundle JavaScript** du front (`Ctrl+F "export"` dans les DevTools), dans l'onglet Réseau en observant un admin, dans la doc Swagger, ou simplement en devinant (`/v1/admin/...`). Ensuite, il lui suffit de lancer `curl -H "Authorization: Bearer <son jeton>" .../v1/admin/export-clients` : il récupère tout le fichier clients (fuite de données personnelles, revente à un concurrent).
- **La règle du cours :** le front n'est **pas** une barrière de sécurité. Masquer un bouton, c'est de l'ergonomie. Toute règle de sécurité est appliquée **côté serveur**, sur chaque route. Aujourd'hui, elle est dans le navigateur, que l'utilisateur contrôle. Elle devrait être dans l'API.
- **Différence avec le cas 1 :** dans le cas 1 (BOLA, **niveau objet**), l'action est légitime (lire **un** bulletin) mais elle porte sur **le mauvais objet** (celui d'un·e autre élève). Ici (BFLA, **niveau fonction**), c'est la **fonction entière** qui est réservée à un rôle, et le vendeur n'aurait jamais dû pouvoir l'appeler, quel que soit l'objet.
- **Notre correction :**

```javascript
const exigerRole = (role) => (req, res, next) =>
  req.user.role === role ? next() : res.status(403).json({ error: 'Accès réservé aux administrateurs' });

app.get('/v1/admin/export-clients', verifierJeton, exigerRole('admin'), async (req, res) => {
  res.json(await db.clients.findAll());
});
```

  Le vendeur reçoit `HTTP/1.1 403 Forbidden` avec `{ "error": "Accès réservé aux administrateurs" }`. On renvoie 403 et non 401 : il est bien authentifié, il n'a simplement pas le droit. L'accès refusé est aussi journalisé, pour pouvoir le détecter.

## Cas 6 — Le tarif qui n'existe pas

- **Le problème :** *Mass assignment* (OWASP API #3) et confiance aveugle dans le client. `...req.body` recopie en base **tout** ce que le client envoie. La requête d'hier contient **trois anomalies** :
  1. `"tarif": "agent"` : ce tarif n'existe pas dans la liste proposée (plein, jeune, senior).
  2. `"prix": 0` : c'est le **client** qui fixe le prix.
  3. `"valide": true` : le client valide lui-même son billet, sans paiement ni contrôle.
- **Ce que l'attaquant peut faire, concrètement :** voyager gratuitement, ou à n'importe quel prix, avec un billet marqué comme valide. Il peut aussi injecter d'autres champs (`classe: 1`, `rembourse: true`, voire `userId` selon l'ordre du spread). La liste déroulante n'a rien empêché : elle n'existe que **dans l'interface**. Avec curl, Postman ou l'onglet Réseau des DevTools (« Modifier et renvoyer »), on envoie le JSON qu'on veut directement à l'API.
- **La règle du cours :** ne jamais faire confiance aux données du client. Le serveur **valide** chaque entrée avec une liste blanche de champs et de valeurs, et **calcule lui-même** toutes les données sensibles. Le client a le droit d'envoyer `trajet` et `tarif` (plus éventuellement passager et date). Le serveur calcule `prix`, `valide`, `userId`, `id`, la date de création et le statut de paiement. Il vérifie aussi l'éligibilité au tarif (âge pour « jeune » ou « senior »).
- **Notre correction :**

```javascript
const TARIFS = { plein: 1.0, jeune: 0.7, senior: 0.75 };

app.post('/v1/billets', verifierJeton, async (req, res) => {
  const { trajet, tarif } = req.body;                       // liste blanche : on ignore le reste
  if (!Object.hasOwn(TARIFS, tarif))
    return res.status(400).json({ error: `Tarif inconnu : ${tarif}`, tarifsValides: Object.keys(TARIFS) });
  const t = await db.trajets.findById(trajet);
  if (!t) return res.status(404).json({ error: 'Trajet introuvable' });
  if (!(await eligible(req.user, tarif))) return res.status(403).json({ error: 'Tarif non applicable' });

  const billet = await db.billets.insert({
    trajet: t.id, tarif,
    prix: t.prixBase * TARIFS[tarif],   // calculé par le serveur
    valide: false,                      // devient true après le paiement
    userId: req.user.id,
  });
  res.status(201).json(billet);
});
```

  Un tarif inconnu donne **`400 Bad Request`** : la requête est mal formée ou invalide (on accepte aussi `422 Unprocessable Entity`).

## Cas 7 — La recherche

- **Le problème :** **injection SQL**. L'entrée utilisateur `q` est concaténée directement dans la requête SQL.
- **Ce que l'attaquant peut faire, concrètement :**
  - Avec `q = harry` :
    `SELECT * FROM livres WHERE titre LIKE '%harry%'`
  - Avec `q = %' OR '1'='1` :
    `SELECT * FROM livres WHERE titre LIKE '%%' OR '1'='1%'`
    La base renvoie **tout le catalogue** : `LIKE '%%'` correspond à tous les titres non nuls, et la logique de la requête est désormais sous le contrôle de l'attaquant.
  - **La table `adherents` est en danger**, car l'injection permet de sortir de la requête prévue. Avec un `UNION`, on lit une autre table :
    `q = %' UNION SELECT id, email, mot_de_passe, NULL FROM adherents -- `
    (on ajuste le nombre de colonnes à celui de `livres`). Selon le pilote et les droits, on peut aussi modifier ou supprimer des données (`; DROP TABLE ...`). Et la route est **publique** : n'importe qui sur Internet peut le faire, sans compte.
- **La règle du cours :** on ne construit jamais une requête SQL par concaténation. On utilise des **requêtes paramétrées** (préparées) : la donnée ne peut alors jamais devenir du code. On ajoute en plus un compte de base de données au **moindre privilège** (lecture seule sur `livres`) et on ne sélectionne que les colonnes utiles.
- **Notre correction :**

```javascript
app.get('/v1/livres', async (req, res) => {
  const q = String(req.query.q ?? '').slice(0, 100);
  const motif = '%' + q.replace(/[\\%_]/g, '\\$&') + '%'; // échappe les jokers LIKE
  res.json(await db.query(
    'SELECT id, titre, auteur FROM livres WHERE titre LIKE ? LIMIT 50', [motif]
  ));
});
```

  **Un ORM protège-t-il d'office ?** Pas complètement. Ses méthodes classiques (`findAll({ where: ... })`) paramètrent bien les requêtes. Mais dès qu'on écrit du SQL brut avec concaténation (`sequelize.query(...)`, `knex.raw(...)`, `$queryRawUnsafe` de Prisma), ou qu'on passe directement un objet venant de l'utilisateur dans un `where` (injection d'opérateurs), la faille revient. L'ORM aide, mais la règle reste valable.

## Cas 8 — « C'est bon, je l'ai retirée »

- **Le problème :** un **secret a été commité dans un dépôt public**. Le supprimer dans le commit suivant ne l'efface pas : Git garde **tout l'historique**.
- **Ce que l'attaquant peut faire, concrètement :**
  - La clé **est toujours accessible** : n'importe qui peut cloner le dépôt et lancer `git show 7be0d13:config.js`, ou simplement ouvrir le commit sur GitHub. Des robots parcourent les dépôts publics en permanence et repèrent ce genre de clé (le préfixe `SG.` est celui de SendGrid) **en quelques minutes**. L'attaquant peut alors envoyer du spam ou du phishing au nom de la startup, faire exploser la facture et ruiner la réputation du domaine d'envoi.
  - **Second problème, indépendant de Git :** `DB_PASSWORD: "admin123"` est un mot de passe **faible et trivial**, qu'on peut deviner sans même avoir accès au dépôt. Plus largement, les secrets sont **écrits en dur dans le code**.
- **La règle du cours :** les secrets ne vont jamais dans le code ni dans Git. Un secret qui a fuité est **compromis** : on le **révoque**, on ne se contente pas de le cacher.
- **Notre correction :**
  1. **La toute première chose, avant même de toucher au dépôt :** **révoquer ou faire tourner la clé** chez le fournisseur d'e-mails, **changer le mot de passe de la base**, puis vérifier dans les logs du fournisseur et de la base s'ils ont déjà été utilisés. Réécrire l'historique ne sert à rien si la clé reste valable : elle a peut-être déjà été copiée, y compris par des forks ou des caches.
  2. Ensuite seulement, nettoyer l'historique (`git filter-repo` ou BFG, puis force-push) et prévenir l'équipe.
  3. **Comment ranger ces valeurs :** dans des **variables d'environnement**, avec un fichier `.env` **inscrit dans `.gitignore`** et un fichier `.env.example` commité qui ne contient que les noms des variables. En production, on passe par un **gestionnaire de secrets** (Vault, AWS/GCP Secret Manager, secrets de la CI).

```javascript
module.exports = {
  MAIL_API_KEY: process.env.MAIL_API_KEY,
  DB_PASSWORD: process.env.DB_PASSWORD,   // long, aléatoire, généré par un gestionnaire de mots de passe
};
```

  Pour éviter que ça se reproduise : un scan des secrets avant chaque commit (gitleaks, trufflehog) et la *push protection* de GitHub.

## Cas 9 — Neuf lignes, combien de failles ?

- **Le problème :** voici les failles, ligne par ligne, avec la règle du cours et ce qu'un attaquant peut faire.

| # | Ligne | Faille | Règle du cours (cas lié) | Ce que l'attaquant fait |
|---|---|---|---|---|
| 1 | `jwt.decode(...)` | Signature jamais vérifiée. En plus, `decode` renvoie `null` sur un jeton invalide sans lever d'erreur, et la route continue quand même. | Vérifier le JWT, pas seulement le décoder (cas 3) | Il forge n'importe quelle identité, ou appelle la route **sans aucun jeton** |
| 2 | `WHERE id=" + req.body.id` | L'id cible vient du client, et `moi` n'est jamais comparé à cet id | Autorisation au niveau objet, BOLA (cas 1) | Il modifie le profil de **n'importe quel utilisateur** |
| 3 | `req.body.fields` → `SET ...` | Les noms de colonnes sont libres | Mass assignment, liste blanche (cas 6) | `{"fields": {"role": "admin"}}` pour devenir admin, ou changer le mot de passe ou l'e-mail d'un autre compte |
| 4 | `nom + "='" + valeur + "'"`, `id=" + req.body.id` | Concaténation SQL dans les noms, les valeurs **et** l'id | Requêtes paramétrées (cas 7) | `id = "1 OR 1=1"` modifie **tous** les comptes. L'injection dans le `SELECT` final permet de lire toute la base (`UNION`) |
| 5 | `console.log(... process.env.JWT_SECRET)` | Le secret de signature est écrit dans les logs, avec des données personnelles (`moi`) | Un secret ne sort jamais (cas 8) | Toute personne ayant accès aux logs (outil SaaS, prestataire, fuite) peut **signer des jetons admin valides** |
| 6 | `SELECT * FROM users` renvoyé tel quel | Exposition excessive : hash du mot de passe, rôle, champs internes | Ne renvoyer que les champs utiles | Il récupère les hashes et peut les casser hors ligne |
| 7 | Toute la route | Aucune validation des entrées (types, longueurs, format de l'e-mail) | Valider à la frontière de confiance | Il envoie des données corrompues ou provoque des erreurs 500 qui révèlent des informations |

  **Défauts vus au bloc 1 (conception d'API) :**
  - **URL avec un verbe et mauvaise méthode HTTP :** `POST /api/updateUser` au lieu de `PATCH /v1/users/me` (ou `/v1/users/:id`). Une URL désigne une ressource, et l'action est portée par la méthode HTTP.
  - **Pas de gestion d'erreurs ni de codes de statut :** pas de `try/catch`, donc une erreur 500 brute avec la stack trace. La route renvoie `200` même si l'utilisateur n'existe pas (au lieu de 404) ou si le corps est invalide (au lieu de 400). Il manque aussi le versionnage (`/api` au lieu de `/v1`).

- **La plus grave, selon nous :** **l'injection SQL (#4)**. Combinée au `jwt.decode` (#1), elle est exploitable **sans aucun compte**, en une seule requête, et donne un contrôle total de la base : lecture de toutes les tables, modification ou suppression de tous les utilisateurs. Les autres failles (#2, #3) restent limitées à la table `users`. La #5 demande un accès aux logs.

- **Notre correction :**

```javascript
const CHAMPS_MODIFIABLES = ['nom', 'prenom', 'email'];   // liste blanche

app.patch('/v1/users/me', verifierJeton, async (req, res, next) => {  // verifierJeton = jwt.verify (cas 3)
  try {
    const maj = {};
    for (const champ of CHAMPS_MODIFIABLES)
      if (req.body[champ] !== undefined) maj[champ] = String(req.body[champ]).slice(0, 255);

    if (Object.keys(maj).length === 0)
      return res.status(400).json({ error: 'Aucun champ modifiable fourni' });
    if (maj.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(maj.email))
      return res.status(400).json({ error: 'E-mail invalide' });

    // Les noms de colonnes viennent de la liste blanche, les valeurs sont paramétrées
    const set = Object.keys(maj).map((c) => `${c} = ?`).join(', ');
    await db.query(`UPDATE users SET ${set} WHERE id = ?`, [...Object.values(maj), req.user.id]);

    logger.info('profil modifié', { userId: req.user.id, champs: Object.keys(maj) }); // aucun secret
    const [user] = await db.query('SELECT id, nom, prenom, email FROM users WHERE id = ?', [req.user.id]);
    res.json(user);
  } catch (err) {
    next(err); // le middleware d'erreur renvoie 500 { error: "Erreur interne" }, sans stack trace
  }
});
// La modification du rôle ou d'un autre compte = route admin séparée, protégée par exigerRole('admin') (cas 5)
```

- **Les consignes qu'on aurait données à une IA :**
  - « Toute route protégée utilise le middleware `verifierJeton` basé sur `jwt.verify` avec un algorithme imposé. N'utilise jamais `jwt.decode` pour authentifier. »
  - « L'utilisateur ciblé vient de `req.user.id` (le jeton), jamais du corps de la requête. Vérifie la propriété de chaque objet. »
  - « Utilise **uniquement** des requêtes SQL paramétrées. Aucune concaténation de données utilisateur dans du SQL. »
  - « Applique une **liste blanche** des champs modifiables. Ne fais jamais de spread de `req.body` vers la base. »
  - « Ne journalise jamais de secret, de jeton, de mot de passe ni de données personnelles. »
  - « Renvoie seulement les colonnes nécessaires, jamais `SELECT *` ni le hash du mot de passe. »
  - « Respecte REST : nom de ressource, verbe HTTP adapté, préfixe `/v1`, codes 400/401/403/404 corrects, `try/catch` avec un message d'erreur générique. »
  - « Après avoir écrit le code, relis-le en te mettant à la place d'un attaquant et liste les failles du Top 10 OWASP API qui pourraient s'appliquer. »
