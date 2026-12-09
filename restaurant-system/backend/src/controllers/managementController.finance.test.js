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

const managementController = require("./managementController");
const run = (sql, params = []) => new Promise((resolve, reject) => {
  memoryDb.run(sql, params, function callback(error) {
    if (error) reject(error);
    else resolve(this);
  });
});
const all = (sql, params = []) => new Promise((resolve, reject) => {
  memoryDb.all(sql, params, (error, rows) => error ? reject(error) : resolve(rows));
});

const invoke = (handler, req) => new Promise((resolve, reject) => {
  const res = {
    statusCode: 200,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      resolve({ statusCode: this.statusCode, body });
    },
  };
  handler(req, res, reject);
});

const createSchema = () => new Promise((resolve, reject) => {
  memoryDb.exec(`
    CREATE TABLE orders (
      id INTEGER PRIMARY KEY, total_price REAL, order_type TEXT, table_id INTEGER,
      parent_order_id INTEGER, created_at TEXT, status TEXT, payment_status TEXT
    );
    CREATE TABLE archived_orders (
      id INTEGER PRIMARY KEY, original_order_id INTEGER, table_id INTEGER, status TEXT,
      total_price REAL, parent_order_id INTEGER, created_at TEXT, payment_status TEXT, order_data TEXT
    );
    CREATE TABLE menu_items (id INTEGER PRIMARY KEY, name TEXT, price REAL, type TEXT);
    CREATE TABLE order_items (
      id INTEGER PRIMARY KEY, order_id INTEGER, menu_item_id INTEGER, quantity INTEGER,
      price_at_order_time REAL
    );
    CREATE TABLE menu_item_ingredients (
      menu_item_id INTEGER, inventory_item_id INTEGER, quantity_required REAL
    );
    CREATE TABLE inventory_items (
      id INTEGER PRIMARY KEY, name TEXT, unit_cost REAL, current_stock REAL, max_stock REAL,
      unit TEXT, low_stock_threshold_percent REAL
    );
    CREATE TABLE customer_feedback (
      rating_staff INTEGER, rating_app INTEGER, rating_cleanliness INTEGER,
      rating_food INTEGER, rating_atmosphere INTEGER, rating_value INTEGER,
      created_at TEXT, order_id INTEGER
    );
    CREATE TABLE staff_assistance_requests (table_id INTEGER, requested_at TEXT);
    CREATE TABLE finance_expenses (
      id INTEGER PRIMARY KEY AUTOINCREMENT, expense_date TEXT, category TEXT,
      description TEXT, amount_cents INTEGER, obligation_payment_id INTEGER,
      created_by_id TEXT, created_by_name TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE finance_obligations (
      id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, category TEXT, amount_cents INTEGER,
      amount_is_estimate INTEGER, due_date TEXT, due_day INTEGER, cadence TEXT,
      reminder_days_before INTEGER, enabled INTEGER, reminders_enabled INTEGER,
      forecast_enabled INTEGER, notes TEXT, completed_at TEXT, created_by_id TEXT,
      created_by_name TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE finance_obligation_payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT, obligation_id INTEGER, scheduled_due_date TEXT,
      paid_date TEXT, amount_cents INTEGER, expense_id INTEGER, created_by_id TEXT,
      created_by_name TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE grand_archive_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT, timestamp TEXT DEFAULT CURRENT_TIMESTAMP,
      category TEXT, action TEXT, actor_id TEXT, actor_name TEXT, target_id TEXT,
      target_name TEXT, details TEXT
    );
  `, (error) => error ? reject(error) : resolve());
});

test.before(async () => {
  await createSchema();
  await run("INSERT INTO menu_items (id, name, price, type) VALUES (1, 'Garden Bowl', 12, 'food')");
  await run("INSERT INTO inventory_items (id, name, unit_cost, current_stock, max_stock, unit, low_stock_threshold_percent) VALUES (1, 'Rice', 4, 20, 40, 'kg', 20)");
  await run("INSERT INTO menu_item_ingredients (menu_item_id, inventory_item_id, quantity_required) VALUES (1, 1, 1)");
});

