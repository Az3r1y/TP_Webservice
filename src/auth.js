import express from 'express';
import { randomBytes } from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { ApiError } from './errors.js';
import { rateLimit } from './rateLimit.js';

// Bloc 2, étape 2 : jetons signés HS256, 15 minutes au plus.
const ALGORITHM = 'HS256';
const ISSUER = 'miamzy-api';
const AUDIENCE = 'miamzy-app';
export const MAX_TOKEN_TTL_SECONDS = 15 * 60;

export function checkTokenConfig({ jwtSecret, tokenTtlSeconds }) {
  if (typeof jwtSecret !== 'string' || jwtSecret.length < 32) {
    throw new Error('JWT_SECRET manquant ou trop court (32 caractères au moins). Voir .env.example.');
  }
  // Une clé de 32 caractères tirée au hasard en contient au moins une quinzaine de différents.
  // « aaaa…a » ou « changeme » répété font 32 caractères, mais ne sont pas aléatoires.
  if (new Set(jwtSecret).size < 10) {
    throw new Error('JWT_SECRET trop répétitif : utilisez une clé aléatoire (npm run init-env ou la commande de .env.example).');
  }
  if (!Number.isInteger(tokenTtlSeconds) || tokenTtlSeconds < 1 || tokenTtlSeconds > MAX_TOKEN_TTL_SECONDS) {
    throw new Error(`La durée de vie du jeton doit être un entier entre 1 et ${MAX_TOKEN_TTL_SECONDS} secondes.`);
  }
}

// Dans le jeton : l'id (sub) et le rôle, plus les champs standard (iat, exp, iss, aud). Rien d'autre.
export function issueUserToken(user, { jwtSecret, tokenTtlSeconds }) {
  return jwt.sign({ role: user.role }, jwtSecret, {
    algorithm: ALGORITHM, subject: String(user.id), expiresIn: tokenTtlSeconds, issuer: ISSUER, audience: AUDIENCE,
  });
}

// Bloc 2, étape 10 : jeton partenaire. Il dit lui-même ce qu'il autorise : « scope » (orders:read) et le restaurant.
// Il n'a pas de rôle d'utilisateur. Il vit 30 jours, mais on vérifie à chaque requête qu'il n'est pas révoqué.
export const PARTNER_TOKEN_TTL_SECONDS = 30 * 24 * 3600;
export function issuePartnerToken(partner, { jwtSecret, ttlSeconds = PARTNER_TOKEN_TTL_SECONDS }) {
  return jwt.sign({ typ: 'partner', scope: partner.scope, restaurant_id: partner.restaurant_id }, jwtSecret, {
    algorithm: ALGORITHM, subject: `partner:${partner.id}`, expiresIn: ttlSeconds, issuer: ISSUER, audience: AUDIENCE,
  });
}

const unauthorized = (detail, error = 'invalid_token') => new ApiError(401, detail, {
  headers: { 'WWW-Authenticate': `Bearer error="${error}"` },
});

