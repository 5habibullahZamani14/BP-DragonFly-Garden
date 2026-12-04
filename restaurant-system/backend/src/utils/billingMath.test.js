const test = require("node:test");
const assert = require("node:assert/strict");
const { calculateBillFromCents } = require("./billingMath");

test("bill calculation rounds the complete amount to the nearest five sen", () => {
  assert.deepEqual(calculateBillFromCents(1002), {
    subtotalCents: 1002,
    serviceChargeCents: 0,
    vatCents: 0,
    roundingCents: -2,
    totalCents: 1000,
  });
  assert.deepEqual(calculateBillFromCents(1003), {
    subtotalCents: 1003,
    serviceChargeCents: 0,
    vatCents: 0,
    roundingCents: 2,
    totalCents: 1005,
  });
});

test("bill calculation applies service charge before VAT and preserves zero rates", () => {
  assert.deepEqual(calculateBillFromCents(10000, 0.1, 0.06), {
    subtotalCents: 10000,
    serviceChargeCents: 1000,
    vatCents: 660,
    roundingCents: 0,
    totalCents: 11660,
  });
  assert.equal(calculateBillFromCents(10000, 0, 0).totalCents, 10000);
});
