/*
 * managementController.js — Business logic for the manager dashboard.
 *
 * This is the largest controller in the backend. It handles six distinct
 * feature areas: activity logging, system settings, employee management,
 * inventory and recipe management, manager authentication, and password
 * reset by email.
 *
 * Key design decisions:
 *   - Manager credentials are stored in the restaurant_settings table under
 *     the key "manager_profile" as a JSON blob. This avoids a separate users
 *     table and keeps the profile editable through the dashboard without any
 *     schema migrations.
 *   - The DEFAULT_MANAGER object is used as a fallback before the manager
 *     has saved a custom profile. These defaults should be changed on first login.
 *   - The Resend email client is lazy-initialised (getResend) so a missing
 *     API key does not crash the server — the email feature simply becomes
 *     unavailable and returns a 503 with a clear message.
 *   - The sendResetEmail function returns a generic success response for
 *     unregistered addresses to prevent email enumeration, while exposing
 *     configuration or provider failures for a matching address.
 *   - The createLog helper is exported so controllers outside this file
 *     (e.g. tableController) can log to grand_archive_logs using the same
 *     interface without duplicating the INSERT statement.
 */

const db = require("../database/db");
const { createHttpError } = require("../middleware/validation");
const jwt = require("jsonwebtoken");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const os = require("os");
const { spawnSync } = require("child_process");
const {
  setAuthCookie,
  PAYMENT_COUNTER_SESSION_MAX_AGE_SECONDS,
} = require("../middleware/authCookies");
const { deriveEmployeeJwtRole } = require("../utils/employeeRole");
const { listCloudBackups, downloadCloudBackup } = require("../services/cloudBackupService");
const { redactText } = require("../middleware/secretRedaction");
const {
  createSanitizedUpdateEnvironment,
  createSystemUpdateService,
} = require("../services/systemUpdateService");
const {
  enterUpdateMaintenance,
  leaveUpdateMaintenance,
  markUpdateRestartRequired,
} = require("../services/updateMaintenance");
const { ensureSystemTables } = require("../utils/systemTables");
const {
  validateManagerPassword,
  hashManagerPassword,
  verifyManagerCredentials,
} = require("../utils/managerPassword");
const { revokeStoredEmployeeSession } = require("../services/sessionRevocation");
const {
  createEmployeePinAuth,
  hashEmployeePin,
  isValidEmployeePin,
} = require("../services/employeePinAuth");

const redactUpdateError = (value) => redactText(value)
  .replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^/@\s]+@/gi, "$1[REDACTED]@");
const {
  RESET_CONFIRMATION_SENTENCE,
  getResetCategoryOptions,
  getResetCategoryByKey,
} = require("../utils/dataReset");

const backupsDir = path.join(__dirname, "../../full-manual-backup");
const backendRoot = path.resolve(__dirname, "../../..");
const repoRoot = path.resolve(__dirname, "../../../..");
const updateBranch = process.env.UPDATE_BRANCH || "main";
const tmpDir = path.join(__dirname, "../../tmp");
const versionFile = path.join(__dirname, "../../version.json");
let systemUpdateService = null;
const validateStagedDatabaseMigration = async (stagingRoot) => {
  const verificationDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "dragonfly-update-migration-"));
  const databasePath = path.join(verificationDirectory, "database.sqlite");
  try {
    if (process.platform !== "win32") fs.chmodSync(verificationDirectory, 0o700);
    const checkpoint = await get("PRAGMA wal_checkpoint(TRUNCATE)");
    if (!checkpoint || checkpoint.busy !== 0) {
      throw new Error("The live database could not be checkpointed safely for migration validation.");
    }

    const liveDatabasePath = require("../database/db").dbPath;
    if (!fs.existsSync(liveDatabasePath) || fs.statSync(liveDatabasePath).size === 0) {
      throw new Error("The live database file is unavailable for migration validation.");
    }
    fs.copyFileSync(liveDatabasePath, databasePath);
    if (process.platform !== "win32") fs.chmodSync(databasePath, 0o600);

    const backendDirectory = path.join(stagingRoot, "restaurant-system", "backend");
    const migrationScript = [
      'const db = require("./src/database/db");',
      'const initializeDatabase = require("./src/database/init");',
      '(async () => {',
      '  try { await db.ready; await initializeDatabase(); }',
      '  finally { await db.close(); }',
      '})().catch((error) => { console.error(error && error.message ? error.message : error); process.exitCode = 1; });',
    ].join("\n");
    const env = {
      ...createSanitizedUpdateEnvironment("", ""),
      DRAGONFLY_DATABASE_PATH: databasePath,
    };
    const validation = spawnSync(process.execPath, ["-e", migrationScript], {
      cwd: backendDirectory,
      env,
      encoding: "utf8",
      timeout: 15 * 60 * 1000,
      maxBuffer: 16 * 1024 * 1024,
      windowsHide: true,
    });
    if (validation.error || validation.status !== 0) {
      const details = redactUpdateError(validation.stderr || validation.stdout || validation.error?.message || "Unknown migration validation error").slice(-2000);
      throw new Error(`Staged database migration validation failed: ${details}`);
    }
  } finally {
    fs.rmSync(verificationDirectory, { recursive: true, force: true });
  }
};
const getSystemUpdatePreflight = async () => {
  const activeOrders = await get(
    `SELECT COUNT(*) AS count
     FROM orders
     WHERE payment_status IN ('unpaid', 'partially_paid')
        OR (status IN ('queue', 'preparing', 'ready') AND customer_archived_at IS NULL)`
  );
  const reasons = [];
  if (activeOrders.count > 0) {
    reasons.push(`${activeOrders.count} active or unpaid order(s) must be completed before updating.`);
  }
  const encryptionKey = Buffer.from(process.env.BACKUP_ENC_KEY || "", "base64");
  if (encryptionKey.length !== 32) {
    reasons.push("A valid BACKUP_ENC_KEY is required to create a protected pre-update backup.");
  }
  const tarCheck = spawnSync("tar", ["--version"], { stdio: "ignore", timeout: 5000 });
  if (tarCheck.error || tarCheck.status !== 0) {
    reasons.push("The tar utility required to create and verify a complete backup is unavailable.");
  }
  return {
    eligible: reasons.length === 0,
    active_order_count: activeOrders.count,
    encrypted_backup_available: encryptionKey.length === 32,
    reasons,
  };
};
const createVerifiedUpdateBackup = async () => {
  const preflight = await getSystemUpdatePreflight();
  if (!preflight.eligible) {
    throw new Error(preflight.reasons.join(" "));
  }

  const checkpoint = await get("PRAGMA wal_checkpoint(TRUNCATE)");
  if (!checkpoint || checkpoint.busy !== 0) {
    throw new Error("The live database could not be checkpointed safely before backup.");
  }
  const { createLocalBackupOnly, decryptFile } = require("../services/cloudBackupService");
  const backupPath = await createLocalBackupOnly(backupsDir);
  if (!backupPath || !fs.existsSync(backupPath)) {
    throw new Error("The pre-update backup was not created.");
  }

  const verificationDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "dragonfly-update-backup-"));
  const decryptedArchivePath = path.join(verificationDirectory, "backup.tar.gz");
  try {
    if (process.platform !== "win32") fs.chmodSync(verificationDirectory, 0o700);
    decryptFile(backupPath, decryptedArchivePath, process.env.BACKUP_ENC_KEY);
    const archiveListing = spawnSync("tar", ["-tzf", decryptedArchivePath], {
      encoding: "utf8",
      timeout: 120_000,
      maxBuffer: 16 * 1024 * 1024,
      windowsHide: true,
    });
    if (archiveListing.error || archiveListing.status !== 0) {
      throw new Error("The pre-update backup archive failed its integrity check.");
    }
    if (!archiveListing.stdout.split(/\r?\n/).some((entry) => /(?:^|\/)database\.sqlite$/.test(entry.replace(/\\/g, "/")))) {
      throw new Error("The verified pre-update archive does not contain the restaurant database.");
    }

    return {
      filename: path.basename(backupPath),
      verified: true,
      size: fs.statSync(backupPath).size,
      created_at: fs.statSync(backupPath).mtime.toISOString(),
    };
  } catch (error) {
    fs.rmSync(backupPath, { force: true });
    throw error;
  } finally {
    fs.rmSync(verificationDirectory, { recursive: true, force: true });
  }
};
const getSystemUpdateService = () => {
  if (!systemUpdateService) {
    systemUpdateService = createSystemUpdateService({
      repoRoot,
      branch: updateBranch,
      expectedRemoteUrl: process.env.UPDATE_REMOTE_URL
        || "https://github.com/5habibullahZamani14/BP-DragonFly-Garden.git",
      preflight: getSystemUpdatePreflight,
      createVerifiedBackup: createVerifiedUpdateBackup,
      validateStagedDatabaseMigration,
      enterMaintenance: enterUpdateMaintenance,
      leaveMaintenance: leaveUpdateMaintenance,
      markRestartRequired: markUpdateRestartRequired,
    });
  }
  return systemUpdateService;
};
if (!fs.existsSync(backupsDir)) {
  fs.mkdirSync(backupsDir, { recursive: true });
}
if (!fs.existsSync(tmpDir)) {
  fs.mkdirSync(tmpDir, { recursive: true });
}

const sanitizeFilename = (filename) => {
  if (!filename || typeof filename !== "string") return "";
  return filename.replace(/[^a-zA-Z0-9_.-]/g, "");
};
if (!fs.existsSync(backupsDir)) {
  fs.mkdirSync(backupsDir, { recursive: true });
}
const dbPath = path.join(__dirname, "../database/database.sqlite");
const dbWalPath = dbPath + "-wal";
const dbShmPath = dbPath + "-shm";

/*
 * Resend is loaded lazily so that a missing RESEND_API_KEY in .env does not
 * crash the server at startup. The placeholder value check prevents the
 * library from being initialised with an obviously invalid key.
 */
let _resend = null;
const getResend = () => {
  if (!_resend && process.env.RESEND_API_KEY && process.env.RESEND_API_KEY !== "re_your_key_here") {
    const { Resend } = require("resend");
    _resend = new Resend(process.env.RESEND_API_KEY);
  }
  return _resend;
};

/*
 * DEFAULT_MANAGER is the fallback profile used before the manager has
 * configured their own credentials. The password should be changed on
 * first login via the Profile tab in the dashboard.
 */
const DEFAULT_MANAGER = { id: "admin", password: "", name: "Manager", email: "", phone: "" };

const run = (sql, params = []) =>
  new Promise((resolve, reject) => {
    db.run(sql, params, function (err) {
      if (err) return reject(err);
      resolve(this);
    });
  });

const all = (sql, params = []) =>
  new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => {
      if (err) return reject(err);
      resolve(rows);
    });
  });

const get = (sql, params = []) =>
  new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => {
      if (err) return reject(err);
      resolve(row);
    });
  });

const employeePinAuth = createEmployeePinAuth({ get, run });
const EMPLOYEE_PUBLIC_COLUMNS = `
  id, employee_id, name, department, salary, bonuses, shift_start, shift_end,
  employment_type, contact_info, hire_date, is_archived,
  CASE WHEN payment_counter_pin_hash IS NOT NULL AND payment_counter_pin_hash != ''
    THEN 1 ELSE 0 END AS has_payment_counter_pin
`;

// Broadcast function for WebSocket events
let broadcastFn = null;
const setBroadcast = (fn) => { broadcastFn = fn; };
const getBroadcast = () => broadcastFn;
const broadcastManagementEvent = (type, payload = {}) => {
  const broadcast = getBroadcast();
  if (broadcast) broadcast({ type, payload });
};

/*
 * generateEmployeeId creates a unique 4-character alphanumeric ID for a new
 * employee. The loop retries until a unique value is found, which in practice
 * always succeeds in one attempt given the small number of employees expected.
 */
