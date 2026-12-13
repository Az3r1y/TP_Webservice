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
};
