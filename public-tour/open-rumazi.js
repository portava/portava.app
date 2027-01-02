// A public destination is a path, never an arbitrary URL from a query or fragment.
// Keep this static page's allowlist in sync with the mobile browser link policy.
(() => {
  function destination(pathname, search) {
    if (pathname === "/" || pathname === "/index.html") return "travelbuddy:///";
    const match = /^\/(passport\/event|u|passport|post|posts|trip|trips|event|place|memory|stamp|gems|shared-moments|buddy|plan|media-viewer|invite)\/([^/]+)\/?$/.exec(pathname);
    if (!match) return null;

    const [, family, encoded] = match;
    const reserved = {
      trip: ["new", "edit", "chat", "join-requests"],
      memory: ["new", "edit", "search", "saved", "chapters", "timeline", "location", "place-history", "people-history"],
      gems: ["submit", "guide", "become-guide", "bookmark-preview", "share-icon-preview"],
      passport: ["event", "country", "my-world", "share", "plans", "recaps", "yearbook", "travel-identity", "availability", "remembers", "shared-context", "trust", "journeys"],
    };
    const token = /^[A-Za-z0-9_-]{1,256}$/;
    const profile = family === "u" || family === "passport";
    let id;
    try { id = decodeURIComponent(encoded); } catch { return null; }
    if (reserved[family]?.includes(id.toLowerCase())) return null;
    if (!(profile ? /^@?[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/ : token).test(id)) return null;

    const keys = profile ? ["stamp", "via"] : family === "event" ? ["share"] : [];
    const params = new URLSearchParams(search);
    const kept = new URLSearchParams();
    for (const key of keys) {
      const values = params.getAll(key);
      if (!values.length) continue;
      if (values.length !== 1 || (key === "via" ? values[0] !== "qr" : !token.test(values[0]))) return null;
      kept.set(key, values[0]);
    }
    const query = kept.toString();
    return "travelbuddy:///" + family + "/" + id + (query ? "?" + query : "");
  }

  const target = destination(location.pathname, location.search);
  // Consume only the exact launch marker. If it cannot be removed, leave
  // navigation to the user so Back or a reload cannot trigger a loop.
  let requested = location.hash === "#open-rumazi" && !!target;
  if (requested) {
    try { history.replaceState(history.state, "", location.pathname + location.search); }
    catch { requested = false; }
  }
  const ios = /iPhone|iPad|iPod/i.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  if (!ios || !target) return;

  const button = document.querySelector("[data-open-rumazi]");
  if (!button) return;
  button.href = target;
  const join = document.querySelector(".nav__acts [data-join-jump]");
  if (join) join.hidden = true;
  button.hidden = false;
  if (!requested || window.top !== window || document.visibilityState !== "visible") return;
  const nav = performance.getEntriesByType?.("navigation")[0];
  if (nav && nav.type !== "navigate") return;
  // A browser may require a tap. The manual link keeps exactly the same destination.
  try { location.assign(target); } catch {}
})();