const generateEmployeeId = async () => {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
  let id;
  let isUnique = false;
  while (!isUnique) {
    id = "";
    for (let i = 0; i < 4; i++) {
      id += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    const existing = await get("SELECT id FROM employees WHERE employee_id = ?", [id]);
    if (!existing) isUnique = true;
  }
  return id;
};

// ── Activity logging ──────────────────────────────────────────────────────────

/*
 * createLog inserts a row into grand_archive_logs. It is exported so other
 * controllers can write to the central audit log without importing db directly.
 */
const createLog = async (category, action, actorId, actorName, targetId, targetName, detailsObj) => {
  const details = detailsObj ? JSON.stringify(detailsObj) : null;
  await run(
    `INSERT INTO grand_archive_logs (category, action, actor_id, actor_name, target_id, target_name, details)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [category, action, actorId, actorName, targetId, targetName, details]
  );
  broadcastManagementEvent("LOG_UPDATE", { category, action });
};

/* getFinanceData returns comprehensive financial data for the dashboard (P&L, Revenue, Cost of Goods Sold) */
const getFinanceData = async (req, res, next) => {
  try {
    const liveOrders = await all(
      "SELECT id, total_price, order_type, table_id, parent_order_id, created_at FROM orders WHERE payment_status = 'paid' OR status = 'archived'"
    );
    const archivedRows = await all(
      `SELECT original_order_id AS id, table_id, status, total_price, parent_order_id, created_at, payment_status, order_data
       FROM archived_orders
       WHERE payment_status = 'paid' OR status = 'archived'`
    );
    const ordersById = new Map(liveOrders.map((order) => [Number(order.id), order]));
    const archivedItems = [];
    for (const archived of archivedRows) {
      let snapshot;
      try {
        snapshot = JSON.parse(archived.order_data);
      } catch (error) {
        throw new Error(`Could not read archived order #${archived.id} for finance reporting: ${error.message}`);
      }
      if (!snapshot || typeof snapshot !== "object") {
        throw new Error(`Archived order #${archived.id} does not contain a valid finance snapshot.`);
      }
      const orderId = Number(snapshot?.id || archived.id);
      if (ordersById.has(orderId)) continue;
      ordersById.set(orderId, {
        id: orderId,
        total_price: snapshot?.total_price ?? archived.total_price,
        order_type: snapshot?.order_type || "DINE_IN",
        table_id: snapshot?.table_id ?? archived.table_id,
        parent_order_id: snapshot?.parent_order_id ?? archived.parent_order_id ?? null,
        created_at: snapshot?.created_at || archived.created_at,
      });
      if (!Array.isArray(snapshot?.items)) continue;
      for (const item of snapshot.items) {
        const quantity = Number(item.quantity);
        const price = Number(item.price_at_order_time);
        const menuItemId = Number(item.menu_item_id);
        if (!Number.isSafeInteger(menuItemId) || !Number.isSafeInteger(quantity) || quantity <= 0 || !Number.isFinite(price) || price < 0) {
          throw new Error(`Archived order #${orderId} contains invalid item data for finance reporting.`);
        }
        archivedItems.push({
          order_id: orderId,
          menu_item_id: menuItemId,
          quantity,
          price_at_order_time: price,
          type: item.type || null,
          created_at: snapshot.created_at || archived.created_at,
        });
      }
    }
    const orders = [...ordersById.values()];
    
    const items = await all(`
      SELECT id, name, price, type
      FROM menu_items
    `);

    const ingredientCosts = await all(`
      SELECT 
        m.menu_item_id, 
        SUM(m.quantity_required * i.unit_cost) as item_cost
      FROM menu_item_ingredients m
      JOIN inventory_items i ON m.inventory_item_id = i.id
      GROUP BY m.menu_item_id
    `);

    const orderItems = await all(`
      SELECT
        oi.order_id,
        oi.menu_item_id,
        oi.quantity,
        oi.price_at_order_time,
        mi.type,
        o.created_at
      FROM order_items oi
      JOIN menu_items mi ON oi.menu_item_id = mi.id
      JOIN orders o ON oi.order_id = o.id
      WHERE o.payment_status = 'paid' OR o.status = 'archived'
    `);
    const paidOrderIds = new Set(orders.map((order) => Number(order.id)));
    const eligibleOrderItems = orderItems.filter((item) => paidOrderIds.has(Number(item.order_id)));
    const archivedOrderItems = archivedItems.map((item) => {
      const menuItem = items.find((candidate) => Number(candidate.id) === item.menu_item_id);
      return { ...item, type: item.type || menuItem?.type || null };
    });
    const allOrderItems = [...eligibleOrderItems, ...archivedOrderItems];
    const soldByMenuItem = new Map();
    allOrderItems.forEach((item) => {
      soldByMenuItem.set(
        Number(item.menu_item_id),
        (soldByMenuItem.get(Number(item.menu_item_id)) || 0) + Number(item.quantity),
      );
    });

    const itemsWithCosts = items.map(item => {
      const costRow = ingredientCosts.find(c => c.menu_item_id === item.id);
      const unitCost = costRow ? Number(costRow.item_cost) : 0;
      return {
        ...item,
        total_sold: soldByMenuItem.get(Number(item.id)) || 0,
        unit_cost: unitCost,
        profit_margin: item.price > 0 ? ((item.price - unitCost) / item.price) * 100 : 0
      };
    });
    const financeOrderItems = [...eligibleOrderItems, ...archivedOrderItems];

    const feedbacks = await all(`
      SELECT 
        rating_staff, 
        rating_app, 
        rating_cleanliness, 
        rating_food, 
        rating_atmosphere, 
        rating_value,
        created_at,
        order_id
      FROM customer_feedback
    `);

    const helpStats = await all(`
      SELECT 
        strftime('%w', requested_at) as day_of_week,
        COUNT(*) as count
      FROM staff_assistance_requests
      GROUP BY day_of_week
    `);

    const inventoryForecast = await all(`
      SELECT 
        ii.id,
        ii.name,
        ii.current_stock,
        ii.max_stock,
        ii.unit,
        ii.low_stock_threshold_percent,
        (
          SELECT GROUP_CONCAT(DISTINCT mi.type)
          FROM menu_item_ingredients mii
          JOIN menu_items mi ON mii.menu_item_id = mi.id
          WHERE mii.inventory_item_id = ii.id
        ) as linked_types,
        0 as usage_30_days
      FROM inventory_items ii
    `);

    const recipeIngredients = await all(`
      SELECT menu_item_id, inventory_item_id, quantity_required
      FROM menu_item_ingredients
    `);
    const thirtyDaysAgo = Date.now() - 30 * 24 * 60 * 60 * 1000;
    const inventoryForecastNormalized = inventoryForecast.map(ii => {
      const usage30Days = financeOrderItems.reduce((sum, item) => {
        const timestamp = String(item.created_at || "");
        const normalizedTimestamp = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(timestamp)
          ? timestamp
          : `${timestamp.replace(" ", "T")}Z`;
        const createdAt = new Date(normalizedTimestamp).getTime();
        if (!Number.isFinite(createdAt) || createdAt < thirtyDaysAgo) return sum;
        const ingredient = recipeIngredients.find((entry) =>
          Number(entry.menu_item_id) === Number(item.menu_item_id)
          && Number(entry.inventory_item_id) === Number(ii.id)
        );
        return sum + (ingredient ? Number(item.quantity) * Number(ingredient.quantity_required) : 0);
      }, 0);
      const burnRatePerDay = usage30Days / 30;
      const daysRemaining = burnRatePerDay > 0 ? (ii.current_stock / burnRatePerDay) : null;
      return {
        id: ii.id,
        name: ii.name,
        current_stock: ii.current_stock,
        max_stock: ii.max_stock,
        unit: ii.unit,
        burn_rate_day: burnRatePerDay,
        days_remaining: daysRemaining !== null ? parseFloat(daysRemaining.toFixed(1)) : null,
        linked_types: ii.linked_types || ""
      };
    });

    const helpRequests = await all("SELECT table_id, requested_at FROM staff_assistance_requests");
    const expenses = await all(`
      SELECT id, expense_date, category, description, amount_cents, amount_cents / 100.0 AS amount,
             obligation_payment_id, created_at
      FROM finance_expenses
      ORDER BY expense_date DESC, id DESC
    `);
    const obligations = await all(`
      SELECT o.id, o.name, o.category, o.amount_cents, o.amount_is_estimate,
             o.due_date, o.due_day, o.cadence, o.reminder_days_before,
             o.enabled, o.reminders_enabled, o.forecast_enabled, o.notes,
             o.completed_at, o.created_at, o.updated_at,
             (SELECT p.paid_date FROM finance_obligation_payments p
              WHERE p.obligation_id = o.id ORDER BY p.id DESC LIMIT 1) AS last_paid_date,
             (SELECT p.amount_cents FROM finance_obligation_payments p
              WHERE p.obligation_id = o.id ORDER BY p.id DESC LIMIT 1) AS last_paid_amount_cents
      FROM finance_obligations o
      ORDER BY o.enabled DESC, o.due_date ASC, o.name COLLATE NOCASE
    `);

    res.json({
      orders,
      items: itemsWithCosts,
      order_items: financeOrderItems,
      feedbacks: feedbacks,
      help_stats: helpStats,
      inventory_forecast: inventoryForecastNormalized,
      recipe_ingredients: recipeIngredients,
      help_requests: helpRequests,
      expenses,
      obligations: obligations.map((obligation) => ({
        ...obligation,
        amount_is_estimate: Boolean(obligation.amount_is_estimate),
        enabled: Boolean(obligation.enabled),
        reminders_enabled: Boolean(obligation.reminders_enabled),
        forecast_enabled: Boolean(obligation.forecast_enabled),
      })),
    });
  } catch (error) { next(error); }
};

const financeExpenseCategories = new Set([
  "ingredients",
  "utilities",
  "electricity",
  "water",
  "gas",
  "rent",
  "payroll",
  "licenses",
  "insurance",
  "maintenance",
  "supplies",
  "marketing",
  "taxes",
  "loan",
  "other",
]);

const financeObligationCadences = new Set(["monthly", "quarterly", "yearly", "once"]);
const validFinanceDate = (value) => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
};

const parseFinanceAmountCents = (value, label = "amount") => {
  const amount = Number(value);
  const amountCents = Math.round(amount * 100);
  if (!Number.isFinite(amount) || amount <= 0 || amount > 10_000_000 || Math.abs(amount * 100 - amountCents) > 1e-7) {
    throw createHttpError(400, `Enter a ${label} greater than zero with no more than two decimal places.`);
  }
  return amountCents;
};

const localFinanceDate = (date = new Date()) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

const nextFinanceObligationDate = (dueDate, cadence, dueDay) => {
  const monthSteps = { monthly: 1, quarterly: 3, yearly: 12 }[cadence];
  if (!monthSteps) return null;
  const [year, month] = dueDate.split("-").map(Number);
  const monthIndex = year * 12 + month - 1 + monthSteps;
  const nextYear = Math.floor(monthIndex / 12);
  const nextMonth = monthIndex % 12 + 1;
  const lastDay = new Date(Date.UTC(nextYear, nextMonth, 0)).getUTCDate();
  const nextDay = Math.min(dueDay, lastDay);
  return `${nextYear}-${String(nextMonth).padStart(2, "0")}-${String(nextDay).padStart(2, "0")}`;
};

const validateFinanceExpense = (body) => {
  const expenseDate = typeof body?.expense_date === "string" ? body.expense_date : "";
  if (!validFinanceDate(expenseDate)) {
    throw createHttpError(400, "Enter a valid expense date.");
  }
  if (!financeExpenseCategories.has(body?.category)) {
    throw createHttpError(400, "Choose a valid expense category.");
  }
  const description = typeof body?.description === "string" ? body.description.trim() : "";
  if (!description || description.length > 250) {
    throw createHttpError(400, "Enter an expense description of 1 to 250 characters.");
  }
  const amountCents = parseFinanceAmountCents(body?.amount, "expense amount");
  return { expenseDate, category: body.category, description, amountCents };
};

