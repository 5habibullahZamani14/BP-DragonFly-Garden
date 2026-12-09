const assert = require("node:assert/strict");
const test = require("node:test");
const sqlite3 = require("sqlite3").verbose();
const { calculateBillFromCents } = require("../utils/billingMath");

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

const paymentController = require("./paymentController");
const run = (sql, params = []) => new Promise((resolve, reject) => {
  memoryDb.run(sql, params, function callback(error) {
    if (error) reject(error);
    else resolve(this);
  });
});
const get = (sql, params = []) => new Promise((resolve, reject) => {
  memoryDb.get(sql, params, (error, row) => error ? reject(error) : resolve(row));
});
const all = (sql, params = []) => new Promise((resolve, reject) => {
  memoryDb.all(sql, params, (error, rows) => error ? reject(error) : resolve(rows));
});

const createSchema = () => new Promise((resolve, reject) => {
  memoryDb.exec(`
    CREATE TABLE tables (id INTEGER PRIMARY KEY, table_number TEXT);
    CREATE TABLE menu_items (id INTEGER PRIMARY KEY, name TEXT, description TEXT);
    CREATE TABLE payment_methods (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT, table_id INTEGER, status TEXT, total_price REAL,
      vat_rate REAL, service_charge_rate REAL, billing_adjustment_cents INTEGER NOT NULL DEFAULT 0,
      payment_status TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      customer_archived_at TEXT, kitchen_archived_at TEXT, order_type TEXT, customer_name TEXT,
      customer_phone TEXT, collection_time TEXT, delivery_address TEXT, daily_ticket_number INTEGER,
      parent_order_id INTEGER
    );
    CREATE TABLE order_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER, menu_item_id INTEGER,
      quantity INTEGER, price_at_order_time REAL, notes TEXT, options_json TEXT,
      inventory_deduction_json TEXT
    );
    CREATE TABLE inventory_items (
      id INTEGER PRIMARY KEY, name TEXT, current_stock REAL
    );
    CREATE TABLE menu_item_ingredients (
      menu_item_id INTEGER, inventory_item_id INTEGER, quantity_required REAL
    );
    CREATE TABLE payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER, payment_method_id INTEGER,
      amount_paid REAL, payment_date TEXT DEFAULT CURRENT_TIMESTAMP, employee_id TEXT, employee_name TEXT
    );
    CREATE TABLE payment_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER, action TEXT, old_value TEXT,
      new_value TEXT, employee_id TEXT, employee_name TEXT
    );
    CREATE TABLE grand_archive_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT, category TEXT, action TEXT, actor_id TEXT, actor_name TEXT,
      target_id TEXT, target_name TEXT, details TEXT
    );
    CREATE TABLE archived_orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT, original_order_id INTEGER, table_id INTEGER,
      status TEXT, total_price REAL, vat_rate REAL, service_charge_rate REAL, payment_status TEXT,
      created_at TEXT, archived_at TEXT DEFAULT CURRENT_TIMESTAMP, daily_ticket_number INTEGER,
      parent_order_id INTEGER, billing_adjustment_cents INTEGER NOT NULL DEFAULT 0, order_data TEXT
    );
  `, (error) => error ? reject(error) : resolve());
});

const seedOrder = async ({
  items = [{ menuItemId: 1, quantity: 1, price: 10 }],
  status = "unpaid",
  serviceRate = 0,
  vatRate = 0,
  paid = 0,
  includeInventorySnapshot = true,
} = {}) => {
  const subtotal = items.reduce((sum, item) => sum + item.quantity * item.price, 0);
  const order = await run(
    `INSERT INTO orders
      (table_id, status, total_price, vat_rate, service_charge_rate, payment_status, order_type, daily_ticket_number)
     VALUES (1, 'ready', ?, ?, ?, ?, 'DINE_IN', 1)`,
    [subtotal, vatRate, serviceRate, status],
  );
  for (const item of items) {
    await run(
      `INSERT INTO order_items (
        order_id, menu_item_id, quantity, price_at_order_time, notes, options_json,
        inventory_deduction_json
       ) VALUES (?, ?, ?, ?, NULL, NULL, ?)`,
      [
        order.lastID,
        item.menuItemId,
        item.quantity,
        item.price,
        includeInventorySnapshot
          ? JSON.stringify([{
            inventory_item_id: 1,
            name: "Tomatoes",
            amount_per_portion: item.menuItemId === 1 ? 0.25 : 0.5,
          }])
          : null,
      ],
    );
  }
  if (paid > 0) {
    await run(
      `INSERT INTO payments (order_id, payment_method_id, amount_paid, employee_id, employee_name)
       VALUES (?, 1, ?, 'cashier-1', 'Cashier')`,
      [order.lastID, paid],
    );
  }
  return order.lastID;
};

