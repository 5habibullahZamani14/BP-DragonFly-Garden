const assert = require("node:assert/strict");
const test = require("node:test");
const bcrypt = require("bcrypt");
const sqlite3 = require("sqlite3").verbose();

const memoryDb = new sqlite3.Database(":memory:");
const databaseModule = require.resolve("../database/db");
require.cache[databaseModule] = {
  id: databaseModule,
  filename: databaseModule,
  loaded: true,
  exports: {
    run: function run(...args) { return memoryDb.run(...args); },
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
const get = (sql, params = []) => new Promise((resolve, reject) => {
  memoryDb.get(sql, params, (error, row) => error ? reject(error) : resolve(row));
});
const createResponse = () => ({
  statusCode: 200,
  body: undefined,
  headers: {},
  status(code) {
    this.statusCode = code;
    return this;
  },
  json(body) {
    this.body = body;
    return this;
  },
  setHeader(name, value) {
    this.headers[name] = value;
  },
});

test.before(async () => {
  await new Promise((resolve, reject) => {
    memoryDb.exec(`
      CREATE TABLE employees (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        employee_id TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        department TEXT,
        salary REAL DEFAULT 0,
        bonuses REAL DEFAULT 0,
        shift_start TEXT,
        shift_end TEXT,
        employment_type TEXT,
        contact_info TEXT,
        payment_counter_pin_hash TEXT,
        hire_date DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        is_archived INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE employee_login_attempts (
        employee_id TEXT PRIMARY KEY NOT NULL,
        failed_attempts INTEGER NOT NULL DEFAULT 0,
        locked_until INTEGER,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE restaurant_settings (key TEXT PRIMARY KEY, value TEXT);
      CREATE TABLE grand_archive_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        category TEXT,
        action TEXT,
        actor_id TEXT,
        actor_name TEXT,
        target_id TEXT,
        target_name TEXT,
        details TEXT
      );
    `, (error) => error ? reject(error) : resolve());
  });
});

test.after(async () => {
  await new Promise((resolve, reject) => memoryDb.close((error) => error ? reject(error) : resolve()));
});

test("cashier creation requires a PIN and keeps its hash out of API responses and audit logs", async () => {
  let missingPinError;
  await managementController.createEmployee(
    { body: { name: "Cashier One", department: "Cashier" }, user: { id: "manager", name: "Manager" } },
    createResponse(),
    (error) => { missingPinError = error; }
  );
  assert.equal(missingPinError?.statusCode, 400);
  assert.equal(await get("SELECT id FROM employees"), undefined);

  const response = createResponse();
  await managementController.createEmployee(
    {
      body: { name: "Cashier One", department: "Cashier", payment_counter_pin: "482615" },
      user: { id: "manager", name: "Manager" },
    },
    response,
    (error) => { throw error; }
  );

  assert.equal(response.statusCode, 201);
  assert.equal(response.body.has_payment_counter_pin, 1);
  assert.equal(Object.hasOwn(response.body, "payment_counter_pin_hash"), false);
  const storedEmployee = await get("SELECT employee_id, payment_counter_pin_hash FROM employees");
  assert.notEqual(storedEmployee.payment_counter_pin_hash, "482615");
  assert.equal(await bcrypt.compare("482615", storedEmployee.payment_counter_pin_hash), true);

  const audit = await get("SELECT details FROM grand_archive_logs WHERE action = 'CREATE'");
  assert.equal(audit.details.includes(storedEmployee.payment_counter_pin_hash), false);
  assert.equal(JSON.parse(audit.details).payment_counter_pin_hash, undefined);

  const previousJwtSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = "test-only-signing-secret";
  try {
    const nameOnlyResponse = createResponse();
    await managementController.verifyEmployee(
      { body: { employee_id: storedEmployee.employee_id, name: "Cashier One" }, headers: {}, secure: false },
      nameOnlyResponse,
      (error) => { throw error; }
    );
    assert.equal(nameOnlyResponse.statusCode, 401);

    const loginResponse = createResponse();
    await managementController.verifyEmployee(
      { body: { employee_id: storedEmployee.employee_id, pin: "482615" }, headers: {}, secure: false },
      loginResponse,
      (error) => { throw error; }
    );
    assert.equal(loginResponse.body.success, true);
    assert.match(loginResponse.headers["Set-Cookie"], /HttpOnly/i);
    assert.equal(loginResponse.headers["Cache-Control"], "no-store");
    assert.ok(await get("SELECT value FROM restaurant_settings WHERE key = 'payment_counter_session'"));
  } finally {
    if (previousJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousJwtSecret;
  }
});

test("employee directory and PIN reset responses never include the stored hash", async () => {
  const employee = await get("SELECT id, employee_id FROM employees");
  const listResponse = createResponse();
  await managementController.getEmployees({ query: {} }, listResponse, (error) => { throw error; });
  assert.equal(listResponse.body[0].has_payment_counter_pin, 1);
  assert.equal(Object.hasOwn(listResponse.body[0], "payment_counter_pin_hash"), false);

  await run(
    "INSERT INTO employee_login_attempts (employee_id, failed_attempts, locked_until, updated_at) VALUES (?, 5, ?, ?)",
    [employee.employee_id, Date.now() + 60_000, Date.now()]
  );
  const updateResponse = createResponse();
  await managementController.updateEmployee(
    {
      params: { id: String(employee.id) },
      body: { payment_counter_pin: "135790" },
      user: { id: "manager", name: "Manager" },
    },
    updateResponse,
    (error) => { throw error; }
  );

  assert.equal(updateResponse.body.has_payment_counter_pin, 1);
  assert.equal(Object.hasOwn(updateResponse.body, "payment_counter_pin_hash"), false);
  const updatedHash = (await get("SELECT payment_counter_pin_hash FROM employees WHERE id = ?", [employee.id])).payment_counter_pin_hash;
  assert.equal(await bcrypt.compare("135790", updatedHash), true);
  assert.equal(await get("SELECT employee_id FROM employee_login_attempts WHERE employee_id = ?", [employee.employee_id]), undefined);
  assert.equal(await get("SELECT key FROM restaurant_settings WHERE key = 'payment_counter_session'"), undefined);
});
