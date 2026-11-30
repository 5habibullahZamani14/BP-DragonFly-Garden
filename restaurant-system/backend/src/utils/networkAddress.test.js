const test = require("node:test");
const assert = require("node:assert/strict");
const os = require("node:os");
const {
  getLocalIpv4Addresses,
  getValidatedRequestBaseUrl,
  pickPreferredLocalIp,
} = require("./networkAddress");

test("local address selection uses the first reachable IPv4 address", (t) => {
  const originalNetworkInterfaces = os.networkInterfaces;
  t.after(() => {
    os.networkInterfaces = originalNetworkInterfaces;
  });
  os.networkInterfaces = () => ({
    ethernet: [
      { family: "IPv4", address: "192.168.1.20", internal: false },
      { family: "IPv4", address: "127.0.0.1", internal: true },
      { family: "IPv6", address: "::1", internal: true },
    ],
    wifi: [{ family: "IPv4", address: "192.168.50.1", internal: false }],
    link: [{ family: "IPv4", address: "169.254.1.1", internal: false }],
  });

  assert.equal(pickPreferredLocalIp(), "192.168.1.20");
});

test("request URLs reject spoofed hosts and forwarded protocol overrides", (t) => {
  const [localIp] = getLocalIpv4Addresses();
  if (!localIp) {
    t.skip("No local IPv4 address is available in this environment.");
    return;
  }

  assert.equal(
    getValidatedRequestBaseUrl({ protocol: "http", headers: { host: "attacker.example" } }),
    null
  );
  assert.equal(
    getValidatedRequestBaseUrl({ protocol: "http", headers: { host: "localhost:5000" } }),
    null
  );
  assert.equal(
    getValidatedRequestBaseUrl({
      protocol: "http",
      headers: { host: `${localIp}:5000`, "x-forwarded-proto": "https" },
    }),
    `http://${localIp}:5000`
  );
});
