const bcrypt = require("bcrypt");
const crypto = require("node:crypto");
const { deriveEmployeeJwtRole } = require("../utils/employeeRole");

const EMPLOYEE_PIN_LENGTH = 6;
const EMPLOYEE_PIN_HASH_ROUNDS = 12;
const MAX_FAILED_PIN_ATTEMPTS = 5;
const PIN_LOCKOUT_MS = 15 * 60 * 1000;
const DUMMY_PIN_HASH = bcrypt.hash(crypto.randomBytes(32).toString("hex"), EMPLOYEE_PIN_HASH_ROUNDS);

const isValidEmployeePin = (pin) =>
  typeof pin === "string" && new RegExp(`^\\d{${EMPLOYEE_PIN_LENGTH}}$`).test(pin);

const hashEmployeePin = async (pin) => {
  if (!isValidEmployeePin(pin)) {
    throw new TypeError(`Employee PIN must be exactly ${EMPLOYEE_PIN_LENGTH} digits.`);
  }
  return bcrypt.hash(pin, EMPLOYEE_PIN_HASH_ROUNDS);
};

const createEmployeePinAuth = ({ get, run, now = Date.now }) => {
  if (typeof get !== "function" || typeof run !== "function") {
    throw new TypeError("Employee PIN authentication requires database get and run functions.");
  }

  const recordFailedAttempt = async (employeeId, timestamp) => {
    await run(
      `INSERT INTO employee_login_attempts (employee_id, failed_attempts, locked_until, updated_at)
       VALUES (?, 1, NULL, ?)
       ON CONFLICT(employee_id) DO UPDATE SET
         failed_attempts = CASE
           WHEN employee_login_attempts.locked_until IS NOT NULL
             AND employee_login_attempts.locked_until <= excluded.updated_at THEN 1
           ELSE employee_login_attempts.failed_attempts + 1
         END,
         locked_until = CASE
           WHEN CASE
             WHEN employee_login_attempts.locked_until IS NOT NULL
               AND employee_login_attempts.locked_until <= excluded.updated_at THEN 1
             ELSE employee_login_attempts.failed_attempts + 1
           END >= ? THEN excluded.updated_at + ?
           ELSE NULL
         END,
         updated_at = excluded.updated_at`,
      [employeeId, timestamp, MAX_FAILED_PIN_ATTEMPTS, PIN_LOCKOUT_MS]
    );
    return get(
      "SELECT locked_until FROM employee_login_attempts WHERE employee_id = ?",
      [employeeId]
    );
  };

  const authenticate = async (employeeId, pin) => {
    if (
      typeof employeeId !== "string" ||
      employeeId.trim().length === 0 ||
      employeeId.length > 64 ||
      !isValidEmployeePin(pin)
    ) {
      return { status: "invalid" };
    }

    const employee = await get(
      `SELECT employee_id, name, department, payment_counter_pin_hash
       FROM employees
       WHERE UPPER(employee_id) = ? AND is_archived = 0`,
      [employeeId.trim().toUpperCase()]
    );

    if (!employee || deriveEmployeeJwtRole(employee.department) !== "payment_counter") {
      await bcrypt.compare(pin, await DUMMY_PIN_HASH);
      return { status: "invalid" };
    }

    const timestamp = now();
    const attempts = await get(
      "SELECT failed_attempts, locked_until FROM employee_login_attempts WHERE employee_id = ?",
      [employee.employee_id]
    );

    if (attempts?.locked_until > timestamp) {
      return {
        status: "locked",
        retryAfterSeconds: Math.ceil((attempts.locked_until - timestamp) / 1000),
      };
    }
    if (attempts?.locked_until != null) {
      await run("DELETE FROM employee_login_attempts WHERE employee_id = ?", [employee.employee_id]);
    }

    const matches = employee.payment_counter_pin_hash
      ? await bcrypt.compare(pin, employee.payment_counter_pin_hash)
      : (await bcrypt.compare(pin, await DUMMY_PIN_HASH), false);

    if (!matches) {
      const updatedAttempts = await recordFailedAttempt(employee.employee_id, timestamp);
      if (updatedAttempts?.locked_until > timestamp) {
        return {
          status: "locked",
          retryAfterSeconds: Math.ceil((updatedAttempts.locked_until - timestamp) / 1000),
        };
      }
      return { status: "invalid" };
    }

    await run("DELETE FROM employee_login_attempts WHERE employee_id = ?", [employee.employee_id]);
    return {
      status: "authenticated",
      employee: {
        employee_id: employee.employee_id,
        name: employee.name,
        department: employee.department,
      },
    };
  };

  return { authenticate };
};

module.exports = {
  EMPLOYEE_PIN_LENGTH,
  MAX_FAILED_PIN_ATTEMPTS,
  PIN_LOCKOUT_MS,
  createEmployeePinAuth,
  hashEmployeePin,
  isValidEmployeePin,
};
