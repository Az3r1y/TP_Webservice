import express from 'express';
import { consentRoutes } from './consent.js';
import { ApiError, errorHandler, notFoundRoute, parseId } from './errors.js';
import { couriersRouters } from './couriers.js';
import { rateLimit } from './rateLimit.js';
import {
  assertEveryRouteGuarded, authRoutes, checkTokenConfig, issuePartnerToken, makeAllow, makeAuthenticator,
  MAX_TOKEN_TTL_SECONDS, PARTNER_TOKEN_TTL_SECONDS, publicRoute, toAccount,
} from './auth.js';

export function createApp({
  db, limits = {}, bcryptCost = 12, jwtSecret, tokenTtlSeconds = MAX_TOKEN_TTL_SECONDS, log = console.warn,
  partnerTokenTtlSeconds = PARTNER_TOKEN_TTL_SECONDS,
}) {
  // Sans clé de signature correcte, l'API refuse de démarrer plutôt que de tourner sans protection.
  checkTokenConfig({ jwtSecret, tokenTtlSeconds });
  const allow = makeAllow(makeAuthenticator({ db, jwtSecret }));
  const ANY = ['client', 'courier', 'admin'];

  const app = express();
  app.disable('x-powered-by');
  const couriers = couriersRouters(db, limits, { allow, ANY });
  app.use('/v1', couriers.updates); // Étape 9 : limité par livreur, pas par IP (voir src/couriers.js)
  // Avant tout le reste, y compris la lecture du JSON : une requête refusée coûte le moins possible.
  app.use(rateLimit({ max: 100, windowMs: 60_000, ...limits.global }));
  app.use(express.json());
  const v1 = express.Router();
  app.use('/v1', v1);
  const auth = authRoutes({ db, bcryptCost, jwtSecret, tokenTtlSeconds, limits: limits.login, registerLimits: limits.register, log });
  v1.use(auth);
  v1.use(consentRoutes({ db, jwtSecret, allow, checkCredentials: auth.checkCredentials }));
  v1.use(couriers.reads);

  function transaction(fn) {
    db.exec('BEGIN');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  // Liste blanche : seules ces colonnes sont lues dans users. Une colonne ajoutée demain (e-mail, téléphone,
  // mot de passe, adresse…) ne sort jamais, sauf si on l'ajoute ici volontairement.
  const findPublicUser = db.prepare('SELECT id, first_name, created_at FROM users WHERE id = ?');
  const toPublicUser = (u) => ({ id: u.id, firstName: u.first_name, memberSince: u.created_at });

  const toOrderSummary = (o) => ({
    id: o.id, restaurantId: o.restaurant_id, userId: o.user_id,
    status: o.status, totalCents: o.total_cents, createdAt: o.created_at,
  });

  // Bloc 2, étape 4 : qui peut voir une commande. L'identité vient toujours du jeton (req.auth), jamais de la requête.
  // Une commande qu'on n'a pas le droit de voir répond exactement comme une commande qui n'existe pas : 404.
  const canSee = (o, auth) => auth.role === 'admin'
    || (auth.role === 'client' && o.user_id === auth.id)
    || (auth.role === 'courier' && o.courier_id === auth.id);

  function getOrder(id, auth) {
    const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
    if (!o || !canSee(o, auth)) throw new ApiError(404, `La commande ${id} n'existe pas.`);
    const restaurant = db.prepare('SELECT id, name FROM restaurants WHERE id = ?').get(o.restaurant_id);
    const user = toPublicUser(findPublicUser.get(o.user_id));
    const items = db.prepare(`
      SELECT oi.dish_id AS dishId, d.name, oi.quantity, oi.unit_price_cents AS unitPriceCents
      FROM order_items oi JOIN dishes d ON d.id = oi.dish_id WHERE oi.order_id = ?`).all(id);
    return {
      id: o.id, status: o.status, restaurant, user, items,
      totalCents: o.total_cents, createdAt: o.created_at,
      // Étape 7 : champs ajoutés. Les anciennes applis les ignorent, rien n'est renommé ni supprimé.
      subtotalCents: o.total_cents + o.discount_cents,
      discountCents: o.discount_cents,
      promoCode: o.promo_code,
    };
  }

  // Vérifie tout le corps d'une nouvelle commande et renvoie toutes les erreurs d'un coup.
  function validateNewOrder(body, restaurantId) {
    const errors = [];
    const isPosInt = (v) => Number.isInteger(v) && v > 0;
    if (body === null || typeof body !== 'object' || Array.isArray(body)) {
      throw new ApiError(400, 'Le corps de la requête doit être un objet JSON.');
    }
    // Bloc 2 : le client de la commande, c'est celui du jeton. Un "userId" envoyé dans le corps est ignoré.
    const { items, promoCode } = body;

    const lines = [];
    if (!Array.isArray(items) || items.length === 0) {
      errors.push({ field: 'items', message: 'Le panier doit contenir au moins un plat : ajoutez un élément { "dishId", "quantity" } dans items.' });
    } else {
      const findDish = db.prepare('SELECT * FROM dishes WHERE id = ? AND restaurant_id = ?');
      items.forEach((it, i) => {
        if (!isPosInt(it?.dishId)) return errors.push({ field: `items[${i}].dishId`, message: 'dishId doit être un entier positif.' });
        if (!isPosInt(it.quantity) || it.quantity > 50) errors.push({ field: `items[${i}].quantity`, message: 'quantity doit être un entier entre 1 et 50.' });
        const dish = findDish.get(it.dishId, restaurantId);
        if (!dish) return errors.push({ field: `items[${i}].dishId`, message: `Le plat ${it.dishId} n'est pas à la carte du restaurant ${restaurantId}.` });
        lines.push({ dish, quantity: it.quantity });
      });
    }

    // Étape 7 : code promo optionnel. Absent ou null = commande exactement comme avant.
    let promo = null;
    if (promoCode !== undefined && promoCode !== null) {
      promo = typeof promoCode === 'string'
        ? db.prepare('SELECT * FROM promo_codes WHERE code = ? AND active = 1').get(promoCode.trim().toUpperCase())
        : undefined;
      if (!promo) errors.push({ field: 'promoCode', message: `Le code promo « ${promoCode} » n'existe pas ou n'est plus valable. Retirez-le ou corrigez-le.` });
    }

    if (errors.length) throw new ApiError(422, 'La commande contient des erreurs, corrigez les champs listés dans errors.', { errors });
    return { lines, promo };
  }

  // 1. Lister les commandes
  const DEFAULT_LIMIT = 20;
  const MAX_LIMIT = 100;
  const SUMMARY = 'SELECT id, restaurant_id, user_id, status, total_cents, created_at FROM orders';
  const listOrders = db.prepare(`${SUMMARY} WHERE id < ? ORDER BY id DESC LIMIT ?`);
  // Bloc 2, étape 4 : le filtre sur le propriétaire est DANS la requête SQL. La base ne renvoie jamais les commandes des autres.
  const listOrdersOfClient = db.prepare(`${SUMMARY} WHERE user_id = ? AND id < ? ORDER BY id DESC LIMIT ?`);
  const listOrdersOfCourier = db.prepare(`${SUMMARY} WHERE courier_id = ? AND id < ? ORDER BY id DESC LIMIT ?`);

  // Pagination par curseur (TP 1, étape 3), partagée par toutes les listes de commandes.
  function paginate(req, fetchRows) {
    const limit = req.query.limit === undefined ? DEFAULT_LIMIT : Number(req.query.limit);
    if (!Number.isInteger(limit) || limit < 1) {
      throw new ApiError(400, `limit doit être un entier positif (maximum ${MAX_LIMIT}), reçu « ${req.query.limit} ».`);
    }
    const cursor = req.query.cursor === undefined ? Number.MAX_SAFE_INTEGER : Number(req.query.cursor);
    if (!Number.isInteger(cursor) || cursor < 1) {
      throw new ApiError(400, 'cursor invalide : utilisez la valeur nextCursor renvoyée par la page précédente.');
    }
    const pageSize = Math.min(limit, MAX_LIMIT);
    // On lit un élément de plus que la page pour savoir s'il reste une page suivante.
    const rows = fetchRows(cursor, pageSize + 1);
    const page = rows.slice(0, pageSize);
    return { page, nextCursor: rows.length > pageSize ? String(page[page.length - 1].id) : null };
  }

  // Bloc 2, étape 8 : chercher un restaurant par nom. Ouvert sans jeton : on regarde la carte avant de créer un compte.
  // Le texte reçu n'est JAMAIS collé dans le SQL : il est passé en paramètre (?), la base le traite comme une valeur.
  // On échappe aussi % et _ (les jokers de LIKE), pour que « 100% » cherche vraiment « 100% ».
  const searchRestaurants = db.prepare(
    "SELECT id, name, city FROM restaurants WHERE name LIKE ? ESCAPE '\\' ORDER BY name LIMIT 20",
  );
  v1.get('/restaurants', publicRoute, (req, res) => {
    const { q } = req.query;
    if (typeof q !== 'string' || q.trim().length < 1 || q.length > 50) {
      throw new ApiError(400, 'Paramètre q obligatoire : le texte à chercher dans le nom, de 1 à 50 caractères. Exemple : ?q=piz');
    }
    const pattern = `%${q.trim().replace(/[\\%_]/g, '\\$&')}%`;
    res.json({ data: searchRestaurants.all(pattern) });
  });

  // 1. Lister ses commandes : un client voit les siennes, un livreur celles qu'il livre.
  // Étape 12 : une appli autorisée par un client (rôle « app ») voit les commandes de CE client, en lecture.
  v1.get('/orders', allow('client', 'courier', 'app'), (req, res) => {
    const { id, role } = req.auth;
    if (role === 'app' && !req.auth.scopes.includes('orders:read')) throw new ApiError(403, 'Ce jeton ne permet pas de lire les commandes.');
    const { page, nextCursor } = paginate(req, (cursor, n) => (role === 'courier'
      ? listOrdersOfCourier.all(id, cursor, n)
      : listOrdersOfClient.all(id, cursor, n)));
    res.json({ data: page.map(toOrderSummary), nextCursor });
  });

  // Bloc 2, étape 5 : route admin, toutes les commandes de tous les clients.
  v1.get('/admin/orders', allow('admin'), (req, res) => {
    const { page, nextCursor } = paginate(req, (cursor, n) => listOrders.all(cursor, n));
    res.json({ data: page.map(toOrderSummary), nextCursor });
  });

  // 2. Consulter une commande
  v1.get('/orders/:orderId', allow('client', 'courier', 'admin'), (req, res) => {
    res.json(getOrder(parseId(req.params.orderId, 'orderId'), req.auth));
  });

  // 3. Créer une commande dans un restaurant
  v1.post('/restaurants/:restaurantId/orders', allow('client'), (req, res) => {
    const restaurantId = parseId(req.params.restaurantId, 'restaurantId');
    if (!db.prepare('SELECT 1 FROM restaurants WHERE id = ?').get(restaurantId)) {
      throw new ApiError(404, `Le restaurant ${restaurantId} n'existe pas.`);
    }
    const userId = req.auth.id;
    const { lines, promo } = validateNewOrder(req.body, restaurantId);
    const subtotal = lines.reduce((sum, l) => sum + l.dish.price_cents * l.quantity, 0);
    // La remise est calculée une seule fois, ici, sur le sous-total. Arrondie au centime le plus proche.
    const discount = promo ? Math.round((subtotal * promo.percent_off) / 100) : 0;
    const total = subtotal - discount;

    const orderId = transaction(() => {
      const id = Number(db.prepare(
        'INSERT INTO orders (restaurant_id, user_id, total_cents, created_at, discount_cents, promo_code) VALUES (?, ?, ?, ?, ?, ?)',
      ).run(restaurantId, userId, total, new Date().toISOString(), discount, promo?.code ?? null).lastInsertRowid);
      const insItem = db.prepare('INSERT INTO order_items VALUES (?, ?, ?, ?)');
      for (const l of lines) insItem.run(id, l.dish.id, l.quantity, l.dish.price_cents);
      return id;
    });

    res.status(201).location(`/v1/orders/${orderId}`).json(getOrder(orderId, req.auth));
  });

  // 4. Payer une commande
  const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;

  v1.post('/orders/:orderId/payments', allow('client'), (req, res) => {
    const orderId = parseId(req.params.orderId, 'orderId');
    const key = req.get('Idempotency-Key');
    if (!key || key.length < 8 || key.length > 100) {
      throw new ApiError(400, 'En-tête Idempotency-Key obligatoire (8 à 100 caractères). Générez un UUID par paiement et renvoyez le même en cas de nouvel essai.');
    }
    // Bloc 2, étape 4 : on ne paie que sa propre commande. Celle d'un autre « n'existe pas ».
    // Ce contrôle passe AVANT la clé d'idempotence : la clé d'un autre ne permet pas de relire sa réponse.
    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
    if (!order || order.user_id !== req.auth.id) throw new ApiError(404, `La commande ${orderId} n'existe pas.`);
    const method = req.body?.method;
    const request = `user:${req.auth.id}|order:${orderId}|method:${method}`;

    // On supprime les clés de plus de 24 h à chaque paiement. S'il y a beaucoup de paiements, il faudra une tâche à part.
    db.prepare('DELETE FROM idempotency_keys WHERE created_at < ?').run(new Date(Date.now() - IDEMPOTENCY_TTL_MS).toISOString());

    // Deuxième envoi (ou plus) avec la même clé : on renvoie exactement la première réponse, sans rien débiter.
    const seen = db.prepare('SELECT * FROM idempotency_keys WHERE key = ?').get(key);
    if (seen) {
      if (seen.request !== request) {
        throw new ApiError(422, 'Cette Idempotency-Key a déjà servi pour un autre paiement. Générez une nouvelle clé pour un nouveau paiement.');
      }
      return res.status(seen.status_code).type('application/json').send(seen.response_body);
    }

    if (method !== 'card') {
      throw new ApiError(422, 'Moyen de paiement invalide.', { errors: [{ field: 'method', message: 'method doit valoir "card".' }] });
    }
    if (order.status === 'paid') throw new ApiError(409, `La commande ${orderId} est déjà payée.`);

    // Paiement, statut de la commande et clé enregistrés ensemble : tout ou rien.
    // node:sqlite est synchrone, donc deux requêtes ne peuvent pas s'intercaler entre la lecture de la clé et cette écriture.
    const body = transaction(() => {
      const now = new Date().toISOString();
      const id = Number(db.prepare(
        'INSERT INTO payments (order_id, amount_cents, method, status, created_at) VALUES (?, ?, ?, ?, ?)',
      ).run(order.id, order.total_cents, method, 'succeeded', now).lastInsertRowid);
      db.prepare("UPDATE orders SET status = 'paid' WHERE id = ?").run(order.id);
      const payment = { id, orderId: order.id, amountCents: order.total_cents, method, status: 'succeeded', createdAt: now };
      db.prepare('INSERT INTO idempotency_keys VALUES (?, ?, ?, ?, ?)').run(key, request, 201, JSON.stringify(payment), now);
      return JSON.stringify(payment);
    });
    res.status(201).type('application/json').send(body);
  });

  // Bloc 2, étape 10 : les commandes d'un restaurant, pour l'admin et pour un partenaire limité à CE restaurant.
  // Le partenaire ne voit pas qui a commandé : une appli de statistiques n'a pas besoin de savoir quel client a commandé.
  const listOrdersOfRestaurant = db.prepare(`${SUMMARY} WHERE restaurant_id = ? AND id < ? ORDER BY id DESC LIMIT ?`);
  v1.get('/restaurants/:restaurantId/orders', allow('admin', 'partner'), (req, res) => {
    const restaurantId = parseId(req.params.restaurantId, 'restaurantId');
    const isPartner = req.auth.role === 'partner';
    if (isPartner && (!req.auth.scopes.includes('orders:read') || req.auth.restaurantId !== restaurantId)) {
      throw new ApiError(403, 'Ce jeton ne donne accès qu\'aux commandes de son restaurant, en lecture.');
    }
    const { page, nextCursor } = paginate(req, (cursor, n) => listOrdersOfRestaurant.all(restaurantId, cursor, n));
    res.json({
      data: page.map((o) => {
        const summary = toOrderSummary(o);
        if (isPartner) delete summary.userId;
        return summary;
      }),
      nextCursor,
    });
  });

  // Bloc 2, étape 10 : l'admin crée un partenaire et reçoit son jeton, ou le révoque.
  const toPartner = (p) => ({
    id: p.id, name: p.name, restaurantId: p.restaurant_id, scope: p.scope, createdAt: p.created_at, revokedAt: p.revoked_at,
  });
  v1.post('/admin/partners', allow('admin'), (req, res) => {
    const { name, restaurantId } = req.body ?? {};
    const errors = [];
    if (typeof name !== 'string' || name.trim() === '' || name.length > 100) errors.push({ field: 'name', message: 'name est obligatoire (100 caractères au plus).' });
    if (!Number.isInteger(restaurantId) || !db.prepare('SELECT 1 FROM restaurants WHERE id = ?').get(restaurantId)) {
      errors.push({ field: 'restaurantId', message: 'restaurantId doit être l\'id d\'un restaurant existant.' });
    }
    if (errors.length) throw new ApiError(422, 'Le partenaire contient des erreurs, corrigez les champs listés dans errors.', { errors });
    // Le seul droit possible est la lecture des commandes : rien dans la requête ne permet d'en demander plus.
    const id = Number(db.prepare("INSERT INTO partners (name, restaurant_id, scope, created_at) VALUES (?, ?, 'orders:read', ?)")
      .run(name.trim(), restaurantId, new Date().toISOString()).lastInsertRowid);
    const partner = db.prepare('SELECT * FROM partners WHERE id = ?').get(id);
    res.status(201).location(`/v1/admin/partners/${id}`).json({
      partner: toPartner(partner),
      accessToken: issuePartnerToken(partner, { jwtSecret, ttlSeconds: partnerTokenTtlSeconds }),
      tokenType: 'Bearer',
      expiresIn: partnerTokenTtlSeconds,
    });
  });

  v1.delete('/admin/partners/:partnerId', allow('admin'), (req, res) => {
    const partnerId = parseId(req.params.partnerId, 'partnerId');
    const found = db.prepare('UPDATE partners SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ?').run(new Date().toISOString(), partnerId);
    if (found.changes === 0) throw new ApiError(404, `Le partenaire ${partnerId} n'existe pas.`);
    res.status(204).end();
  });

  // Bloc 2, étape 5 : un livreur passe une commande qu'il livre à « delivered ». Un client ne peut pas (403).
  const ORDER_STATUSES = ['pending', 'paid', 'delivered'];
  const markDelivered = db.prepare("UPDATE orders SET status = 'delivered' WHERE id = ? AND courier_id = ? AND status = 'paid'");

  v1.patch('/orders/:orderId', allow('courier'), (req, res) => {
    const orderId = parseId(req.params.orderId, 'orderId');
    const { status } = req.body ?? {}; // seul champ lu
    if (!ORDER_STATUSES.includes(status)) {
      throw new ApiError(422, 'Statut inconnu.', { errors: [{ field: 'status', message: `status doit valoir l'une de ces valeurs : ${ORDER_STATUSES.join(', ')}.` }] });
    }
    if (status !== 'delivered') {
      throw new ApiError(422, 'Transition refusée.', { errors: [{ field: 'status', message: 'Un livreur peut seulement passer une commande à "delivered".' }] });
    }
    const order = db.prepare('SELECT id, courier_id, status FROM orders WHERE id = ?').get(orderId);
    if (!order || order.courier_id !== req.auth.id) throw new ApiError(404, `La commande ${orderId} n'existe pas.`);
    // La condition est aussi dans l'UPDATE : deux requêtes en même temps ne peuvent pas livrer deux fois.
    if (markDelivered.run(orderId, req.auth.id).changes === 0) {
      throw new ApiError(409, `La commande ${orderId} est « ${order.status} » : seule une commande payée peut être livrée.`);
    }
    res.json(getOrder(orderId, req.auth));
  });

  // Bloc 2, étape 7 : son propre compte, et sa modification. Déclarées avant /users/:userId, sinon « me » serait lu comme un id.
  const findAccount = db.prepare('SELECT id, first_name, last_name, email, phone, address, role, created_at FROM users WHERE id = ?');
  // Requête fixe : les colonnes sont écrites ici, jamais construites à partir de ce que le client envoie.
  // COALESCE(?, colonne) garde l'ancienne valeur quand le champ n'est pas envoyé.
  const updateProfile = db.prepare(`
    UPDATE users SET first_name = COALESCE(?, first_name), last_name = COALESCE(?, last_name),
                     phone = COALESCE(?, phone), address = COALESCE(?, address)
    WHERE id = ?`);
  // Les seuls champs modifiables, et leur longueur maximale. role, email, id, password_hash, created_at : jamais.
  const EDITABLE = { firstName: 50, lastName: 50, phone: 20, address: 200 };

  v1.get('/users/me', allow(...ANY), (req, res) => {
    res.json(toAccount(findAccount.get(req.auth.id)));
  });

  v1.patch('/users/me', allow(...ANY), (req, res) => {
    const body = req.body;
    if (body === null || typeof body !== 'object' || Array.isArray(body)) {
      throw new ApiError(400, 'Le corps de la requête doit être un objet JSON.');
    }
    const errors = [];
    const values = {};
    for (const [field, max] of Object.entries(EDITABLE)) {
      if (body[field] === undefined) continue;
      const v = body[field];
      const required = field === 'firstName' || field === 'lastName';
      if (typeof v !== 'string' || v.length > max || (required && v.trim() === '')) {
        errors.push({ field, message: `${field} doit être une chaîne${required ? ' non vide' : ''} de ${max} caractères au plus.` });
      } else values[field] = v.trim();
    }
    if (errors.length) throw new ApiError(422, 'Le profil contient des erreurs, corrigez les champs listés dans errors.', { errors });
    if (Object.keys(values).length === 0) {
      throw new ApiError(422, `Aucun champ modifiable. Champs acceptés : ${Object.keys(EDITABLE).join(', ')}.`);
    }
    updateProfile.run(values.firstName ?? null, values.lastName ?? null, values.phone ?? null, values.address ?? null, req.auth.id);
    res.json(toAccount(findAccount.get(req.auth.id)));
  });

  // 5. Consulter le profil d'un utilisateur
  v1.get('/users/:userId', allow(...ANY), (req, res) => {
    const userId = parseId(req.params.userId, 'userId');
    // Bloc 2, étape 4 : son propre profil, ou n'importe lequel pour un admin. Celui d'un autre « n'existe pas ».
    const user = (userId === req.auth.id || req.auth.role === 'admin') && findPublicUser.get(userId);
    if (!user) throw new ApiError(404, `L'utilisateur ${userId} n'existe pas.`);
    res.json(toPublicUser(user));
  });

  app.use(notFoundRoute);
  app.use(errorHandler);
  assertEveryRouteGuarded(app.router);
  return app;
}
