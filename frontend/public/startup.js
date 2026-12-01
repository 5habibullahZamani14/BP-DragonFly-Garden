(() => {
  const screen = document.getElementById("startup-screen");
  if (!screen) return;

  const status = screen.querySelector("[data-startup-status]");
  const retry = document.getElementById("startup-retry");
  if (!status || !retry) return;
  const timeoutMs = 12000;
  const startedAt = performance.now();
  const params = new URLSearchParams(window.location.search);
  const isCustomerEntry =
    params.has("qr") ||
    params.has("qr_code") ||
    params.has("table") ||
    params.get("view") === "customer";
  if (isCustomerEntry) status.textContent = "Opening your menu…";

  const userAgent = navigator.userAgent || "";
  const browser = /OPR\/|OPiOS|Opera/i.test(userAgent)
    ? "opera"
    : /EdgA?\/|EdgiOS\//i.test(userAgent)
      ? "edge"
      : /FxiOS\/|Firefox\//i.test(userAgent)
        ? "firefox"
        : /CriOS\/|Chrome\//i.test(userAgent)
          ? "chrome"
          : /Safari\//i.test(userAgent)
            ? "safari"
            : "other";
  const operatingSystem = /iPhone|iPad|iPod/i.test(userAgent) ||
      (/Macintosh/i.test(userAgent) && navigator.maxTouchPoints > 1)
    ? "ios"
    : /Android/i.test(userAgent)
      ? "android"
      : /Windows/i.test(userAgent)
        ? "windows"
        : /Macintosh|Mac OS X/i.test(userAgent)
          ? "macos"
          : /Linux/i.test(userAgent)
            ? "linux"
            : "other";

  const reportStartTimeout = () => {
    if (!isCustomerEntry) return;

    const payload = JSON.stringify({
      stage: "app_start",
      result: "timeout",
      failure_kind: "timeout",
      duration_ms: Math.round(performance.now() - startedAt),
      attempt: 1,
      browser,
      os: operatingSystem,
    });
    const body = new Blob([payload], { type: "application/json" });
    if (!navigator.sendBeacon?.("/diagnostics/customer-startup", body)) {
      void fetch("/diagnostics/customer-startup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: payload,
        keepalive: true,
        credentials: "same-origin",
      }).catch((error) => console.warn("Could not send startup diagnostics", error));
    }
  };

  const timeout = window.setTimeout(() => {
    if (screen.classList.contains("is-hidden")) return;
    status.textContent = navigator.onLine
      ? "This is taking longer than expected. Check your connection, then try again."
      : "You appear to be offline. Reconnect to the restaurant Wi-Fi, then try again.";
    retry.hidden = false;
    reportStartTimeout();
  }, timeoutMs);

  retry.addEventListener("click", () => window.location.reload());
  window.addEventListener("offline", () => {
    if (!screen.classList.contains("is-hidden")) {
      status.textContent = "You appear to be offline. Reconnect to the restaurant Wi-Fi, then try again.";
      retry.hidden = false;
    }
  });
  window.addEventListener("online", () => {
    if (!screen.classList.contains("is-hidden")) {
      status.textContent = "Connection restored. Tap Try again to reopen the menu.";
      retry.hidden = false;
    }
  });

  document.addEventListener("dfg-app-ready", () => {
    const hideWhenMounted = () => {
      if (document.querySelector("#root > *")) {
        window.clearTimeout(timeout);
        screen.classList.add("is-hidden");
        window.setTimeout(() => screen.remove(), 220);
        return;
      }
      window.setTimeout(hideWhenMounted, 50);
    };
    hideWhenMounted();
  }, { once: true });
})();
