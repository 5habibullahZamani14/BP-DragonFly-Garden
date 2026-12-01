import { afterEach, describe, expect, it, vi } from "vitest";
import { classifyStartupFailure, reportCustomerStartup } from "@/lib/startupDiagnostics";

const originalSendBeacon = Object.getOwnPropertyDescriptor(navigator, "sendBeacon");

afterEach(() => {
  if (originalSendBeacon) {
    Object.defineProperty(navigator, "sendBeacon", originalSendBeacon);
  } else {
    Reflect.deleteProperty(navigator, "sendBeacon");
  }
  vi.unstubAllGlobals();
});

describe("customer startup diagnostics", () => {
  it("sends only bounded timing and coarse platform categories", () => {
    const sendBeacon = vi.fn().mockReturnValue(true);
    Object.defineProperty(navigator, "sendBeacon", { configurable: true, value: sendBeacon });

    reportCustomerStartup({
      stage: "menu",
      result: "failure",
      duration_ms: 999999,
      attempt: 2,
      failure_kind: "network",
    });

    expect(sendBeacon).toHaveBeenCalledOnce();
    expect(sendBeacon.mock.calls[0][0]).toBe("/diagnostics/customer-startup");
    const blob = sendBeacon.mock.calls[0][1] as Blob;

    return blob.text().then((text) => {
      const payload = JSON.parse(text);
      expect(payload.duration_ms).toBe(120000);
      expect(payload.attempt).toBe(2);
      expect(payload).toMatchObject({
        stage: "menu",
        result: "failure",
        failure_kind: "network",
        browser: expect.any(String),
        os: expect.any(String),
      });
      expect(payload).not.toHaveProperty("qr_code");
      expect(payload).not.toHaveProperty("table_id");
    });
  });

  it("classifies failures without transmitting their raw messages", () => {
    expect(classifyStartupFailure(new Error("Request timed out after 10000ms"))).toBe("timeout");
    expect(classifyStartupFailure(new TypeError("Failed to fetch"))).toBe("network");
    const httpError = Object.assign(new Error("Server response"), { status: 503 });
    expect(classifyStartupFailure(httpError)).toBe("http_error");
    expect(classifyStartupFailure(new Error("Unexpected failure"))).toBe("unknown");
  });
});
