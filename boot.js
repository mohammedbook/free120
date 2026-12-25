(() => {
  const HEAL_KEY = "f120_autoheal_ts";
  let healing = false;

  async function selfHeal() {
    if (healing || window.__APP_READY) return;
    // Loop guard: never auto-heal more than once per 30 seconds
    try {
      const last = Number(sessionStorage.getItem(HEAL_KEY) || 0);
      if (Date.now() - last < 30000) return;
      sessionStorage.setItem(HEAL_KEY, String(Date.now()));
    } catch (_) {}

    healing = true;
    try {
      if ("serviceWorker" in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map((r) => r.unregister()));
      }
      if ("caches" in window) {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
      }
    } catch (_) {}

    // Reload bypassing HTTP cache without touching localStorage progress/highlights
    const base = location.origin + location.pathname;
    location.replace(`${base}?r=${Date.now()}`);
  }

  window.addEventListener("error", () => {
    if (!window.__APP_READY) selfHeal();
  });
  window.addEventListener("unhandledrejection", () => {
    if (!window.__APP_READY) selfHeal();
  });

  // Fallback watchdog: if app hasn't rendered within 4s while online, heal cache
  setTimeout(() => {
    if (!window.__APP_READY && navigator.onLine !== false) {
      selfHeal();
    }
  }, 4000);
})();
