const assert = require("node:assert/strict");
const test = require("node:test");
const sqlite3 = require("sqlite3");
const {
  buildRecommendationFallbackQuery,
  buildRecommendationPairQuery,
  rankRecommendationPairs,
} = require("./menuRecommendationRanking");

const createDatabase = () =>
  new Promise((resolve, reject) => {
    const database = new sqlite3.Database(":memory:", (error) => {
      if (error) reject(error);
      else resolve(database);
    });
  });

const execute = (database, sql) =>
  new Promise((resolve, reject) => {
    database.exec(sql, (error) => (error ? reject(error) : resolve()));
  });

const query = (database, sql, params = []) =>
  new Promise((resolve, reject) => {
    database.all(sql, params, (error, rows) => (error ? reject(error) : resolve(rows)));
  });

const seedRecommendationData = async (database) => {
  await execute(database, `
    CREATE TABLE orders (
      id INTEGER PRIMARY KEY,
      created_at TEXT NOT NULL,
      payment_status TEXT NOT NULL,
      status TEXT NOT NULL
    );
    CREATE TABLE menu_items (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      price REAL NOT NULL,
      image_url TEXT,
      is_available INTEGER NOT NULL
    );
    CREATE TABLE order_items (
      id INTEGER PRIMARY KEY,
      order_id INTEGER NOT NULL,
      menu_item_id INTEGER NOT NULL,
      quantity INTEGER NOT NULL
    );
    INSERT INTO menu_items VALUES
      (10, 'Cart item', 10, NULL, 1),
      (20, 'Pairing item', 12, NULL, 1),
      (30, 'Fallback bestseller', 8, NULL, 1),
      (40, 'Unavailable item', 9, NULL, 0);
    INSERT INTO orders VALUES
      (1, datetime('now'), 'paid', 'completed'),
      (2, datetime('now'), 'paid', 'completed'),
      (3, datetime('now'), 'unpaid', 'archived'),
      (4, datetime('now'), 'unpaid', 'pending'),
      (5, datetime('now'), 'paid', 'cancelled'),
      (6, datetime('now', '-200 days'), 'paid', 'completed');
    INSERT INTO order_items VALUES
      (1, 1, 10, 1), (2, 1, 20, 1), (3, 1, 20, 1),
      (4, 2, 10, 1), (5, 2, 20, 1),
      (6, 3, 10, 1), (7, 3, 20, 1),
      (8, 1, 30, 5), (9, 4, 20, 1),
      (10, 5, 10, 1), (11, 5, 20, 1),
      (12, 6, 10, 1), (13, 6, 20, 1),
      (14, 1, 40, 1), (15, 2, 40, 1), (16, 3, 40, 1);
  `);
};

const candidate = (overrides) => ({
  id: 1,
  name: "Item",
  price: 10,
  image_url: null,
  co_occurrences: 3,
  cart_orders: 10,
  candidate_orders: 10,
  total_orders: 100,
  ...overrides,
});

test("ranks strong cart associations above more common but weaker co-occurrences", () => {
  const ranked = rankRecommendationPairs([
    candidate({
      id: 1,
      name: "Common bestseller",
      co_occurrences: 8,
      cart_orders: 10,
      candidate_orders: 80,
    }),
    candidate({
      id: 2,
      name: "Strong pairing",
      co_occurrences: 5,
      cart_orders: 10,
      candidate_orders: 10,
    }),
  ]);

  assert.deepEqual(ranked.map(({ id }) => id), [2]);
});

test("combines evidence across multiple items in the cart and ignores weak samples", () => {
  const ranked = rankRecommendationPairs([
    candidate({ id: 1, name: "First pairing", co_occurrences: 5, candidate_orders: 10 }),
    candidate({ id: 1, name: "First pairing", co_occurrences: 4, cart_orders: 8, candidate_orders: 10 }),
    candidate({ id: 2, name: "Too little evidence", co_occurrences: 2 }),
  ]);

  assert.deepEqual(ranked.map(({ id }) => id), [1]);
  assert.equal(ranked[0].co_occurrences, 5);
});

test("queries only distinct pairings from recent completed orders and excludes unavailable items", async (t) => {
  const database = await createDatabase();
  t.after(() => new Promise((resolve, reject) => {
    database.close((error) => (error ? reject(error) : resolve()));
  }));
  await seedRecommendationData(database);

  const pairQuery = buildRecommendationPairQuery([10]);
  const pairRows = await query(database, pairQuery.sql, pairQuery.params);
  const pairing = pairRows.find(({ id }) => id === 20);

  assert.equal(pairing.co_occurrences, 3);
  assert.equal(pairing.cart_orders, 3);
  assert.equal(pairing.candidate_orders, 3);
  assert.equal(pairing.total_orders, 3);
  assert.equal(pairRows.some(({ id }) => id === 40), false);

  const fallbackQuery = buildRecommendationFallbackQuery([10, 20], 1);
  const fallbackRows = await query(database, fallbackQuery.sql, fallbackQuery.params);
  assert.deepEqual(fallbackRows.map(({ id }) => id), [30]);
});
