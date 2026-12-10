import express from 'express';

export function createApp({ db }) {
  const app = express();
  app.use(express.json());
  const v1 = express.Router();
  app.use('/v1', v1);

  const toPublicUser = (u) => ({ id: u.id, firstName: u.first_name, memberSince: u.created_at });

  const toOrderSummary = (o) => ({
    id: o.id, restaurantId: o.restaurant_id, userId: o.user_id,
    status: o.status, totalCents: o.total_cents, createdAt: o.created_at,
  });

  function getOrder(id) {
    const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
    if (!o) return null;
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

  // 1. Lister les commandes
  v1.get('/orders', (req, res) => {
    const orders = db.prepare('SELECT * FROM orders ORDER BY id DESC').all();
    res.json({ data: orders.map(toOrderSummary) });
  });

  // 2. Consulter une commande
  v1.get('/orders/:orderId', (req, res) => {
    const order = getOrder(Number(req.params.orderId));
    if (!order) return res.status(404).json({ error: 'not found' });
    res.json(order);
  });

  // 3. Créer une commande dans un restaurant
  v1.post('/restaurants/:restaurantId/orders', (req, res) => {
    const restaurantId = Number(req.params.restaurantId);
    const { userId, items } = req.body;
    const dish = db.prepare('SELECT * FROM dishes WHERE id = ? AND restaurant_id = ?');
    const lines = items.map((it) => ({ ...it, dish: dish.get(it.dishId, restaurantId) }));
    const total = lines.reduce((sum, l) => sum + l.dish.price_cents * l.quantity, 0);

    db.exec('BEGIN');
    const orderId = Number(db.prepare(
      'INSERT INTO orders (restaurant_id, user_id, total_cents, created_at) VALUES (?, ?, ?, ?)',
    ).run(restaurantId, userId, total, new Date().toISOString()).lastInsertRowid);
    const insItem = db.prepare('INSERT INTO order_items VALUES (?, ?, ?, ?)');
    for (const l of lines) insItem.run(orderId, l.dishId, l.quantity, l.dish.price_cents);
    db.exec('COMMIT');

    res.status(201).location(`/v1/orders/${orderId}`).json(getOrder(orderId));
  });

  // 4. Payer une commande
  v1.post('/orders/:orderId/payments', (req, res) => {
    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(Number(req.params.orderId));
    if (!order) return res.status(404).json({ error: 'not found' });
    const now = new Date().toISOString();
    const id = Number(db.prepare(
      'INSERT INTO payments (order_id, amount_cents, method, status, created_at) VALUES (?, ?, ?, ?, ?)',
    ).run(order.id, order.total_cents, req.body.method, 'succeeded', now).lastInsertRowid);
    db.prepare("UPDATE orders SET status = 'paid' WHERE id = ?").run(order.id);
    res.status(201).json({ id, orderId: order.id, amountCents: order.total_cents, method: req.body.method, status: 'succeeded', createdAt: now });
  });

  // 5. Consulter le profil d'un utilisateur
  v1.get('/users/:userId', (req, res) => {
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(Number(req.params.userId));
    if (!user) return res.status(404).json({ error: 'not found' });
    res.json(toPublicUser(user));
  });

  return app;
}
