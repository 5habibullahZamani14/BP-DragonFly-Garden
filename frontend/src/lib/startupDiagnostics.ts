export type StartupStage = "app_start" | "menu" | "table";
export type StartupResult = "started" | "timeout" | "success" | "failure";
export type StartupFailureKind = "timeout" | "network" | "http_error" | "unknown";

type StartupDiagnostic = {
  stage: StartupStage;
  result: StartupResult;
  duration_ms: number;
  attempt?: number;
  failure_kind?: StartupFailureKind;
};

export const classifyStartupFailure = (error: unknown): StartupFailureKind => {
  if (!(error instanceof Error)) return "unknown";
  if ("status" in error && typeof error.status === "number") return "http_error";
  if (/timed out|timeout/i.test(error.message)) return "timeout";
  if (error.name === "TypeError" || error.name === "AbortError") return "network";
  return "unknown";
};

const getBrowserFamily = () => {
  const ua = navigator.userAgent;
  if (/OPR\/|Opera/i.test(ua)) return "opera";
  if (/EdgA?\/|EdgiOS\//i.test(ua)) return "edge";
  if (/FxiOS\/|Firefox\//i.test(ua)) return "firefox";
  if (/CriOS\/|Chrome\//i.test(ua)) return "chrome";
  if (/Safari\//i.test(ua)) return "safari";
  return "other";
};

const getOperatingSystem = () => {
  const ua = navigator.userAgent;
  if (/iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1)) return "ios";
  if (/Android/i.test(ua)) return "android";
  if (/Windows/i.test(ua)) return "windows";
  if (/Macintosh|Mac OS X/i.test(ua)) return "macos";
  if (/Linux/i.test(ua)) return "linux";
  return "other";
};

export const reportCustomerStartup = (event: StartupDiagnostic) => {
  const payload = JSON.stringify({
    stage: event.stage,
    result: event.result,
    duration_ms: Math.max(0, Math.min(120000, Math.round(event.duration_ms))),
    attempt: Math.max(1, Math.min(10, Math.round(event.attempt ?? 1))),
    ...(event.failure_kind ? { failure_kind: event.failure_kind } : {}),
    browser: getBrowserFamily(),
    os: getOperatingSystem(),
  });
  const body = new Blob([payload], { type: "application/json" });

  try {
    if (navigator.sendBeacon?.("/diagnostics/customer-startup", body)) return;
    void fetch("/diagnostics/customer-startup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: payload,
      keepalive: true,
      credentials: "same-origin",
    }).catch((error: unknown) => {
      if (import.meta.env.DEV) console.warn("Could not send startup diagnostics", error);
    });
  } catch (error) {
    if (import.meta.env.DEV) console.warn("Could not send startup diagnostics", error);
  }
};
