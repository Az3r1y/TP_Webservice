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
};

const step = process.argv[2];
await steps[step]();
const file = new URL(`./etape${step}.txt`, import.meta.url);
writeFileSync(file, out.join('\n') + '\n');
console.log(out.join('\n'));
