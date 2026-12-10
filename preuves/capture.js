// Fait de vraies requêtes HTTP vers l'API et écrit requête + réponse complètes, comme `curl -i`.
// Usage : node preuves/capture.js <etape>   (l'API doit tourner, BASE par défaut http://localhost:3000)
import { writeFileSync } from 'node:fs';

const BASE = process.env.BASE || 'http://localhost:3000';
const out = [];
const log = (s = '') => out.push(s);

async function call(method, path, { body, headers = {}, raw, quiet } = {}) {
  const init = { method, headers: { ...headers } };
  if (body !== undefined || raw !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = raw ?? JSON.stringify(body);
  }
  const res = await fetch(BASE + path, init);
  const text = await res.text();
  if (!quiet) {
    log(`>>> ${method} ${path}`);
    for (const [k, v] of Object.entries(init.headers)) log(`>>> ${k}: ${v}`);
    if (init.body) log(`>>> ${init.body}`);
    log(`<<< HTTP ${res.status} ${res.statusText}`);
    for (const h of ['content-type', 'location', 'retry-after', 'ratelimit-limit', 'ratelimit-remaining']) {
      if (res.headers.get(h)) log(`<<< ${h}: ${res.headers.get(h)}`);
    }
    log(`<<< ${text}`);
    log();
  }
  return { status: res.status, text, json: text ? JSON.parse(text) : null };
}

