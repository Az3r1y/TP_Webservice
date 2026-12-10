import express from 'express';
import { ApiError, errorHandler, notFoundRoute, parseId } from './errors.js';

export function createApp({ db }) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json());
  const v1 = express.Router();
  app.use('/v1', v1);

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

  const toPublicUser =(u) => ({ id: u.id, firstName: u.first_name, memberSince: u.created_at });

  const toOrderSummary = (o) => ({
    id: o.id, restaurantId: o.restaurant_id, userId: o.user_id,
    status: o.status, totalCents: o.total_cents, createdAt: o.created_at,
  });

  function getOrder(id) {
    const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
    if (!o) throw new ApiError(404, `La commande ${id} n'existe pas.`);
    const restaurant = db.prepare('SELECT id, name FROM restaurants WHERE id = ?').get(o.restaurant_id);
    const user = toPublicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(o.user_id));
    const items = db.prepare(`
      SELECT oi.dish_id AS dishId, d.name, oi.quantity, oi.unit_price_cents AS unitPriceCents
      FROM order_items oi JOIN dishes d ON d.id = oi.dish_id WHERE oi.order_id = ?`).all(id);
    return {
      id: o.id, status: o.status, restaurant, user, items,
      totalCents: o.total_cents, createdAt: o.created_at,
    };
  }

  // Vérifie tout le corps d'une nouvelle commande et renvoie toutes les erreurs d'un coup.
  function validateNewOrder(body, restaurantId) {
    const errors = [];
    const isPosInt = (v) => Number.isInteger(v) && v > 0;
    if (body === null || typeof body !== 'object' || Array.isArray(body)) {
      throw new ApiError(400, 'Le corps de la requête doit être un objet JSON.');
    }
    const { userId, items } = body;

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

    if (errors.length) throw new ApiError(422, 'La commande contient des erreurs, corrigez les champs listés dans errors.', { errors });
    return { userId, lines };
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

  v1.get('/orders', (req, res) => {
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
  v1.get('/orders/:orderId', (req, res) => {
    res.json(getOrder(parseId(req.params.orderId, 'orderId')));
  });

  // 3. Créer une commande dans un restaurant
  v1.post('/restaurants/:restaurantId/orders', (req, res) => {
    const restaurantId = parseId(req.params.restaurantId, 'restaurantId');
    if (!db.prepare('SELECT 1 FROM restaurants WHERE id = ?').get(restaurantId)) {
      throw new ApiError(404, `Le restaurant ${restaurantId} n'existe pas.`);
    }
    const { userId, lines } = validateNewOrder(req.body, restaurantId);
    const total = lines.reduce((sum, l) => sum + l.dish.price_cents * l.quantity, 0);

    const orderId = transaction(() => {
      const id = Number(db.prepare(
        'INSERT INTO orders (restaurant_id, user_id, total_cents, created_at) VALUES (?, ?, ?, ?)',
      ).run(restaurantId, userId, total, new Date().toISOString()).lastInsertRowid);
      const insItem = db.prepare('INSERT INTO order_items VALUES (?, ?, ?, ?)');
      for (const l of lines) insItem.run(id, l.dish.id, l.quantity, l.dish.price_cents);
      return id;
    });

    res.status(201).location(`/v1/orders/${orderId}`).json(getOrder(orderId));
  });

  // 4. Payer une commande
  v1.post('/orders/:orderId/payments', (req, res) => {
    const orderId = parseId(req.params.orderId, 'orderId');
    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
    if (!order) throw new ApiError(404, `La commande ${orderId} n'existe pas.`);
    if (req.body?.method !== 'card') {
      throw new ApiError(422, 'Moyen de paiement invalide.', { errors: [{ field: 'method', message: 'method doit valoir "card".' }] });
    }
    if (order.status === 'paid') throw new ApiError(409, `La commande ${orderId} est déjà payée.`);

    const now = new Date().toISOString();
    const id = Number(db.prepare(
      'INSERT INTO payments (order_id, amount_cents, method, status, created_at) VALUES (?, ?, ?, ?, ?)',
    ).run(order.id, order.total_cents, 'card', 'succeeded', now).lastInsertRowid);
    db.prepare("UPDATE orders SET status = 'paid' WHERE id = ?").run(order.id);
    res.status(201).json({ id, orderId: order.id, amountCents: order.total_cents, method: 'card', status: 'succeeded', createdAt: now });
  });

  // 5. Consulter le profil d'un utilisateur
  v1.get('/users/:userId', (req, res) => {
    const userId = parseId(req.params.userId, 'userId');
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
    if (!user) throw new ApiError(404, `L'utilisateur ${userId} n'existe pas.`);
    res.json(toPublicUser(user));
  });

  app.use(notFoundRoute);
  app.use(errorHandler);
  return app;
}
