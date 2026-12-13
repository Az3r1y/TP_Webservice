// Bloc 2, étape 11 : chaque attaque du cours devient un test. Un test de sécurité vérifie un REFUS :
// le bon code d'erreur, ET rien de modifié en base.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import express from 'express';
import jwt from 'jsonwebtoken';
import { createApp } from '../src/app.js';
import { assertEveryRouteGuarded, issueUserToken } from '../src/auth.js';
import { openDb } from '../src/db.js';
import { assertProblem, DEMO_PASSWORD, startApi } from './helpers.js';

// Photo des tables qu'une attaque pourrait modifier : on la compare avant et après.
const snapshot = (db) => ({
  users: db.prepare('SELECT id, role, first_name FROM users ORDER BY id').all(),
  orders: db.prepare('SELECT id, user_id, status, total_cents FROM orders ORDER BY id').all(),
  payments: db.prepare('SELECT COUNT(*) AS n FROM payments').get().n,
  partners: db.prepare('SELECT id, revoked_at FROM partners ORDER BY id').all(),
});

test('sans jeton : toutes les routes protégées répondent 401 et rien ne change en base', async (t) => {
  const { api, db, close } = await startApi();
  t.after(close);
  const before = snapshot(db);
  const routes = [
    ['GET', '/v1/orders'], ['GET', '/v1/orders/1'], ['GET', '/v1/admin/orders'],
    ['POST', '/v1/restaurants/1/orders', { items: [{ dishId: 1, quantity: 1 }] }],
    ['POST', '/v1/orders/1/payments', { method: 'card' }], ['PATCH', '/v1/orders/3', { status: 'delivered' }],
    ['GET', '/v1/users/201'], ['GET', '/v1/users/me'], ['PATCH', '/v1/users/me', { firstName: 'X' }],
    ['PUT', '/v1/couriers/203/location', { lat: 47, lng: -1 }], ['GET', '/v1/couriers/203/location'],
    ['GET', '/v1/restaurants/1/orders'], ['POST', '/v1/admin/partners', { name: 'X', restaurantId: 1 }],
    ['DELETE', '/v1/admin/partners/1'],
  ];
  for (const [method, path, body] of routes) {
    const res = await api(path, { method, body, headers: { 'Idempotency-Key': 'cle-sans-jeton-01' } });
    await assertProblem(res, 401);
    assert.equal(res.headers.get('www-authenticate'), 'Bearer', `${method} ${path}`);
  }
  assert.deepEqual(snapshot(db), before);
});

test('jeton falsifié (incident 3) : rôle modifié, sans signature, autre clé ou expiré, tous refusés en 401', async (t) => {
  const { api, db, tokens, jwtSecret, close } = await startApi();
  t.after(close);
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const [header, payload, signature] = tokens.alice.split('.');
  const claims = JSON.parse(Buffer.from(payload, 'base64url'));
  const opts = { algorithm: 'HS256', expiresIn: 900, issuer: 'miamzy-api', audience: 'miamzy-app' };

  const forged = {
    'rôle changé à la main': `${header}.${b64({ ...claims, role: 'admin', sub: '205' })}.${signature}`,
    'sans signature (alg none)': `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ ...claims, role: 'admin' })}.`,
    'signé avec une autre clé': jwt.sign({ role: 'admin' }, randomBytes(32).toString('hex'), { ...opts, subject: '205' }),
    'expiré': jwt.sign({ role: 'client' }, jwtSecret, { ...opts, subject: '201', expiresIn: -10 }),
    'autre audience': jwt.sign({ role: 'admin' }, jwtSecret, { ...opts, subject: '205', audience: 'autre-appli' }),
  };
  assert.equal((await api('/v1/admin/orders', { as: 'admin' })).status, 200, 'référence : le vrai jeton admin passe');
  const before = snapshot(db);
  for (const [label, token] of Object.entries(forged)) {
    const res = await api('/v1/admin/orders', { token });
    assert.equal(res.status, 401, label);
    const pay = await api('/v1/orders/1/payments', { method: 'POST', token, body: { method: 'card' }, headers: { 'Idempotency-Key': `cle-falsifiee-${label.length}` } });
    assert.equal(pay.status, 401, label);
  }
  assert.deepEqual(snapshot(db), before);
});