test.before(async () => {
  await createSchema();
  await run(`INSERT INTO tables (id, table_number) VALUES (1, '1')`);
  await run(`INSERT INTO menu_items (id, name, description) VALUES (1, 'Dish A', ''), (2, 'Dish B', '')`);
  await run(`INSERT INTO payment_methods (id, name) VALUES (1, 'Cash')`);
  await run("INSERT INTO inventory_items (id, name, current_stock) VALUES (1, 'Tomatoes', 20)");
  await run("INSERT INTO menu_item_ingredients (menu_item_id, inventory_item_id, quantity_required) VALUES (1, 1, 0.25), (2, 1, 0.5)");
});

test.beforeEach(async () => {
  await run("DELETE FROM archived_orders");
  await run("DELETE FROM grand_archive_logs");
  await run("DELETE FROM payment_logs");
  await run("DELETE FROM payments");
  await run("DELETE FROM order_items");
  await run("DELETE FROM orders");
  await run("DELETE FROM sqlite_sequence");
  await run("DELETE FROM inventory_items");
  await run("INSERT INTO inventory_items (id, name, current_stock) VALUES (1, 'Tomatoes', 20)");
  paymentController.setBroadcast(null);
});

test.after(async () => {
  await new Promise((resolve, reject) => memoryDb.close((error) => error ? reject(error) : resolve()));
});

test("split payment records its charge once and leaves the correctly rounded remainder", async () => {
  const orderId = await seedOrder({
    items: [
      { menuItemId: 1, quantity: 1, price: 10.02 },
      { menuItemId: 2, quantity: 1, price: 10.03 },
    ],
    serviceRate: 0.1,
    vatRate: 0.06,
  });

  const result = await paymentController.splitPayment(orderId, {
    payment_method_id: 1,
    split_items: { 1: 1 },
    employee_id: "cashier-1",
    employee_name: "Cashier",
  });

  assert.equal(result.split_receipt.total_with_vat, 11.7);
  assert.equal(result.split_receipt.total_paid, 11.7);
  assert.equal(result.parent_order.total_price, 10.03);
  assert.equal(result.parent_order.total_with_vat, 11.7);
  assert.equal(result.parent_order.remaining, 11.7);
  assert.equal(result.parent_order.payments.length, 0);
  assert.equal(result.split_receipt.payments.length, 1);
  assert.equal((await all("SELECT order_id, amount_paid FROM payments")).length, 1);
});

test("split receipts preserve the original rounded total when shares would round down", async () => {
  const orderId = await seedOrder({
    items: [
      { menuItemId: 1, quantity: 1, price: 1 },
      { menuItemId: 2, quantity: 1, price: 4 },
    ],
    serviceRate: 0.1,
    vatRate: 0.06,
  });
  const originalBill = calculateBillFromCents(500, 0.1, 0.06).totalCents;
  const result = await paymentController.splitPayment(orderId, {
    payment_method_id: 1,
    split_items: { 1: 1 },
    employee_id: "cashier-1",
    employee_name: "Cashier",
  });

  assert.equal(
    Math.round((result.split_receipt.total_with_vat + result.parent_order.total_with_vat) * 100),
    originalBill,
  );
  assert.equal(result.parent_order.total_with_vat, 4.7);
  const settledParent = await paymentController.processPayment(orderId, {
    payment_method_id: 1,
    amount_paid: 4.7,
    employee_id: "cashier-1",
    employee_name: "Cashier",
  });
  assert.equal(settledParent.payment_status, "paid");
});

