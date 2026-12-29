// Only the redirect from the app domain requests a launch. Direct waitlist visits stay here.
(() => {
  const requested = location.hash === "#open-rumazi";
  if (requested) {
    try { history.replaceState(history.state, "", location.pathname + location.search); } catch {}
  }
  const ios = /iPhone|iPad|iPod/i.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  if (!ios) return;

  const button = document.querySelector("[data-open-rumazi]");
  if (!button) return;
  // The hero form and the floating waitlist shortcut remain available.
  document.querySelector(".nav__acts [data-join-jump]").hidden = true;
  button.hidden = false;
  if (!requested || window.top !== window || document.visibilityState !== "visible") return;
  const nav = performance.getEntriesByType?.("navigation")[0];
  if (nav && nav.type !== "navigate") return;
  // A browser may require a tap. Leave the real link in place and never retry on return.
  try { location.assign(button.href); } catch {}
})();