// Vérifie le jeton et renvoie qui appelle. On VÉRIFIE (signature, algorithme, expiration, émetteur), on ne fait pas que lire.
// Le rôle utilisé ensuite vient de la base, pas du jeton : un compte supprimé ou rétrogradé perd ses droits tout de suite.
export function makeAuthenticator({ db, jwtSecret }) {
  const findUser = db.prepare('SELECT id, role FROM users WHERE id = ?');
  const findGrant = db.prepare('SELECT id, user_id, scope, revoked_at FROM app_grants WHERE id = ?');
  const findPartner = db.prepare('SELECT id, restaurant_id, scope, revoked_at FROM partners WHERE id = ?');
  return function authenticate(req) {
    const [scheme, token, extra] = (req.get('Authorization') ?? '').split(' ');
    if (scheme !== 'Bearer' || !token || extra !== undefined) {
      throw new ApiError(401, 'Jeton manquant : connectez-vous avec POST /v1/auth/login, puis envoyez l\'en-tête Authorization: Bearer <jeton>.', {
        headers: { 'WWW-Authenticate': 'Bearer' },
      });
    }
    let claims;
    try {
      claims = jwt.verify(token, jwtSecret, { algorithms: [ALGORITHM], issuer: ISSUER, audience: AUDIENCE });
    } catch (err) {
      if (err.name === 'TokenExpiredError') throw unauthorized('Jeton expiré : reconnectez-vous avec POST /v1/auth/login.');
      throw unauthorized('Jeton invalide.');
    }
    if (claims.typ === 'partner') {
      // Le partenaire doit exister et ne pas être révoqué : révoquer un partenaire coupe son jeton tout de suite.
      // Le périmètre (scope, restaurant) vient de la base, pas du jeton, comme le rôle d'un utilisateur.
      const partner = findPartner.get(Number(String(claims.sub).replace(/^partner:/, '')));
      if (!partner || partner.revoked_at) throw unauthorized('Jeton invalide ou révoqué.');
      return { role: 'partner', partnerId: partner.id, restaurantId: partner.restaurant_id, scopes: partner.scope.split(' ') };
    }
    if (claims.typ === 'grant') {
      // Étape 12 : jeton donné à une appli par un client (écran de consentement). Révoqué = refusé tout de suite.
      const grant = findGrant.get(Number(String(claims.sub).replace(/^grant:/, '')));
      if (!grant || grant.revoked_at) throw unauthorized('Jeton invalide ou révoqué.');
      return { role: 'app', id: grant.user_id, grantId: grant.id, scopes: grant.scope.split(' ') };
    }
    const user = findUser.get(Number(claims.sub));
    if (!user) throw unauthorized('Jeton invalide.');
    return { id: user.id, role: user.role };
  };
}

// Garde à placer en tête de chaque route : authentifie, puis vérifie le rôle.
export function makeAllow(authenticate) {
  return function allow(...roles) {
    if (roles.length === 0) throw new Error('allow() sans rôle : précisez qui a le droit, ou utilisez publicRoute.');
    const guard = (req, res, next) => {
      req.auth = authenticate(req);
      if (!roles.includes(req.auth.role)) throw new ApiError(403, 'Votre rôle ne permet pas cette action.');
      next();
    };
    guard.isGuard = true;
    return guard;
  };
}

// Une route ouverte sans jeton doit le dire explicitement (inscription, connexion, recherche de restaurants).
export const publicRoute = Object.assign((req, res, next) => next(), { isGuard: true });

// Bloc 2, étape 5 : refus par défaut. Au démarrage, on parcourt toutes les routes de l'API.
// Si une route ne commence pas par une garde (allow(...) ou publicRoute), l'API refuse de démarrer :
// une route oubliée ne peut pas se retrouver ouverte en production.
export function assertEveryRouteGuarded(router, prefix = '') {
  for (const layer of router.stack) {
    if (layer.route) {
      const first = layer.route.stack[0]?.handle;
      if (!first?.isGuard) {
        const methods = Object.keys(layer.route.methods).join(',').toUpperCase();
        throw new Error(`Route sans règle d'accès : ${methods} ${prefix}${layer.route.path}. Ajoutez allow(...) ou publicRoute en premier.`);
      }
    } else if (layer.handle?.stack) {
      assertEveryRouteGuarded(layer.handle, prefix);
    }
  }
}

// Bloc 2, étape 1 : ce qu'un utilisateur voit de son propre compte. Jamais le hash du mot de passe.
const findAccount = 'SELECT id, first_name, last_name, email, phone, address, role, created_at FROM users WHERE id = ?';
export const toAccount = (u) => ({
  id: u.id, firstName: u.first_name, lastName: u.last_name, email: u.email,
  phone: u.phone, address: u.address, role: u.role, memberSince: u.created_at,
});

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const text = (v, max) => typeof v === 'string' && v.trim().length > 0 && v.length <= max;