const validateFinanceObligation = (body) => {
  const input = body && typeof body === "object" ? body : {};
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (!name || name.length > 120) throw createHttpError(400, "Enter an obligation name of 1 to 120 characters.");
  if (!financeExpenseCategories.has(input.category)) throw createHttpError(400, "Choose a valid obligation category.");
  if (!validFinanceDate(input.due_date)) throw createHttpError(400, "Enter a valid next due date.");
  if (!financeObligationCadences.has(input.cadence)) throw createHttpError(400, "Choose a valid payment schedule.");

  const reminderDaysBefore = Number(input.reminder_days_before);
  if (!Number.isInteger(reminderDaysBefore) || reminderDaysBefore < 0 || reminderDaysBefore > 60) {
    throw createHttpError(400, "Reminder lead time must be between 0 and 60 days.");
  }
  for (const setting of ["amount_is_estimate", "enabled", "reminders_enabled", "forecast_enabled"]) {
    if (typeof input[setting] !== "boolean") throw createHttpError(400, `The ${setting.replace(/_/g, " ")} setting must be on or off.`);
  }

  const notes = typeof input.notes === "string" ? input.notes.trim() : "";
  if (notes.length > 500) throw createHttpError(400, "Notes cannot exceed 500 characters.");
  return {
    name,
    category: input.category,
    amountCents: parseFinanceAmountCents(input.amount, "planned amount"),
    amountIsEstimate: input.amount_is_estimate ? 1 : 0,
    dueDate: input.due_date,
    dueDay: Number(input.due_date.slice(8, 10)),
    cadence: input.cadence,
    reminderDaysBefore,
    enabled: input.enabled ? 1 : 0,
    remindersEnabled: input.reminders_enabled ? 1 : 0,
    forecastEnabled: input.forecast_enabled ? 1 : 0,
    notes: notes || null,
  };
};

const getFinanceObligations = async (req, res, next) => {
  try {
    const obligations = await all(`
      SELECT id, name, category, amount_cents, amount_is_estimate, due_date, due_day,
             cadence, reminder_days_before, enabled, reminders_enabled, forecast_enabled,
             notes, completed_at, created_at, updated_at
      FROM finance_obligations
      ORDER BY enabled DESC, due_date ASC, name COLLATE NOCASE
    `);
    res.json(obligations.map((obligation) => ({
      ...obligation,
      amount_is_estimate: Boolean(obligation.amount_is_estimate),
      enabled: Boolean(obligation.enabled),
      reminders_enabled: Boolean(obligation.reminders_enabled),
      forecast_enabled: Boolean(obligation.forecast_enabled),
    })));
  } catch (error) {
    next(error);
  }
};

const getFinanceObligationReminders = async (_req, res, next) => {
  try {
    const obligations = await all(`
      SELECT id, name, amount_cents, due_date, reminder_days_before
      FROM finance_obligations
      WHERE enabled = 1 AND reminders_enabled = 1 AND completed_at IS NULL
      ORDER BY due_date ASC
    `);
    res.json({ today: localFinanceDate(), obligations });
  } catch (error) {
    next(error);
  }
};

const createFinanceObligation = async (req, res, next) => {
  let transactionOpen = false;
  try {
    const obligation = validateFinanceObligation(req.body);
    await run("BEGIN IMMEDIATE");
    transactionOpen = true;
    const inserted = await run(
      `INSERT INTO finance_obligations
        (name, category, amount_cents, amount_is_estimate, due_date, due_day, cadence,
         reminder_days_before, enabled, reminders_enabled, forecast_enabled, notes,
         created_by_id, created_by_name)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        obligation.name,
        obligation.category,
        obligation.amountCents,
        obligation.amountIsEstimate,
        obligation.dueDate,
        obligation.dueDay,
        obligation.cadence,
        obligation.reminderDaysBefore,
        obligation.enabled,
        obligation.remindersEnabled,
        obligation.forecastEnabled,
        obligation.notes,
        req.user?.id || null,
        req.user?.name || "Manager",
      ],
    );
    await run(
      `INSERT INTO grand_archive_logs (category, action, actor_id, actor_name, target_id, target_name, details)
       VALUES ('FINANCE', 'OBLIGATION_CREATED', ?, ?, ?, ?, ?)`,
      [
        req.user?.id || null,
        req.user?.name || "Manager",
        String(inserted.lastID),
        obligation.name,
        JSON.stringify({
          category: obligation.category,
          amount_cents: obligation.amountCents,
          due_date: obligation.dueDate,
          cadence: obligation.cadence,
        }),
      ],
    );
    await run("COMMIT");
    transactionOpen = false;
    broadcastManagementEvent("LOG_UPDATE", { category: "FINANCE", action: "OBLIGATION_CREATED" });
    broadcastManagementEvent("FINANCE_UPDATE", { obligationId: inserted.lastID });
    res.status(201).json({ id: inserted.lastID });
  } catch (error) {
    if (transactionOpen) await run("ROLLBACK");
    next(error);
  }
};

const updateFinanceObligation = async (req, res, next) => {
  let transactionOpen = false;
  try {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id <= 0) throw createHttpError(400, "A valid obligation ID is required.");
    await run("BEGIN IMMEDIATE");
    transactionOpen = true;
    const current = await get("SELECT * FROM finance_obligations WHERE id = ?", [id]);
    if (!current) throw createHttpError(404, "Finance obligation not found.");
    const input = req.body && typeof req.body === "object" ? req.body : {};
    const merged = {
      name: input.name ?? current.name,
      category: input.category ?? current.category,
      amount: input.amount ?? Number(current.amount_cents) / 100,
      amount_is_estimate: input.amount_is_estimate ?? Boolean(current.amount_is_estimate),
      due_date: input.due_date ?? current.due_date,
      cadence: input.cadence ?? current.cadence,
      reminder_days_before: input.reminder_days_before ?? current.reminder_days_before,
      enabled: input.enabled ?? Boolean(current.enabled),
      reminders_enabled: input.reminders_enabled ?? Boolean(current.reminders_enabled),
      forecast_enabled: input.forecast_enabled ?? Boolean(current.forecast_enabled),
      notes: input.notes === undefined ? current.notes || "" : input.notes,
    };
    const obligation = validateFinanceObligation(merged);
    if (obligation.dueDate === current.due_date) obligation.dueDay = Number(current.due_day);
    await run(
      `UPDATE finance_obligations
       SET name = ?, category = ?, amount_cents = ?, amount_is_estimate = ?, due_date = ?,
           due_day = ?, cadence = ?, reminder_days_before = ?, enabled = ?,
           reminders_enabled = ?, forecast_enabled = ?, notes = ?, updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [
        obligation.name,
        obligation.category,
        obligation.amountCents,
        obligation.amountIsEstimate,
        obligation.dueDate,
        obligation.dueDay,
        obligation.cadence,
        obligation.reminderDaysBefore,
        obligation.enabled,
        obligation.remindersEnabled,
        obligation.forecastEnabled,
        obligation.notes,
        id,
      ],
    );
    await run(
      `INSERT INTO grand_archive_logs (category, action, actor_id, actor_name, target_id, target_name, details)
       VALUES ('FINANCE', 'OBLIGATION_UPDATED', ?, ?, ?, ?, ?)`,
      [
        req.user?.id || null,
        req.user?.name || "Manager",
        String(id),
        obligation.name,
        JSON.stringify({
          category: obligation.category,
          amount_cents: obligation.amountCents,
          due_date: obligation.dueDate,
          cadence: obligation.cadence,
          enabled: Boolean(obligation.enabled),
          reminders_enabled: Boolean(obligation.remindersEnabled),
          forecast_enabled: Boolean(obligation.forecastEnabled),
        }),
      ],
    );
    await run("COMMIT");
    transactionOpen = false;
    broadcastManagementEvent("LOG_UPDATE", { category: "FINANCE", action: "OBLIGATION_UPDATED" });
    broadcastManagementEvent("FINANCE_UPDATE", { obligationId: id });
    res.json({ success: true });
  } catch (error) {
    if (transactionOpen) await run("ROLLBACK");
    next(error);
  }
};

const payFinanceObligation = async (req, res, next) => {
  let transactionOpen = false;
  try {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id <= 0) throw createHttpError(400, "A valid obligation ID is required.");
    const amountCents = parseFinanceAmountCents(req.body?.amount, "payment amount");
    await run("BEGIN IMMEDIATE");
    transactionOpen = true;
    const obligation = await get("SELECT * FROM finance_obligations WHERE id = ?", [id]);
    if (!obligation) throw createHttpError(404, "Finance obligation not found.");
    if (!obligation.enabled || obligation.completed_at) {
      throw createHttpError(409, "Enable this obligation before recording a payment.");
    }

    const paidDate = localFinanceDate();
    const description = `${obligation.name} payment for ${obligation.due_date}`;
    const expense = await run(
      `INSERT INTO finance_expenses
        (expense_date, category, description, amount_cents, created_by_id, created_by_name)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        paidDate,
        obligation.category,
        description,
        amountCents,
        req.user?.id || null,
        req.user?.name || "Manager",
      ],
    );
    const payment = await run(
      `INSERT INTO finance_obligation_payments
        (obligation_id, scheduled_due_date, paid_date, amount_cents, expense_id, created_by_id, created_by_name)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        obligation.due_date,
        paidDate,
        amountCents,
        expense.lastID,
        req.user?.id || null,
        req.user?.name || "Manager",
      ],
    );
    await run("UPDATE finance_expenses SET obligation_payment_id = ? WHERE id = ?", [payment.lastID, expense.lastID]);
    const nextDueDate = nextFinanceObligationDate(obligation.due_date, obligation.cadence, Number(obligation.due_day));
    if (nextDueDate) {
      await run(
        "UPDATE finance_obligations SET due_date = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
        [nextDueDate, id],
      );
    } else {
      await run(
        "UPDATE finance_obligations SET completed_at = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
        [paidDate, id],
      );
    }
    await run(
      `INSERT INTO grand_archive_logs (category, action, actor_id, actor_name, target_id, target_name, details)
       VALUES ('FINANCE', 'OBLIGATION_PAID', ?, ?, ?, ?, ?)`,
      [
        req.user?.id || null,
        req.user?.name || "Manager",
        String(id),
        obligation.name,
        JSON.stringify({
          scheduled_due_date: obligation.due_date,
          paid_date: paidDate,
          amount_cents: amountCents,
          expense_id: expense.lastID,
        }),
      ],
    );
    await run("COMMIT");
    transactionOpen = false;
    broadcastManagementEvent("LOG_UPDATE", { category: "FINANCE", action: "OBLIGATION_PAID" });
    broadcastManagementEvent("FINANCE_UPDATE", { obligationId: id, expenseId: expense.lastID });
    res.status(201).json({ success: true, expense_id: expense.lastID });
  } catch (error) {
    if (transactionOpen) await run("ROLLBACK");
    next(error);
  }
};

