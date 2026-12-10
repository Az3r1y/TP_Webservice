import { DatabaseSync } from 'node:sqlite';

export function openDb(path = 'miamzy.db') {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;

    CREATE TABLE IF NOT EXISTS users (
      id            INTEGER PRIMARY KEY,
      first_name    TEXT NOT NULL,
      last_name     TEXT NOT NULL,
      email         TEXT NOT NULL UNIQUE,
      phone         TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      address       TEXT NOT NULL,
      created_at    TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS restaurants (
      id   INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      city TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS dishes (
      id            INTEGER PRIMARY KEY,
      restaurant_id INTEGER NOT NULL REFERENCES restaurants(id),
      name          TEXT NOT NULL,
      price_cents   INTEGER NOT NULL CHECK (price_cents > 0)
    );

    CREATE TABLE IF NOT EXISTS orders (
      id            INTEGER PRIMARY KEY,
      restaurant_id INTEGER NOT NULL REFERENCES restaurants(id),
      user_id       INTEGER NOT NULL REFERENCES users(id),
      status        TEXT NOT NULL DEFAULT 'pending',
      total_cents   INTEGER NOT NULL,
      created_at    TEXT NOT NULL,
      -- Étape 7 : colonnes ajoutées, avec des valeurs par défaut pour les commandes existantes.
      discount_cents INTEGER NOT NULL DEFAULT 0,
      promo_code     TEXT REFERENCES promo_codes(code)
    );

    CREATE TABLE IF NOT EXISTS promo_codes (
      code        TEXT PRIMARY KEY,
      percent_off INTEGER NOT NULL CHECK (percent_off BETWEEN 1 AND 100),
      active      INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS order_items (
      order_id         INTEGER NOT NULL REFERENCES orders(id),
      dish_id          INTEGER NOT NULL REFERENCES dishes(id),
      quantity         INTEGER NOT NULL CHECK (quantity > 0),
      unit_price_cents INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_order_items_order ON order_items(order_id);

    CREATE TABLE IF NOT EXISTS payments (
      id           INTEGER PRIMARY KEY,
      order_id     INTEGER NOT NULL REFERENCES orders(id),
      amount_cents INTEGER NOT NULL,
      method       TEXT NOT NULL,
      status       TEXT NOT NULL,
      created_at   TEXT NOT NULL
    );
    -- Filet de sécurité dans la base : jamais deux paiements réussis pour la même commande.
    CREATE UNIQUE INDEX IF NOT EXISTS uniq_payment_per_order ON payments(order_id) WHERE status = 'succeeded';

    -- Étape 9 : une seule ligne par livreur, sa dernière position.
    CREATE TABLE IF NOT EXISTS couriers (
      id         INTEGER PRIMARY KEY,
      first_name TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS courier_locations (
      courier_id INTEGER PRIMARY KEY REFERENCES couriers(id),
      lat        REAL NOT NULL,
      lng        REAL NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS idempotency_keys (
      key           TEXT PRIMARY KEY,
      request       TEXT NOT NULL,     -- ce que la clé a servi à demander, ex. "order:5001|method:card"
      status_code   INTEGER NOT NULL,
      response_body TEXT NOT NULL,     -- la réponse exacte, renvoyée telle quelle aux envois suivants
      created_at    TEXT NOT NULL
    );
  `);
  return db;
}

// Tirage au hasard, mais toujours avec la même graine : on obtient les mêmes données à chaque seed.
function rng(seed) {
  return () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
}

const FIRST = ['Samir', 'Léa', 'Tom', 'Sarah', 'Karim', 'Julie', 'Hugo', 'Inès', 'Lucas', 'Emma', 'Nina', 'Yanis'];
const LAST = ['Martin', 'Bernard', 'Dubois', 'Thomas', 'Robert', 'Petit', 'Durand', 'Leroy', 'Moreau', 'Simon'];
const KINDS = ['Pizzeria', 'Sushi', 'Burger', 'Kebab', 'Thaï', 'Crêperie', 'Tacos', 'Indien', 'Libanais', 'Poké'];
const CITIES = ['Nantes', 'Lyon', 'Paris', 'Bordeaux', 'Lille'];
const DISHES = ['Menu du jour', 'Plat signature', 'Formule midi', 'Dessert maison', 'Boisson', 'Entrée', 'Assiette XL'];

export function seed(db, { restaurants = 20, users = 200, orders = 5000 } = {}) {
  const r = rng(42);
  const pick = (arr) => arr[Math.floor(r() * arr.length)];
  const between = (min, max) => min + Math.floor(r() * (max - min + 1));

  db.exec('BEGIN');
  const insUser = db.prepare('INSERT INTO users VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  for (let i = 1; i <= users; i++) {
    const first = pick(FIRST);
    const last = pick(LAST);
    insUser.run(i, first, last, `${first}.${last}.${i}@mail.test`.toLowerCase(),
      `06 ${between(10, 99)} ${between(10, 99)} ${between(10, 99)} ${between(10, 99)}`,
      // Faux hash pour les données de test : il n'y a pas encore de connexion (ce sera le bloc 2)
      `$2b$10$${Buffer.from(`pwd-${i}`).toString('base64')}`,
      `${between(1, 120)} rue de la Paix, ${pick(CITIES)}`,
      new Date(Date.UTC(2025, 0, 1) + i * 86_400_000).toISOString());
  }

  const insResto = db.prepare('INSERT INTO restaurants VALUES (?, ?, ?)');
  const insDish = db.prepare('INSERT INTO dishes (restaurant_id, name, price_cents) VALUES (?, ?, ?)');
  const dishesByResto = [];
  for (let i = 1; i <= restaurants; i++) {
    insResto.run(i, `${pick(KINDS)} ${pick(LAST)}`, pick(CITIES));
    dishesByResto[i] = DISHES.slice(0, 5).map((name) => {
      const price = between(3, 25) * 100 + pick([0, 50, 90]);
      return { id: Number(insDish.run(i, name, price).lastInsertRowid), price };
    });
  }

  const insOrder = db.prepare('INSERT INTO orders (restaurant_id, user_id, status, total_cents, created_at) VALUES (?, ?, ?, ?, ?)');
  const insItem = db.prepare('INSERT INTO order_items VALUES (?, ?, ?, ?)');
  const start = Date.UTC(2026, 0, 1);
  for (let i = 0; i < orders; i++) {
    const restoId = between(1, restaurants);
    const items = Array.from({ length: between(1, 3) }, () => ({ dish: pick(dishesByResto[restoId]), quantity: between(1, 3) }));
    const total = items.reduce((sum, it) => sum + it.dish.price * it.quantity, 0);
    // Les dates suivent l'ordre des id : la commande la plus récente a le plus grand id.
    const createdAt = new Date(start + i * 1_800_000).toISOString();
    const orderId = insOrder.run(restoId, between(1, users), 'pending', total, createdAt).lastInsertRowid;
    for (const it of items) insItem.run(orderId, it.dish.id, it.quantity, it.dish.price);
  }
  const insCourier = db.prepare('INSERT INTO couriers VALUES (?, ?)');
  for (let i = 1; i <= 10; i++) insCourier.run(i, pick(FIRST));
  db.prepare("INSERT INTO promo_codes VALUES ('BIENVENUE10', 10, 1), ('MIAM20', 20, 1), ('NOEL2025', 15, 0)").run();
  db.exec('COMMIT');
}
