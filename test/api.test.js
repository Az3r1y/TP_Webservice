import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createApp } from '../src/app.js';
import { issueUserToken } from '../src/auth.js';
import { DEMO_ACCOUNTS, openDb, seed } from '../src/db.js';

// Mot de passe des comptes de démo, seulement pour les tests (base en mémoire, jetée à la fin).
export const DEMO_PASSWORD = 'mot-de-passe-de-test';

// Chaque test a sa propre API et sa propre base en mémoire : aucun test ne dépend d'un autre.
// Chaque API a aussi sa propre clé de signature, tirée au hasard. On fabrique les jetons des comptes de démo
// avec la même fonction que la route de connexion, sans passer par bcrypt ni par la limite de débit.
export async function startApi(limits = { global: { max: 10_000, windowMs: 60_000 } }, options = {}) {
  const jwtSecret = randomBytes(32).toString('hex');
  const tokenTtlSeconds = options.tokenTtlSeconds ?? 900;
  const db = openDb(':memory:');
  seed(db, { restaurants: 3, users: 50, orders: 300, demoPassword: DEMO_PASSWORD, bcryptCost: 4 });
  // Compte chaque requête SQL exécutée par l'API (get, all, run…), même les requêtes préparées au démarrage.
  const sql = { calls: 0 };
  const realPrepare = db.prepare.bind(db);
  db.prepare = (query) => {
    const stmt = realPrepare(query);
    return new Proxy(stmt, {
      get: (target, prop) => (typeof target[prop] === 'function'
        ? (...args) => { sql.calls++; return target[prop](...args); }
        : target[prop]),
    });
  };
  const logs = [];
  const server = createApp({ db, limits, bcryptCost: 4, jwtSecret, tokenTtlSeconds, log: (line) => logs.push(line) })
    .listen(0, '::');
  await new Promise((resolve) => server.once('listening', resolve));
  const port = server.address().port;
  // tokens.alice, tokens.bob (clients), tokens.lina, tokens.malik (livreurs), tokens.admin
  const tokens = Object.fromEntries(DEMO_ACCOUNTS.map((a) => [
    a.first.toLowerCase(), issueUserToken(a, { jwtSecret, tokenTtlSeconds }),
  ]));
  const api = (path, { method = 'GET', body, raw, headers = {}, host = '127.0.0.1', as, token } = {}) => {
    const auth = token ?? (as && tokens[as]);
    return fetch(`http://${host.includes(':') ? `[${host}]` : host}:${port}${path}`, {
      method,
      headers: {
        ...(body !== undefined || raw !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(auth ? { Authorization: `Bearer ${auth}` } : {}),
        ...headers,
      },
      body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
    });
  };
  return { api, db, sql, tokens, jwtSecret, logs, close: () => server.close() };
}

const assertProblem = async (res, status) => {
  assert.equal(res.status, status);
  assert.match(res.headers.get('content-type'), /^application\/problem\+json/);
  const body = await res.json();
  assert.deepEqual(Object.keys(body).filter((k) => k !== 'errors'), ['type', 'title', 'status', 'detail']);
  assert.equal(body.status, status);
  return body;
};

test('double paiement : 3 envois avec la même clé = 1 seul paiement en base, 3 réponses identiques', async (t) => {
  const { api, db, close } = await startApi();
  t.after(close);
  // Les commandes 51 et 101 sont à Alice (une commande sur 50 dans le seed).
  const pay = (orderId, key) => api(`/v1/orders/${orderId}/payments`, {
    method: 'POST', body: { method: 'card' }, headers: { 'Idempotency-Key': key }, as: 'alice',
  });

  const responses = [];
  for (let i = 0; i < 3; i++) {
    const res = await pay(51, 'cle-test-0001');
    responses.push({ status: res.status, body: await res.text() });
  }
  assert.equal(responses[0].status, 201);
  assert.deepEqual(responses[1], responses[0]);
  assert.deepEqual(responses[2], responses[0]);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM payments WHERE order_id = 51').get().n, 1);

  const other = await pay(101, 'cle-test-0002');
  assert.equal(other.status, 201, 'une clé différente doit créer un nouveau paiement');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM payments').get().n, 2);
});

test('paiement sans clé : refusé avec 400 et un message clair, rien en base', async (t) => {
  const { api, db, close } = await startApi();
  t.after(close);
  const res = await api('/v1/orders/51/payments', { method: 'POST', body: { method: 'card' }, as: 'alice' });
  const problem = await assertProblem(res, 400);
  assert.match(problem.detail, /Idempotency-Key/);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM payments').get().n, 0);
});

test('liste plafonnée : 20 par défaut, jamais plus de 100, et la page suivante continue sans doublon', async (t) => {
  const { api, close } = await startApi();
  t.after(close);

  const first = await (await api('/v1/admin/orders', { as: 'admin' })).json();
  assert.equal(first.data.length, 20);
  assert.ok(first.nextCursor);

  const second = await (await api(`/v1/admin/orders?cursor=${first.nextCursor}`, { as: 'admin' })).json();
  assert.equal(second.data[0].id, first.data[19].id - 1, 'la page 2 commence juste après la page 1');

  const huge = await (await api('/v1/admin/orders?limit=100000', { as: 'admin' })).json();
  assert.equal(huge.data.length, 100);
});

test('profil sans fuite : ni e-mail, ni téléphone, ni mot de passe, ni dans le profil ni dans la commande', async (t) => {
  const { api, close } = await startApi();
  t.after(close);
  const publicKeys = ['id', 'firstName', 'memberSince'];

  const profile = await (await api('/v1/users/42', { as: 'admin' })).json();
  assert.deepEqual(Object.keys(profile).sort(), [...publicKeys].sort());

  const order = await (await api('/v1/orders/1', { as: 'admin' })).json();
  assert.deepEqual(Object.keys(order.user).sort(), [...publicKeys].sort());

  const everything = JSON.stringify([profile, order]);
  for (const secret of ['email', 'phone', 'password', '@mail.test', '$2b$']) {
    assert.ok(!everything.includes(secret), `« ${secret} » ne doit jamais sortir de l'API`);
  }
});

test('erreurs : 404 pour une commande inexistante, 422 pour un panier vide, 400 pour du JSON illisible, même forme', async (t) => {
  const { api, close } = await startApi();
  t.after(close);

  await assertProblem(await api('/v1/orders/999999', { as: 'admin' }), 404);

  const empty = await assertProblem(await api('/v1/restaurants/1/orders', { method: 'POST', body: { userId: 201, items: [] }, as: 'alice' }), 422);
  assert.equal(empty.errors[0].field, 'items');

  await assertProblem(await api('/v1/restaurants/1/orders', { method: 'POST', raw: '{"userId": 201, "items": [', as: 'alice' }), 400);
});

test('limite de débit : 429 + Retry-After au-delà de la limite, un autre client continue, la base n\'est pas touchée', async (t) => {
  const { api, sql, close } = await startApi({ global: { max: 3, windowMs: 60_000 } });
  t.after(close);

  for (let i = 0; i < 3; i++) assert.equal((await api('/v1/users/1', { as: 'admin' })).status, 200);

  const before = sql.calls;
  const blocked = await api('/v1/orders?limit=5', { as: 'alice' });
  await assertProblem(blocked, 429);
  assert.ok(Number(blocked.headers.get('retry-after')) > 0);
  assert.equal(sql.calls, before, 'une requête refusée ne doit pas toucher la base');

  assert.equal((await api('/v1/users/1', { host: '::1', as: 'admin' })).status, 200, 'un autre client ne doit pas être bloqué');
});

test('code promo : 10 % appliqués une seule fois, et sans code la commande est identique à avant', async (t) => {
  const { api, db, close } = await startApi();
  t.after(close);
  const dish = db.prepare('SELECT id, price_cents FROM dishes WHERE restaurant_id = 1 LIMIT 1').get();
  const items = [{ dishId: dish.id, quantity: 2 }];
  const subtotal = dish.price_cents * 2;

  const without = await api('/v1/restaurants/1/orders', { method: 'POST', body: { userId: 201, items }, as: 'alice' });
  assert.equal(without.status, 201);
  const plain = await without.json();
  assert.equal(plain.totalCents, subtotal);
  assert.equal(plain.discountCents, 0);

  const withPromo = await (await api('/v1/restaurants/1/orders', { method: 'POST', body: { userId: 201, items, promoCode: 'BIENVENUE10' }, as: 'alice' })).json();
  assert.equal(withPromo.totalCents, subtotal - Math.round(subtotal / 10));
  assert.equal(withPromo.subtotalCents, subtotal);
});

test('création de commande : 201 + Location, et le prix vient de la carte, pas du client', async (t) => {
  const { api, db, close } = await startApi();
  t.after(close);
  const dish = db.prepare('SELECT id, price_cents FROM dishes WHERE restaurant_id = 2 LIMIT 1').get();

  const res = await api('/v1/restaurants/2/orders', {
    method: 'POST', body: { userId: 201, items: [{ dishId: dish.id, quantity: 3 }], totalCents: 1 }, as: 'alice',
  });
  assert.equal(res.status, 201);
  const order = await res.json();
  assert.equal(res.headers.get('location'), `/v1/orders/${order.id}`);
  assert.equal(order.totalCents, dish.price_cents * 3, 'un totalCents envoyé par le client doit être ignoré');

  const otherResto = db.prepare('SELECT id FROM dishes WHERE restaurant_id = 3 LIMIT 1').get();
  await assertProblem(await api('/v1/restaurants/2/orders', { method: 'POST', body: { userId: 201, items: [{ dishId: otherResto.id, quantity: 1 }] }, as: 'alice' }), 422);
});

test('livreurs : la position est remplacée, un livreur qui s\'emballe reçoit 429 sans bloquer les autres', async (t) => {
  const { api, close } = await startApi();
  t.after(close);
  // Lina (203) et Malik (204) sont les deux livreurs de démo, chacun envoie sa propre position.
  const put = (id, lat, as = id === 203 ? 'lina' : 'malik') => api(`/v1/couriers/${id}/location`, { method: 'PUT', body: { lat, lng: -1.55 }, as });

  const statuses = [];
  for (let i = 0; i < 10; i++) statuses.push((await put(203, 47 + i / 100)).status);
  assert.deepEqual(statuses.slice(0, 3), [200, 200, 200]);
  assert.ok(statuses.slice(3).every((s) => s === 429), 'au-delà de 3 positions par 5 s : 429');

  assert.equal((await put(204, 48)).status, 200, 'le livreur 2 n\'est pas freiné par le livreur 1');
  const location = await (await api('/v1/couriers/203/location', { as: 'lina' })).json();
  assert.equal(location.lat, 47.02, 'une seule position gardée : la dernière acceptée');
});