test("split receipt allocation preserves the original total when independent rounding would overcharge", async () => {
  const orderId = await seedOrder({
    items: [
      { menuItemId: 1, quantity: 1, price: 1.05 },
      { menuItemId: 2, quantity: 1, price: 3.97 },
    ],
    serviceRate: 0.1,
    vatRate: 0.06,
  });
  const originalBill = calculateBillFromCents(502, 0.1, 0.06).totalCents;
  const result = await paymentController.splitPayment(orderId, {
    payment_method_id: 1,
    split_items: { 1: 1 },
    employee_id: "cashier-1",
    employee_name: "Cashier",
  });

  assert.equal(
    Math.round((result.split_receipt.total_with_vat + result.parent_order.total_with_vat) * 100),
    originalBill,
  );
  assert.equal(result.parent_order.billing_adjustment_cents, -5);
});

test("split receipt ticket numbers include already archived tickets for today", async () => {
  const orderId = await seedOrder();
  await run(
    `INSERT INTO archived_orders
      (original_order_id, table_id, status, total_price, vat_rate, service_charge_rate,
       payment_status, created_at, daily_ticket_number, order_data)
     VALUES (999, 1, 'archived', 1, 0, 0, 'paid', datetime('now', 'localtime'), 40, '{}')`,
  );

  const result = await paymentController.splitPayment(orderId, {
    payment_method_id: 1,
    split_items: { 1: 1 },
    employee_id: "cashier-1",
    employee_name: "Cashier",
  });

  assert.equal(result.split_receipt.daily_ticket_number, 41);
});

test("split rejects an unknown item and rolls back without creating a receipt", async () => {
  const orderId = await seedOrder();

  await assert.rejects(
    paymentController.splitPayment(orderId, {
      payment_method_id: 1,
      split_items: { 999: 1 },
      employee_id: "cashier-1",
      employee_name: "Cashier",
    }),
    (error) => error.statusCode === 400,
  );

  assert.equal((await get("SELECT COUNT(*) AS count FROM orders")).count, 1);
  assert.equal((await get("SELECT COUNT(*) AS count FROM payments")).count, 0);
  assert.equal((await paymentController.fetchOrderWithPayments(orderId)).items.length, 1);
});

test("full payment settles against the rounded total and stores an exact cent amount", async () => {
  const orderId = await seedOrder({
    items: [{ menuItemId: 1, quantity: 1, price: 10.02 }],
    serviceRate: 0.1,
    vatRate: 0.06,
  });

  const order = await paymentController.processPayment(orderId, {
    payment_method_id: 1,
    amount_paid: 11.7,
    employee_id: "cashier-1",
    employee_name: "Cashier",
  });

  assert.equal(order.payment_status, "paid");
  assert.equal(order.total_paid, 11.7);
  assert.equal(order.remaining, 0);
  assert.equal((await get("SELECT amount_paid FROM payments WHERE order_id = ?", [orderId])).amount_paid, 11.7);
});

test("split rejects paid orders and changes that leave prior payment above the remainder", async () => {
  const paidOrderId = await seedOrder({ status: "paid", paid: 10 });
  await assert.rejects(
    paymentController.splitPayment(paidOrderId, {
      payment_method_id: 1,
      split_items: { 1: 1 },
      employee_id: "cashier-1",
      employee_name: "Cashier",
    }),
    (error) => error.statusCode === 400,
  );

  const partialOrderId = await seedOrder({
    items: [
      { menuItemId: 1, quantity: 1, price: 10.02 },
      { menuItemId: 2, quantity: 1, price: 10.03 },
    ],
    status: "partially_paid",
    serviceRate: 0.1,
    vatRate: 0.06,
    paid: 11.71,
  });
  const [partialOrderItem] = await all("SELECT id FROM order_items WHERE order_id = ? ORDER BY id", [partialOrderId]);
  await assert.rejects(
    paymentController.splitPayment(partialOrderId, {
      payment_method_id: 1,
      split_items: { [partialOrderItem.id]: 1 },
      employee_id: "cashier-1",
      employee_name: "Cashier",
    }),
    (error) => error.statusCode === 409,
  );
  assert.equal((await get("SELECT COUNT(*) AS count FROM orders")).count, 2);
  assert.equal((await get("SELECT COUNT(*) AS count FROM payments")).count, 2);
});

