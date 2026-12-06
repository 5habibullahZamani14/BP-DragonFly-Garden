import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

const registerScript = readFileSync(resolve(process.cwd(), "public", "registerSW.js"), "utf8");

const runRegisterScript = (hasController: boolean, sessionStorage = new Map<string, string>()) => {
  let controllerChange: (() => void) | undefined;
  let preloadError: ((event: { preventDefault: () => void }) => void) | undefined;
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
    addEventListener: vi.fn((type: string, listener: (event: { preventDefault: () => void }) => void) => {
      if (type === "vite:preloadError") preloadError = listener;
    }),
  };

  runInNewContext(registerScript, {
    navigator: { serviceWorker },
    window,
    console,
    Date,
    sessionStorage: {
      getItem: (key: string) => sessionStorage.get(key) ?? null,
      setItem: (key: string, value: string) => sessionStorage.set(key, value),
    },
  });

  if (!controllerChange) throw new Error("The service worker did not register a controllerchange listener.");
  controllerChange();
  return { reload, firePreloadError: preloadError, sessionStorage };
};

describe("service worker first-install behavior", () => {
  it("does not reload when a new visitor receives the first controller", () => {
    expect(runRegisterScript(false).reload).not.toHaveBeenCalled();
  });

  it("reloads when an existing controller is replaced by an update", () => {
    expect(runRegisterScript(true).reload).toHaveBeenCalledOnce();
  });

  it("reloads once when Vite cannot load a stale asset", () => {
    const { reload, firePreloadError } = runRegisterScript(false);
    const preventDefault = vi.fn();

    firePreloadError?.({ preventDefault });
    firePreloadError?.({ preventDefault });

    expect(preventDefault).toHaveBeenCalledTimes(2);
    expect(reload).toHaveBeenCalledOnce();
  });

  it("does not loop when stale assets persist across a reload", () => {
    const sessionStorage = new Map<string, string>();
    const firstLoad = runRegisterScript(false, sessionStorage);
    firstLoad.firePreloadError?.({ preventDefault: vi.fn() });
    const secondLoad = runRegisterScript(false, sessionStorage);
    secondLoad.firePreloadError?.({ preventDefault: vi.fn() });

    expect(firstLoad.reload).toHaveBeenCalledOnce();
    expect(secondLoad.reload).not.toHaveBeenCalled();
  });
});