// Bloc 2, étape 6 : compteur d'échecs. Au bout de `max` échecs dans une fenêtre de `lockMs`, la clé (un compte ou
// une IP) est bloquée pendant `lockMs`. En mémoire, comme la limite du TP 1 : avec plusieurs serveurs, il faudrait Redis.
function failureCounter({ max, lockMs }) {
  const entries = new Map(); // clé -> { failures, windowEnd, lockedUntil }
  setInterval(() => {
    const now = Date.now();
    for (const [k, e] of entries) if (Math.max(e.windowEnd, e.lockedUntil) <= now) entries.delete(k);
  }, lockMs).unref();
  const current = (key, now) => {
    let e = entries.get(key);
    if (!e || Math.max(e.windowEnd, e.lockedUntil) <= now) {
      e = { failures: 0, windowEnd: now + lockMs, lockedUntil: 0 };
      entries.set(key, e);
    }
    return e;
  };
  return {
    // Secondes avant la fin du blocage, 0 si la clé n'est pas bloquée.
    retryAfter: (key, now) => {
      const { lockedUntil } = current(key, now);
      return lockedUntil > now ? Math.ceil((lockedUntil - now) / 1000) : 0;
    },
    fail: (key, now) => {
      const e = current(key, now);
      e.failures++;
      if (e.failures >= max) e.lockedUntil = now + lockMs;
      return e.failures;
    },
    undo: (key, now) => {
      const e = current(key, now);
      e.failures--;
      if (e.failures < max) e.lockedUntil = 0;
    },
    reset: (key) => entries.delete(key),
  };
}

