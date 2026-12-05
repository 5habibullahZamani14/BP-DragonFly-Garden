const assert = require("node:assert/strict");
const test = require("node:test");
const sqlite3 = require("sqlite3").verbose();

const memoryDb = new sqlite3.Database(":memory:");
const databaseModule = require.resolve("../database/db");
require.cache[databaseModule] = {
  id: databaseModule,
  filename: databaseModule,
  loaded: true,
  exports: {
    run: (...args) => memoryDb.run(...args),
    get: (...args) => memoryDb.get(...args),
    all: (...args) => memoryDb.all(...args),
  },
};

const orderController = require("./orderController");
const run = (sql, params = []) => new Promise((resolve, reject) => {
  memoryDb.run(sql, params, function callback(error) {
    if (error) reject(error);
    else resolve(this);
  });
});
const get = (sql, params = []) => new Promise((resolve, reject) => {
  memoryDb.get(sql, params, (error, row) => error ? reject(error) : resolve(row));
});

const createSchema = () => new Promise((resolve, reject) => {
  memoryDb.exec(`
    CREATE TABLE tables (id INTEGER PRIMARY KEY, table_number TEXT);
    CREATE TABLE categories (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE menu_items (
      id INTEGER PRIMARY KEY, name TEXT, description TEXT, category_id INTEGER,
      price REAL, is_available INTEGER, is_promo INTEGER,
      promo_affects_price INTEGER, promo_discount_percent REAL
    );
    CREATE TABLE item_modifier_assignments (
      menu_item_id INTEGER, modifier_group_id INTEGER
    );
    CREATE TABLE modifier_groups (
      id INTEGER PRIMARY KEY, name TEXT, is_required INTEGER, is_multi_select INTEGER
    );
    CREATE TABLE modifier_options (
      id INTEGER PRIMARY KEY, group_id INTEGER, label TEXT, price_delta REAL
    );
    CREATE TABLE menu_item_ingredients (
      menu_item_id INTEGER, inventory_item_id INTEGER, quantity_required REAL
    );
    CREATE TABLE inventory_items (
      id INTEGER PRIMARY KEY, name TEXT, unit TEXT, usage_conversion REAL, current_stock REAL
    );
    CREATE TABLE restaurant_settings (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT, table_id INTEGER, status TEXT, total_price REAL,
      payment_status TEXT, order_type TEXT, customer_name TEXT, customer_phone TEXT,
      collection_time TEXT, delivery_address TEXT, daily_ticket_number INTEGER,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      vat_rate REAL DEFAULT 0, service_charge_rate REAL DEFAULT 0, order_remarks TEXT,
      customer_archived_at TEXT
    );
    CREATE TABLE order_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER, menu_item_id INTEGER,
      quantity INTEGER, price_at_order_time REAL, notes TEXT, options_json TEXT,
      item_status TEXT DEFAULT 'queue', inventory_deduction_json TEXT
    );
    CREATE TABLE order_approval_requests (
      id INTEGER PRIMARY KEY, table_id INTEGER, request_data TEXT, status TEXT,
      order_id INTEGER, reviewed_at TEXT, reviewed_by_id TEXT, reviewed_by_name TEXT
    );
    CREATE TABLE grand_archive_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT, category TEXT, action TEXT, actor_id TEXT,
      actor_name TEXT, target_id TEXT, target_name TEXT, details TEXT
    );
  `, (error) => error ? reject(error) : resolve());
});

test.before(async () => {
  await createSchema();
  await run("INSERT INTO tables (id, table_number) VALUES (1, '1')");
  await run("INSERT INTO categories (id, name) VALUES (1, 'Mains')");
  await run(
    `INSERT INTO menu_items
      (id, name, description, category_id, price, is_available, is_promo, promo_affects_price, promo_discount_percent)
     VALUES (1, 'Ah Ma Curry', 'Curry dish', 1, 8, 1, 0, 0, NULL)`,
  );
  await run("INSERT INTO inventory_items (id, name, unit, usage_conversion, current_stock) VALUES (1, 'Tomatoes', 'kg', 1, 5)");
  await run("INSERT INTO menu_item_ingredients (menu_item_id, inventory_item_id, quantity_required) VALUES (1, 1, 1)");
});