const createFinanceExpense = async (req, res, next) => {
  let transactionOpen = false;
  try {
    const expense = validateFinanceExpense(req.body);
    await run("BEGIN IMMEDIATE");
    transactionOpen = true;
    const inserted = await run(
      `INSERT INTO finance_expenses
        (expense_date, category, description, amount_cents, created_by_id, created_by_name)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        expense.expenseDate,
        expense.category,
        expense.description,
        expense.amountCents,
        req.user?.id || null,
        req.user?.name || "Manager",
      ],
    );
    const savedExpense = await get(
      `SELECT id, expense_date, category, description, amount_cents, amount_cents / 100.0 AS amount, created_at
       FROM finance_expenses WHERE id = ?`,
      [inserted.lastID],
    );
    const details = JSON.stringify({
      expense_date: expense.expenseDate,
      category: expense.category,
      description: expense.description,
      amount: expense.amountCents / 100,
    });
    await run(
      `INSERT INTO grand_archive_logs (category, action, actor_id, actor_name, target_id, target_name, details)
       VALUES ('FINANCE', 'EXPENSE_RECORDED', ?, ?, ?, ?, ?)`,
      [req.user?.id || null, req.user?.name || "Manager", String(inserted.lastID), expense.description, details],
    );
    await run("COMMIT");
    transactionOpen = false;
    broadcastManagementEvent("LOG_UPDATE", { category: "FINANCE", action: "EXPENSE_RECORDED" });
    broadcastManagementEvent("FINANCE_UPDATE", { expenseId: inserted.lastID });
    res.status(201).json(savedExpense);
  } catch (error) {
    if (transactionOpen) await run("ROLLBACK");
    next(error);
  }
};

const deleteFinanceExpense = async (req, res, next) => {
  let transactionOpen = false;
  try {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id <= 0) {
      throw createHttpError(400, "A valid expense ID is required.");
    }
    await run("BEGIN IMMEDIATE");
    transactionOpen = true;
    const expense = await get("SELECT * FROM finance_expenses WHERE id = ?", [id]);
    if (!expense) throw createHttpError(404, "Expense record not found.");
    let reversedPayment = null;
    if (expense.obligation_payment_id) {
      reversedPayment = await get(
        `SELECT p.*, o.name, o.cadence, o.due_day, o.due_date, o.completed_at
         FROM finance_obligation_payments p
         JOIN finance_obligations o ON o.id = p.obligation_id
         WHERE p.id = ? AND p.expense_id = ?`,
        [expense.obligation_payment_id, id],
      );
      if (!reversedPayment) throw createHttpError(409, "This obligation payment cannot be reversed because its history is incomplete.");
      const latestPayment = await get(
        "SELECT id FROM finance_obligation_payments WHERE obligation_id = ? ORDER BY id DESC LIMIT 1",
        [reversedPayment.obligation_id],
      );
      if (latestPayment?.id !== reversedPayment.id) {
        throw createHttpError(409, "Only the most recent payment for this obligation can be reversed.");
      }
      if (reversedPayment.cadence === "once") {
        if (!reversedPayment.completed_at) {
          throw createHttpError(409, "This one-time obligation has changed since its payment was recorded.");
        }
        await run(
          "UPDATE finance_obligations SET completed_at = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
          [reversedPayment.obligation_id],
        );
      } else {
        const expectedNextDate = nextFinanceObligationDate(
          reversedPayment.scheduled_due_date,
          reversedPayment.cadence,
          Number(reversedPayment.due_day),
        );
        if (!expectedNextDate || reversedPayment.due_date !== expectedNextDate) {
          throw createHttpError(409, "This payment cannot be reversed because the obligation schedule has changed.");
        }
        await run(
          "UPDATE finance_obligations SET due_date = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
          [reversedPayment.scheduled_due_date, reversedPayment.obligation_id],
        );
      }
      await run("DELETE FROM finance_obligation_payments WHERE id = ?", [reversedPayment.id]);
    }
    await run("DELETE FROM finance_expenses WHERE id = ?", [id]);
    await run(
      `INSERT INTO grand_archive_logs (category, action, actor_id, actor_name, target_id, target_name, details)
       VALUES ('FINANCE', 'EXPENSE_DELETED', ?, ?, ?, ?, ?)`,
      [
        req.user?.id || null,
        req.user?.name || "Manager",
        String(id),
        expense.description,
        JSON.stringify({
          expense_date: expense.expense_date,
          category: expense.category,
          description: expense.description,
          amount: Number(expense.amount_cents) / 100,
        }),
      ],
    );
    if (reversedPayment) {
      await run(
        `INSERT INTO grand_archive_logs (category, action, actor_id, actor_name, target_id, target_name, details)
         VALUES ('FINANCE', 'OBLIGATION_PAYMENT_REVERSED', ?, ?, ?, ?, ?)`,
        [
          req.user?.id || null,
          req.user?.name || "Manager",
          String(reversedPayment.obligation_id),
          reversedPayment.name,
          JSON.stringify({
            scheduled_due_date: reversedPayment.scheduled_due_date,
            paid_date: reversedPayment.paid_date,
            amount_cents: reversedPayment.amount_cents,
            expense_id: id,
          }),
        ],
      );
    }
    await run("COMMIT");
    transactionOpen = false;
    broadcastManagementEvent("LOG_UPDATE", { category: "FINANCE", action: "EXPENSE_DELETED" });
    broadcastManagementEvent("FINANCE_UPDATE", { expenseId: id });
    res.json({ success: true });
  } catch (error) {
    if (transactionOpen) await run("ROLLBACK");
    next(error);
  }
};

/* getLogs returns audit log entries, optionally filtered by category. */
const getLogs = async (req, res, next) => {
  try {
    const { category, limit = 100 } = req.query;
    let query = "SELECT * FROM grand_archive_logs";
    const params = [];
    if (category) {
      query += " WHERE category = ?";
      params.push(category);
    }
    query += " ORDER BY timestamp DESC LIMIT ?";
    params.push(parseInt(limit));
    res.json(await all(query, params));
  } catch (error) { next(error); }
};

// ── System settings ───────────────────────────────────────────────────────────

/*
 * getSettings returns all settings as a plain object. Values stored as JSON
 * strings (like work_hours) are parsed automatically; plain strings are
 * returned as-is. The try/catch handles any values that are not valid JSON.
 */
const getSettings = async (req, res, next) => {
  try {
    const settings = await all("SELECT * FROM restaurant_settings");
    const result = {};
    settings.forEach((s) => {
      try { result[s.key] = JSON.parse(s.value); }
      catch (e) { result[s.key] = s.value; }
    });
    res.json(result);
  } catch (error) { next(error); }
};

const getPublicSettings = async (req, res, next) => {
  try {
    const settings = await all(
      "SELECT key, value FROM restaurant_settings WHERE key IN (?, ?, ?, ?, ?, ?)",
      ["work_hours", "sst_enabled", "sst_rate", "service_charge_enabled", "service_charge_rate", "customer_featured_sections"]
    );
    const result = {};
    settings.forEach((s) => {
      try { result[s.key] = JSON.parse(s.value); }
      catch (e) { result[s.key] = s.value; }
    });
    res.json(result);
  } catch (error) { next(error); }
};

/*
 * updateSetting uses SQLite's INSERT OR REPLACE (upsert) syntax to set a
 * setting value. Objects are serialised to JSON; primitives are stored as
 * strings. Every change is logged.
 */
const updateSetting = async (req, res, next) => {
  try {
    const { key } = req.params;
    const { value } = req.body;
    if (key === "work_hours") {
      const timePattern = /^([01]\d|2[0-3]):([0-5]\d)$/;
      if (!value || typeof value !== "object" || !timePattern.test(value.start) || !timePattern.test(value.end)) {
        return next(createHttpError(400, "Opening and closing times must use HH:MM format."));
      }
      if (!Array.isArray(value.open_days) || value.open_days.length === 0 ||
          value.open_days.some((day) => !Number.isInteger(day) || day < 0 || day > 6)) {
        return next(createHttpError(400, "Choose at least one valid operating day."));
      }
      if (!["monday", "saturday", "sunday"].includes(value.first_day_of_week)) {
        return next(createHttpError(400, "Choose a valid first day of the week."));
      }
    }
    const stringValue = typeof value === "object" ? JSON.stringify(value) : String(value);
    await run(
      "INSERT INTO restaurant_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      [key, stringValue]
    );
    await createLog("SYSTEM", "UPDATE_SETTING", req.user?.id, req.user?.name, key, key, { value });
    
    // Emit WebSocket event for settings update
    const broadcast = getBroadcast();
    if (broadcast) {
      broadcast({ type: "SETTINGS_UPDATE", payload: { key } });
    }
    
    res.json({ success: true, key, value });
  } catch (error) { next(error); }
};

const deleteFileIfExists = (filePath) => {
  try {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
    return null;
  } catch (error) {
    return `Could not remove uploaded file ${path.basename(filePath)}: ${error.message}`;
  }
};

const resolveManagedMenuImagePath = (imageUrl) => {
  if (typeof imageUrl !== "string" || !imageUrl.startsWith("/menu-images/menu-")) return null;
  const publicDir = path.resolve(repoRoot, "frontend", "public");
  const menuImagesDir = path.resolve(publicDir, "menu-images");
  const filePath = path.resolve(publicDir, imageUrl.replace(/^\/+/, ""));
  return filePath.startsWith(`${menuImagesDir}${path.sep}`) ? filePath : null;
};

const removeGeneratedFiles = (directoryPath, filenamePrefix) => {
  let entries;
  try {
    entries = fs.readdirSync(directoryPath, { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }

  const warnings = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.startsWith(filenamePrefix)) continue;
    const filePath = path.join(directoryPath, entry.name);
    try {
      fs.unlinkSync(filePath);
    } catch (error) {
      warnings.push(`Could not remove uploaded file ${entry.name}: ${error.message}`);
    }
  }
  return warnings;
};

const deleteMenuImageFileIfUnused = async (imageUrl) => {
  if (!imageUrl || !imageUrl.startsWith("/menu-images/menu-")) return;
  const remaining = await get(
    `SELECT
       (SELECT COUNT(*) FROM menu_items WHERE image_url = ?) +
       (SELECT COUNT(*) FROM patterns WHERE image_url = ?) +
       (SELECT COUNT(*) FROM repo_images WHERE image_url = ?) AS count`,
    [imageUrl, imageUrl, imageUrl]
  );
  if (remaining?.count) return;
  const filePath = resolveManagedMenuImagePath(imageUrl);
  if (!filePath) return `Skipped an unsafe uploaded image path: ${path.basename(imageUrl)}`;
  return deleteFileIfExists(filePath);
};

const deleteRepoImageFileIfUnused = async (repoImageId) => {
  if (!repoImageId) return;
  const remaining = await get(
    "SELECT COUNT(*) AS count FROM menu_items WHERE repo_image_id = ?",
    [repoImageId]
  );
  if (remaining?.count) return;

  const row = await get(
    "SELECT image_url FROM repo_images WHERE id = ?",
    [repoImageId]
  );
  if (!row || !row.image_url || !row.image_url.startsWith("/menu-images/menu-")) return;

  const filePath = resolveManagedMenuImagePath(row.image_url);
  if (!filePath) return `Skipped an unsafe repository image path: ${path.basename(row.image_url)}`;
  const warning = deleteFileIfExists(filePath);
  if (warning) return warning;
  await run("DELETE FROM repo_images WHERE id = ?", [repoImageId]);
};

const getDataResetOptions = async (req, res, next) => {
  try {
    const options = getResetCategoryOptions();
    res.json({
      options,
      confirmationSentence: RESET_CONFIRMATION_SENTENCE,
    });
  } catch (error) {
    next(error);
  }
};

const performDataReset = async (req, res, next) => {
  try {
    const { category: rawCategory, confirmationSentence, confirmationText, managerPassword } = req.body;
    const category = getResetCategoryByKey(rawCategory);
    if (!category) {
      return next(createHttpError(400, "Invalid reset category."));
    }

    if (category.key === "all_data") {
      if (String(confirmationSentence || "").trim() !== RESET_CONFIRMATION_SENTENCE) {
        return next(createHttpError(400, "Confirmation sentence does not match."));
      }
      if (typeof managerPassword !== "string" || !managerPassword) {
        return next(createHttpError(400, "Enter the manager password to reset all data."));
      }
      const managerProfile = await getManagerProfile();
      const credentials = await verifyManagerCredentials(managerProfile.id, managerPassword, managerProfile);
      if (!credentials.matches) {
        return next(createHttpError(403, "The manager password is incorrect."));
      }
      if (credentials.needsHash) {
        const migratedProfile = {
          ...managerProfile,
          password: await hashManagerPassword(managerPassword),
        };
        await run(
          "INSERT INTO restaurant_settings (key, value) VALUES ('manager_profile', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
          [JSON.stringify(migratedProfile)]
        );
      }
    } else {
      if (String(confirmationText || "").trim() !== category.label) {
        return next(createHttpError(400, "Please type the selected category label exactly to confirm."));
      }
    }

    const managerProfileRow = await get(
      "SELECT value FROM restaurant_settings WHERE key = 'manager_profile'"
    );
    const managerProfileValue = managerProfileRow?.value || null;
    const retainedSettingsRows = category.key === "all_data"
      ? await all(
        "SELECT key, value FROM restaurant_settings WHERE key IN (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [
          "work_hours",
          "sst_enabled",
          "sst_rate",
          "service_charge_enabled",
          "service_charge_rate",
          "captive_portal_target",
          "selected_printer",
          "default_printer",
          "default_card_size",
          "printer_preferences",
          "manager_session",
        ]
      )
      : [];
    const retainedSettings = new Map(retainedSettingsRows.map(({ key, value }) => [key, value]));

    const menuImagesDir = path.join(repoRoot, "frontend/public/menu-images");
    const feedbackImagesDir = path.join(repoRoot, "frontend/public/feedback-images");
    const cleanupWarnings = [];
    const insertResetSettings = async () => {
      const defaultSettings = [
        ["work_hours", '{"start":"09:00","end":"22:00","open_days":[1,2,3,4,5,6,0],"first_day_of_week":"monday"}'],
        ["sst_enabled", "true"],
        ["sst_rate", "0.06"],
        ["service_charge_enabled", "true"],
        ["service_charge_rate", "0.10"],
        ["captive_portal_target", ""],
        ["selected_printer", "BP_Dragonfly_Garden_Confirmed"],
        ["default_printer", "BP_Dragonfly_Garden_Confirmed"],
        ["default_card_size", "normal"],
        ["printer_preferences", JSON.stringify({
          receipt_copies: {
            global: {
              order_customer: 1,
              order_kitchen: 1,
              addon_customer: 1,
              addon_kitchen: 1,
              final_receipt: 1,
              daily_sales_report: 1,
            },
          },
        })],
        ["seed_data_locked", "true"],
      ];
      const settings = defaultSettings.map(([key, defaultValue]) => [
        key,
        retainedSettings.get(key) ?? defaultValue,
      ]);
      if (retainedSettings.has("manager_session")) {
        settings.push(["manager_session", retainedSettings.get("manager_session")]);
      }
      if (managerProfileValue) settings.push(["manager_profile", managerProfileValue]);
      for (const [key, value] of settings) {
        await run(
          "INSERT INTO restaurant_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
          [key, value]
        );
      }
    };

    const deleteMenuImagesForType = async (type) => {
      const rows = await all(
        `SELECT DISTINCT image_url, repo_image_id FROM menu_items WHERE type = ? AND (image_url IS NOT NULL AND TRIM(image_url) <> '' OR repo_image_id IS NOT NULL)`,
        [type]
      );
      await run(`UPDATE menu_items SET image_url = NULL, repo_image_id = NULL WHERE type = ?`, [type]);
      for (const row of rows) {
        const imageWarning = await deleteMenuImageFileIfUnused(row.image_url);
        const repoWarning = await deleteRepoImageFileIfUnused(row.repo_image_id);
        if (imageWarning) cleanupWarnings.push(imageWarning);
        if (repoWarning) cleanupWarnings.push(repoWarning);
      }
    };

    const deleteRepoImagesForType = async (type) => {
      const rows = await all(
        `SELECT DISTINCT repo_image_id FROM menu_items WHERE type = ? AND repo_image_id IS NOT NULL`,
        [type]
      );
      await run(`UPDATE menu_items SET repo_image_id = NULL WHERE type = ?`, [type]);
      for (const row of rows) {
        const warning = await deleteRepoImageFileIfUnused(row.repo_image_id);
        if (warning) cleanupWarnings.push(warning);
      }
    };

    const deleteMenuItemsByType = async (type) => {
      const rows = await all(
        `SELECT DISTINCT image_url, repo_image_id FROM menu_items WHERE type = ?`,
        [type]
      );
      await run(`DELETE FROM menu_items WHERE type = ?`, [type]);
      for (const row of rows) {
        const imageWarning = await deleteMenuImageFileIfUnused(row.image_url);
        const repoWarning = await deleteRepoImageFileIfUnused(row.repo_image_id);
        if (imageWarning) cleanupWarnings.push(imageWarning);
        if (repoWarning) cleanupWarnings.push(repoWarning);
      }
    };

    const deleteAllMenuImages = async () => {
      const imageRows = await all(`SELECT DISTINCT image_url FROM menu_items WHERE image_url IS NOT NULL AND TRIM(image_url) <> ''`);
      const patternRows = await all(`SELECT image_url FROM patterns`);
      const repoRows = await all(`SELECT image_url FROM repo_images`);
      await run(`UPDATE menu_items SET image_url = NULL, pattern_id = NULL, repo_image_id = NULL`);
      await run(`DELETE FROM patterns`);
      await run(`DELETE FROM repo_images`);
      for (const row of imageRows) {
        const warning = await deleteMenuImageFileIfUnused(row.image_url);
        if (warning) cleanupWarnings.push(warning);
      }
      for (const row of patternRows) {
        const warning = await deleteMenuImageFileIfUnused(row.image_url);
        if (warning) cleanupWarnings.push(warning);
      }
      for (const row of repoRows) {
        const warning = await deleteMenuImageFileIfUnused(row.image_url);
        if (warning) cleanupWarnings.push(warning);
      }
    };

    const deleteAllFeedbackImages = async () => {
      await run(`DELETE FROM customer_feedback_images`);
      cleanupWarnings.push(...removeGeneratedFiles(feedbackImagesDir, "fb-"));
    };

    const deleteAllFeedbackRecords = async () => {
      await run(`DELETE FROM customer_feedback_access_entries`);
      await run(`DELETE FROM customer_feedback_access_sessions`);
      await run(`DELETE FROM customer_feedback_images`);
      await run(`DELETE FROM customer_feedback`);
      await run(`DELETE FROM feedback_analysis_findings`);
      await run(`DELETE FROM feedback_analysis_runs`);
      cleanupWarnings.push(...removeGeneratedFiles(feedbackImagesDir, "fb-"));
    };

    const deleteAllAppData = async () => {
      await run("BEGIN TRANSACTION");
      try {
        await run(`DELETE FROM printer_jobs`);
        await run(`DELETE FROM payment_logs`);
        await run(`DELETE FROM payments`);
        await run(`DELETE FROM order_status_history`);
        await run(`DELETE FROM order_items`);
        await run(`DELETE FROM orders`);
        await run(`DELETE FROM archived_orders`);
        await run(`DELETE FROM staff_assistance_requests`);
        await run(`DELETE FROM customer_feedback_access_entries`);
        await run(`DELETE FROM customer_feedback_access_sessions`);
        await run(`DELETE FROM customer_feedback_images`);
        await run(`DELETE FROM customer_feedback`);
        await run(`DELETE FROM feedback_analysis_findings`);
        await run(`DELETE FROM feedback_analysis_runs`);
        await run(`DELETE FROM item_options`);
        await run(`DELETE FROM item_option_groups`);
        await run(`DELETE FROM item_modifier_assignments`);
        await run(`DELETE FROM modifier_options`);
        await run(`DELETE FROM modifier_groups`);
        await run(`DELETE FROM menu_item_ingredients`);
        await run(`DELETE FROM menu_items`);
        await run(`DELETE FROM modifier_options`);
        await run(`DELETE FROM modifier_groups`);
        await run(`DELETE FROM patterns`);
        await run(`DELETE FROM repo_images`);
        await run(`DELETE FROM image_repository_sections`);
        await run(`DELETE FROM promotion_templates`);
        await run(`DELETE FROM categories`);
        await run(`DELETE FROM inventory_items`);
        await run(`DELETE FROM employees`);
        await run(`DELETE FROM employee_login_attempts`);
        await run(`DELETE FROM payment_methods`);
        await run(`DELETE FROM grand_archive_logs`);
        await run(`DELETE FROM tables WHERE id <> 999 AND UPPER(TRIM(table_number)) <> 'R4M'`);
        await ensureSystemTables(run);
        for (const method of ["Cash", "Visa Card", "Mastercard", "eWallet"]) {
          await run("INSERT INTO payment_methods (name) VALUES (?)", [method]);
        }
        await run(`DELETE FROM restaurant_settings`);
        await insertResetSettings();
        await run("COMMIT");
      } catch (error) {
        await run("ROLLBACK");
        throw error;
      }
      cleanupWarnings.push(...removeGeneratedFiles(menuImagesDir, "menu-"));
      cleanupWarnings.push(...removeGeneratedFiles(feedbackImagesDir, "fb-"));
    };

    if (category.key === "all_data") {
      await deleteAllAppData();
    } else if (category.key === "foods") {
      await deleteMenuItemsByType("food");
    } else if (category.key === "drinks") {
      await deleteMenuItemsByType("drink");
    } else if (category.key === "food_images") {
      await deleteMenuImagesForType("food");
    } else if (category.key === "drink_images") {
      await deleteMenuImagesForType("drink");
    } else if (category.key === "menu_images") {
      await deleteAllMenuImages();
    } else if (category.key === "feedbacks") {
      await deleteAllFeedbackRecords();
    } else if (category.key === "feedback_images") {
      await deleteAllFeedbackImages();
    }

    await run(
      "INSERT INTO restaurant_settings (key, value) VALUES ('seed_data_locked', 'true') ON CONFLICT(key) DO UPDATE SET value = excluded.value"
    );
    await createLog(
      "SYSTEM",
      "DATA_RESET",
      req.user?.id,
      req.user?.name,
      category.key,
      category.label,
      { category: category.key }
    );

    broadcastManagementEvent("DATA_REFRESH");
    res.json({ success: true, message: `Reset completed for ${category.label}`, warnings: cleanupWarnings });
  } catch (error) {
    next(error);
  }
};

// ── Employee management ───────────────────────────────────────────────────────

/* getEmployees returns active employees by default; pass include_archived=true for all. */
const getEmployees = async (req, res, next) => {
  try {
    const { include_archived } = req.query;
    let query = `SELECT ${EMPLOYEE_PUBLIC_COLUMNS} FROM employees`;
    if (include_archived !== "true") query += " WHERE is_archived = 0";
    query += " ORDER BY department, name";
    res.json(await all(query));
  } catch (error) { next(error); }
};

/* createEmployee generates a unique ID and inserts the new employee record. */
const createEmployee = async (req, res, next) => {
  try {
    const {
      name, department, salary, bonuses, shift_start, shift_end, employment_type, contact_info,
      payment_counter_pin,
    } = req.body;
    if (typeof name !== "string" || !name.trim()) return next(createHttpError(400, "Name is required"));

    const role = deriveEmployeeJwtRole(department);
    if (role && !isValidEmployeePin(payment_counter_pin)) {
      return next(createHttpError(400, "Cashier and payment-counter employees need a six-digit PIN."));
    }
    if (payment_counter_pin && !role) {
      return next(createHttpError(400, "Only payment-counter employees can have a PIN."));
    }

    const employee_id = await generateEmployeeId();
    const pinHash = role ? await hashEmployeePin(payment_counter_pin) : null;
    const result = await run(
      `INSERT INTO employees
        (employee_id, name, department, salary, bonuses, shift_start, shift_end, employment_type, contact_info, payment_counter_pin_hash)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [employee_id, name.trim(), department, salary || 0, bonuses || 0, shift_start, shift_end, employment_type, contact_info, pinHash]
    );

    const employee = await get(`SELECT ${EMPLOYEE_PUBLIC_COLUMNS} FROM employees WHERE id = ?`, [result.lastID]);
    await createLog("EMPLOYEE", "CREATE", req.user?.id, req.user?.name, employee.employee_id, employee.name, employee);
    
    // Emit WebSocket event for employee update
    const broadcast = getBroadcast();
    if (broadcast) {
      broadcast({ type: "EMPLOYEE_UPDATE", payload: { id: result.lastID } });
    }
    
    res.status(201).json(employee);
  } catch (error) { next(error); }
};

