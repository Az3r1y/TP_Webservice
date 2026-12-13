// Outils partagés par les tests du TP 1 (api.test.js) et les tests de sécurité du bloc 2 (security.test.js).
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

export const assertProblem = async (res, status) => {
  assert.equal(res.status, status);
  assert.match(res.headers.get('content-type'), /^application\/problem\+json/);
  const body = await res.json();
  assert.deepEqual(Object.keys(body).filter((k) => k !== 'errors'), ['type', 'title', 'status', 'detail']);
  assert.equal(body.status, status);
  return body;
};
