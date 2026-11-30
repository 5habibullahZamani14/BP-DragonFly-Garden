import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

const registerScript = readFileSync(resolve(process.cwd(), "public", "registerSW.js"), "utf8");

const runRegisterScript = (hasController: boolean) => {
  let controllerChange: (() => void) | undefined;
  const reload = vi.fn();
  const serviceWorker = {
    controller: hasController ? {} : null,
    addEventListener: (type: string, listener: () => void) => {
      if (type === "controllerchange") controllerChange = listener;
    },
    register: vi.fn().mockResolvedValue({ waiting: null }),
  };
  const window = {
    location: { reload },
    addEventListener: vi.fn(),
  };

  runInNewContext(registerScript, {
    navigator: { serviceWorker },
    window,
    console,
  });

  if (!controllerChange) throw new Error("The service worker did not register a controllerchange listener.");
  controllerChange();
  return reload;
};

describe("service worker first-install behavior", () => {
  it("does not reload when a new visitor receives the first controller", () => {
    expect(runRegisterScript(false)).not.toHaveBeenCalled();
  });

  it("reloads when an existing controller is replaced by an update", () => {
    expect(runRegisterScript(true)).toHaveBeenCalledOnce();
  });
});
