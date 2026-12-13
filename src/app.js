import express from 'express';
import { ApiError, errorHandler, notFoundRoute, parseId } from './errors.js';
import { couriersRouters } from './couriers.js';
import { rateLimit } from './rateLimit.js';
import { authRoutes, checkTokenConfig, makeAllow, makeAuthenticator, MAX_TOKEN_TTL_SECONDS } from './auth.js';

export function createApp({ db, limits = {}, bcryptCost = 12, jwtSecret, tokenTtlSeconds = MAX_TOKEN_TTL_SECONDS }) {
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
  v1.use(authRoutes({ db, bcryptCost, jwtSecret, tokenTtlSeconds }));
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

  function getOrder(id) {
    const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
    if (!o) throw new ApiError(404, `La commande ${id} n'existe pas.`);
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
    const { userId, items, promoCode } = body;

    if (!isPosInt(userId)) errors.push({ field: 'userId', message: 'userId doit être un entier positif.' });
    else if (!db.prepare('SELECT 1 FROM users WHERE id = ?').get(userId)) {
      errors.push({ field: 'userId', message: `L'utilisateur ${userId} n'existe pas.` });
    }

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
    return { userId, lines, promo };
  }

  // 1. Lister les commandes
  const DEFAULT_LIMIT = 20;
  const MAX_LIMIT = 100;
  const listOrders = db.prepare(`
    SELECT id, restaurant_id, user_id, status, total_cents, created_at
    FROM orders
    WHERE id < ?
    ORDER BY id DESC
    LIMIT ?`);

  v1.get('/orders', allow(...ANY), (req, res) => {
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
    const rows = listOrders.all(cursor, pageSize + 1);
    const page = rows.slice(0, pageSize);
    res.json({
      data: page.map(toOrderSummary),
      nextCursor: rows.length > pageSize ? String(page[page.length - 1].id) : null,
    });
  });

  // 2. Consulter une commande
  v1.get('/orders/:orderId', allow(...ANY), (req, res) => {
    res.json(getOrder(parseId(req.params.orderId, 'orderId')));
  });

  // 3. Créer une commande dans un restaurant
  v1.post('/restaurants/:restaurantId/orders', allow(...ANY), (req, res) => {
    const restaurantId = parseId(req.params.restaurantId, 'restaurantId');
    if (!db.prepare('SELECT 1 FROM restaurants WHERE id = ?').get(restaurantId)) {
      throw new ApiError(404, `Le restaurant ${restaurantId} n'existe pas.`);
    }
    const { userId, lines, promo } = validateNewOrder(req.body, restaurantId);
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

    res.status(201).location(`/v1/orders/${orderId}`).json(getOrder(orderId));
  });

  // 4. Payer une commande
  const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;

  v1.post('/orders/:orderId/payments', allow(...ANY), (req, res) => {
    const orderId = parseId(req.params.orderId, 'orderId');
    const key = req.get('Idempotency-Key');
    if (!key || key.length < 8 || key.length > 100) {
      throw new ApiError(400, 'En-tête Idempotency-Key obligatoire (8 à 100 caractères). Générez un UUID par paiement et renvoyez le même en cas de nouvel essai.');
    }
    const method = req.body?.method;
    const request = `order:${orderId}|method:${method}`;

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

    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
    if (!order) throw new ApiError(404, `La commande ${orderId} n'existe pas.`);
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

  // 5. Consulter le profil d'un utilisateur
  v1.get('/users/:userId', allow(...ANY), (req, res) => {
    const userId = parseId(req.params.userId, 'userId');
    const user = findPublicUser.get(userId);
    if (!user) throw new ApiError(404, `L'utilisateur ${userId} n'existe pas.`);
    res.json(toPublicUser(user));
  });

  app.use(notFoundRoute);
  app.use(errorHandler);
  return app;
}