/*
 * updateEmployee uses COALESCE so that any field not included in the request
 * body retains its current database value. Setting is_archived = 1 soft-deletes
 * the employee without removing their historical records from payment logs.
 */
const updateEmployee = async (req, res, next) => {
  try {
    const { id } = req.params;
    const {
      name, department, salary, bonuses, shift_start, shift_end, employment_type, contact_info,
      is_archived, payment_counter_pin,
    } = req.body;
    const currentEmployee = await get(
      "SELECT employee_id, name, department, payment_counter_pin_hash FROM employees WHERE id = ?",
      [id]
    );
    if (!currentEmployee) return next(createHttpError(404, "Employee not found"));

    const nextDepartment = department ?? currentEmployee.department;
    const nextRole = deriveEmployeeJwtRole(nextDepartment);
    const pinProvided = payment_counter_pin !== undefined && payment_counter_pin !== "";
    if (pinProvided && (!nextRole || !isValidEmployeePin(payment_counter_pin))) {
      return next(createHttpError(400, "Enter a six-digit PIN for a payment-counter employee."));
    }
    if (nextRole && !currentEmployee.payment_counter_pin_hash && !pinProvided && Number(is_archived) !== 1) {
      return next(createHttpError(400, "Set a six-digit PIN before enabling payment-counter access."));
    }
    const pinHash = pinProvided ? await hashEmployeePin(payment_counter_pin) : null;

    await run(
      `UPDATE employees SET
        name = COALESCE(?, name),
        department = COALESCE(?, department),
        salary = COALESCE(?, salary),
        bonuses = COALESCE(?, bonuses),
        shift_start = COALESCE(?, shift_start),
        shift_end = COALESCE(?, shift_end),
        employment_type = COALESCE(?, employment_type),
        contact_info = COALESCE(?, contact_info),
        payment_counter_pin_hash = COALESCE(?, payment_counter_pin_hash),
        is_archived = COALESCE(?, is_archived)
       WHERE id = ?`,
      [name, department, salary, bonuses, shift_start, shift_end, employment_type, contact_info, pinHash, is_archived, id]
    );
    const employee = await get(`SELECT ${EMPLOYEE_PUBLIC_COLUMNS} FROM employees WHERE id = ?`, [id]);
    const credentialsChanged = pinProvided ||
      employee.name !== currentEmployee.name ||
      employee.department !== currentEmployee.department ||
      Number(employee.is_archived) === 1 ||
      !deriveEmployeeJwtRole(employee.department);
    if (credentialsChanged) {
      await revokeStoredEmployeeSession(db, employee.employee_id);
    }
    if (pinProvided || Number(employee.is_archived) === 1) {
      await run("DELETE FROM employee_login_attempts WHERE employee_id = ?", [employee.employee_id]);
    }
    await createLog("EMPLOYEE", "UPDATE", req.user?.id, req.user?.name, employee.employee_id, employee.name, employee);
    
    // Emit WebSocket event for employee update
    const broadcast = getBroadcast();
    if (broadcast) {
      broadcast({ type: "EMPLOYEE_UPDATE", payload: { id } });
    }
    
    res.json(employee);
  } catch (error) { next(error); }
};

