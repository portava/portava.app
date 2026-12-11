/* Rumazi, coming soon. No dependencies. */
(() => {
  "use strict";
  document.documentElement.classList.add("js");

  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
  const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
  const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

  /* ---------- Nav turns solid once the hero is behind it ---------- */
  const nav = document.querySelector("[data-nav]");
  const hero = document.querySelector("[data-hero]");
  if (nav && hero) {
    const navIO = new IntersectionObserver(
      ([entry]) => nav.classList.toggle("is-solid", !entry.isIntersecting),
      { rootMargin: "-72px 0px 0px 0px", threshold: 0.02 }
    );
    // watch the bottom slice of the hero, so the nav goes solid as the hero leaves
    const sentinel = document.createElement("div");
    sentinel.style.cssText = "position:absolute;left:0;right:0;bottom:0;height:1px;pointer-events:none";
    hero.appendChild(sentinel);
    navIO.observe(sentinel);
  }

  /* ---------- Reveal-on-enter ---------- */
  const revealIO = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (e.isIntersecting) {
          e.target.classList.add("is-in");
          revealIO.unobserve(e.target);
        }
      }
    },
    { rootMargin: "0px 0px -12% 0px", threshold: 0.12 }
  );
  document.querySelectorAll(".in-view").forEach((el) => revealIO.observe(el));

  /* ---------- Screen to street: a phone-sized window opens into the city ---------- */
  const rv = document.querySelector("[data-reveal]");
  if (rv) {
    const sticky = rv.querySelector(".reveal__sticky");
    const media = rv.querySelector(".reveal__media");
    const img = media.querySelector("img");
    const scrim = rv.querySelector(".reveal__scrim");
    const before = rv.querySelector(".reveal__before");
    const after = rv.querySelector(".reveal__after");
    const place = rv.querySelector(".reveal__place");

    let target = 0, cur = 0, raf = 0, active = false, geom = null;

    const measureGeom = () => {
      const vw = sticky.clientWidth, vh = sticky.clientHeight;
      const mobile = vw < 768;
      // a tall phone-shaped window, sized to the viewport
      let H = Math.min(vh * (mobile ? 0.5 : 0.68), 640);
      let W = H / 2.05;
      if (mobile) { W = Math.min(W, vw * 0.5); H = W * 2.05; }
      geom = { vw, vh, W, H, R: mobile ? 32 : 44 };
      sticky.style.setProperty("--pw", W.toFixed(1) + "px");
      sticky.style.setProperty("--ph", H.toFixed(1) + "px");
    };

    const film = media.querySelector(".shibuya-film");
    let filmActive = false;
    film.addEventListener("playing", () => film.classList.toggle("show-film", filmActive));
    function setFilm(activeNow) {
      if (filmActive === activeNow) return;
      filmActive = activeNow;
      if (activeNow) {
        if (!film.src) film.src = "assets/video/shibuya-walking.mp4";
        film.play().catch(() => film.classList.remove("show-film"));
      } else {
        film.pause();
        film.classList.remove("show-film");
        if (film.readyState > 0) film.currentTime = 0;
      }
    }
    const render = (p) => {
      setFilm(active && p >= .7 && !reduce.matches);
      if (!geom) measureGeom();
      const { vw, vh, W, H, R } = geom;
      const e = easeInOut(clamp((p - 0.2) / 0.5));
      const ix = ((vw - W) / 2) * (1 - e);
      const iy = ((vh - H) / 2) * (1 - e);
      media.style.clipPath = `inset(${iy.toFixed(1)}px ${ix.toFixed(1)}px round ${(R * (1 - e)).toFixed(1)}px)`;
      img.style.transform = `scale(${(1.22 - 0.22 * e).toFixed(4)})`;
      const out = clamp((p - 0.06) / 0.18);
      before.style.opacity = (1 - out).toFixed(3);
      before.style.transform = `translateY(${(-36 * out).toFixed(1)}px)`;
      const inn = clamp((p - 0.62) / 0.16);
      after.style.opacity = inn.toFixed(3);
      after.style.transform = `translateY(${(28 * (1 - inn)).toFixed(1)}px)`;
      scrim.style.opacity = (0.25 * e + 0.75 * inn).toFixed(3);
      place.style.opacity = clamp((p - 0.74) / 0.12).toFixed(3);
    };

    const readTarget = () => {
      const r = rv.getBoundingClientRect();
      const total = r.height - sticky.offsetHeight;
      target = total > 0 ? clamp(-r.top / total) : 0;
    };

    const tick = () => {
      readTarget();
      cur += (target - cur) * 0.16;
      if (Math.abs(target - cur) < 0.0004) cur = target;
      render(cur);
      raf = active || cur !== target ? requestAnimationFrame(tick) : 0;
    };

    const setup = () => {
      if (reduce.matches) {
        setFilm(false);
        rv.classList.add("is-static");
        [media, img, before, after, scrim, place].forEach((el) => el.removeAttribute("style"));
        active = false;
        return;
      }
      rv.classList.remove("is-static");
      measureGeom();
      readTarget();
      cur = target;
      render(cur);
    };

    // Runs only while the section is on screen: no global scroll listener.
    new IntersectionObserver(([entry]) => {
      active = entry.isIntersecting && !reduce.matches;
      if (!active) setFilm(false);
      if (active && !raf) raf = requestAnimationFrame(tick);
    }).observe(rv);

    let rz = 0;
    window.addEventListener("resize", () => {
      cancelAnimationFrame(rz);
      rz = requestAnimationFrame(() => { geom = null; if (!reduce.matches) { measureGeom(); render(cur); } });
    });
    reduce.addEventListener?.("change", setup);
    setup();
  }

  /* ---------- Manifesto: words light up as you read down ---------- */
  const man = document.querySelector("[data-manifesto]");
  if (man) {
    const text = man.textContent.trim();
    man.setAttribute("aria-label", text);
    man.innerHTML = text.split(/\s+/).map((w) => `<span class="w" aria-hidden="true">${w}</span>`).join(" ");
    const words = [...man.querySelectorAll(".w")];
    if (reduce.matches) words.forEach((w) => w.classList.add("on"));
    else {
      let raf2 = 0, on = false;
      const paint = () => {
        const r = man.getBoundingClientRect(), vh = window.innerHeight;
        const p = clamp((vh * 0.82 - r.top) / (r.height + vh * 0.32));
        const n = Math.round(p * words.length);
        words.forEach((w, i) => w.classList.toggle("on", i < n));
        raf2 = on ? requestAnimationFrame(paint) : 0;
      };
      new IntersectionObserver(([e]) => { on = e.isIntersecting; if (on && !raf2) raf2 = requestAnimationFrame(paint); }).observe(man);
    }
  }

  /* ---------- Product: the chapter in the middle of the screen drives the phone ---------- */
  const product = document.querySelector("[data-product]");
  if (product) {
    const screens = [...product.querySelectorAll("[data-screen]")];
    const chaps = [...product.querySelectorAll("[data-chapter]")];
    let cur2 = 0;
    const show = (i) => {
      if (i === cur2) return;
      cur2 = i;
      screens.forEach((s, j) => s.classList.toggle("is-on", j === i));
      chaps.forEach((c, j) => c.classList.toggle("is-on", j === i));
    };
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) if (e.isIntersecting) show(+e.target.dataset.chapter);
    }, { rootMargin: "-45% 0px -45% 0px" });
    chaps.forEach((c) => io.observe(c));
  }

  /* ---------- Cities: local time, and picking one turns the globe ---------- */
  const cities = document.querySelector("[data-cities]");
  if (cities) {
    const buttons = [...cities.querySelectorAll("[data-city-index]")];
    const fmt = {};
    const tickClock = () => buttons.forEach((b) => {
      const el = b.querySelector("[data-tz]"); const tz = el.dataset.tz;
      fmt[tz] ||= new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: tz });
      el.textContent = fmt[tz].format(new Date());
    });
    tickClock(); setInterval(tickClock, 15000);
    let current = 0;
    const show = (i) => {
      if (i === current) return;
      current = i;
      buttons.forEach((b, j) => b.setAttribute("aria-pressed", String(j === i)));
      window.dispatchEvent(new CustomEvent("rumazi:city", { detail: { index: i, lat: +buttons[i].dataset.lat, lng: +buttons[i].dataset.lng } }));
    };
    buttons.forEach((b, i) => {
      b.addEventListener("click", () => show(i));
      b.addEventListener("focus", () => show(i));
      b.addEventListener("pointerenter", (e) => { if (e.pointerType === "mouse") show(i); });
    });
  }

  /* ---------- Waitlist (front end only) ---------- */
  // To connect a backend, set window.RUMAZI_WAITLIST_ENDPOINT to a URL that accepts
  // POST { email, city, source } as JSON. Without it, sign-ups are kept in this browser only.
  const KEY = "rumazi.waitlist.v1";
  const EMAIL_RE = /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)*\.[a-z]{2,}$/i;
  const store = {
    get() { try { return JSON.parse(localStorage.getItem(KEY)) || null; } catch { return null; } },
    set(v) { try { localStorage.setItem(KEY, JSON.stringify(v)); } catch { /* private mode */ } },
  };

  const send = async (payload) => {
    const url = window.RUMAZI_WAITLIST_ENDPOINT;
    if (!url) { await new Promise((r) => setTimeout(r, 900)); return; }
    const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
    if (!res.ok) throw new Error("waitlist " + res.status);
  };

  const roots = [...document.querySelectorAll("[data-waitlist-root]")];
  const navBtn = document.querySelector("[data-join-jump]");
  const navLabel = document.querySelector("[data-join-label]");

  const renderDone = (state, focusRoot) => {
    roots.forEach((root) => {
      const form = root.querySelector("[data-waitlist]");
      const done = root.querySelector("[data-done]");
      form.hidden = true;
      done.hidden = false;
      const body = done.querySelector("[data-done-body]");
      done.querySelectorAll(".chip").forEach((c) => c.setAttribute("aria-pressed", String(c.dataset.city === state.city)));
      body.textContent = state.city
        ? `Noted. We’ll tell you the moment ${state.city} opens.`
        : "Which city should we open for you first?";
    });
    if (navBtn) { navBtn.classList.add("is-joined"); }
    if (navLabel) navLabel.textContent = "You’re on the list";
    if (focusRoot) focusRoot.querySelector(".done__title")?.focus({ preventScroll: true });
  };

  roots.forEach((root) => {
    const form = root.querySelector("[data-waitlist]");
    const input = form.querySelector("input[type=email]");
    const btn = form.querySelector("button[type=submit]");
    const msg = form.querySelector(".waitlist__msg");

    const setError = (text) => {
      form.classList.toggle("is-invalid", !!text);
      input.setAttribute("aria-invalid", text ? "true" : "false");
      msg.classList.remove("is-quiet");
      msg.textContent = text || "";
    };

    input.addEventListener("input", () => { if (form.classList.contains("is-invalid")) setError(""); });

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const email = input.value.trim();
      if (!email) { setError("Enter your email address to join."); input.focus(); return; }
      if (!EMAIL_RE.test(email)) { setError("That doesn’t look like a full email address. Try name@example.com."); input.focus(); return; }
      setError("");
      form.classList.add("is-loading");
      btn.disabled = true;
      btn.setAttribute("aria-label", "Joining the waitlist");
      try {
        await send({ email, city: null, source: root.closest("section")?.className.split(" ")[0] || "page" });
        const state = { email, city: null, at: new Date().toISOString() };
        store.set(state);
        renderDone(state, root);
      } catch {
        setError("We couldn’t add you just now. Check your connection and try again.");
      } finally {
        form.classList.remove("is-loading");
        btn.disabled = false;
        btn.removeAttribute("aria-label");
      }
    });

    root.querySelectorAll(".chip").forEach((chip) => {
      chip.addEventListener("click", () => {
        const state = store.get() || {};
        state.city = state.city === chip.dataset.city ? null : chip.dataset.city;
        store.set(state);
        renderDone(state);
        if (state.city && window.RUMAZI_WAITLIST_ENDPOINT && state.email) {
          send({ email: state.email, city: state.city, source: "city" }).catch(() => {});
        }
      });
    });
  });

  const saved = store.get();
  if (saved && saved.email) renderDone(saved);

  /* Nav button: go to the nearest form */
  navBtn?.addEventListener("click", () => {
    const heroForm = hero?.querySelector("[data-waitlist-root]");
    const r = hero?.getBoundingClientRect();
    const heroVisible = r && r.bottom > window.innerHeight * 0.55;
    const root = heroVisible ? heroForm : document.getElementById("join");
    const field = root?.querySelector("input:not([hidden])");
    if (!heroVisible) root.scrollIntoView({ behavior: reduce.matches ? "auto" : "smooth", block: "start" });
    if (field && !field.closest("[hidden]")) setTimeout(() => field.focus({ preventScroll: true }), heroVisible ? 0 : 650);
    else root?.querySelector(".done__title")?.focus({ preventScroll: true });
  });

  /* ---------- Photo credits ---------- */
  const dlg = document.querySelector("[data-credits]");
  document.querySelector("[data-credits-open]")?.addEventListener("click", () => dlg?.showModal());
  document.querySelector("[data-credits-close]")?.addEventListener("click", () => dlg?.close());
  dlg?.addEventListener("click", (e) => { if (e.target === dlg) dlg.close(); });

  /* Placeholder links */
  document.querySelectorAll("[data-todo]").forEach((a) => a.addEventListener("click", (e) => e.preventDefault()));
})();

const heroFilm = document.querySelector('.hero-film');
if (heroFilm) {
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  function updateFilm() {
    if (motion.matches) {
      heroFilm.pause();
      heroFilm.classList.remove('playing');
      return;
    }
    if (!heroFilm.src) heroFilm.src = 'assets/video/tokyo-hero.mp4';
    heroFilm.play().catch(() => heroFilm.classList.remove('playing'));
  }
  heroFilm.addEventListener('playing', () => heroFilm.classList.add('playing'));
  motion.addEventListener('change', updateFilm);
  updateFilm();
}