test("counter quantity changes recalculate totals and log the employee action", async () => {
  const orderId = await seedOrder({
    items: [
      { menuItemId: 1, quantity: 3, price: 10 },
      { menuItemId: 2, quantity: 1, price: 5 },
    ],
  });
  const [mainItem, secondItem] = await all("SELECT id FROM order_items ORDER BY id");
  const broadcastEvents = [];
  paymentController.setBroadcast((event) => { broadcastEvents.push(event); });

  const decremented = await paymentController.updateOrderItemQuantity(
    orderId,
    mainItem.id,
    2,
    { employee_id: "cashier-1", employee_name: "Cashier" },
  );
  assert.equal(decremented.total_price, 25);
  assert.equal(decremented.items.find((item) => item.id === mainItem.id).quantity, 2);
  assert.equal(broadcastEvents.find((event) => event.type === "ORDER_STATUS_UPDATE").payload.id, orderId);
  assert.equal(broadcastEvents.some((event) => event.type === "MENU_UPDATE"), true);

  const removed = await paymentController.updateOrderItemQuantity(
    orderId,
    secondItem.id,
    0,
    { employee_id: "cashier-1", employee_name: "Cashier" },
  );
  assert.equal(removed.total_price, 20);
  assert.equal(removed.items.length, 1);
  assert.equal((await get("SELECT COUNT(*) AS count FROM payment_logs WHERE action = 'order_item_quantity_updated'")).count, 2);
  assert.equal((await get("SELECT COUNT(*) AS count FROM grand_archive_logs WHERE action = 'ORDER_ITEM_QUANTITY_UPDATED'")).count, 2);
});

test("removing the final unpaid line cancels and preserves an archived order snapshot", async () => {
  const orderId = await seedOrder({ items: [{ menuItemId: 1, quantity: 2, price: 10 }] });
  const [item] = await all("SELECT id FROM order_items");

  const order = await paymentController.updateOrderItemQuantity(
    orderId,
    item.id,
    0,
    { employee_id: "cashier-1", employee_name: "Cashier" },
  );

  assert.equal(order.status, "cancelled");
  assert.equal(order.payment_status, "cancelled");
  assert.equal(order.items.length, 0);
  const archived = await get("SELECT status, payment_status, order_data FROM archived_orders WHERE original_order_id = ?", [orderId]);
  assert.equal(archived.status, "cancelled");
  assert.equal(archived.payment_status, "cancelled");
  assert.equal(JSON.parse(archived.order_data).items.length, 1);
});

test("item adjustment refuses to reduce the bill below payments already taken", async () => {
  const orderId = await seedOrder({
    items: [{ menuItemId: 1, quantity: 2, price: 10 }],
    status: "partially_paid",
    paid: 15,
  });
  const [item] = await all("SELECT id FROM order_items");

  await assert.rejects(
    paymentController.updateOrderItemQuantity(
      orderId,
      item.id,
      1,
      { employee_id: "cashier-1", employee_name: "Cashier" },
    ),
    (error) => error.statusCode === 409,
  );
  assert.equal((await paymentController.fetchOrderWithPayments(orderId)).items[0].quantity, 2);
});

test("partial quantity cancellation returns only the cancelled portions' ingredients", async () => {
  const orderId = await seedOrder({ items: [{ menuItemId: 1, quantity: 3, price: 10 }] });
  const [item] = await all("SELECT id FROM order_items");
  await run("UPDATE inventory_items SET current_stock = 19.25 WHERE id = 1");

  await paymentController.updateOrderItemQuantity(
    orderId,
    item.id,
    1,
    { employee_id: "cashier-1", employee_name: "Cashier" },
  );
  assert.equal((await get("SELECT current_stock FROM inventory_items WHERE id = 1")).current_stock, 19.75);
  assert.equal(JSON.parse((await get("SELECT details FROM grand_archive_logs WHERE action = 'RESTOCK'")).details).Cancelled_Quantity, 2);

  await paymentController.updateOrderItemQuantity(
    orderId,
    item.id,
    0,
    { employee_id: "cashier-1", employee_name: "Cashier" },
  );
  assert.equal((await get("SELECT current_stock FROM inventory_items WHERE id = 1")).current_stock, 20);
  await assert.rejects(
    paymentController.updateOrderItemQuantity(
      orderId,
      item.id,
      0,
      { employee_id: "cashier-1", employee_name: "Cashier" },
    ),
    (error) => error.statusCode === 400,
  );
  assert.equal((await get("SELECT current_stock FROM inventory_items WHERE id = 1")).current_stock, 20);
});

