import { describe, expect, it } from "vitest";
import { calculateBillTotalCents } from "@/lib/billingMath";

describe("calculateBillTotalCents", () => {
  it("rounds to the nearest five sen", () => {
    expect(calculateBillTotalCents(1002)).toBe(1000);
    expect(calculateBillTotalCents(1003)).toBe(1005);
  });

  it("applies service charge before VAT and preserves zero rates", () => {
    expect(calculateBillTotalCents(10000, 0.1, 0.06)).toBe(11660);
    expect(calculateBillTotalCents(10000, 0, 0)).toBe(10000);
  });

  it("rounds the split charge after applying both fees", () => {
    expect(calculateBillTotalCents(1002, 0.1, 0.06)).toBe(1170);
  });
});