export function authRoutes({ db, bcryptCost = 12, jwtSecret, tokenTtlSeconds, limits = {}, registerLimits = {}, log = console.warn }) {
  const router = express.Router();
  // Hash d'un mot de passe aléatoire : quand l'e-mail n'existe pas, on compare quand même avec lui.
  // La réponse prend alors le même temps que pour un vrai compte, et le temps ne dit pas si le compte existe.
  const dummyHash = bcrypt.hashSync(randomBytes(32).toString('hex'), bcryptCost);
  const credentialsByEmail = db.prepare('SELECT id, role, password_hash FROM users WHERE email = ?');
  // 5 échecs sur un même compte, ou 20 depuis une même IP (tous comptes confondus) : bloqué 15 minutes.
  const { maxFailures = 5, maxFailuresPerIp = 20, lockMs = 15 * 60_000 } = limits;
  const perAccount = failureCounter({ max: maxFailures, lockMs });
  const perIp = failureCounter({ max: maxFailuresPerIp, lockMs });

  // Vérifie un e-mail et un mot de passe, avec le blocage après 5 échecs. Renvoie l'utilisateur, ou lève 401 / 429.
  // Utilisée par la connexion ET par l'écran de consentement (étape 12) : les deux ont exactement les mêmes protections.
  async function checkCredentials(ip, email, password) {
    const account = email.trim().toLowerCase();
    const now = Date.now();
    // Le blocage passe AVANT la vérification du mot de passe : pendant le blocage, même le bon est refusé.
    // On compte par e-mail tapé, que le compte existe ou non : sinon le blocage dirait quels e-mails sont inscrits.
    const wait = Math.max(perAccount.retryAfter(account, now), perIp.retryAfter(ip, now));
    if (wait > 0) {
      log(JSON.stringify({ event: 'login_blocked', email: account, ip, retryAfter: wait, at: new Date(now).toISOString() }));
      throw new ApiError(429, `Trop de tentatives de connexion. Réessayez dans ${Math.ceil(wait / 60)} minute(s).`, {
        headers: { 'Retry-After': String(wait) },
      });
    }
    // L'essai est compté avant l'attente de bcrypt : 100 requêtes envoyées en même temps ne donnent pas 100 essais.
    const failures = perAccount.fail(account, now);
    perIp.fail(ip, now);

    const user = credentialsByEmail.get(account);
    const ok = await bcrypt.compare(password, user?.password_hash ?? dummyHash);
    if (!user || !ok) {
      // Dans les journaux : l'e-mail, l'IP, le nombre d'échecs. Jamais le mot de passe tenté.
      log(JSON.stringify({ event: 'login_failed', email: account, ip, failures, at: new Date().toISOString() }));
      // Même code, même message, que le compte existe ou non : la réponse ne dit pas quel e-mail est inscrit.
      throw new ApiError(401, 'E-mail ou mot de passe incorrect.');
    }
    perAccount.reset(account);
    perIp.undo(ip, now); // une connexion réussie ne compte pas comme un échec pour l'IP
    return user;
  }

  router.post('/auth/login', publicRoute, async (req, res) => {
    const { email, password } = req.body ?? {};
    if (typeof email !== 'string' || typeof password !== 'string') {
      throw new ApiError(400, 'Envoyez { "email": "...", "password": "..." }.');
    }
    const user = await checkCredentials(req.ip, email, password);
    res.json({ accessToken: issueUserToken(user, { jwtSecret, tokenTtlSeconds }), tokenType: 'Bearer', expiresIn: tokenTtlSeconds });
  });
  const accountById = db.prepare(findAccount);
  const emailTaken = db.prepare('SELECT 1 FROM users WHERE email = ?');
  // Le rôle est écrit en dur dans la requête : ce que le client envoie n'est jamais lu pour le rôle.
  const insertClient = db.prepare(`
    INSERT INTO users (first_name, last_name, email, phone, password_hash, address, created_at, role)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'client')`);

  // 10 inscriptions par IP et par heure : ça freine la création de faux comptes, et le test « cet e-mail est-il inscrit ? » (409).
  const registerPerIp = rateLimit({ max: 10, windowMs: 60 * 60_000, unit: 'inscriptions', key: (req) => `register:${req.ip}`, ...registerLimits });

  router.post('/auth/register', publicRoute, registerPerIp, async (req, res) => {
    const body = req.body ?? {};
    // Liste blanche : seuls ces champs sont lus. "role", "id" ou "createdAt" envoyés par le client sont ignorés.
    const { email, password, firstName, lastName, phone = '', address = '' } = body;
    const errors = [];
    if (!text(email, 254) || !EMAIL.test(email.trim())) errors.push({ field: 'email', message: 'email doit être une adresse e-mail valide.' });
    // bcrypt ne lit que les 72 premiers octets : au-delà, la fin du mot de passe serait ignorée sans prévenir.
    if (typeof password !== 'string' || password.length < 10 || Buffer.byteLength(password) > 72) {
      errors.push({ field: 'password', message: 'password doit faire entre 10 caractères et 72 octets.' });
    }
    if (!text(firstName, 50)) errors.push({ field: 'firstName', message: 'firstName est obligatoire (50 caractères au plus).' });
    if (!text(lastName, 50)) errors.push({ field: 'lastName', message: 'lastName est obligatoire (50 caractères au plus).' });
    if (typeof phone !== 'string' || phone.length > 20) errors.push({ field: 'phone', message: 'phone doit faire 20 caractères au plus.' });
    if (typeof address !== 'string' || address.length > 200) errors.push({ field: 'address', message: 'address doit faire 200 caractères au plus.' });
    if (errors.length) throw new ApiError(422, 'Le compte contient des erreurs, corrigez les champs listés dans errors.', { errors });

    const normalized = email.trim().toLowerCase();
    if (emailTaken.get(normalized)) throw new ApiError(409, 'Un compte existe déjà avec cet e-mail. Connectez-vous.');
    const hash = await bcrypt.hash(password, bcryptCost);
    let id;
    try {
      id = Number(insertClient.run(firstName.trim(), lastName.trim(), normalized, phone, hash, address,
        new Date().toISOString()).lastInsertRowid);
    } catch (err) {
      // Deux inscriptions avec le même e-mail en même temps : l'index unique de la base tranche.
      if (/UNIQUE/.test(err.message)) throw new ApiError(409, 'Un compte existe déjà avec cet e-mail. Connectez-vous.');
      throw err;
    }
    res.status(201).location(`/v1/users/${id}`).json(toAccount(accountById.get(id)));
  });

  return Object.assign(router, { checkCredentials });
}