test("whole-order cancellation restores every line's ingredients and cannot be repeated", async () => {
  const orderId = await seedOrder({
    items: [
      { menuItemId: 1, quantity: 2, price: 10 },
      { menuItemId: 2, quantity: 1, price: 5 },
    ],
  });
  await run("UPDATE inventory_items SET current_stock = 19 WHERE id = 1");

  const result = await paymentController.cancelOrder(orderId, {
    employee_id: "cashier-1",
    employee_name: "Cashier",
  });
  assert.equal(result.inventoryRestored, true);
  assert.equal((await get("SELECT current_stock FROM inventory_items WHERE id = 1")).current_stock, 20);
  assert.equal((await get("SELECT status FROM orders WHERE id = ?", [orderId])).status, "cancelled");
  assert.equal((await get("SELECT COUNT(*) AS count FROM archived_orders WHERE original_order_id = ?", [orderId])).count, 1);
  assert.equal((await get("SELECT COUNT(*) AS count FROM grand_archive_logs WHERE action = 'RESTOCK'")).count, 2);
  await assert.rejects(
    paymentController.cancelOrder(orderId, { employee_id: "cashier-1", employee_name: "Cashier" }),
    (error) => error.statusCode === 400,
  );
  assert.equal((await get("SELECT current_stock FROM inventory_items WHERE id = 1")).current_stock, 20);
});

test("legacy unsplit orders recover exact per-portion usage from deduction audit logs", async () => {
  const orderId = await seedOrder({
    items: [{ menuItemId: 1, quantity: 3, price: 10 }],
    includeInventorySnapshot: false,
  });
  const [item] = await all("SELECT id FROM order_items");
  await run("UPDATE inventory_items SET current_stock = 19.25 WHERE id = 1");
  await run(
    `INSERT INTO grand_archive_logs (category, action, target_id, target_name, details)
     VALUES ('INVENTORY', 'DEDUCT', '1', 'Tomatoes', ?)`,
    [JSON.stringify({
      Deducted: 0.75,
      Ingredient: "Tomatoes",
      Recipe: "Dish A",
      Order: `#${orderId}`,
    })],
  );

  await paymentController.updateOrderItemQuantity(
    orderId,
    item.id,
    1,
    { employee_id: "cashier-1", employee_name: "Cashier" },
  );
  assert.equal((await get("SELECT current_stock FROM inventory_items WHERE id = 1")).current_stock, 19.75);
  const snapshot = await get("SELECT inventory_deduction_json FROM order_items WHERE id = ?", [item.id]);
  assert.equal(JSON.parse(snapshot.inventory_deduction_json)[0].amount_per_portion, 0.25);
});

test("ambiguous legacy ingredient history blocks cancellation without changing stock or order", async () => {
  const orderId = await seedOrder({
    items: [{ menuItemId: 1, quantity: 2, price: 10 }],
    includeInventorySnapshot: false,
  });
  const [item] = await all("SELECT id FROM order_items");

  await assert.rejects(
    paymentController.updateOrderItemQuantity(
      orderId,
      item.id,
      1,
      { employee_id: "cashier-1", employee_name: "Cashier" },
    ),
    (error) => error.statusCode === 409,
  );
  assert.equal((await get("SELECT current_stock FROM inventory_items WHERE id = 1")).current_stock, 20);
  assert.equal((await paymentController.fetchOrderWithPayments(orderId)).items[0].quantity, 2);
});
