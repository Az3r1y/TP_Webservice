// Le scénario de chaque étape du bloc 2, joué par capture.js.
import { issueUserToken } from '../../src/auth.js';

const decode = (token) => JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Les 6 routes du TP 1, chacune avec une requête valide.
const TP1_ROUTES = [
  ['GET', '/v1/orders'],
  ['GET', '/v1/orders/1'],
  ['POST', '/v1/restaurants/1/orders', { userId: 201, items: [{ dishId: 1, quantity: 1 }] }],
  ['POST', '/v1/orders/1/payments', { method: 'card' }],
  ['GET', '/v1/users/201'],
  ['PUT', '/v1/couriers/203/location', { lat: 47.2, lng: -1.55 }],
];

export const steps = {
  1: {
    async run({ call, log, db }) {
      log('=== La table users en base (les 5 comptes de démo et 2 clients générés) ===');
      const rows = db.prepare(`
        SELECT id, first_name, email, role, password_hash FROM users WHERE id IN (1, 2, 201, 202, 203, 204, 205) ORDER BY id`).all();
      log(JSON.stringify(rows, null, 2));
      log();
      log('=== Nombre de comptes par rôle ===');
      log(JSON.stringify(db.prepare('SELECT role, COUNT(*) AS n FROM users GROUP BY role ORDER BY role').all()));
      log();
      log('=== Inscription en essayant de se donner le rôle admin ===');
      log();
      const created = await call('POST', '/v1/auth/register', {
        body: { email: 'eve@mail.test', password: 'un-mot-de-passe-solide', firstName: 'Eve', lastName: 'Attaquante', role: 'admin', id: 1 },
      });
      log('=== La ligne créée en base : rôle client, mot de passe haché ===');
      log(JSON.stringify(db.prepare('SELECT id, email, role, password_hash FROM users WHERE id = ?').get(created.json.id), null, 2));
      log();
      log(`Le mot de passe en clair est-il quelque part dans la table users ? ${
        db.prepare("SELECT COUNT(*) AS n FROM users WHERE password_hash LIKE '%un-mot-de-passe-solide%'").get().n > 0 ? 'OUI' : 'non'}`);
      log(`La réponse contient-elle un mot de passe ou un hash ? ${/password|\$2[aby]\$/.test(created.text) ? 'OUI' : 'non'}`);
      log();
      log('=== Le même e-mail une deuxième fois ===');
      log();
      await call('POST', '/v1/auth/register', {
        body: { email: 'eve@mail.test', password: 'un-autre-mot-de-passe', firstName: 'Eve', lastName: 'Bis' },
      });
      log('=== Un mot de passe trop court et un e-mail invalide ===');
      log();
      await call('POST', '/v1/auth/register', { body: { email: 'pas-un-email', password: '1234', firstName: 'X', lastName: 'Y' } });
    },
  },

  2: {
    async run({ call, log, jwtSecret }) {
      log('=== Connexion avec les bons identifiants (Alice) ===');
      log();
      const ok = await call('POST', '/v1/auth/login', { body: { email: 'alice@miamzy.test', password: process.env.DEMO_PASSWORD } });
      const claims = decode(ok.json.accessToken);
      log('Contenu du jeton, décodé (la partie du milieu) :');
      log(JSON.stringify(claims, null, 2));
      log(`Durée de vie : exp - iat = ${claims.exp - claims.iat} secondes (15 minutes)`);
      log();
      log('=== Mauvais mot de passe pour un compte qui existe ===');
      log();
      const wrong = await call('POST', '/v1/auth/login', { body: { email: 'alice@miamzy.test', password: 'pas-le-bon-mot-de-passe' } });
      log('=== Un e-mail qui n\'existe pas ===');
      log();
      const unknown = await call('POST', '/v1/auth/login', { body: { email: 'personne@miamzy.test', password: 'pas-le-bon-mot-de-passe' } });
      log(`Les deux réponses sont identiques (code et corps) : ${wrong.status === unknown.status && wrong.text === unknown.text}`);
      log();
      log('=== Les routes du TP 1 sans jeton ===');
      log();
      for (const [method, path, body] of TP1_ROUTES) await call(method, path, { body });
      log('=== Une route du TP 1 avec le jeton d\'Alice : le jeton est accepté ===');
      log();
      await call('GET', '/v1/orders?limit=1', { token: ok.json.accessToken });
      log('=== Un jeton expiré ===');
      log('On fabrique un jeton d\'Alice valable 1 seconde, avec la même clé et la même fonction que la route de connexion.');
      log('(La durée est réglable avec JWT_TTL_SECONDS pour tester sans attendre 15 minutes.) On attend 2 secondes.');
      log();
      const short = issueUserToken({ id: 201, role: 'client' }, { jwtSecret, tokenTtlSeconds: 1 });
      await call('GET', '/v1/orders?limit=1', { token: short });
      await sleep(2000);
      await call('GET', '/v1/orders?limit=1', { token: short });
    },
  },

  3: {
    async run({ call, log, login }) {
      const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
      const token = await login('alice@miamzy.test');
      const [header, , signature] = token.split('.');
      const claims = decode(token);
      log('=== Le vrai jeton d\'Alice (client), décodé ===');
      log(JSON.stringify(claims));
      log();
      log('=== Référence : le vrai jeton, sans modification, est accepté ===');
      log();
      await call('GET', '/v1/orders?limit=1', { token });

      log('=== Attaque 1 : on se fait passer pour l\'admin ("role": "admin", "sub": "205") et on garde la signature d\'origine ===');
      const forged = `${header}.${b64({ ...claims, role: 'admin', sub: '205' })}.${signature}`;
      log(`Partie du milieu modifiée : ${JSON.stringify(decode(forged))}`);
      log();
      await call('GET', '/v1/orders?limit=1', { token: forged });

      log('=== Attaque 2 : un jeton sans signature (en-tête "alg": "none", signature vide) ===');
      const unsigned = `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ ...claims, role: 'admin' })}.`;
      log(`En-tête : ${JSON.stringify(JSON.parse(Buffer.from(unsigned.split('.')[0], 'base64url')))}`);
      log();
      await call('GET', '/v1/orders?limit=1', { token: unsigned });

      log('=== Attaque 3 : un jeton bien formé, signé HS256 avec une autre clé ===');
      const { default: jwt } = await import('jsonwebtoken');
      const { randomBytes } = await import('node:crypto'); // la clé de l'attaquant, tirée au hasard
      const otherKey = jwt.sign({ role: 'admin' }, randomBytes(32).toString('hex'), {
        algorithm: 'HS256', subject: '205', expiresIn: 900, issuer: 'miamzy-api', audience: 'miamzy-app',
      });
      log(`Contenu : ${JSON.stringify(decode(otherKey))}`);
      log();
      await call('GET', '/v1/orders?limit=1', { token: otherKey });
    },
  },

  4: {
    async run({ call, log, login, db }) {
      const who = { Alice: await login('alice@miamzy.test'), Bob: await login('bob@miamzy.test') };
      const short = (r) => (r.status === 200 && r.json?.data
        ? `200, commandes ${r.json.data.map((o) => `${o.id} (client ${o.userId})`).join(', ')}`
        : `${r.status} ${r.json?.detail ?? (r.json?.firstName ? `profil ${r.json.id} (${r.json.firstName})` : r.json?.user ? `commande ${r.json.id} (client ${r.json.user.id})` : '')}`.trim());
      // La commande 1 est à Alice (201), la 2 à Bob (202), la 51 à Alice.
      const requests = [
        ['GET', '/v1/orders?limit=3'],
        ['GET', '/v1/orders/1', 'commande d\'Alice'],
        ['GET', '/v1/orders/2', 'commande de Bob'],
        ['GET', '/v1/orders/999999', 'commande qui n\'existe pas'],
        ['GET', '/v1/users/201', 'profil d\'Alice'],
        ['GET', '/v1/users/202', 'profil de Bob'],
        ['GET', '/v1/users/999999', 'profil qui n\'existe pas'],
      ];
      const table = [];
      const details = [];
      for (const [method, path, label] of requests) {
        const row = [];
        for (const [name, token] of Object.entries(who)) {
          const r = await call(method, path, { token, quiet: true });
          row.push(`${name} : ${short(r)}`);
          details.push([name, method, path]);
        }
        table.push(`${method} ${path}${label ? ` (${label})` : ''}\n    ${row.join('\n    ')}`);
      }
      log('=== Côte à côte : les mêmes requêtes avec le jeton d\'Alice puis celui de Bob ===');
      log();
      log(table.join('\n\n'));
      log();
      log('=== Payer la commande d\'un autre : Bob essaie de payer la commande 51, qui est à Alice ===');
      log();
      const pay = (name, key) => call('POST', '/v1/orders/51/payments', {
        token: who[name], body: { method: 'card' }, headers: { 'Idempotency-Key': key },
      });
      await pay('Bob', 'cle-de-bob-0001');
      log(`Paiements en base pour la commande 51 : ${db.prepare('SELECT COUNT(*) AS n FROM payments WHERE order_id = 51').get().n}`);
      log();
      log('=== Alice paie sa propre commande 51 ===');
      log();
      await pay('Alice', 'cle-d-alice-0001');
      log('=== Bob rejoue la clé d\'Alice : il ne récupère pas la réponse de son paiement ===');
      log();
      await pay('Bob', 'cle-d-alice-0001');
      log(`Paiements en base pour la commande 51 : ${db.prepare('SELECT COUNT(*) AS n FROM payments WHERE order_id = 51').get().n}`);
      log();
      log('=== Un livreur et l\'admin ===');
      log();
      const lina = await login('lina.livreuse@miamzy.test');
      const admin = await login('admin@miamzy.test');
      log(`Lina (livreuse), GET /v1/orders?limit=3 : ${short(await call('GET', '/v1/orders?limit=3', { token: lina, quiet: true }))}`);
      log(`Lina (livreuse), GET /v1/orders/1 (pas une de ses livraisons) : ${short(await call('GET', '/v1/orders/1', { token: lina, quiet: true }))}`);
      log(`Lina (livreuse), GET /v1/orders/3 (elle la livre) : ${short(await call('GET', '/v1/orders/3', { token: lina, quiet: true }))}`);
      log(`Admin, GET /v1/orders/1 : ${short(await call('GET', '/v1/orders/1', { token: admin, quiet: true }))}`);
      log(`Admin, GET /v1/users/202 : ${short(await call('GET', '/v1/users/202', { token: admin, quiet: true }))}`);
      log();
      log('=== Le détail complet des requêtes de Bob sur les ressources d\'Alice ===');
      log();
      await call('GET', '/v1/orders/1', { token: who.Bob });
      await call('GET', '/v1/users/201', { token: who.Bob });
    },
  },

  5: {
    async run({ call, log, login }) {
      const admin = await login('admin@miamzy.test');
      const alice = await login('alice@miamzy.test');
      const lina = await login('lina.livreuse@miamzy.test');
      log('=== La route admin GET /v1/admin/orders, appelée par l\'admin ===');
      log();
      await call('GET', '/v1/admin/orders?limit=3', { token: admin });
      log('=== La même route, appelée par une cliente (Alice) ===');
      log();
      await call('GET', '/v1/admin/orders?limit=3', { token: alice });
      log('=== La même route, sans jeton ===');
      log();
      await call('GET', '/v1/admin/orders?limit=3');

      log('=== Lina (livreuse) passe à « delivered » la commande 3, qu\'elle livre ===');
      log();
      await call('PATCH', '/v1/orders/3', { token: lina, body: { status: 'delivered' } });
      log('=== Alice (cliente) essaie de passer sa commande 1 à « delivered » ===');
      log();
      await call('PATCH', '/v1/orders/1', { token: alice, body: { status: 'delivered' } });
      log('=== Lina essaie de livrer la commande 4, qui est attribuée à Malik ===');
      log();
      await call('PATCH', '/v1/orders/4', { token: lina, body: { status: 'delivered' } });
      log('=== Lina livre une deuxième fois la commande 3 ===');
      log();
      await call('PATCH', '/v1/orders/3', { token: lina, body: { status: 'delivered' } });

      log('=== Où est le contrôle : toutes les routes de l\'API et leur garde, lues au démarrage ===');
      log('(Si une route n\'a pas de garde en premier, createApp lève une erreur et l\'API ne démarre pas.)');
      log();
      const { createApp } = await import('../../src/app.js');
      const { openDb } = await import('../../src/db.js');
      const { randomBytes } = await import('node:crypto');
      const app = createApp({ db: openDb(':memory:'), jwtSecret: randomBytes(32).toString('hex'), bcryptCost: 4 });
      const walk = (router) => router.stack.forEach((l) => {
        if (l.route) log(`  ${Object.keys(l.route.methods)[0].toUpperCase().padEnd(6)} /v1${l.route.path.padEnd(36)} garde : ${l.route.stack[0].handle.isGuard ? 'oui' : 'NON'}`);
        else if (l.handle?.stack) walk(l.handle);
      });
      walk(app.router);
      log();
      log('=== Sabotage : on ajoute une route sans garde ===');
      log();
      const { assertEveryRouteGuarded } = await import('../../src/auth.js');
      const { default: express } = await import('express');
      const r = express.Router();
      r.get('/admin/export-clients', (req, res) => res.json([]));
      app.use('/v1', r);
      try {
        assertEveryRouteGuarded(app.router);
        log('Pas détecté !');
      } catch (err) {
        log(`Démarrage refusé : ${err.message}`);
      }
    },
  },

  6: {
    // Les journaux du serveur sont récupérés ici au lieu d'aller dans la console, pour les mettre dans la preuve.
    options: { log: (line) => serverLogs.push(line) },
    async run({ call, log }) {
      const tries = ['azerty', '123456', 'motdepasse', 'alice2026', 'soleil'];
      log('=== 5 mauvais mots de passe sur le compte d\'Alice, puis le bon ===');
      log();
      for (const password of tries) {
        await call('POST', '/v1/auth/login', { body: { email: 'alice@miamzy.test', password } });
      }
      log('--- 6e appel, avec le BON mot de passe ---');
      log();
      await call('POST', '/v1/auth/login', { body: { email: 'alice@miamzy.test', password: process.env.DEMO_PASSWORD } });
      log('=== Pendant ce temps, Bob se connecte normalement : le blocage ne touche que le compte attaqué ===');
      log();
      const bob = await call('POST', '/v1/auth/login', { body: { email: 'bob@miamzy.test', password: process.env.DEMO_PASSWORD }, quiet: true });
      log(`POST /v1/auth/login (bob@miamzy.test) : HTTP ${bob.status}, jeton reçu : ${Boolean(bob.json?.accessToken)}`);
      log();
      log('=== Un e-mail qui n\'existe pas est bloqué de la même façon (sinon le blocage dirait qui est inscrit) ===');
      log();
      for (let i = 0; i < 5; i++) await call('POST', '/v1/auth/login', { body: { email: 'inconnu@miamzy.test', password: 'x' }, quiet: true });
      await call('POST', '/v1/auth/login', { body: { email: 'inconnu@miamzy.test', password: 'x' } });
      log('=== Les journaux du serveur pendant la série ===');
      log();
      for (const line of serverLogs) log(line);
      log();
      const leaked = tries.filter((p) => serverLogs.some((line) => line.includes(p)));
      log(`Mots de passe tentés présents dans les journaux : ${leaked.length ? leaked.join(', ') : 'aucun'}`);
    },
  },

  7: {
    async run({ call, log, login, db }) {
      const alice = await login('alice@miamzy.test');
      const lina = await login('lina.livreuse@miamzy.test');
      const dish = db.prepare('SELECT id, name, price_cents FROM dishes WHERE restaurant_id = 1 LIMIT 1').get();

      log('=== 1. Alice modifie son profil en envoyant aussi "role": "admin" ===');
      log();
      await call('PATCH', '/v1/users/me', { token: alice, body: { firstName: 'Alicia', role: 'admin', email: 'pirate@mail.test', id: 1 } });
      log(`En base : ${JSON.stringify(db.prepare('SELECT id, first_name, email, role FROM users WHERE id = 201').get())}`);
      log();
      log('--- Le même envoi avec seulement "role" ---');
      log();
      await call('PATCH', '/v1/users/me', { token: alice, body: { role: 'admin' } });

      log('=== 2. Une commande avec une quantité négative ===');
      log();
      await call('POST', '/v1/restaurants/1/orders', { token: alice, body: { items: [{ dishId: dish.id, quantity: -3 }] } });

      log(`=== 3. Une commande où Alice envoie son propre prix (le plat ${dish.id} coûte ${dish.price_cents} centimes à la carte) ===`);
      log();
      await call('POST', '/v1/restaurants/1/orders', {
        token: alice,
        body: { items: [{ dishId: dish.id, quantity: 2, unitPriceCents: 1 }], totalCents: 1, subtotalCents: 1, discountCents: 9999, status: 'paid', userId: 202 },
      });
      log(`Total attendu : 2 × ${dish.price_cents} = ${2 * dish.price_cents} centimes. Le statut reste « pending » et le client reste Alice (201).`);
      log();

      log('=== 4. Un statut de commande qui n\'existe pas (Lina, sur la commande 3 qu\'elle livre) ===');
      log();
      await call('PATCH', '/v1/orders/3', { token: lina, body: { status: 'volee' } });
      log(`Statut de la commande 3 en base, inchangé : ${db.prepare('SELECT status FROM orders WHERE id = 3').get().status}`);
    },
  },

  8: {
    async run({ call, log, db }) {
      const q = (text) => `/v1/restaurants?q=${encodeURIComponent(text)}`;
      log(`Le catalogue contient ${db.prepare('SELECT COUNT(*) AS n FROM restaurants').get().n} restaurants.`);
      log();
      log('=== Recherche normale : ?q=piz ===');
      log();
      await call('GET', q('piz'));
      log('=== Injection : ?q=\' OR \'1\'=\'1 ===');
      log();
      await call('GET', q("' OR '1'='1"));
      log('=== Injection avec UNION pour lire la table users ===');
      log();
      await call('GET', q("' UNION SELECT id, email, role FROM users--"));
      log('=== Les jokers de LIKE sont traités comme du texte : ?q=% et ?q=_ ===');
      log();
      await call('GET', q('%'));
      await call('GET', q('_'));

      log('=== La ligne de code qui construit la requête (src/app.js) ===');
      log();
      const { readFileSync, readdirSync } = await import('node:fs');
      const app = readFileSync(new URL('../../src/app.js', import.meta.url), 'utf8').split('\n');
      app.forEach((line, i) => {
        if (/searchRestaurants = db\.prepare|WHERE name LIKE|const pattern|searchRestaurants\.all/.test(line)) log(`src/app.js:${i + 1}  ${line.trim()}`);
      });
      log();
      log('=== Toutes les requêtes SQL du projet qui contiennent un ${...} ===');
      log('(On cherche dans src/ chaque prepare(`...`) ou exec(`...`) et on liste ce qui est inséré dans le texte.)');
      log();
      const dir = new URL('../../src/', import.meta.url);
      for (const file of readdirSync(dir).filter((f) => f.endsWith('.js'))) {
        const src = readFileSync(new URL(file, dir), 'utf8');
        for (const m of src.matchAll(/(?:prepare|exec)\(\s*`([^`]*)`/g)) {
          const parts = [...m[1].matchAll(/\$\{([^}]+)\}/g)].map((x) => x[1]);
          if (parts.length) {
            const line = src.slice(0, m.index).split('\n').length;
            log(`src/${file}:${line}  insère : ${parts.join(', ')}`);
          }
        }
      }
      log();
      log('SUMMARY est une constante écrite dans le code (la liste des colonnes) et table vaut restaurants, users ou orders,');
      log('écrits en dur dans src/seed.js. Aucune de ces valeurs ne vient d\'une requête HTTP.');
    },
  },

  9: {
    async run({ log }) {
      const { spawnSync } = await import('node:child_process');
      const { readFileSync } = await import('node:fs');
      // spawnSync avec une liste d'arguments : pas de shell, rien n'est interprété. On garde les deux sorties
      // (gitleaks écrit son résultat sur la sortie d'erreur).
      const run = (cmd, args) => {
        const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
        return r.error ? `${cmd} introuvable sur cette machine` : `${r.stdout}${r.stderr}`;
      };
      log('=== 1. Le fichier de secrets est ignoré par Git, le fichier d\'exemple est suivi ===');
      log();
      log(`$ git check-ignore -v .env\n${run('git', ['check-ignore', '-v', '.env']).trim()}`);
      log(`$ git ls-files | grep env\n${run('git', ['ls-files']).split('\n').filter((f) => /env/i.test(f)).join('\n')}`);
      log();
      log('=== 2. Le fichier d\'exemple, sans aucune valeur ===');
      log();
      log(readFileSync('.env.example', 'utf8').trim());
      log();
      log('=== 3. Les vraies valeurs de .env cherchées dans TOUT l\'historique Git (tous les commits, toutes les branches) ===');
      log('(Les valeurs ne sont pas affichées : on compte seulement combien de fois elles apparaissent.)');
      log();
      const history = run('git', ['log', '--all', '-p', '--no-color']);
      const commits = run('git', ['rev-list', '--all', '--count']).trim();
      for (const name of ['JWT_SECRET', 'DEMO_PASSWORD']) {
        const value = process.env[name];
        log(`${name} : ${value.length} caractères dans .env, trouvé ${history.split(value).length - 1} fois dans les ${commits} commits.`);
      }
      log();
      log('=== 4. gitleaks sur tout l\'historique Git (règles par défaut + .gitleaks.toml) ===');
      log();
      log(`$ gitleaks git . --no-banner --redact\n${run('gitleaks', ['git', '.', '--no-banner', '--redact', '--no-color']).trim().replace(/^\S+ (INF|WRN) /gm, '')}`);
      log();
      log('=== 5. Dans le code, la clé et le mot de passe ne viennent que de l\'environnement ===');
      log();
      log(run('git', ['grep', '-n', '-E', 'JWT_SECRET|DEMO_PASSWORD', '--', 'src/']).trim());
      log();
      log('=== 6. L\'API refuse de démarrer avec une clé absente, trop courte ou pas aléatoire ===');
      log();
      const { createApp } = await import('../../src/app.js');
      const { openDb } = await import('../../src/db.js');
      for (const [label, jwtSecret] of [
        ['sans clé', undefined],
        ['clé de 12 caractères', 'monsecret123'],
        ['32 fois la lettre a', 'a'.repeat(32)],
      ]) {
        try {
          createApp({ db: openDb(':memory:'), jwtSecret, bcryptCost: 4 });
          log(`${label} : l'API démarre (PROBLÈME)`);
        } catch (err) {
          log(`${label} : refusé, « ${err.message} »`);
        }
      }
      const real = process.env.JWT_SECRET;
      log(`clé de .env (${real.length} caractères, ${new Set(real).size} caractères différents) : acceptée`);
    },
  },

  10: {
    async run({ call, log, login, db }) {
      const admin = await login('admin@miamzy.test');
      log('=== L\'admin crée le partenaire « StatResto », limité au restaurant 4 ===');
      log();
      const created = await call('POST', '/v1/admin/partners', { token: admin, body: { name: 'StatResto', restaurantId: 4, scope: 'orders:write' } });
      const partner = created.json.accessToken;
      log('Contenu du jeton partenaire, décodé : ce qu\'il autorise est écrit dedans (scope, restaurant_id).');
      log(JSON.stringify(decode(partner), null, 2));
      log('(Le "scope": "orders:write" envoyé par l\'admin a été ignoré : le seul droit possible est orders:read.)');
      log();
      const otherResto = db.prepare('SELECT id FROM restaurants WHERE id <> 4 LIMIT 1').get().id;
      const dish = db.prepare('SELECT id FROM dishes WHERE restaurant_id = 4 LIMIT 1').get().id;
      const order = db.prepare("SELECT id FROM orders WHERE restaurant_id = 4 AND status = 'pending' LIMIT 1").get().id;

      log('=== Avec ce jeton : lire les commandes du restaurant 4 ===');
      log();
      await call('GET', '/v1/restaurants/4/orders?limit=3', { token: partner });
      log('=== Avec ce jeton : créer une commande ===');
      log();
      await call('POST', '/v1/restaurants/4/orders', { token: partner, body: { items: [{ dishId: dish, quantity: 1 }] } });
      log(`=== Avec ce jeton : payer la commande ${order} du restaurant 4 ===`);
      log();
      await call('POST', `/v1/orders/${order}/payments`, { token: partner, body: { method: 'card' }, headers: { 'Idempotency-Key': 'cle-partenaire-0001' } });
      log(`=== Avec ce jeton : lire les commandes d'un autre restaurant (${otherResto}) ===`);
      log();
      await call('GET', `/v1/restaurants/${otherResto}/orders?limit=3`, { token: partner });
      log('=== Avec ce jeton : les autres routes (liste admin, un profil, une commande) ===');
      log();
      for (const path of ['/v1/admin/orders', '/v1/users/201', `/v1/orders/${order}`]) {
        const r = await call('GET', path, { token: partner, quiet: true });
        log(`GET ${path} : HTTP ${r.status} ${r.json?.detail ?? ''}`);
      }
      log();
      log('=== Retirer l\'accès à ce partenaire sans toucher aux autres ===');
      log('On crée un deuxième partenaire, « CompteurMidi », pour le restaurant 7, puis on révoque seulement StatResto.');
      log();
      const second = (await call('POST', '/v1/admin/partners', { token: admin, body: { name: 'CompteurMidi', restaurantId: 7 }, quiet: true })).json;
      await call('DELETE', `/v1/admin/partners/${created.json.partner.id}`, { token: admin });
      log('--- StatResto, avec son jeton (qui n\'a pas encore expiré) ---');
      log();
      await call('GET', '/v1/restaurants/4/orders?limit=1', { token: partner });
      log('--- CompteurMidi, lui, continue de fonctionner ---');
      log();
      const r = await call('GET', '/v1/restaurants/7/orders?limit=1', { token: second.accessToken, quiet: true });
      log(`GET /v1/restaurants/7/orders?limit=1 : HTTP ${r.status}, ${r.json.data.length} commande reçue`);
      log();
      log('=== La table partners ===');
      log(JSON.stringify(db.prepare('SELECT id, name, restaurant_id, scope, revoked_at FROM partners').all(), null, 2));
    },
  },

  12: {
    async run({ call, log, login, db }) {
      const form = (fields) => ({
        body: new URLSearchParams({ app: 'nutriapp', ...fields }).toString(),
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      });
      log('=== 1. NutriApp envoie Alice sur l\'écran de consentement de Miamzy ===');
      log();
      await call('GET', '/v1/consent?app=nutriapp');
      log('=== 2. Une appli inconnue ne peut pas afficher l\'écran ===');
      log();
      await call('GET', '/v1/consent?app=miamzy-officiel');
      log('=== 3. Alice clique sur « Refuser » ===');
      log();
      await call('POST', '/v1/consent', form({ decision: 'refuser' }));
      log(`Autorisations en base : ${db.prepare('SELECT COUNT(*) AS n FROM app_grants').get().n}`);
      log();
      log('=== 4. Alice clique sur « Autoriser » (avec son e-mail et son mot de passe, tapés chez Miamzy) ===');
      log();
      const page = await call('POST', '/v1/consent', form({ decision: 'autoriser', email: 'alice@miamzy.test', password: process.env.DEMO_PASSWORD }));
      const token = page.text.match(/<code id="token">([^<]+)<\/code>/)[1];
      log('Contenu du jeton remis à NutriApp, décodé :');
      log(JSON.stringify(decode(token), null, 2));
      log();
      log('=== 5. NutriApp lit les commandes d\'Alice avec ce jeton ===');
      log();
      const r = await call('GET', '/v1/orders?limit=3', { token, quiet: true });
      log(`GET /v1/orders?limit=3 : HTTP ${r.status}, ${r.json.data.length} commandes, userId : ${[...new Set(r.json.data.map((o) => o.userId))]}`);
      log();
      log('=== 6. Tout le reste est refusé à ce jeton ===');
      log();
      for (const [method, path, body] of [['GET', '/v1/users/me'], ['GET', '/v1/orders/1'],
        ['POST', '/v1/orders/1/payments', { method: 'card' }], ['POST', '/v1/restaurants/1/orders', { items: [{ dishId: 1, quantity: 1 }] }]]) {
        const res = await call(method, path, { token, body, headers: { 'Idempotency-Key': 'cle-appli-00001' }, quiet: true });
        log(`${method} ${path} : HTTP ${res.status} ${res.json?.detail ?? ''}`);
      }
      log();
      log('=== 7. Alice voit ses autorisations et retire celle de NutriApp ===');
      log();
      const alice = await login('alice@miamzy.test');
      const grants = await call('GET', '/v1/users/me/apps', { token: alice });
      const bob = await login('bob@miamzy.test');
      log('--- Bob essaie d\'abord de la retirer à sa place ---');
      log();
      await call('DELETE', `/v1/users/me/apps/${grants.json.data[0].id}`, { token: bob });
      log('--- Alice la retire ---');
      log();
      await call('DELETE', `/v1/users/me/apps/${grants.json.data[0].id}`, { token: alice });
      log('=== 8. Le jeton de NutriApp est refusé ===');
      log();
      await call('GET', '/v1/orders?limit=3', { token });
      log('=== La table app_grants ===');
      log(JSON.stringify(db.prepare('SELECT * FROM app_grants').all(), null, 2));
    },
  },
};
const serverLogs = [];