test('BOLA (cas 1) : Bob ne voit, ne paie et ne consulte rien d\'Alice, et rien n\'est écrit en base', async (t) => {
  const { api, db, close } = await startApi();
  t.after(close);
  const before = snapshot(db);
  // La commande 1 et la 51 sont à Alice (201).
  for (const path of ['/v1/orders/1', '/v1/users/201']) {
    const asBob = await assertProblem(await api(path, { as: 'bob' }), 404);
    const missing = await assertProblem(await api(path.replace(/\d+$/, '999999'), { as: 'bob' }), 404);
    assert.equal(asBob.title, missing.title, 'même réponse que pour une ressource qui n\'existe pas');
  }
  await assertProblem(await api('/v1/orders/51/payments', {
    method: 'POST', as: 'bob', body: { method: 'card' }, headers: { 'Idempotency-Key': 'cle-de-bob-0001' },
  }), 404);
  const list = await (await api('/v1/orders?limit=100', { as: 'bob' })).json();
  assert.ok(list.data.length > 0);
  assert.ok(list.data.every((o) => o.userId === 202), 'la liste de Bob ne contient que ses commandes');
  assert.deepEqual(snapshot(db), before);
});

test('BFLA (cas 5) : un client n\'appelle ni la route admin ni la livraison, le livreur oui', async (t) => {
  const { api, db, close } = await startApi();
  t.after(close);
  const before = snapshot(db);
  await assertProblem(await api('/v1/admin/orders', { as: 'alice' }), 403);
  await assertProblem(await api('/v1/admin/orders', { as: 'lina' }), 403);
  await assertProblem(await api('/v1/orders/1', { method: 'PATCH', as: 'alice', body: { status: 'delivered' } }), 403);
  await assertProblem(await api('/v1/admin/partners', { method: 'POST', as: 'alice', body: { name: 'X', restaurantId: 1 } }), 403);
  await assertProblem(await api('/v1/couriers/203/location', { method: 'PUT', as: 'malik', body: { lat: 47, lng: -1 } }), 403);
  assert.deepEqual(snapshot(db), before);

  // Contre-épreuve : Lina livre la commande 3, qui lui est attribuée.
  const delivered = await api('/v1/orders/3', { method: 'PATCH', as: 'lina', body: { status: 'delivered' } });
  assert.equal(delivered.status, 200);
  assert.equal(db.prepare('SELECT status FROM orders WHERE id = 3').get().status, 'delivered');
});

