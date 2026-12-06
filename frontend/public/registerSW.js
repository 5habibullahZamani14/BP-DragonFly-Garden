const PRELOAD_RELOAD_KEY = "dragonfly-preload-reload-at";
const PRELOAD_RELOAD_COOLDOWN_MS = 60_000;
let preloadReloadAttempted = false;

window.addEventListener("vite:preloadError", (event) => {
  event.preventDefault();
  if (preloadReloadAttempted) return;
  preloadReloadAttempted = true;

  try {
    const lastReload = Number(sessionStorage.getItem(PRELOAD_RELOAD_KEY));
    if (Number.isFinite(lastReload) && Date.now() - lastReload < PRELOAD_RELOAD_COOLDOWN_MS) return;
    sessionStorage.setItem(PRELOAD_RELOAD_KEY, String(Date.now()));
  } catch (error) {
    console.warn("Could not check the stale-asset reload guard", error);
  }

  window.location.reload();
});

if ("serviceWorker" in navigator) {
  let hadController = Boolean(navigator.serviceWorker.controller);
  let refreshing = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (!hadController) {
      hadController = true;
      return;
    }
    if (refreshing) return;
    refreshing = true;
    window.location.reload();
  });

  window.addEventListener("load", async () => {
    try {
      const registration = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
      if (registration.waiting) {
        registration.waiting.postMessage({ type: "SKIP_WAITING" });
      }
      console.debug("Service worker registered", registration.scope);
    } catch (error) {
      console.warn("Service worker registration failed", error);
    }
  });
}
