const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { router, normalizeStartupDiagnostic } = require("./customerStartupDiagnostics");

test("normalizes only bounded, non-identifying startup diagnostics", () => {
  assert.deepEqual(normalizeStartupDiagnostic({
    stage: "menu",
    result: "failure",
    duration_ms: 10000,
    attempt: 2,
    failure_kind: "network",
    browser: "safari",
    os: "ios",
  }), {
    stage: "menu",
    result: "failure",
    duration_ms: 10000,
    attempt: 2,
    failure_kind: "network",
    browser: "safari",
    os: "ios",
  });
});

test("rejects malformed, unbounded, or identifying diagnostic fields", () => {
  assert.equal(normalizeStartupDiagnostic({
    stage: "menu",
    result: "failure",
    duration_ms: 10000,
    attempt: 1,
    failure_kind: "timeout",
    qr_code: "must-not-be-sent",
  }), null);
  assert.equal(normalizeStartupDiagnostic({
    stage: "menu",
    result: "failure",
    duration_ms: 120001,
    attempt: 1,
  }), null);
  assert.equal(normalizeStartupDiagnostic({
    stage: "app_start",
    result: "failure",
    duration_ms: 100,
    attempt: 1,
  }), null);
  assert.equal(normalizeStartupDiagnostic({
    stage: "menu",
    result: "failure",
    duration_ms: 100,
    attempt: 1,
  }), null);
});

test("accepts valid diagnostics and rejects unexpected payload fields", async () => {
  const app = express();
  app.use(express.json());
  app.use("/diagnostics/customer-startup", router);
  const server = app.listen(0, "127.0.0.1");

  try {
    await new Promise((resolve) => server.once("listening", resolve));
    const address = server.address();
    const url = `http://127.0.0.1:${address.port}/diagnostics/customer-startup`;
    const accepted = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        stage: "table",
        result: "failure",
        duration_ms: 450,
        attempt: 1,
        failure_kind: "http_error",
        browser: "safari",
        os: "ios",
      }),
    });
    assert.equal(accepted.status, 202);

    const rejected = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        stage: "table",
        result: "failure",
        duration_ms: 450,
        attempt: 1,
        failure_kind: "http_error",
        qr_code: "must-not-be-sent",
      }),
    });
    assert.equal(rejected.status, 400);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
