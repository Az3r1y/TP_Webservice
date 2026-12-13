// Preuves du bloc 2. Le script démarre sa propre API sur une base en mémoire (le vrai seed, 5 000 commandes),
// joue les requêtes d'une étape et écrit la requête et la réponse complètes dans preuves/bloc2/etapeN.txt.
// Usage : node --env-file=.env preuves/bloc2/capture.js <etape>
import { writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { createApp } from '../../src/app.js';
import { openDb, seed } from '../../src/db.js';
import { steps } from './steps.js';

const step = process.argv[2];
if (!steps[step]) throw new Error(`Étape inconnue : ${step}. Étapes disponibles : ${Object.keys(steps).join(', ')}`);
const DEMO_PASSWORD = process.env.DEMO_PASSWORD;
if (!DEMO_PASSWORD) throw new Error('DEMO_PASSWORD manquant : lancez le script avec --env-file=.env');

const out = [];
const log = (s = '') => out.push(s);
// Le mot de passe de démo n'est jamais écrit dans les preuves, même quand on l'envoie.
// Les hashs bcrypt sont coupés après le sel : on voit l'algorithme et le coût, pas le hash entier.
const hide = (s) => s.replaceAll(DEMO_PASSWORD, '••••••••')
  .replace(/(\$2[aby]\$\d\d\$[./A-Za-z0-9]{22})[./A-Za-z0-9]{31}/g, '$1…');

const db = openDb(':memory:');
seed(db, { demoPassword: DEMO_PASSWORD });
// Une clé de signature tirée au hasard pour cette capture : la base est en mémoire et jetée à la fin.
const jwtSecret = randomBytes(32).toString('hex');
const server = createApp({ db, jwtSecret, ...steps[step].options }).listen(0);
await new Promise((resolve) => server.once('listening', resolve));
const BASE = `http://127.0.0.1:${server.address().port}`;

async function call(method, path, { body, headers = {}, token, quiet } = {}) {
  const init = { method, headers: { ...headers } };
  if (token) init.headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) {
    init.headers['Content-Type'] ??= 'application/json';
    init.body = typeof body === 'string' ? body : JSON.stringify(body);
  }
  const res = await fetch(BASE + path, init);
  const text = await res.text();
  if (!quiet) {
    log(`>>> ${method} ${path}`);
    for (const [k, v] of Object.entries(init.headers)) log(`>>> ${k}: ${v}`);
    if (init.body) log(`>>> ${hide(init.body)}`);
    log(`<<< HTTP ${res.status} ${res.statusText}`);
    for (const h of ['content-type', 'location', 'retry-after', 'www-authenticate']) {
      if (res.headers.get(h)) log(`<<< ${h}: ${res.headers.get(h)}`);
    }
    log(`<<< ${text}`);
    log();
  }
  let json;
  try { json = JSON.parse(text); } catch { json = undefined; }
  return { status: res.status, text, json, headers: res.headers };
}

const login = async (email, { quiet = true } = {}) => (await call('POST', '/v1/auth/login', {
  body: { email, password: DEMO_PASSWORD }, quiet,
})).json?.accessToken;

try {
  await steps[step].run({ call, log, db, login, jwtSecret });
} finally {
  server.close();
}
const text = hide(out.join('\n') + '\n');
writeFileSync(new URL(`./etape${step}.txt`, import.meta.url), text);
console.log(text);
