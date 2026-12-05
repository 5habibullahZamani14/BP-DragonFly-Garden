const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");
const jwt = require("jsonwebtoken");
const { test } = require("node:test");

const jwtSecret = "payment-menu-availability-route-test-secret";
const originalJwtSecret = process.env.JWT_SECRET;
process.env.JWT_SECRET = jwtSecret;

const db = require("../database/db");
const menuControllerPath = require.resolve("../controllers/menuController");
const routePath = require.resolve("./paymentRoutes");
const originalMenuControllerModule = require.cache[menuControllerPath];
const originalPaymentRoutesModule = require.cache[routePath];
const availabilityCalls = [];
require.cache[menuControllerPath] = {
  id: menuControllerPath,
  filename: menuControllerPath,
  loaded: true,
  exports: {
    setMenuItemAvailability: async (id, isAvailable) => {
      availabilityCalls.push({ id, isAvailable });
      return { id: Number(id), is_available: isAvailable };
    },
  },
};
delete require.cache[routePath];
const paymentRoutes = require("./paymentRoutes");

const sendRequest = (url, { token, body } = {}) => new Promise((resolve, reject) => {
  const payload = body === undefined ? undefined : JSON.stringify(body);
  const request = http.request(url, {
    method: "PATCH",
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(payload ? { "Content-Type": "application/json" } : {}),
      Connection: "close",
    },
  }, (response) => {
    let responseBody = "";
    response.setEncoding("utf8");
    response.on("data", (chunk) => { responseBody += chunk; });
    response.on("end", () => {
      resolve({
        status: response.statusCode,
        body: responseBody ? JSON.parse(responseBody) : null,
      });
    });
  });
  request.on("error", reject);
  if (payload) request.write(payload);
  request.end();
});

test("payment counter and manager can update manual availability; invalid and anonymous requests cannot", async () => {
  const originalGet = db.get;
  const sessions = {
    payment_counter_session: {
      sessionId: "payment-session",
      employee_id: "payment-counter",
      expiresAt: Date.now() + 60_000,
    },
    manager_session: {
      sessionId: "manager-session",
      managerId: "manager",
      expiresAt: Date.now() + 60_000,
    },
  };
  const app = express();
  const broadcasts = [];
  app.use(express.json());
  app.use("/payments", paymentRoutes((event) => broadcasts.push(event)));
  app.use((error, _req, res, _next) => {
    res.status(error.statusCode || 500).json({ message: error.message });
  });
  const server = http.createServer(app);

  db.get = (query, params, callback) => {
    const row = sessions[params[0]];
    callback(null, row ? { value: JSON.stringify(row) } : null);
  };

  try {
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${server.address().port}/payments/menu-items/2/availability`;
    const paymentToken = jwt.sign(
      { id: "payment-counter", role: "payment_counter", sessionId: "payment-session" },
      jwtSecret,
      { expiresIn: "5m" },
    );
    const managerToken = jwt.sign(
      { id: "manager", role: "manager", sessionId: "manager-session" },
      jwtSecret,
      { expiresIn: "5m" },
    );

    const anonymous = await sendRequest(url, { body: { is_available: false } });
    assert.equal(anonymous.status, 401);
    assert.equal(availabilityCalls.length, 0);

    const invalid = await sendRequest(url, {
      token: paymentToken,
      body: { is_available: false, stock_override: true },
    });
    assert.equal(invalid.status, 400);
    assert.equal(availabilityCalls.length, 0);

    const cashierUpdate = await sendRequest(url, {
      token: paymentToken,
      body: { is_available: false },
    });
    assert.equal(cashierUpdate.status, 200);
    assert.deepEqual(cashierUpdate.body, { success: true, id: 2, is_available: false });
    assert.deepEqual(availabilityCalls[0], { id: "2", isAvailable: false });
    assert.deepEqual(broadcasts[0], {
      type: "MENU_UPDATE",
      payload: { reason: "menu_availability", id: 2, is_available: false },
    });

    const managerUpdate = await sendRequest(url, {
      token: managerToken,
      body: { is_available: true },
    });
    assert.equal(managerUpdate.status, 200);
    assert.deepEqual(managerUpdate.body, { success: true, id: 2, is_available: true });
    assert.deepEqual(availabilityCalls[1], { id: "2", isAvailable: true });
    assert.equal(broadcasts.length, 2);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    db.get = originalGet;
    if (originalMenuControllerModule) require.cache[menuControllerPath] = originalMenuControllerModule;
    else delete require.cache[menuControllerPath];
    if (originalPaymentRoutesModule) require.cache[routePath] = originalPaymentRoutesModule;
    else delete require.cache[routePath];
    if (originalJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = originalJwtSecret;
    await db.close();
  }
});