test.beforeEach(async () => {
  await run("DELETE FROM orders");
  await run("DELETE FROM archived_orders");
  await run("DELETE FROM order_items");
  await run("DELETE FROM finance_obligation_payments");
  await run("DELETE FROM finance_obligations");
  await run("DELETE FROM finance_expenses");
  await run("DELETE FROM grand_archive_logs");
  await run("DELETE FROM sqlite_sequence");
  await run("INSERT INTO orders (id, total_price, order_type, table_id, created_at, status, payment_status) VALUES (1, 10, 'DINE_IN', 1, '2026-12-09 12:00:00', 'ready', 'paid'), (2, 1, 'DINE_IN', 1, '2026-12-09 12:00:00', 'ready', 'unpaid')");
  await run("INSERT INTO order_items (id, order_id, menu_item_id, quantity, price_at_order_time) VALUES (1, 1, 1, 1, 10), (2, 2, 1, 100, 1)");
  await run(
    `INSERT INTO archived_orders (original_order_id, table_id, status, total_price, created_at, payment_status, order_data)
     VALUES (3, 2, 'ready', 24, '2026-12-08 12:00:00', 'paid', ?)`,
    [JSON.stringify({
      id: 3,
      table_id: 2,
      created_at: "2026-12-08 12:00:00",
      total_price: 24,
      order_type: "TAKEAWAY",
      payment_status: "paid",
      items: [{ menu_item_id: 1, quantity: 2, price_at_order_time: 12 }],
    })],
  );
});

test.after(async () => {
  await new Promise((resolve, reject) => memoryDb.close((error) => error ? reject(error) : resolve()));
});

test("finance data includes archived paid orders and excludes unpaid live items", async () => {
  const { body } = await invoke(managementController.getFinanceData, {});

  assert.deepEqual(body.orders.map((order) => order.id).sort(), [1, 3]);
  assert.equal(body.order_items.length, 2);
  assert.equal(body.order_items.find((item) => item.order_id === 3).type, "food");
  assert.equal(body.items[0].total_sold, 3);
});

test("expense entries are validated, persisted in cents, and audited", async () => {
  const { statusCode, body } = await invoke(managementController.createFinanceExpense, {
    user: { id: "manager-1", name: "Manager" },
    body: {
      expense_date: "2026-12-09",
      category: "utilities",
      description: "Electricity bill",
      amount: 123.45,
    },
  });

  assert.equal(statusCode, 201);
  assert.equal(body.amount_cents, 12345);
  const logs = await all("SELECT action, actor_id, details FROM grand_archive_logs");
  assert.equal(logs[0].action, "EXPENSE_RECORDED");
  assert.equal(logs[0].actor_id, "manager-1");

  const finance = await invoke(managementController.getFinanceData, {});
  assert.equal(finance.body.expenses[0].amount, 123.45);
});

test("invalid expense amounts do not create an expense or an audit record", async () => {
  const errors = [];
  await invoke(managementController.createFinanceExpense, {
    user: { id: "manager-1", name: "Manager" },
    body: {
      expense_date: "2026-12-09",
      category: "rent",
      description: "Invalid precision",
      amount: 10.001,
    },
  }).then(() => assert.fail("Expected validation to reject the expense"))
    .catch((error) => errors.push(error));

  assert.equal(errors[0].statusCode, 400);
  assert.equal((await all("SELECT id FROM finance_expenses")).length, 0);
  assert.equal((await all("SELECT id FROM grand_archive_logs")).length, 0);
});

test("deleting an expense keeps a Grand Archive record of the removed amount", async () => {
  const created = await invoke(managementController.createFinanceExpense, {
    user: { id: "manager-1", name: "Manager" },
    body: {
      expense_date: "2026-12-09",
      category: "supplies",
      description: "Paper rolls",
      amount: 20,
    },
  });
  await invoke(managementController.deleteFinanceExpense, {
    user: { id: "manager-1", name: "Manager" },
    params: { id: String(created.body.id) },
  });

  assert.equal((await all("SELECT id FROM finance_expenses")).length, 0);
  const deletedLog = (await all("SELECT action, details FROM grand_archive_logs WHERE action = 'EXPENSE_DELETED'"))[0];
  assert.equal(deletedLog.action, "EXPENSE_DELETED");
  assert.equal(JSON.parse(deletedLog.details).amount, 20);
});

const obligationInput = (overrides = {}) => ({
  name: "Electricity",
  category: "electricity",
  amount: 180,
  amount_is_estimate: true,
  due_date: "2027-01-31",
  cadence: "monthly",
  reminder_days_before: 7,
  enabled: true,
  reminders_enabled: true,
  forecast_enabled: true,
  notes: "",
  ...overrides,
});

test("obligations validate, persist, and appear in due-reminder data only when enabled", async () => {
  const created = await invoke(managementController.createFinanceObligation, {
    user: { id: "manager-1", name: "Manager" },
    body: obligationInput(),
  });
  assert.equal(created.statusCode, 201);

  const finance = await invoke(managementController.getFinanceData, {});
  assert.equal(finance.body.obligations[0].name, "Electricity");
  assert.equal(finance.body.obligations[0].amount_is_estimate, true);

  await invoke(managementController.updateFinanceObligation, {
    user: { id: "manager-1", name: "Manager" },
    params: { id: String(created.body.id) },
    body: { reminders_enabled: false, forecast_enabled: false },
  });
  const reminders = await invoke(managementController.getFinanceObligationReminders, {});
  assert.deepEqual(reminders.body.obligations, []);

  const disabled = await invoke(managementController.getFinanceData, {});
  assert.equal(disabled.body.obligations[0].reminders_enabled, false);
  assert.equal(disabled.body.obligations[0].forecast_enabled, false);
});