const steps = {
  async 1() {
    await call('GET', '/v1/orders/5000');
    await call('POST', '/v1/restaurants/1/orders', { body: { userId: 42, items: [{ dishId: 1, quantity: 2 }] } });
    await call('POST', '/v1/orders/5001/payments', { body: { method: 'card' } });
    await call('GET', '/v1/users/42');
    const list = await call('GET', '/v1/orders', { quiet: true });
    log('>>> GET /v1/orders');
    log(`<<< HTTP ${list.status}, ${list.json.data.length} commandes renvoyées. Les deux premières :`);
    log(`<<< ${JSON.stringify(list.json.data.slice(0, 2))}`);
  },
  async 2() {
    log('=== Trois erreurs différentes, la même forme ===');
    log();
    await call('GET', '/v1/orders/999999');
    await call('POST', '/v1/restaurants/1/orders', { body: { userId: 42, items: [] } });
    await call('POST', '/v1/restaurants/1/orders', { raw: '{"userId": 42, "items": [' });
    log('=== Autres cas listés dans le journal ===');
    log();
    await call('GET', '/v1/orders/abc');
    await call('POST', '/v1/restaurants/1/orders', { body: { userId: 99999, items: [{ dishId: 999, quantity: 0 }] } });
    await call('POST', '/v1/restaurants/77/orders', { body: { userId: 42, items: [{ dishId: 1, quantity: 1 }] } });
    await call('GET', '/v1/users/123456');
    await call('DELETE', '/v1/orders/1');
  },
  async 3() {
    const summary = async (path) => {
      const r = await call('GET', path, { quiet: true });
      log(`>>> GET ${path}`);
      log(`<<< HTTP ${r.status}`);
      if (r.status !== 200) { log(`<<< ${r.text}`); log(); return r; }
      const ids = r.json.data.map((o) => o.id);
      log(`<<< ${ids.length} commandes (id ${ids[0]} à ${ids[ids.length - 1]}), nextCursor = ${JSON.stringify(r.json.nextCursor)}`);
      log(`<<< première commande : ${JSON.stringify(r.json.data[0])}`);
      log();
      return r;
    };
    log('=== Sans paramètre : une page de 20, pas 5 000 commandes ===');
    const first = await summary('/v1/orders');
    log('=== La page suivante, avec le curseur ===');
    await summary(`/v1/orders?cursor=${first.json.nextCursor}`);
    log('=== On demande 100 000 éléments : plafonné à 100 ===');
    await summary('/v1/orders?limit=100000');
    log('=== Dernière page : nextCursor vaut null ===');
    await summary('/v1/orders?limit=5&cursor=4');
    log('=== Paramètre invalide ===');
    await call('GET', '/v1/orders?limit=abc');
  },
  async 4() {
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(process.env.DB_PATH || 'miamzy.db');
    const key = '7d9f2c1e-4b6a-4e8f-9c3d-2a1b0e5f6d7c';
    const pay = (orderId, k) => call('POST', `/v1/orders/${orderId}/payments`, {
      body: { method: 'card' }, headers: k ? { 'Idempotency-Key': k } : {},
    });

    log('=== Le même paiement envoyé 3 fois avec la même clé (commande 10) ===');
    log();
    const r = [await pay(10, key), await pay(10, key), await pay(10, key)];
    log(`Les 3 réponses sont identiques : ${r.every((x) => x.status === r[0].status && x.text === r[0].text)}`);
    log();
    log('=== Contenu de la table payments pour la commande 10 ===');
    log(JSON.stringify(db.prepare('SELECT * FROM payments WHERE order_id = 10').all(), null, 2));
    log();
    log('=== Une clé différente crée bien un nouveau paiement (commande 11) ===');
    log();
    await pay(11, 'a3c5e7f9-1b2d-4f6a-8c0e-9d8b7a6f5e4d');
    log('=== Une nouvelle clé sur une commande déjà payée : refusée, pas de double débit ===');
    log();
    await pay(10, 'b4d6f8a0-2c3e-4a7b-9d1f-0e9c8b7a6f5e');
    log('=== La même clé réutilisée pour une autre commande ===');
    log();
    await pay(12, key);
    log('=== Un paiement sans clé ===');
    log();
    await pay(12);
    log('=== Table payments complète ===');
    log(JSON.stringify(db.prepare('SELECT * FROM payments ORDER BY id').all(), null, 2));
    log();
    log('=== Table idempotency_keys ===');
    log(JSON.stringify(db.prepare('SELECT key, request, status_code, created_at FROM idempotency_keys').all(), null, 2));
  },
  async 5() {
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(process.env.DB_PATH || 'miamzy.db');
    log('=== Les colonnes de la table users en base ===');
    log(db.prepare('PRAGMA table_info(users)').all().map((c) => `${c.name} (${c.type})`).join(', '));
    log();
    log('=== La ligne complète de l\'utilisateur 42 en base ===');
    log(JSON.stringify(db.prepare('SELECT * FROM users WHERE id = 42').get(), null, 2));
    log();
    log('=== Ce que renvoie la route du profil ===');
    log();
    const profile = await call('GET', '/v1/users/42');
    log('=== Ce que renvoie une commande (l\'utilisateur est inclus) ===');
    log();
    const order = await call('GET', '/v1/orders/5000');
    const list = await call('GET', '/v1/orders?limit=2');
    const leaks = ['email', 'phone', 'password', 'address', 'last_name', 'lastName'];
    const all = profile.text + order.text + list.text;
    log(`Champs sensibles trouvés dans les trois réponses : ${leaks.filter((f) => all.includes(f)).join(', ') || 'aucun'}`);
  },
  async 7() {
    const items = [{ dishId: 1, quantity: 2 }, { dishId: 2, quantity: 1 }];
    log('=== La même commande SANS code promo (requête identique à la v1 d\'origine) ===');
    log();
    await call('POST', '/v1/restaurants/1/orders', { body: { userId: 42, items } });
    log('=== La même commande AVEC le code BIENVENUE10 ===');
    log();
    await call('POST', '/v1/restaurants/1/orders', { body: { userId: 42, items, promoCode: 'BIENVENUE10' } });
    log('=== Code inconnu ou expiré ===');
    log();
    await call('POST', '/v1/restaurants/1/orders', { body: { userId: 42, items, promoCode: 'NOEL2025' } });
  },
};

const step = process.argv[2];
await steps[step]();
const file = new URL(`./etape${step}.txt`, import.meta.url);
writeFileSync(file, out.join('\n') + '\n');
console.log(out.join('\n'));
