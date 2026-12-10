// Étape 9 : deux livreurs simulés en même temps.
// Livreur 1 : téléphone qui bugue, 50 positions en 1 seconde.
// Livreur 2 : téléphone normal, une position toutes les 5 secondes, pendant 12 secondes.
// Usage : node preuves/livreurs.js   (après npm run seed)
import { writeFileSync } from 'node:fs';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

const server = createApp({ db: openDb(process.env.DB_PATH || 'miamzy.db') }).listen(0);
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${server.address().port}/v1`;

const out = [];
const log = (s = '') => { out.push(s); console.log(s); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const send = async (courierId, lat, lng) => {
  const start = performance.now();
  const res = await fetch(`${base}/couriers/${courierId}/location`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ lat, lng }),
  });
  return { status: res.status, ms: performance.now() - start, retryAfter: res.headers.get('retry-after'), body: await res.text() };
};

async function buggyCourier() {
  const results = [];
  for (let i = 0; i < 50; i++) {
    results.push(await send(1, 47.2184 + i / 10000, -1.5536));
    await sleep(20); // 50 envois en environ 1 seconde
  }
  return results;
}

async function normalCourier() {
  const results = [];
  for (let i = 0; i < 3; i++) {
    results.push(await send(2, 47.2100 + i / 1000, -1.5600));
    if (i < 2) await sleep(5000);
  }
  return results;
}

const [buggy, normal] = await Promise.all([buggyCourier(), normalCourier()]);
const count = (rs, s) => rs.filter((r) => r.status === s).length;
const avg = (rs) => (rs.reduce((t, r) => t + r.ms, 0) / rs.length).toFixed(1);

log('=== Livreur 1 : 50 positions en 1 seconde ===');
log(`Réponses 200 : ${count(buggy, 200)}`);
log(`Réponses 429 : ${count(buggy, 429)}`);
const first429 = buggy.find((r) => r.status === 429);
log(`Première réponse 429 : retry-after ${first429.retryAfter} s`);
log(`<<< ${first429.body}`);
log();
log('=== Livreur 2 : une position toutes les 5 secondes, en même temps ===');
normal.forEach((r, i) => log(`Envoi ${i + 1} à t = ${i * 5} s : HTTP ${r.status} en ${r.ms.toFixed(1)} ms`));
log(`Temps de réponse moyen : livreur 2 = ${avg(normal)} ms, livreur 1 = ${avg(buggy)} ms`);
log();
log('=== Un client lit les positions ===');
for (const id of [1, 2]) {
  const res = await fetch(`${base}/couriers/${id}/location`);
  log(`>>> GET /v1/couriers/${id}/location`);
  log(`<<< HTTP ${res.status} ${await res.text()}`);
}

writeFileSync(new URL('./etape9.txt', import.meta.url), out.join('\n') + '\n');
server.close();
process.exit(0);
