const assert = require("node:assert/strict");
const test = require("node:test");
const sqlite3 = require("sqlite3").verbose();
const {
  MAX_FAILED_PIN_ATTEMPTS,
  PIN_LOCKOUT_MS,
  createEmployeePinAuth,
  hashEmployeePin,
  isValidEmployeePin,
} = require("./employeePinAuth");

const createHarness = async ({ pin = "482615", department = "Cashier", archived = 0 } = {}) => {
  const database = new sqlite3.Database(":memory:");
  const run = (sql, params = []) => new Promise((resolve, reject) => {
    database.run(sql, params, function callback(error) {
      if (error) reject(error);
      else resolve(this);
    });
  });
  const get = (sql, params = []) => new Promise((resolve, reject) => {
    database.get(sql, params, (error, row) => error ? reject(error) : resolve(row));
  });
  await new Promise((resolve, reject) => {
    database.exec(`
      CREATE TABLE employees (
      employee_id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      department TEXT,
      payment_counter_pin_hash TEXT,
      is_archived INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE employee_login_attempts (
        employee_id TEXT PRIMARY KEY,
        failed_attempts INTEGER NOT NULL DEFAULT 0,
        locked_until INTEGER,
        updated_at INTEGER NOT NULL
      );
    `, (error) => error ? reject(error) : resolve());
  });
  const pinHash = pin ? await hashEmployeePin(pin) : null;
  await run(
    `INSERT INTO employees
      (employee_id, name, department, payment_counter_pin_hash, is_archived)
     VALUES (?, ?, ?, ?, ?)`,
    ["E101", "Cashier Example", department, pinHash, archived]
  );
  let timestamp = 1_000_000;
  return {
    authenticate: createEmployeePinAuth({ get, run, now: () => timestamp }),
    close: () => new Promise((resolve, reject) => database.close((error) => error ? reject(error) : resolve())),
    get,
    setTime: (value) => { timestamp = value; },
  };
};

test("employee PINs require six digits and are stored as bcrypt hashes", async () => {
  assert.equal(isValidEmployeePin("482615"), true);
  assert.equal(isValidEmployeePin("48261"), false);
  assert.equal(isValidEmployeePin("48261a"), false);
  assert.equal(isValidEmployeePin(482615), false);

  const hash = await hashEmployeePin("482615");
  assert.notEqual(hash, "482615");
  assert.match(hash, /^\$2[aby]\$/);
});

test("payment-counter authentication requires the PIN, not the employee name", async () => {
  const harness = await createHarness();
  try {
    assert.deepEqual(await harness.authenticate.authenticate("E101", undefined), { status: "invalid" });
    assert.deepEqual(await harness.authenticate.authenticate("E101", "Cashier Example"), { status: "invalid" });
    assert.deepEqual(await harness.authenticate.authenticate("e101", "482615"), {
      status: "authenticated",
      employee: {
        employee_id: "E101",
        name: "Cashier Example",
        department: "Cashier",
      },
    });
  } finally {
    await harness.close();
  }
});

test("five failed PIN attempts cause a persistent cooldown, which expires cleanly", async () => {
  const harness = await createHarness();
  try {
    for (let attempt = 0; attempt < MAX_FAILED_PIN_ATTEMPTS - 1; attempt += 1) {
      assert.deepEqual(await harness.authenticate.authenticate("E101", "000000"), { status: "invalid" });
    }

    const locked = await harness.authenticate.authenticate("E101", "000000");
    assert.equal(locked.status, "locked");
    assert.equal(locked.retryAfterSeconds, PIN_LOCKOUT_MS / 1000);
    assert.equal((await harness.authenticate.authenticate("E101", "482615")).status, "locked");

    harness.setTime(1_000_000 + PIN_LOCKOUT_MS + 1);
    assert.equal((await harness.authenticate.authenticate("E101", "482615")).status, "authenticated");
    assert.equal(await harness.get("SELECT employee_id FROM employee_login_attempts WHERE employee_id = 'E101'"), undefined);
  } finally {
    await harness.close();
  }
});

test("archived, non-cashier, and not-yet-provisioned employees cannot authenticate", async () => {
  for (const options of [
    { archived: 1 },
    { department: "Waiter" },
    { pin: null },
  ]) {
    const harness = await createHarness(options);
    try {
      assert.equal((await harness.authenticate.authenticate("E101", "482615")).status, "invalid");
    } finally {
      await harness.close();
    }
  }
});