/*
 * verifyEmployee checks the employee ID and private PIN.
 * It is a public verification endpoint so the cashier terminal does not require a manager token.
 */
const verifyEmployee = async (req, res, next) => {
  try {
    res.setHeader("Cache-Control", "no-store");
    const { employee_id, pin } = req.body || {};
    const result = await employeePinAuth.authenticate(employee_id, pin);

    if (result.status === "locked") {
      res.setHeader("Retry-After", String(result.retryAfterSeconds));
      return res.status(429).json({ success: false, message: "Too many incorrect PIN attempts. Please wait before trying again." });
    }
    if (result.status !== "authenticated") {
      return res.status(401).json({ success: false, message: "Invalid employee credentials" });
    }

    if (!process.env.JWT_SECRET) {
      console.error("JWT_SECRET not configured. Refusing to issue employee auth token.");
      return res.status(500).json({ success: false, message: "Server misconfiguration: missing JWT secret" });
    }

    const { employee } = result;
    const role = deriveEmployeeJwtRole(employee.department);
    const sessionId = crypto.randomBytes(16).toString("hex");
    const token = jwt.sign(
      {
        role,
        id: employee.employee_id,
        name: employee.name,
        department: employee.department || null,
        sessionId,
      },
      process.env.JWT_SECRET,
      { expiresIn: `${PAYMENT_COUNTER_SESSION_MAX_AGE_SECONDS / 60 / 60}h` }
    );

    const sessionPayload = {
      sessionId,
      employee_id: employee.employee_id,
      expiresAt: Date.now() + PAYMENT_COUNTER_SESSION_MAX_AGE_SECONDS * 1000,
    };
    await run(
      "INSERT INTO restaurant_settings (key, value) VALUES ('payment_counter_session', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      [JSON.stringify(sessionPayload)]
    );

    setAuthCookie(res, req, "payment_counter", token, PAYMENT_COUNTER_SESSION_MAX_AGE_SECONDS);
    return res.json({
      success: true,
      employee: {
        id: employee.employee_id,
        name: employee.name,
        department: employee.department,
        role,
      },
    });
  } catch (error) { next(error); }
};

// ── Inventory & recipes ───────────────────────────────────────────────────────

/* getInventory returns all active (non-archived) inventory items. */
const getInventory = async (req, res, next) => {
  try {
    res.json(await all("SELECT * FROM inventory_items WHERE is_archived = 0 ORDER BY category, name"));
  } catch (error) { next(error); }
};

