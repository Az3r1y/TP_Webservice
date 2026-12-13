// Bloc 2, étape 12 (bonus) : l'écran de consentement.
// Une appli (NutriApp) envoie le client sur GET /v1/consent?app=nutriapp. Le client voit
// « Cette application souhaite lire vos commandes », tape son e-mail et son mot de passe SUR MIAMZY (jamais chez
// l'appli), puis choisit Refuser ou Autoriser. Autoriser crée une autorisation et un jeton limité à ses commandes,
// en lecture. Le client voit ses autorisations sur GET /v1/users/me/apps et en retire une avec DELETE.
import express from 'express';
import jwt from 'jsonwebtoken';
import { publicRoute, PARTNER_TOKEN_TTL_SECONDS } from './auth.js';
import { ApiError, parseId } from './errors.js';

// Les applis connues. Une appli inconnue est refusée : sinon n'importe qui pourrait afficher
// « Miamzy officiel souhaite lire vos commandes ». En vrai, chaque appli s'inscrit et déclare son adresse de retour.
// ponytail: liste en dur, une table `apps` quand il y aura plus d'une appli.
export const APPS = { nutriapp: 'NutriApp' };
const SCOPE = 'orders:read';

const escapeHtml = (v) => String(v).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// La page ne charge rien d'extérieur, ne s'affiche pas dans le cadre d'un autre site (pas de clic piégé
// sur « Autoriser ») et n'est pas gardée en cache (elle peut contenir un jeton).
function sendPage(res, status, title, body) {
  res.status(status).set({
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'",
    'X-Frame-Options': 'DENY',
    'Cache-Control': 'no-store',
  }).send(`<!DOCTYPE html>
<html lang="fr"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>
<style>body{font-family:system-ui,sans-serif;max-width:28rem;margin:3rem auto;padding:0 1rem}
label{display:block;margin:.6rem 0}input{width:100%;padding:.4rem}button{padding:.5rem 1.2rem;margin-right:.5rem}
code{word-break:break-all}</style></head>
<body><h1>Miamzy</h1>${body}</body></html>`);
}

export function consentRoutes({ db, jwtSecret, allow, checkCredentials, ttlSeconds = PARTNER_TOKEN_TTL_SECONDS }) {
  const router = express.Router();
  const insertGrant = db.prepare('INSERT INTO app_grants (user_id, app, scope, created_at) VALUES (?, ?, ?, ?)');
  const listGrants = db.prepare('SELECT id, app, scope, created_at, revoked_at FROM app_grants WHERE user_id = ? ORDER BY id');
  const revokeGrant = db.prepare('UPDATE app_grants SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ? AND user_id = ?');

  const appOf = (req) => {
    const app = req.query.app ?? req.body?.app;
    return Object.hasOwn(APPS, app) ? app : null;
  };

  router.get('/consent', publicRoute, (req, res) => {
    const app = appOf(req);
    if (!app) return sendPage(res, 400, 'Application inconnue', '<p>Cette application n\'est pas connue de Miamzy.</p>');
    const name = escapeHtml(APPS[app]);
    sendPage(res, 200, `${APPS[app]} : autorisation`, `
<p><strong>Cette application souhaite lire vos commandes.</strong></p>
<p>${name} pourra voir la liste de vos commandes Miamzy. Elle ne pourra ni commander, ni payer, ni voir votre profil.
Vous pourrez retirer cet accès à tout moment.</p>
<form method="post" action="/v1/consent">
  <input type="hidden" name="app" value="${escapeHtml(app)}">
  <label>E-mail <input name="email" type="email" autocomplete="username"></label>
  <label>Mot de passe <input name="password" type="password" autocomplete="current-password"></label>
  <button name="decision" value="refuser">Refuser</button>
  <button name="decision" value="autoriser">Autoriser</button>
</form>`);
  });

  router.post('/consent', publicRoute, express.urlencoded({ extended: false, limit: '2kb' }), async (req, res) => {
    const app = appOf(req);
    if (!app) return sendPage(res, 400, 'Application inconnue', '<p>Cette application n\'est pas connue de Miamzy.</p>');
    const { decision, email, password } = req.body ?? {};
    // Refuser ne demande rien et ne crée rien. (En OAuth, on renverrait l'utilisateur à l'appli avec error=access_denied.)
    if (decision !== 'autoriser') {
      return sendPage(res, 200, 'Accès refusé', `<p>Vous avez refusé. ${escapeHtml(APPS[app])} n'a reçu aucun accès à vos commandes.</p>`);
    }
    if (typeof email !== 'string' || typeof password !== 'string') {
      return sendPage(res, 400, 'Identifiants manquants', '<p>Tapez votre e-mail et votre mot de passe pour autoriser.</p>');
    }
    let user;
    try {
      user = await checkCredentials(req.ip, email, password); // même blocage après 5 échecs que la connexion
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
      if (err.headers) res.set(err.headers);
      return sendPage(res, err.status, 'Refusé', `<p>${escapeHtml(err.message)}</p>`);
    }
    if (user.role !== 'client') {
      return sendPage(res, 403, 'Refusé', '<p>Seul un compte client peut autoriser une application à lire ses commandes.</p>');
    }
    const grantId = Number(insertGrant.run(user.id, app, SCOPE, new Date().toISOString()).lastInsertRowid);
    const token = jwt.sign({ typ: 'grant', scope: SCOPE, app }, jwtSecret, {
      algorithm: 'HS256', subject: `grant:${grantId}`, expiresIn: ttlSeconds, issuer: 'miamzy-api', audience: 'miamzy-app',
    });
    // ponytail: le jeton est affiché. En OAuth complet, on renverrait vers l'adresse de retour de l'appli avec un code
    // à usage unique, que l'appli échange contre le jeton de serveur à serveur (avec PKCE) : le jeton ne passe pas par le navigateur.
    sendPage(res, 200, 'Accès autorisé', `
<p>${escapeHtml(APPS[app])} peut maintenant lire vos commandes. Autorisation n° ${grantId}.</p>
<p>Jeton remis à l'application :</p><p><code id="token">${escapeHtml(token)}</code></p>`);
  });

  const toGrant = (g) => ({ id: g.id, app: APPS[g.app] ?? g.app, scope: g.scope, createdAt: g.created_at, revokedAt: g.revoked_at });
  router.get('/users/me/apps', allow('client'), (req, res) => {
    res.json({ data: listGrants.all(req.auth.id).map(toGrant) });
  });

  // Retirer l'accès : seulement une autorisation à soi (celle d'un autre « n'existe pas »).
  router.delete('/users/me/apps/:grantId', allow('client'), (req, res) => {
    const grantId = parseId(req.params.grantId, 'grantId');
    if (revokeGrant.run(new Date().toISOString(), grantId, req.auth.id).changes === 0) {
      throw new ApiError(404, `L'autorisation ${grantId} n'existe pas.`);
    }
    res.status(204).end();
  });

  return router;
}
