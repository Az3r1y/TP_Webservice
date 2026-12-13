import express from 'express';
import { randomBytes } from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { ApiError } from './errors.js';

// Bloc 2, étape 2 : jetons signés HS256, 15 minutes au plus.
const ALGORITHM = 'HS256';
const ISSUER = 'miamzy-api';
const AUDIENCE = 'miamzy-app';
export const MAX_TOKEN_TTL_SECONDS = 15 * 60;

export function checkTokenConfig({ jwtSecret, tokenTtlSeconds }) {
  if (typeof jwtSecret !== 'string' || jwtSecret.length < 32) {
    throw new Error('JWT_SECRET manquant ou trop court (32 caractères au moins). Voir .env.example.');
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

const unauthorized = (detail, error = 'invalid_token') => new ApiError(401, detail, {
  headers: { 'WWW-Authenticate': `Bearer error="${error}"` },
});

// Vérifie le jeton et renvoie qui appelle. On VÉRIFIE (signature, algorithme, expiration, émetteur), on ne fait pas que lire.
// Le rôle utilisé ensuite vient de la base, pas du jeton : un compte supprimé ou rétrogradé perd ses droits tout de suite.
export function makeAuthenticator({ db, jwtSecret }) {
  const findUser = db.prepare('SELECT id, role FROM users WHERE id = ?');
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

export function authRoutes({ db, bcryptCost = 12, jwtSecret, tokenTtlSeconds }) {
  const router = express.Router();
  // Hash d'un mot de passe aléatoire : quand l'e-mail n'existe pas, on compare quand même avec lui.
  // La réponse prend alors le même temps que pour un vrai compte, et le temps ne dit pas si le compte existe.
  const dummyHash = bcrypt.hashSync(randomBytes(32).toString('hex'), bcryptCost);
  const credentialsByEmail = db.prepare('SELECT id, role, password_hash FROM users WHERE email = ?');

  router.post('/auth/login', publicRoute, async (req, res) => {
    const { email, password } = req.body ?? {};
    if (typeof email !== 'string' || typeof password !== 'string') {
      throw new ApiError(400, 'Envoyez { "email": "...", "password": "..." }.');
    }
    const user = credentialsByEmail.get(email.trim().toLowerCase());
    const ok = await bcrypt.compare(password, user?.password_hash ?? dummyHash);
    // Même code, même message, que le compte existe ou non : la réponse ne dit pas quel e-mail est inscrit.
    if (!user || !ok) throw new ApiError(401, 'E-mail ou mot de passe incorrect.');
    res.json({ accessToken: issueUserToken(user, { jwtSecret, tokenTtlSeconds }), tokenType: 'Bearer', expiresIn: tokenTtlSeconds });
  });
  const accountById = db.prepare(findAccount);
  const emailTaken = db.prepare('SELECT 1 FROM users WHERE email = ?');
  // Le rôle est écrit en dur dans la requête : ce que le client envoie n'est jamais lu pour le rôle.
  const insertClient = db.prepare(`
    INSERT INTO users (first_name, last_name, email, phone, password_hash, address, created_at, role)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'client')`);

  router.post('/auth/register', publicRoute, async (req, res) => {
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

  return router;
}