test('refus par défaut : une route ajoutée sans garde empêche l\'API de démarrer', () => {
  const app = createApp({ db: openDb(':memory:'), jwtSecret: randomBytes(32).toString('hex'), bcryptCost: 4 });
  assert.doesNotThrow(() => assertEveryRouteGuarded(app.router), 'toutes les routes actuelles ont une garde');
  const forgotten = express.Router();
  forgotten.get('/admin/export-clients', (req, res) => res.json([]));
  app.use('/v1', forgotten);
  assert.throws(() => assertEveryRouteGuarded(app.router), /Route sans règle d'accès : GET \/admin\/export-clients/);
});

test('force brute (cas 2) : 5 échecs puis 429 + Retry-After, même avec le bon mot de passe, et aucun mot de passe dans les journaux', async (t) => {
  const { api, logs, close } = await startApi();
  t.after(close);
  const login = (email, password) => api('/v1/auth/login', { method: 'POST', body: { email, password } });

  // Le même message, que le compte existe ou non.
  const unknown = await assertProblem(await login('personne@miamzy.test', 'essai-0'), 401);
  const tries = ['essai-1', 'essai-2', 'essai-3', 'essai-4', 'essai-5'];
  let known;
  for (const password of tries) known = await assertProblem(await login('alice@miamzy.test', password), 401);
  assert.equal(known.detail, unknown.detail);

  const blocked = await login('alice@miamzy.test', DEMO_PASSWORD);
  await assertProblem(blocked, 429);
  assert.ok(Number(blocked.headers.get('retry-after')) > 0);
  assert.equal((await login('bob@miamzy.test', DEMO_PASSWORD)).status, 200, 'Bob n\'est pas bloqué');

  assert.equal(logs.filter((l) => l.includes('"login_failed"') && l.includes('alice@miamzy.test')).length, 5);
  for (const password of [...tries, 'essai-0', DEMO_PASSWORD]) {
    assert.ok(!logs.some((l) => l.includes(password)), 'un mot de passe tenté ne doit jamais être journalisé');
  }
});

test('mass assignment (cas 6) : rôle, prix, statut et propriétaire envoyés par le client sont ignorés, valeurs interdites en 422', async (t) => {
  const { api, db, close } = await startApi();
  t.after(close);

  const reg = await api('/v1/auth/register', {
    method: 'POST', body: { email: 'eve@mail.test', password: 'un-mot-de-passe-long', firstName: 'Eve', lastName: 'X', role: 'admin' },
  });
  assert.equal(reg.status, 201);
  assert.equal(db.prepare("SELECT role FROM users WHERE email = 'eve@mail.test'").get().role, 'client');

  const me = await api('/v1/users/me', { method: 'PATCH', as: 'alice', body: { firstName: 'Alicia', role: 'admin', id: 1 } });
  assert.equal(me.status, 200);
  assert.equal(db.prepare('SELECT role FROM users WHERE id = 201').get().role, 'client');
  assert.equal(db.prepare('SELECT role FROM users WHERE id = 1').get().role, 'client');

  const dish = db.prepare('SELECT id, price_cents FROM dishes WHERE restaurant_id = 1 LIMIT 1').get();
  const order = await (await api('/v1/restaurants/1/orders', {
    method: 'POST', as: 'alice',
    body: { items: [{ dishId: dish.id, quantity: 2, unitPriceCents: 1 }], totalCents: 1, status: 'paid', userId: 202 },
  })).json();
  const row = db.prepare('SELECT user_id, status, total_cents FROM orders WHERE id = ?').get(order.id);
  assert.deepEqual({ ...row }, { user_id: 201, status: 'pending', total_cents: dish.price_cents * 2 });

  const ordersBefore = db.prepare('SELECT COUNT(*) AS n FROM orders').get().n;
  await assertProblem(await api('/v1/restaurants/1/orders', { method: 'POST', as: 'alice', body: { items: [{ dishId: dish.id, quantity: -3 }] } }), 422);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM orders').get().n, ordersBefore, 'aucune commande créée');
  await assertProblem(await api('/v1/orders/3', { method: 'PATCH', as: 'lina', body: { status: 'volee' } }), 422);
  assert.equal(db.prepare('SELECT status FROM orders WHERE id = 3').get().status, 'paid');
});

test('injection SQL (cas 7) : la recherche renvoie 0 résultat pour une injection, et les pizzerias pour « piz »', async (t) => {
  const { api, db, close } = await startApi();
  t.after(close);
  const search = async (q) => (await (await api(`/v1/restaurants?q=${encodeURIComponent(q)}`)).json()).data;
  db.prepare("INSERT INTO restaurants (name, city) VALUES ('Pizzeria Test', 'Nantes'), ('Sushi Test', 'Lyon')").run();
  const found = await search('piz');
  assert.ok(found.length >= 1 && found.every((r) => /piz/i.test(r.name)), 'seulement des pizzerias');
  for (const attack of ["' OR '1'='1", "' UNION SELECT id, email, role FROM users--", '%', '_']) {
    assert.deepEqual(await search(attack), [], attack);
  }
  assert.ok(db.prepare('SELECT COUNT(*) AS n FROM users').get().n > 0, 'la table users est toujours là');
});

test('jeton partenaire (cas 4) : lecture de son restaurant seulement, rien en écriture, révocable seul', async (t) => {
  const { api, db, close } = await startApi();
  t.after(close);
  const create = async (restaurantId) => (await (await api('/v1/admin/partners', {
    method: 'POST', as: 'admin', body: { name: `Partenaire ${restaurantId}`, restaurantId, scope: 'orders:write' },
  })).json());
  const p1 = await create(1);
  const p2 = await create(2);
  assert.equal(p1.partner.scope, 'orders:read');

  const read = await api('/v1/restaurants/1/orders?limit=5', { token: p1.accessToken });
  assert.equal(read.status, 200);
  const { data } = await read.json();
  assert.ok(data.length > 0 && data.every((o) => o.restaurantId === 1 && !('userId' in o)));

  const before = snapshot(db);
  const dish = db.prepare('SELECT id FROM dishes WHERE restaurant_id = 1 LIMIT 1').get().id;
  await assertProblem(await api('/v1/restaurants/1/orders', { method: 'POST', token: p1.accessToken, body: { items: [{ dishId: dish, quantity: 1 }] } }), 403);
  await assertProblem(await api('/v1/orders/1/payments', { method: 'POST', token: p1.accessToken, body: { method: 'card' }, headers: { 'Idempotency-Key': 'cle-partenaire-01' } }), 403);
  await assertProblem(await api('/v1/restaurants/2/orders', { token: p1.accessToken }), 403);
  await assertProblem(await api('/v1/admin/orders', { token: p1.accessToken }), 403);
  assert.deepEqual(snapshot(db), before);

  assert.equal((await api(`/v1/admin/partners/${p1.partner.id}`, { method: 'DELETE', as: 'admin' })).status, 204);
  await assertProblem(await api('/v1/restaurants/1/orders', { token: p1.accessToken }), 401);
  assert.equal((await api('/v1/restaurants/2/orders', { token: p2.accessToken })).status, 200, 'l\'autre partenaire continue');
});

test('secrets (cas 8) : l\'API refuse de démarrer sans clé, avec une clé courte ou pas aléatoire', () => {
  const db = openDb(':memory:');
  for (const jwtSecret of [undefined, '', 'monsecret123', 'a'.repeat(64), 'abab'.repeat(16)]) {
    assert.throws(() => createApp({ db, jwtSecret, bcryptCost: 4 }), /JWT_SECRET/, String(jwtSecret));
  }
  assert.throws(() => createApp({ db, jwtSecret: randomBytes(32).toString('hex'), tokenTtlSeconds: 3600, bcryptCost: 4 }), /durée de vie/);
  assert.doesNotThrow(() => createApp({ db, jwtSecret: randomBytes(32).toString('hex'), bcryptCost: 4 }));
});

test('connexion réelle : bons identifiants = jeton de 15 minutes utilisable, le hash ne sort jamais', async (t) => {
  const { api, jwtSecret, close } = await startApi();
  t.after(close);
  const res = await api('/v1/auth/login', { method: 'POST', body: { email: 'Alice@Miamzy.test ', password: DEMO_PASSWORD } });
  assert.equal(res.status, 200);
  const { accessToken, expiresIn } = await res.json();
  assert.equal(expiresIn, 900);
  const claims = jwt.decode(accessToken); // ici on lit seulement, pour vérifier le contenu du jeton
  assert.equal(claims.exp - claims.iat, 900);
  assert.deepEqual(Object.keys(claims).sort(), ['aud', 'exp', 'iat', 'iss', 'role', 'sub']);
  const me = await api('/v1/users/me', { token: accessToken });
  assert.equal(me.status, 200);
  const text = await me.text();
  assert.ok(!/password|\$2[aby]\$/.test(text));
  // Un jeton émis pour un compte supprimé est refusé tout de suite (le rôle est relu en base).
  const ghost = issueUserToken({ id: 999999, role: 'admin' }, { jwtSecret, tokenTtlSeconds: 900 });
  assert.equal((await api('/v1/users/me', { token: ghost })).status, 401);
});

test('consentement (étape 12) : Refuser ne donne rien, Autoriser donne un jeton limité aux commandes du client, révocable', async (t) => {
  const { api, db, close } = await startApi();
  t.after(close);
  const consent = (fields) => api('/v1/consent', {
    method: 'POST', raw: new URLSearchParams({ app: 'nutriapp', ...fields }).toString(),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  });
  const grants = () => db.prepare('SELECT COUNT(*) AS n FROM app_grants').get().n;

  const page = await api('/v1/consent?app=nutriapp');
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  const html = await page.text();
  assert.match(html, /Cette application souhaite lire vos commandes/);
  assert.match(html, /Refuser/);
  assert.match(html, /Autoriser/);
  assert.equal((await api('/v1/consent?app=%3Cscript%3E')).status, 400, 'appli inconnue refusée');

  assert.equal((await consent({ decision: 'refuser' })).status, 200);
  assert.equal((await consent({ decision: 'autoriser', email: 'alice@miamzy.test', password: 'mauvais-mot' })).status, 401);
  assert.equal(grants(), 0, 'ni le refus ni un mauvais mot de passe ne créent d\'autorisation');

  const ok = await consent({ decision: 'autoriser', email: 'alice@miamzy.test', password: DEMO_PASSWORD });
  assert.equal(ok.status, 200);
  const token = (await ok.text()).match(/<code id="token">([^<]+)<\/code>/)[1];
  assert.equal(grants(), 1);

  const orders = await api('/v1/orders?limit=100', { token });
  assert.equal(orders.status, 200);
  const { data } = await orders.json();
  assert.ok(data.length > 0 && data.every((o) => o.userId === 201), 'seulement les commandes d\'Alice');

  const before = snapshot(db);
  await assertProblem(await api('/v1/users/me', { token }), 403);
  await assertProblem(await api('/v1/orders/1', { token }), 403);
  await assertProblem(await api('/v1/orders/1/payments', { method: 'POST', token, body: { method: 'card' }, headers: { 'Idempotency-Key': 'cle-appli-00001' } }), 403);
  await assertProblem(await api('/v1/restaurants/1/orders', { method: 'POST', token, body: { items: [{ dishId: 1, quantity: 1 }] } }), 403);
  assert.deepEqual(snapshot(db), before);

  const [grant] = (await (await api('/v1/users/me/apps', { as: 'alice' })).json()).data;
  await assertProblem(await api(`/v1/users/me/apps/${grant.id}`, { method: 'DELETE', as: 'bob' }), 404);
  assert.equal((await api('/v1/orders', { token })).status, 200, 'Bob n\'a pas pu révoquer l\'accès d\'Alice');
  assert.equal((await api(`/v1/users/me/apps/${grant.id}`, { method: 'DELETE', as: 'alice' })).status, 204);
  await assertProblem(await api('/v1/orders', { token }), 401);
});
