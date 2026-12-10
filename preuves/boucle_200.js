// Étape 6 : 200 requêtes d'un client qui s'emballe, puis un deuxième client pendant que le premier est bloqué.
// Lance l'API dans ce processus, avec une base dont on compte les requêtes SQL.
// Usage : node preuves/boucle_200.js   (après npm run seed)
import { writeFileSync } from 'node:fs';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

const db = openDb(process.env.DB_PATH || 'miamzy.db');
let sqlCalls = 0;
const realPrepare = db.prepare.bind(db);
db.prepare = (sql) => {
  const stmt = realPrepare(sql);
  return new Proxy(stmt, {
    get: (target, prop) => (typeof target[prop] === 'function'
      ? (...args) => { sqlCalls++; return target[prop](...args); }
      : target[prop]),
  });
};

const server = createApp({ db }).listen(0, '::');
await new Promise((r) => server.once('listening', r));
const { port } = server.address();
const clientA = `http://127.0.0.1:${port}`; // premier client (IPv4)
const clientB = `http://[::1]:${port}`;     // deuxième client (IPv6), autre adresse

const out = [];
const log = (s = '') => { out.push(s); console.log(s); };

const counts = { 200: 0, 429: 0 };
let sqlFor200 = 0;
let sqlFor429 = 0;
let first429;
for (let i = 0; i < 200; i++) {
  const before = sqlCalls;
  const res = await fetch(`${clientA}/v1/users/42`);
  const body = await res.text();
  counts[res.status] = (counts[res.status] ?? 0) + 1;
  if (res.status === 200) sqlFor200 += sqlCalls - before;
  if (res.status === 429) {
    sqlFor429 += sqlCalls - before;
    first429 ??= { retryAfter: res.headers.get('retry-after'), body };
  }
}

log('=== Client A : 200 requêtes GET /v1/users/42 à la suite ===');
log(`Réponses 200 : ${counts[200]}`);
log(`Réponses 429 : ${counts[429]}`);
log(`Requêtes SQL exécutées pour les 200 : ${sqlFor200}`);
log(`Requêtes SQL exécutées pour les 429 : ${sqlFor429}`);
log();
log('Première réponse 429 :');
log(`<<< HTTP 429 Too Many Requests`);
log(`<<< retry-after: ${first429.retryAfter}`);
log(`<<< ${first429.body}`);
log();

const b = await fetch(`${clientB}/v1/users/42`);
log('=== Client B, pendant que A est bloqué ===');
log(`>>> GET /v1/users/42 depuis une autre adresse`);
log(`<<< HTTP ${b.status} ${b.statusText}`);
log(`<<< ${await b.text()}`);
const a = await fetch(`${clientA}/v1/users/42`);
log();
log('=== Client A, juste après ===');
log(`<<< HTTP ${a.status} ${a.statusText}, retry-after: ${a.headers.get('retry-after')}`);

writeFileSync(new URL('./etape6.txt', import.meta.url), out.join('\n') + '\n');
server.close();
process.exit(0);
