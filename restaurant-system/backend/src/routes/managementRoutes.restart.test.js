const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");
const jwt = require("jsonwebtoken");
const { test } = require("node:test");

const jwtSecret = "management-restart-route-test-secret";
process.env.JWT_SECRET = jwtSecret;

const db = require("../database/db");
const managementRoutes = require("./managementRoutes");

const sendRestartRequest = (url, token) => new Promise((resolve, reject) => {
  const request = http.request(url, {
    method: "POST",
    headers: {
      ...(token ? { Cookie: `dfg_manager_session=${token}` } : {}),
      Connection: "close",
    },
  }, (response) => {
    let responseBody = "";
    response.setEncoding("utf8");
    response.on("data", (chunk) => { responseBody += chunk; });
    response.on("end", () => {
      const body = response.headers["content-type"]?.includes("application/json")
        ? JSON.parse(responseBody)
        : responseBody;
      resolve({ status: response.statusCode, body });
    });
  });
  request.on("error", reject);
  request.end();
});

test("manager restart schedules its worker before acknowledging and shuts down after the response", async () => {
  const originalGet = db.get;
  const originalJwtSecret = process.env.JWT_SECRET;
  const sessionId = "restart-test-session";
  const managerId = "restart-test-manager";
  const token = jwt.sign(
    { id: managerId, role: "manager", sessionId },
    jwtSecret,
    { expiresIn: "5m" },
  );
  let restartCalls = 0;
  let shutdownReason = null;
  const app = express();
  app.use(managementRoutes);
  app.use((error, _req, res, _next) => {
    res.status(error.statusCode || 500).json({ success: false, message: error.message });
  });
  const server = http.createServer(app);

  db.get = (query, params, callback) => {
    assert.match(query, /restaurant_settings/);
    assert.equal(params[0], "manager_session");
    callback(null, {
      value: JSON.stringify({
        sessionId,
        managerId,
        expiresAt: Date.now() + 60_000,
      }),
    });
  };
  managementRoutes.setupRestartHandler(async () => {
    throw new Error("Task Scheduler is unavailable.");
  });
  managementRoutes.setupShutdownHandler((reason) => { shutdownReason = reason; });

  try {
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${server.address().port}/system/restart`;

    const unauthorized = await sendRestartRequest(url);
    assert.equal(unauthorized.status, 401);
    assert.equal(restartCalls, 0);

    const unavailable = await sendRestartRequest(url, token);
    assert.equal(unavailable.status, 500);
    assert.equal(unavailable.body.message, "Task Scheduler is unavailable.");
    assert.equal(shutdownReason, null);

    managementRoutes.setupRestartHandler(async () => { restartCalls += 1; });
    const accepted = await sendRestartRequest(url, token);
    assert.equal(accepted.status, 202);
    assert.equal(accepted.body.success, true);
    assert.equal(restartCalls, 1);
    assert.equal(shutdownReason, null);

    await new Promise((resolve) => setTimeout(resolve, 600));
    assert.equal(shutdownReason, "MANAGER_RESTART");
  } finally {
    await new Promise((resolve) => server.close(resolve));
    db.get = originalGet;
    managementRoutes.setupRestartHandler(null);
    managementRoutes.setupShutdownHandler(null);
    if (originalJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = originalJwtSecret;
    await db.close();
  }
});
