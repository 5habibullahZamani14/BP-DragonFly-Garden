const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

test("database initialization awaits the selected database and runs migrations there", () => {
  const tempDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "dragonfly-database-init-test-"));
  const databasePath = path.join(tempDirectory, "migration-copy.sqlite");
  const dbModulePath = path.join(__dirname, "db.js");
  const initializationModulePath = path.join(__dirname, "init.js");
  const script = [
    `const db = require(${JSON.stringify(dbModulePath)});`,
    `const initializeDatabase = require(${JSON.stringify(initializationModulePath)});`,
    "(async () => {",
    "  if (db.dbPath !== process.env.DRAGONFLY_DATABASE_PATH) throw new Error('test database path was ignored');",
    "  await db.ready;",
    "  await new Promise((resolve, reject) => db.run(\"CREATE TABLE patterns (id INTEGER PRIMARY KEY, name TEXT NOT NULL, image_url TEXT NOT NULL)\", (error) => error ? reject(error) : resolve()));",
    "  await new Promise((resolve, reject) => db.run(\"CREATE TABLE employees (id INTEGER PRIMARY KEY, employee_id TEXT NOT NULL UNIQUE, name TEXT NOT NULL, department TEXT, salary REAL DEFAULT 0, bonuses REAL DEFAULT 0, shift_start TEXT, shift_end TEXT, employment_type TEXT, contact_info TEXT, hire_date DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, is_archived INTEGER NOT NULL DEFAULT 0)\", (error) => error ? reject(error) : resolve()));",
    "  await new Promise((resolve, reject) => db.run(\"INSERT INTO employees (employee_id, name) VALUES ('legacy-cashier', 'Legacy Cashier')\", (error) => error ? reject(error) : resolve()));",
    "  await initializeDatabase();",
    "  const ready = await new Promise((resolve, reject) => db.get(\"SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'orders'\", (error, row) => error ? reject(error) : resolve(row)));",
    "  if (!ready) throw new Error('schema was not created');",
    "  const columns = await new Promise((resolve, reject) => db.all(\"PRAGMA table_info(employees)\", (error, rows) => error ? reject(error) : resolve(rows)));",
    "  if (!columns.some((column) => column.name === 'payment_counter_pin_hash')) throw new Error('employee PIN migration was not applied');",
    "  const legacyEmployee = await new Promise((resolve, reject) => db.get(\"SELECT name, payment_counter_pin_hash FROM employees WHERE employee_id = 'legacy-cashier'\", (error, row) => error ? reject(error) : resolve(row)));",
    "  if (legacyEmployee.name !== 'Legacy Cashier' || legacyEmployee.payment_counter_pin_hash !== null) throw new Error('legacy employee was not preserved by the PIN migration');",
    "  const attemptsTable = await new Promise((resolve, reject) => db.get(\"SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'employee_login_attempts'\", (error, row) => error ? reject(error) : resolve(row)));",
    "  if (!attemptsTable) throw new Error('employee login lockout table was not created');",
    "  await db.close();",
    "})().catch(async (error) => { console.error(error); await db.close(); process.exitCode = 1; });",
  ].join("\n");

  try {
    const result = spawnSync(process.execPath, ["-e", script], {
      env: { ...process.env, DRAGONFLY_DATABASE_PATH: databasePath },
      encoding: "utf8",
      timeout: 30_000,
      windowsHide: true,
    });

    assert.equal(result.error, undefined, result.error?.message);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.equal(fs.existsSync(databasePath), true);
  } finally {
    fs.rmSync(tempDirectory, { recursive: true, force: true });
  }
});