test.beforeEach(async () => {
  await run("DELETE FROM order_items");
  await run("DELETE FROM orders");
  await run("DELETE FROM order_approval_requests");
  await run("DELETE FROM grand_archive_logs");
  await run("UPDATE inventory_items SET current_stock = 5 WHERE id = 1");
  await run(
    `INSERT INTO order_approval_requests (id, table_id, request_data, status)
     VALUES (1, 1, ?, 'pending')`,
    [JSON.stringify({ table_id: 1, items: [{ menu_item_id: 1, quantity: 200 }] })],
  );
});

test.after(async () => {
  await new Promise((resolve, reject) => memoryDb.close((error) => error ? reject(error) : resolve()));
});

test("exceptional orders require size-based staff confirmation even when stock is short", async () => {
  const orderData = {
    table_id: 1,
    items: [{ menu_item_id: 1, quantity: 200, notes: null, options: [] }],
  };
  const actor = { id: "cashier-7", name: "Rina" };

  await assert.rejects(
    orderController.createOrder(orderData, {
      approvalRequestId: 1,
      confirmationText: "",
      actor,
    }),
    (error) => {
      assert.equal(error.code, "ORDER_APPROVAL_CONFIRMATION_REQUIRED");
      assert.equal(error.statusCode, 409);
      assert.equal(error.details.requiredConfirmation, "APPROVE LARGE ORDER");
      return true;
    },
  );
  assert.equal((await get("SELECT COUNT(*) AS count FROM orders")).count, 0);
  assert.equal((await get("SELECT current_stock FROM inventory_items WHERE id = 1")).current_stock, 5);
  assert.equal((await get("SELECT status FROM order_approval_requests WHERE id = 1")).status, "pending");

  const result = await orderController.createOrder(orderData, {
    approvalRequestId: 1,
    confirmationText: "APPROVE LARGE ORDER",
    actor,
  });

  assert.equal(result.order.items[0].quantity, 200);
  assert.equal((await get("SELECT current_stock FROM inventory_items WHERE id = 1")).current_stock, -195);
  const deduction = await get("SELECT inventory_deduction_json FROM order_items WHERE order_id = ?", [result.order.id]);
  assert.deepEqual(JSON.parse(deduction.inventory_deduction_json), [{
    inventory_item_id: 1,
    name: "Tomatoes",
    amount_per_portion: 1,
  }]);
  const request = await get("SELECT status, order_id, reviewed_by_id, reviewed_by_name FROM order_approval_requests WHERE id = 1");
  assert.equal(request.status, "approved");
  assert.equal(request.order_id, result.order.id);
  assert.equal(request.reviewed_by_id, actor.id);
  assert.equal(request.reviewed_by_name, actor.name);
  const approvalLog = await get("SELECT actor_id, actor_name, details FROM grand_archive_logs WHERE action = 'LARGE_ORDER_APPROVED'");
  assert.equal(approvalLog.actor_id, actor.id);
  assert.equal(approvalLog.actor_name, actor.name);
  assert.equal(JSON.parse(approvalLog.details).approval_reason, "exceptional_order_size");
});

test("regular order succeeds with low ingredient stock but a manually sold-out item is rejected", async () => {
  const result = await orderController.createOrder({
    table_id: 1,
    items: [{ menu_item_id: 1, quantity: 10, notes: null, options: [] }],
  });
  assert.equal(result.order.items[0].quantity, 10);
  assert.equal((await get("SELECT current_stock FROM inventory_items WHERE id = 1")).current_stock, -5);

  await run("UPDATE menu_items SET is_available = 0 WHERE id = 1");
  await assert.rejects(
    orderController.createOrder({
      table_id: 1,
      items: [{ menu_item_id: 1, quantity: 1, notes: null, options: [] }],
    }),
    (error) => error.statusCode === 409 && /currently unavailable/.test(error.message),
  );
  assert.equal((await get("SELECT COUNT(*) AS count FROM orders")).count, 1);
});
