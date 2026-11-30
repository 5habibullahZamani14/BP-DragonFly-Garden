const assert = require("node:assert/strict");
const test = require("node:test");
const {
  enterUpdateMaintenance,
  guardUpdateMaintenance,
  isUpdateMaintenanceActive,
  leaveUpdateMaintenance,
  markUpdateRestartRequired,
} = require("./updateMaintenance");

const createResponse = () => {
  const listeners = {};
  return {
    headers: {},
    statusCode: 200,
    setHeader(name, value) { this.headers[name] = value; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
    once(event, callback) { listeners[event] = callback; },
    finish() { listeners.finish?.(); },
  };
};

test.afterEach(() => leaveUpdateMaintenance());

test("maintenance blocks writes but allows reads and updater restart requests", async () => {
  await enterUpdateMaintenance();

  const rejectedResponse = createResponse();
  guardUpdateMaintenance({ method: "POST", path: "/orders" }, rejectedResponse, () => {
    assert.fail("writes must be blocked during update maintenance");
  });
  assert.equal(rejectedResponse.statusCode, 503);
  assert.equal(rejectedResponse.body.code, "SYSTEM_UPDATE_MAINTENANCE");

  let readPassed = false;
  guardUpdateMaintenance({ method: "GET", path: "/orders" }, createResponse(), () => { readPassed = true; });
  assert.equal(readPassed, true);

  let shutdownPassed = false;
  const shutdownResponse = createResponse();
  guardUpdateMaintenance({ method: "POST", path: "/management/system/shutdown" }, shutdownResponse, () => { shutdownPassed = true; });
  assert.equal(shutdownPassed, false);
  assert.equal(shutdownResponse.statusCode, 503);

  markUpdateRestartRequired();
  guardUpdateMaintenance({ method: "POST", path: "/management/system/shutdown" }, createResponse(), () => { shutdownPassed = true; });
  assert.equal(shutdownPassed, true);
});

test("maintenance waits for in-flight mutations to finish", async () => {
  leaveUpdateMaintenance();
  const response = createResponse();
  let requestPassed = false;
  guardUpdateMaintenance({ method: "POST", path: "/payments" }, response, () => { requestPassed = true; });
  assert.equal(requestPassed, true);

  const enteringMaintenance = enterUpdateMaintenance();
  assert.equal(isUpdateMaintenanceActive(), true);
  let completed = false;
  enteringMaintenance.then(() => { completed = true; });
  await Promise.resolve();
  assert.equal(completed, false);

  response.finish();
  await enteringMaintenance;
  assert.equal(completed, true);
});

test("maintenance fails closed when in-flight mutations do not drain in time", async () => {
  leaveUpdateMaintenance();
  guardUpdateMaintenance({ method: "POST", path: "/orders" }, createResponse(), () => {});

  await assert.rejects(enterUpdateMaintenance({ drainTimeoutMs: 5 }), /active operations did not finish in time/);
  assert.equal(isUpdateMaintenanceActive(), false);
});
