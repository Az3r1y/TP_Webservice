// Étape 11 : un test qui ne peut pas échouer ne prouve rien. On casse les protections une par une,
// on relance les tests et on note lesquels deviennent rouges. Le fichier d'origine est remis à la fin de chaque essai.
// Usage : node preuves/bloc2/sabotage.js   (écrit preuves/bloc2/etape11_sabotage.txt)
import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const SABOTAGES = [
  ['On lit le jeton au lieu de le vérifier (jwt.decode)', 'src/auth.js',
    'claims = jwt.verify(token, jwtSecret, { algorithms: [ALGORITHM], issuer: ISSUER, audience: AUDIENCE });', 'claims = jwt.decode(token);'],
  ['Un client voit toutes les commandes', 'src/app.js',
    "|| (auth.role === 'client' && o.user_id === auth.id)", "|| auth.role === 'client'"],
  ['La route admin accepte aussi les clients', 'src/app.js',
    "v1.get('/admin/orders', allow('admin'),", "v1.get('/admin/orders', allow('admin', 'client'),"],
  ['Un livreur peut envoyer la position d\'un autre', 'src/couriers.js',
    "if (parseId(req.params.courierId, 'courierId') !== req.auth.id) {", 'if (false) {'],
  ['Plus de blocage après 5 échecs', 'src/auth.js', 'if (wait > 0) {', 'if (false) {'],
  ['Le mot de passe tenté est écrit dans les journaux', 'src/auth.js',
    "log(JSON.stringify({ event: 'login_failed', email: account,", "log(JSON.stringify({ event: 'login_failed', password, email: account,"],
  ['Le client de la commande vient du corps de la requête', 'src/app.js',
    'const userId = req.auth.id;', 'const userId = req.body?.userId ?? req.auth.id;'],
  ['La recherche colle le texte reçu dans le SQL', 'src/app.js',
    'res.json({ data: searchRestaurants.all(pattern) });',
    "res.json({ data: db.prepare(`SELECT id, name, city FROM restaurants WHERE name LIKE '%${q}%'`).all() });"],
  ['Le partenaire lit n\'importe quel restaurant', 'src/app.js',
    'req.auth.restaurantId !== restaurantId', 'false'],
  ['Un partenaire révoqué garde son accès', 'src/auth.js',
    'if (!partner || partner.revoked_at)', 'if (!partner)'],
  ['Une appli dont le client a retiré l\'accès le garde', 'src/auth.js',
    'if (!grant || grant.revoked_at)', 'if (!grant)'],
  ['Le bouton Refuser n\'est plus traité comme un refus', 'src/consent.js',
    "if (decision !== 'autoriser') {", 'if (false) {'],
  ['Le contrôle « une garde sur chaque route » ne fait plus rien', 'src/auth.js',
    'if (!first?.isGuard) {', 'if (false) {'],
  ['Une clé de 32 fois la même lettre est acceptée', 'src/auth.js',
    'if (new Set(jwtSecret).size < 10) {', 'if (false) {'],
];

const out = ['Sabotages des protections du bloc 2 : pour chacun, les tests qui deviennent rouges.', ''];
const green = spawnSync('node', ['--test', 'test/*.test.js'], { encoding: 'utf8' });
out.push(`Avant tout sabotage : ${(green.stdout.match(/ℹ pass (\d+)/) ?? [])[1]} tests verts, ${(green.stdout.match(/ℹ fail (\d+)/) ?? [])[1]} rouge.`, '');

for (const [label, file, from, to] of SABOTAGES) {
  const original = readFileSync(file, 'utf8');
  if (original.split(from).length !== 2) throw new Error(`Sabotage introuvable dans ${file} : ${from}`);
  try {
    writeFileSync(file, original.replace(from, () => to));
    const r = spawnSync('node', ['--test', 'test/*.test.js'], { encoding: 'utf8' });
    const failed = [...new Set([...r.stdout.matchAll(/^✖ (.+?) \(\d/gm)].map((m) => m[1]))];
    out.push(`--- ${label} (${file})`);
    out.push(failed.length ? failed.map((f) => `    ✖ ${f}`).join('\n') : '    AUCUN TEST ROUGE : la protection n\'est pas testée');
    out.push('');
  } finally {
    writeFileSync(file, original);
  }
}
const final = spawnSync('node', ['--test', 'test/*.test.js'], { encoding: 'utf8' });
out.push(`Après avoir remis le code : ${(final.stdout.match(/ℹ fail (\d+)/) ?? [])[1]} test rouge.`);
writeFileSync(new URL('./etape11_sabotage.txt', import.meta.url), `${out.join('\n')}\n`);
console.log(out.join('\n'));