test("recording a recurring obligation payment creates an expense and advances anchored due dates", async () => {
  const created = await invoke(managementController.createFinanceObligation, {
    user: { id: "manager-1", name: "Manager" },
    body: obligationInput({ due_date: "2027-01-31", amount: 180 }),
  });
  const id = created.body.id;

  const firstPayment = await invoke(managementController.payFinanceObligation, {
    user: { id: "manager-1", name: "Manager" },
    params: { id: String(id) },
    body: { amount: 175.5 },
  });
  assert.equal(firstPayment.statusCode, 201);
  let finance = await invoke(managementController.getFinanceData, {});
  assert.equal(finance.body.obligations[0].due_date, "2027-02-28");
  assert.equal(finance.body.obligations[0].due_day, 31);
  assert.equal(finance.body.expenses[0].amount_cents, 17550);
  assert.ok(finance.body.expenses[0].obligation_payment_id);

  await invoke(managementController.updateFinanceObligation, {
    user: { id: "manager-1", name: "Manager" },
    params: { id: String(id) },
    body: { due_date: "2027-02-28", reminders_enabled: false },
  });
  await invoke(managementController.payFinanceObligation, {
    user: { id: "manager-1", name: "Manager" },
    params: { id: String(id) },
    body: { amount: 180 },
  });
  finance = await invoke(managementController.getFinanceData, {});
  assert.equal(finance.body.obligations[0].due_date, "2027-03-31");
  assert.equal((await all("SELECT action FROM grand_archive_logs WHERE action = 'OBLIGATION_PAID'")).length, 2);
});

test("quarterly and yearly payments advance on their schedule while preserving the due day", async () => {
  for (const { cadence, expectedDate } of [
    { cadence: "quarterly", expectedDate: "2027-04-30" },
    { cadence: "yearly", expectedDate: "2028-01-31" },
  ]) {
    const created = await invoke(managementController.createFinanceObligation, {
      user: { id: "manager-1", name: "Manager" },
      body: obligationInput({ due_date: "2027-01-31", cadence }),
    });
    await invoke(managementController.payFinanceObligation, {
      user: { id: "manager-1", name: "Manager" },
      params: { id: String(created.body.id) },
      body: { amount: 180 },
    });

    const [obligation] = await all("SELECT due_date FROM finance_obligations WHERE id = ?", [created.body.id]);
    assert.equal(obligation.due_date, expectedDate);
  }
});

test("reversing the latest obligation expense restores its due date and retains audit history", async () => {
  const created = await invoke(managementController.createFinanceObligation, {
    user: { id: "manager-1", name: "Manager" },
    body: obligationInput({ cadence: "quarterly" }),
  });
  await invoke(managementController.payFinanceObligation, {
    user: { id: "manager-1", name: "Manager" },
    params: { id: String(created.body.id) },
    body: { amount: 180 },
  });
  const finance = await invoke(managementController.getFinanceData, {});
  const generatedExpense = finance.body.expenses[0];
  await invoke(managementController.deleteFinanceExpense, {
    user: { id: "manager-1", name: "Manager" },
    params: { id: String(generatedExpense.id) },
  });

  const afterUndo = await invoke(managementController.getFinanceData, {});
  assert.equal(afterUndo.body.obligations[0].due_date, "2027-01-31");
  assert.equal(afterUndo.body.expenses.length, 0);
  assert.equal((await all("SELECT action FROM grand_archive_logs WHERE action = 'OBLIGATION_PAYMENT_REVERSED'")).length, 1);
});

test("paying a one-time obligation completes it and blocks duplicate payment", async () => {
  const created = await invoke(managementController.createFinanceObligation, {
    user: { id: "manager-1", name: "Manager" },
    body: obligationInput({ cadence: "once", due_date: "2026-12-31" }),
  });
  await invoke(managementController.payFinanceObligation, {
    user: { id: "manager-1", name: "Manager" },
    params: { id: String(created.body.id) },
    body: { amount: 120 },
  });

  const finance = await invoke(managementController.getFinanceData, {});
  assert.ok(finance.body.obligations[0].completed_at);
  assert.deepEqual((await invoke(managementController.getFinanceObligationReminders, {})).body.obligations, []);
  await assert.rejects(
    invoke(managementController.payFinanceObligation, {
      user: { id: "manager-1", name: "Manager" },
      params: { id: String(created.body.id) },
      body: { amount: 120 },
    }),
    (error) => error.statusCode === 409,
  );
});