/* createInventoryItem adds a new ingredient or supply to the stock list. */
const createInventoryItem = async (req, res, next) => {
  try {
    const { name, category, unit, current_stock, max_stock, low_stock_threshold_percent, usage_unit, usage_conversion } = req.body;
    if (!name || !unit) return next(createHttpError(400, "Name and unit are required"));

    const result = await run(
      `INSERT INTO inventory_items (
        name, category, unit, current_stock, max_stock, low_stock_threshold_percent,
        usage_unit, usage_conversion
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        name, category, unit, current_stock || 0, max_stock || 100, low_stock_threshold_percent || 15,
        usage_unit || unit, usage_conversion || 1.0
      ]
    );
    const item = await get("SELECT * FROM inventory_items WHERE id = ?", [result.lastID]);
    await createLog("INVENTORY", "CREATE", req.user?.id, req.user?.name, item.id.toString(), item.name, item);
    broadcastManagementEvent("INVENTORY_UPDATE", { id: item.id });
    res.status(201).json(item);
  } catch (error) { next(error); }
};

/*
 * updateInventoryStock adjusts stock levels and other item fields.
 * Uses COALESCE so only the provided fields are changed.
 */
const updateInventoryStock = async (req, res, next) => {
  try {
    const { id } = req.params;
    const { 
      name, category, unit, usage_unit, usage_conversion,
      current_stock, max_stock, low_stock_threshold_percent, is_archived 
    } = req.body;
    await run(
      `UPDATE inventory_items SET
        name = COALESCE(?, name),
        category = COALESCE(?, category),
        unit = COALESCE(?, unit),
        usage_unit = COALESCE(?, usage_unit),
        usage_conversion = COALESCE(?, usage_conversion),
        current_stock = COALESCE(?, current_stock),
        max_stock = COALESCE(?, max_stock),
        low_stock_threshold_percent = COALESCE(?, low_stock_threshold_percent),
        is_archived = COALESCE(?, is_archived)
       WHERE id = ?`,
      [name, category, unit, usage_unit, usage_conversion, current_stock, max_stock, low_stock_threshold_percent, is_archived, id]
    );
    const item = await get("SELECT * FROM inventory_items WHERE id = ?", [id]);
    await createLog("INVENTORY", "UPDATE_STOCK", req.user?.id, req.user?.name, item.id.toString(), item.name, { current_stock });
    broadcastManagementEvent("INVENTORY_UPDATE", { id: item.id });
    broadcastManagementEvent("MENU_UPDATE", { reason: "inventory" });
    res.json(item);
  } catch (error) { next(error); }
};

/*
 * getRecipes returns all menu items with their ingredient lists. The JOIN
 * produces flat rows which I group into nested objects in JavaScript, as
 * SQLite does not support JSON aggregation natively.
 */
const getRecipes = async (req, res, next) => {
  try {
    const rows = await all(`
      SELECT m.id as menu_item_id, m.name as menu_item_name,
             i.id as inventory_item_id, i.name as inventory_item_name, i.unit,
             mi.quantity_required
      FROM menu_items m
      LEFT JOIN menu_item_ingredients mi ON m.id = mi.menu_item_id
      LEFT JOIN inventory_items i ON mi.inventory_item_id = i.id
      ORDER BY m.id
    `);

    const recipes = {};
    rows.forEach((row) => {
      if (!recipes[row.menu_item_id]) {
        recipes[row.menu_item_id] = { id: row.menu_item_id, name: row.menu_item_name, ingredients: [] };
      }
      if (row.inventory_item_id) {
        recipes[row.menu_item_id].ingredients.push({
          id: row.inventory_item_id,
          name: row.inventory_item_name,
          unit: row.unit,
          quantity_required: row.quantity_required
        });
      }
    });

    res.json(Object.values(recipes));
  } catch (error) { next(error); }
};

/*
 * updateRecipe replaces the full ingredient list for a menu item in one
 * transaction: delete all existing ingredient rows, then insert the new ones.
 * A partial failure rolls back so the recipe is never left in a broken state.
 */
const updateRecipe = async (req, res, next) => {
  try {
    const { menu_item_id } = req.params;
    const { ingredients } = req.body;

    await run("BEGIN TRANSACTION");
    try {
      await run("DELETE FROM menu_item_ingredients WHERE menu_item_id = ?", [menu_item_id]);
      for (const ing of ingredients) {
        await run(
          "INSERT INTO menu_item_ingredients (menu_item_id, inventory_item_id, quantity_required) VALUES (?, ?, ?)",
          [menu_item_id, ing.inventory_item_id, ing.quantity_required]
        );
      }
      await run("COMMIT");
      const menuItem = await get("SELECT name FROM menu_items WHERE id = ?", [menu_item_id]);
      await createLog("RECIPE", "UPDATE", req.user?.id, req.user?.name, menu_item_id.toString(), menuItem?.name, { ingredients });
      broadcastManagementEvent("INVENTORY_UPDATE", { menu_item_id: Number(menu_item_id) });
      broadcastManagementEvent("MENU_UPDATE", { reason: "inventory" });
      res.json({ success: true, menu_item_id });
    } catch (err) {
      await run("ROLLBACK");
      throw err;
    }
  } catch (error) { next(error); }
};

// ── Manager auth & profile ────────────────────────────────────────────────────

/*
 * getManagerProfile reads the manager_profile setting and merges it with the
 * DEFAULT_MANAGER so missing fields always have sensible fallback values.
 */
const getManagerProfile = async () => {
  const row = await get("SELECT value FROM restaurant_settings WHERE key = 'manager_profile'");
  if (!row) return { ...DEFAULT_MANAGER };
  try { return { ...DEFAULT_MANAGER, ...JSON.parse(row.value) }; }
  catch { return { ...DEFAULT_MANAGER }; }
};

/* managerAuth validates the submitted ID and password against the stored profile. */
const managerAuth = async (req, res, next) => {
  try {
    const { id, password } = req.body;
    if (!id || !password) return next(createHttpError(400, "ID and password are required"));
    const profile = await getManagerProfile();

    // Support migration from plaintext stored password -> bcrypt-hashed password.
    const credentials = await verifyManagerCredentials(id, password, profile);
    const passwordMatches = credentials.matches;
    if (
      passwordMatches
      && credentials.needsHash
    ) {
      try {
        const hashed = await hashManagerPassword(password);
        const migrated = { ...profile, password: hashed };
        await run(
          "INSERT INTO restaurant_settings (key, value) VALUES ('manager_profile', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
          [JSON.stringify(migrated)]
        );
        profile.password = hashed;
      } catch (mErr) {
        console.error("Failed to migrate manager password to hashed form:", mErr);
      }
    }

    if (passwordMatches) {
      if (!process.env.JWT_SECRET) {
        console.error("JWT_SECRET not configured. Refusing to issue auth token.");
        return res.status(500).json({ success: false, message: "Server misconfiguration: missing JWT secret" });
      }
      const sessionId = crypto.randomBytes(16).toString("hex");
      const token = jwt.sign({ role: "manager", id: profile.id, sessionId }, process.env.JWT_SECRET, { expiresIn: "7d" });
      const sessionPayload = {
        sessionId,
        managerId: profile.id,
        expiresAt: Date.now() + 7 * 24 * 60 * 60 * 1000,
      };
      await run(
        "INSERT INTO restaurant_settings (key, value) VALUES ('manager_session', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        [JSON.stringify(sessionPayload)]
      );
      setAuthCookie(res, req, "manager", token);
      res.json({ success: true, id: profile.id, name: profile.name });
    } else {
      res.status(401).json({ success: false, message: "Invalid credentials" });
    }
  } catch (error) { next(error); }
};

/*
 * managerResetPassword accepts a reset token (issued by sendResetEmail) and a
 * new password. It verifies the token, hashes the new password, and stores the
 * updated manager_profile value in restaurant_settings.
 */
const managerResetPassword = async (req, res, next) => {
  try {
    const { token, newPassword } = req.body;
    if (!token || !newPassword) return next(createHttpError(400, "Token and newPassword are required"));
    if (!process.env.JWT_SECRET) return res.status(500).json({ success: false, message: "Server misconfiguration: missing JWT secret" });
    let payload;
    try {
      payload = jwt.verify(token, process.env.JWT_SECRET);
    } catch (err) {
      return res.status(400).json({ success: false, message: "Invalid or expired reset token" });
    }
    if (!payload || payload.action !== 'reset_manager_password') return res.status(400).json({ success: false, message: "Invalid reset token" });
    const profile = await getManagerProfile();
    if (payload.id !== profile.id) return res.status(400).json({ success: false, message: "Invalid reset token" });
    const passwordError = validateManagerPassword(newPassword);
    if (passwordError) return res.status(400).json({ success: false, message: passwordError });
    const hashed = await hashManagerPassword(newPassword);
    const updated = { ...profile, password: hashed };
    await run(
      "INSERT INTO restaurant_settings (key, value) VALUES ('manager_profile', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      [JSON.stringify(updated)]
    );
    await createLog("SYSTEM", "MANAGER_PASSWORD_RESET", "system", "System", "manager", profile.name, {});
    res.json({ success: true, message: "Password reset successfully" });
  } catch (error) { next(error); }
};

/*
 * getManagerProfileRoute returns the profile without the password field.
 * The password must never be sent to the client.
 */
const getManagerProfileRoute = async (req, res, next) => {
  try {
    const profile = await getManagerProfile();
    const { password: _pw, ...safe } = profile;
    res.json(safe);
  } catch (error) { next(error); }
};

/*
 * updateManagerProfile merges only the provided fields into the current
 * profile. An empty string for password is ignored so the manager does not
 * accidentally clear their password by submitting the form with that field blank.
 */
const updateManagerProfile = async (req, res, next) => {
  try {
    const { name, id, password, email, phone } = req.body;
    const current = await getManagerProfile();
    const passwordError = password !== undefined && password !== ""
      ? validateManagerPassword(password)
      : null;
    if (passwordError) throw createHttpError(400, passwordError);
    const updated = {
      ...current,
      ...(name !== undefined && { name }),
      ...(id !== undefined && { id }),
      ...(password !== undefined && password !== "" && { password: await hashManagerPassword(password) }),
      ...(email !== undefined && { email }),
      ...(phone !== undefined && { phone }),
    };
    await run(
      "INSERT INTO restaurant_settings (key, value) VALUES ('manager_profile', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      [JSON.stringify(updated)]
    );
    await createLog("SYSTEM", "UPDATE_MANAGER_PROFILE", updated.id, updated.name, "manager", "Manager Profile", { name: updated.name, email: updated.email });
    broadcastManagementEvent("SETTINGS_UPDATE", { key: "manager_profile" });
    const { password: _pw, ...safe } = updated;
    res.json({ success: true, profile: safe });
  } catch (error) { next(error); }
};

// ── Password reset email ──────────────────────────────────────────────────────

/*
 * sendResetEmail sends a short-lived password-reset link to the registered email.
 * Unregistered addresses receive the same generic success message as a request
 * accepted by the provider, preventing email enumeration.
 */
const sendResetEmail = async (req, res, next) => {
  try {
    const { email } = req.body;
    if (!email) return next(createHttpError(400, "Email address is required"));

    const profile = await getManagerProfile();
    if (!profile.email || profile.email.toLowerCase() !== email.toLowerCase()) {
      return res.json({ success: true, message: "If that email is registered, a reset message has been sent." });
    }

    const resend = getResend();
    if (!resend) {
      return res.status(503).json({ success: false, message: "Email service not configured. Please set RESEND_API_KEY in the backend .env file." });
    }

    const from = process.env.EMAIL_FROM || "onboarding@resend.dev";
    // The browser origin follows the address the manager used to open the app,
    // including LAN IP changes. RESET_BASE_URL is only a fallback for clients
    // that do not send an Origin header.
    const resetBaseUrl = req.get("origin") || process.env.RESET_BASE_URL;
    if (!resetBaseUrl) {
      return res.status(503).json({ success: false, message: "Could not determine the app address for the reset link. Open the app and try again." });
    }
    // Issue a short-lived reset token instead of emailing the password directly.
    if (!process.env.JWT_SECRET) {
      console.error("JWT_SECRET not configured. Cannot issue reset token.");
      return res.status(500).json({ success: false, message: "Server misconfiguration: missing JWT secret" });
    }
    const resetToken = jwt.sign({ id: profile.id, action: 'reset_manager_password' }, process.env.JWT_SECRET, { expiresIn: '1h' });
    let resetUrl;
    try {
      const baseUrl = new URL(resetBaseUrl);
      if (baseUrl.protocol !== "http:" && baseUrl.protocol !== "https:") {
        throw new Error("RESET_BASE_URL must use HTTP or HTTPS.");
      }
      resetUrl = new URL("/manager-reset", baseUrl);
      resetUrl.searchParams.set("token", resetToken);
    } catch (error) {
      console.error("Invalid RESET_BASE_URL configuration:", error.message);
      return res.status(500).json({ success: false, message: "Password reset email URL is misconfigured. Check RESET_BASE_URL in the backend .env file." });
    }
    let sendResult;
    try {
      sendResult = await resend.emails.send({
        from: `BP DragonFly Garden <${from}>`,
        to: profile.email,
        subject: "Reset your Manager password — BP DragonFly Garden",
        html: `
          <div style="font-family: Georgia, serif; max-width: 480px; margin: 0 auto; padding: 32px; background: #fdf8f0; border-radius: 16px;">
            <h1 style="font-size: 22px; color: #2d4a22; margin-bottom: 8px;">BP DragonFly Garden 🌿</h1>
            <p style="color: #555; margin-bottom: 24px;">You requested a password reset for the manager dashboard. Click the link below to set a new password. This link expires in 60 minutes.</p>
            <div style="background: #fff; border-radius: 12px; padding: 20px; border: 1px solid #e5ddd0;">
              <p style="margin: 0 0 8px;"><a href="${resetUrl.toString()}" style="color:#2d4a22;">Reset Manager Password</a></p>
            </div>
            <p style="margin-top: 24px; font-size: 13px; color: #999;">If you did not request this, please ignore this email.</p>
          </div>
        `,
      });
    } catch (error) {
      console.error("Resend failed to accept manager password reset email:", error.message || "Unknown provider error");
      return res.status(502).json({ success: false, message: "The email service could not send the reset message. Please try again later." });
    }
    if (!sendResult || sendResult.error) {
      console.error("Resend rejected manager password reset email:", sendResult && sendResult.error && sendResult.error.message || "Unknown provider error");
      return res.status(502).json({ success: false, message: "The email service could not send the reset message. Please try again later." });
    }
    if (!sendResult.data || !sendResult.data.id) {
      console.error("Resend returned no email ID for manager password reset.");
      return res.status(502).json({ success: false, message: "The email service could not confirm the reset message. Please try again later." });
    }

    await createLog("SYSTEM", "PASSWORD_RESET_EMAIL_SENT", "system", "System", "manager", profile.name, { email: profile.email });
    res.json({ success: true, message: "If that email is registered, a reset message has been sent." });
  } catch (error) { next(error); }
};

// ── Backups ───────────────────────────────────────────────────────────────────

const getBackups = async (req, res, next) => {
  try {
    if (!fs.existsSync(backupsDir)) fs.mkdirSync(backupsDir, { recursive: true });
    const files = fs.readdirSync(backupsDir)
      .filter(f => {
        // Only expose full archive backups (tar.gz or tar.gz.enc)
        return f.startsWith("full_backup_") || f.endsWith(".tar.gz") || f.endsWith(".tar.gz.enc");
      })
      .map(f => {
        const stats = fs.statSync(path.join(backupsDir, f));
        return {
          filename: f,
          size: stats.size,
          created_at: stats.mtime
        };
      })
      .sort((a, b) => b.created_at - a.created_at);
    res.json(files);
  } catch (error) { next(error); }
};

const createBackup = async (req, res, next) => {
  try {
    const { filename, overwrite } = req.body || {};
    if (!fs.existsSync(backupsDir)) fs.mkdirSync(backupsDir, { recursive: true });

    // Create a comprehensive full backup archive (same as nightly/cloud backups)
    const { createLocalBackupOnly } = require("../services/cloudBackupService");

    // Ensure writes are checkpointed
    try { await run("PRAGMA wal_checkpoint(TRUNCATE)"); } catch (e) { /* continue */ }

    await createLocalBackupOnly(backupsDir);

    // Find the most recent full backup (could be .tar.gz or .tar.gz.enc)
    const candidates = fs.readdirSync(backupsDir)
      .filter(f => f.startsWith("full_backup_") || f.endsWith(".tar.gz") || f.endsWith(".tar.gz.enc"))
      .map(f => ({ name: f, time: fs.statSync(path.join(backupsDir, f)).mtime.getTime() }))
      .sort((a, b) => b.time - a.time);

    if (candidates.length === 0) {
      return next(createHttpError(500, "Failed to create backup"));
    }

    let created = candidates[0].name;

    // If user supplied a filename, rename the created archive to that name (preserve .enc suffix if present)
    if (filename && filename.trim()) {
      let base = filename.replace(/[^a-zA-Z0-9_.-]/g, '');
      if (!base) base = `manual_${Date.now()}`;

      const src = path.join(backupsDir, created);
      const hasEnc = created.endsWith('.enc');
      const ext = hasEnc ? '.tar.gz.enc' : '.tar.gz';
      let finalName = base;
      if (!finalName.endsWith(ext)) finalName = `${finalName}${ext}`;
      const dest = path.join(backupsDir, finalName);

      if (fs.existsSync(dest) && !overwrite) {
        return res.status(409).json({ success: false, message: "A backup with this name already exists." });
      }

      fs.renameSync(src, dest);
      created = finalName;
    }

    await createLog("SYSTEM", "CREATE_BACKUP", req.user?.id, req.user?.name, "system", "Backup Archive", { filename: created });
    broadcastManagementEvent("BACKUP_UPDATE");
    res.json({ success: true, message: "Full backup archive created successfully", filename: created });
  } catch (error) { next(error); }
};

const extractAndRestoreTar = async (tarPath) => {
  const { spawnSync } = require("child_process");
  const targetExtractDir = path.join(tmpDir, `restore-extract-${Date.now()}`);
  if (!fs.existsSync(targetExtractDir)) {
    fs.mkdirSync(targetExtractDir, { recursive: true });
  }

  const tarArgs = ["-xzf", tarPath, "-C", targetExtractDir];
  const tarResult = spawnSync("tar", tarArgs);
  if (tarResult.error) {
    throw tarResult.error;
  }
  if (tarResult.status !== 0) {
    throw new Error(`tar extraction failed with code ${tarResult.status}`);
  }

  const findInDir = (dir, nameToFind, isDirGoal = false) => {
    if (!fs.existsSync(dir)) return null;
    const queue = [dir];
    while (queue.length > 0) {
      const current = queue.shift();
      const entries = fs.readdirSync(current, { withFileTypes: true });
      for (const entry of entries) {
        const fullPath = path.join(current, entry.name);
        if (entry.name === nameToFind) {
          if (isDirGoal && entry.isDirectory()) return fullPath;
          if (!isDirGoal && entry.isFile()) return fullPath;
        }
        if (entry.isDirectory()) {
          queue.push(fullPath);
        }
      }
    }
    return null;
  };

  const globCopy = (srcDir, destDir) => {
    if (!fs.existsSync(srcDir)) return;
    if (!fs.existsSync(destDir)) fs.mkdirSync(destDir, { recursive: true });
    const entries = fs.readdirSync(srcDir, { withFileTypes: true });
    for (const entry of entries) {
      const srcPath = path.join(srcDir, entry.name);
      const destPath = path.join(destDir, entry.name);
      if (entry.isDirectory()) {
        globCopy(srcPath, destPath);
      } else {
        fs.copyFileSync(srcPath, destPath);
      }
    }
  };

  const extDbPath = findInDir(targetExtractDir, "database.sqlite", false);
  if (extDbPath) {
    fs.copyFileSync(extDbPath, dbPath);
    console.log(`[Restore] Successfully restored database.sqlite`);
  }

  const extEnv = findInDir(targetExtractDir, ".env", false);
  if (extEnv) {
    const destEnv = path.join(__dirname, "../../.env");
    fs.copyFileSync(extEnv, destEnv);
    console.log(`[Restore] Successfully restored .env`);
  }
  const extEnvLocal = findInDir(targetExtractDir, ".env.local", false);
  if (extEnvLocal) {
    const destEnvLocal = path.join(__dirname, "../../.env.local");
    fs.copyFileSync(extEnvLocal, destEnvLocal);
    console.log(`[Restore] Successfully restored .env.local`);
  }

  const extMenuImages = findInDir(targetExtractDir, "menu-images", true);
  if (extMenuImages) {
    const destMenuImages = path.resolve(__dirname, "../../../frontend/public/menu-images");
    globCopy(extMenuImages, destMenuImages);
    console.log(`[Restore] Successfully restored menu-images`);
  }

  const extFeedbackImages = findInDir(targetExtractDir, "feedback-images", true);
  if (extFeedbackImages) {
    const destFeedbackImages = path.resolve(__dirname, "../../../frontend/public/feedback-images");
    globCopy(extFeedbackImages, destFeedbackImages);
    console.log(`[Restore] Successfully restored feedback-images`);
  }

  const extUploads = findInDir(targetExtractDir, "uploads", true);
  if (extUploads) {
    const destUploads = path.resolve(__dirname, "../../uploads");
    globCopy(extUploads, destUploads);
    console.log(`[Restore] Successfully restored uploads`);
  }

  try {
    fs.rmSync(targetExtractDir, { recursive: true, force: true });
  } catch (e) {}
};

const performRestore = async (filePath, originalFilename) => {
  // Ensure pending writes are checkpointed before closing
  await run("PRAGMA wal_checkpoint(TRUNCATE)");

  // Make a safe backup of the current DB in case we need to roll back
  const timestamp = Date.now();
  const backupPath = `${dbPath}.bak.${timestamp}`;
  try {
    if (fs.existsSync(dbPath)) fs.copyFileSync(dbPath, backupPath);
  } catch (e) {
    console.warn("[Restore] Failed to create DB backup, continuing:", e);
  }

  // Close the shared DB connection before replacing the file
  try {
    const dbModule = require("../database/db");
    if (dbModule && typeof dbModule.close === "function") {
      await dbModule.close();
      console.log("[Restore] Closed DB connection for safe restore");
    }
  } catch (e) {
    console.warn("[Restore] Error closing DB module:", e);
  }

  let restoredDb = false;
  try {
    if (originalFilename.endsWith(".tar.gz.enc") || originalFilename.endsWith(".enc")) {
      const encKey = process.env.BACKUP_ENC_KEY || null;
      if (!encKey) {
        throw new Error("BACKUP_ENC_KEY not configured; cannot decrypt backup.");
      }
      const decTarPath = path.join(tmpDir, `decrypted-tar-${Date.now()}.tar.gz`);
      const { decryptFile } = require("../services/cloudBackupService");
      decryptFile(filePath, decTarPath, encKey);
      await extractAndRestoreTar(decTarPath);
      try { fs.unlinkSync(decTarPath); } catch (e) {}
      restoredDb = true;
    } else if (originalFilename.endsWith(".tar.gz")) {
      await extractAndRestoreTar(filePath);
      restoredDb = true;
    } else {
      // For a plain .sqlite file, atomically copy into place
      const tmpTarget = `${dbPath}.tmp.${timestamp}`;
      fs.copyFileSync(filePath, tmpTarget);
      fs.renameSync(tmpTarget, dbPath);
      restoredDb = true;
    }

    // If DB restored, validate integrity before continuing
    if (restoredDb) {
      // Open a temporary connection to run integrity_check
      const sqlite3 = require("sqlite3").verbose();
      await new Promise((resolve, reject) => {
        const tempDb = new sqlite3.Database(dbPath, (err) => {
          if (err) return reject(err);
          tempDb.get("PRAGMA integrity_check;", (pcErr, row) => {
            if (pcErr) {
              tempDb.close(() => {});
              return reject(pcErr);
            }
            const res = row ? Object.values(row)[0] : null;
            tempDb.close(() => {
              if (res !== "ok") return reject(new Error(`Integrity check failed: ${res}`));
              return resolve(true);
            });
          });
        });
      });

      console.log("[Restore] Restored DB integrity_check OK");
    }
  } catch (e) {
    // Attempt rollback
    console.error("[Restore] Error during restore, attempting rollback:", e);
    try {
      if (fs.existsSync(backupPath)) {
        fs.copyFileSync(backupPath, dbPath);
        console.log("[Restore] Rolled back to previous DB from backup");
      }
    } catch (rbErr) {
      console.error("[Restore] Failed to rollback DB:", rbErr);
    }
    // Reopen DB so application continues running with original DB
    try {
      const dbModule = require("../database/db");
      if (dbModule && typeof dbModule.open === "function") await dbModule.open();
    } catch (openErr) {
      console.error("[Restore] Failed to reopen DB after rollback:", openErr);
    }
    throw e;
  }

  // Remove WAL/SHM from restored DB if present
  if (fs.existsSync(dbWalPath)) {
    try { fs.unlinkSync(dbWalPath); } catch (e) {}
  }
  if (fs.existsSync(dbShmPath)) {
    try { fs.unlinkSync(dbShmPath); } catch (e) {}
  }

  // Reopen main DB connection for the running app
  try {
    const dbModule = require("../database/db");
    if (dbModule && typeof dbModule.open === "function") await dbModule.open();
    console.log("[Restore] Reopened DB connection after restore");
  } catch (e) {
    console.error("[Restore] Failed to reopen DB after restore:", e);
    throw e;
  }
};

const restoreBackup = async (req, res, next) => {
  try {
    const { filename } = req.body;
    if (!filename) return next(createHttpError(400, "Filename is required"));
    
    const finalName = sanitizeFilename(filename);
    const sourcePath = path.join(backupsDir, finalName);
    
    if (!fs.existsSync(sourcePath)) {
      return res.status(404).json({ success: false, message: "Backup file not found" });
    }
    
    await performRestore(sourcePath, finalName);
    
    await createLog("SYSTEM", "RESTORE_BACKUP", req.user?.id, req.user?.name, "system", "Database", { filename: finalName });
    broadcastManagementEvent("DATA_REFRESH");
    res.json({ success: true, message: "System restored successfully from backup" });
  } catch (error) { next(error); }
};

const getCloudBackups = async (req, res, next) => {
  try {
    const backups = await listCloudBackups();
    res.json(backups);
  } catch (error) {
    next(error);
  }
};

const restoreCloudBackup = async (req, res, next) => {
  try {
    const { filename } = req.body;
    if (!filename) return next(createHttpError(400, "Filename is required"));

    const finalName = sanitizeFilename(filename);
    if (!finalName) return next(createHttpError(400, "Invalid filename"));

    const tempPath = path.join(tmpDir, `cloud-restore-${Date.now()}-${finalName}`);
    await downloadCloudBackup(finalName, tempPath);

    await performRestore(tempPath, finalName);
    
    if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);

    await createLog("SYSTEM", "RESTORE_CLOUD_BACKUP", req.user?.id, req.user?.name, "system", "Database", { filename: finalName });
    broadcastManagementEvent("DATA_REFRESH");
    res.json({ success: true, message: "System restored successfully from cloud backup" });
  } catch (error) { next(error); }
};

const restoreUploadedBackup = async (req, res, next) => {
  try {
    const file = req.file;
    if (!file) return next(createHttpError(400, "Backup file is required"));
    
    // Only accept full archive backups via upload (.tar.gz, .tar.gz.enc, .enc)
    const isSupported = file.originalname.endsWith(".tar.gz") || file.originalname.endsWith(".tar.gz.enc") || file.originalname.endsWith(".enc");
    if (!isSupported) {
      fs.unlinkSync(file.path);
      return next(createHttpError(400, "Uploaded file must be a full backup archive (.tar.gz or .tar.gz.enc)"));
    }

    await performRestore(file.path, file.originalname);
    
    if (fs.existsSync(file.path)) fs.unlinkSync(file.path);

    await createLog("SYSTEM", "RESTORE_UPLOADED_BACKUP", req.user?.id, req.user?.name, "system", "Database", { filename: file.originalname });
    broadcastManagementEvent("DATA_REFRESH");
    res.json({ success: true, message: "System restored successfully from uploaded backup" });
  } catch (error) { next(error); }
};

const downloadBackup = async (req, res, next) => {
  try {
    const { filename } = req.query;
    if (!filename) return next(createHttpError(400, "Filename is required"));
    const finalName = sanitizeFilename(String(filename));
    const sourcePath = path.join(backupsDir, finalName);
    if (!fs.existsSync(sourcePath)) {
      return res.status(404).json({ success: false, message: "Backup file not found" });
    }
    res.download(sourcePath, finalName);
  } catch (error) { next(error); }
};

// ── System Updates ────────────────────────────────────────────────────────────

/**
 * Read version from version.json file
 */
const readVersion = () => {
  const version = JSON.parse(fs.readFileSync(versionFile, "utf8"));
  const numericFields = ["major", "minor", "patch", "build"];
  if (
    !version
    || numericFields.some((field) => !Number.isSafeInteger(version[field]) || version[field] < 0)
    || typeof version.beta !== "boolean"
  ) {
    throw new Error("The application's version.json is invalid.");
  }
  return version;
};

const formatVersion = (version) => {
  const versionStr = `v${version.major}.${version.minor}.${version.patch}.${version.build}`;
  return version.beta ? `${versionStr} Beta` : versionStr;
};

const checkSystemVersion = async (_req, res) => {
  try {
    const [status, version] = await Promise.all([
      getSystemUpdateService().getUpdateStatus(),
      Promise.resolve(readVersion()),
    ]);
    res.json({
      ...status,
      version: formatVersion(version),
      version_details: version,
    });
  } catch (error) {
    if (error.status) {
      return res.status(error.status).json({ message: redactUpdateError(error.message) });
    }
    console.error("System update check failed:", redactUpdateError(error.message));
    return res.status(503).json({
      message: "Could not check for updates. Verify the server's internet connection, configured Git origin, and update branch.",
    });
  }
};

const getSystemUpdateStatus = (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  return res.json(getSystemUpdateService().getOperationStatus());
};

const performSystemUpdate = async (req, res) => {
  try {
    const service = getSystemUpdateService();
    const result = await service.applyUpdate(req.body?.targetCommit);
    try {
      await createLog("SYSTEM", "UPDATE_SUCCESS", req.user?.id || "manager", req.user?.name || "Manager", null, null, {
        commit: result.commit,
        logs: result.logs.join("\n"),
        backup: result.backup,
        timestamp: new Date().toISOString(),
      });
    } catch (auditError) {
      console.error("System update completed but its audit log could not be saved:", redactUpdateError(auditError.message));
    }
    return res.json(result);
  } catch (error) {
    const safeMessage = redactUpdateError(String(error.stderr || error.message || "Unknown update error")).slice(-3000);
    const logs = Array.isArray(error.updateLogs)
      ? error.updateLogs.map((entry) => redactUpdateError(entry))
      : [];
    try {
      await createLog("SYSTEM", "UPDATE_FAILED", req.user?.id || "manager", req.user?.name || "Manager", null, null, {
        error: safeMessage,
        logs: logs.join("\n"),
        timestamp: new Date().toISOString(),
      });
    } catch (auditError) {
      console.error("Failed to save the system update failure audit log:", redactUpdateError(auditError.message));
    }
    return res.status(error.status || 500).json({
      success: false,
      message: `Update failed: ${safeMessage}`,
      logs,
    });
  }
};

const recoverInterruptedSystemUpdate = () => getSystemUpdateService().recoverInterruptedUpdate();

module.exports = {
  createLog,
  getLogs,
  getFinanceData,
  getFinanceObligationReminders,
  createFinanceObligation,
  updateFinanceObligation,
  payFinanceObligation,
  createFinanceExpense,
  deleteFinanceExpense,
  getSettings,
  getPublicSettings,
  updateSetting,
  getEmployees,
  createEmployee,
  updateEmployee,
  verifyEmployee,
  getInventory,
  createInventoryItem,
  updateInventoryStock,
  getRecipes,
  updateRecipe,
  managerAuth,
  getManagerProfileRoute,
  updateManagerProfile,
  managerResetPassword,
  sendResetEmail,
  getDataResetOptions,
  performDataReset,
  getBackups,
  createBackup,
  restoreBackup,
  getCloudBackups,
  restoreCloudBackup,
  restoreUploadedBackup,
  downloadBackup,
  checkSystemVersion,
  getSystemUpdateStatus,
  performSystemUpdate,
  recoverInterruptedSystemUpdate,
  setBroadcast,
};
