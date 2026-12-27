/* Rumazi, coming soon. No dependencies.
   One small frame loop drives every scroll scene, and it only runs while a scene is on screen.
   Each frame it reads every scene's position first, then lets the scenes write CSS variables or
   SVG transforms; the stylesheet does the drawing. Sizes are measured on load and on resize, never
   inside the loop. With reduced motion the scenes are not built and the page keeps still layouts. */
(() => {
  "use strict";
  const html = document.documentElement;
  const calmMQ = matchMedia("(prefers-reduced-motion: reduce)");
  const fineMQ = matchMedia("(hover: hover) and (pointer: fine)");
  const MOTION = !calmMQ.matches;
  html.classList.add("js");
  html.classList.toggle("motion", MOTION);
  html.classList.toggle("calm", !MOTION);
  calmMQ.addEventListener("change", () => location.reload());

  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const sstep = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
  const easeIO = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
  const easeOut = (t) => 1 - Math.pow(1 - t, 3);
  const easeSine = (t) => -(Math.cos(Math.PI * t) - 1) / 2;
  const rand = (() => { let s = 20261216; return () => ((s = (s * 16807) % 2147483647) / 2147483647); })();
  const f = (n, d = 3) => n.toFixed(d);

  /* ---------- Pointer, smoothed in the frame loop ---------- */
  const ptr = { x: 0, y: 0, sx: 0, sy: 0, cx: 0, cy: 0, live: false };
  if (MOTION && fineMQ.matches) {
    addEventListener("pointermove", (e) => {
      if (e.pointerType !== "mouse") return;
      ptr.x = (e.clientX / innerWidth) * 2 - 1; ptr.y = (e.clientY / innerHeight) * 2 - 1;
      ptr.cx = e.clientX; ptr.cy = e.clientY; ptr.live = true; kick();
    }, { passive: true });
    document.documentElement.addEventListener("pointerleave", () => { ptr.x = 0; ptr.y = 0; ptr.live = false; kick(); });
  }

  /* ---------- Scene engine ---------- */
  const scenes = [];
  let rafId = 0, last = 0;
  const watch = new IntersectionObserver((entries) => {
    for (const e of entries) { const s = scenes.find((x) => x.el === e.target); if (s) { s.active = e.isIntersecting; s.dirty = true; } }
    kick();
  }, { rootMargin: "30% 0px 30% 0px" });
  function scene(el, opts) {
    const s = Object.assign({ el, active: false, sp: null, raw: 0, k: 10, dirty: true, drawn: NaN }, opts);
    scenes.push(s); watch.observe(el); return s;
  }
  function kick() { if (!rafId) { last = performance.now(); rafId = requestAnimationFrame(tick); } }
  function tick(now) {
    const dt = Math.min(0.05, (now - last) / 1000); last = now;
    const pk = 1 - Math.exp(-dt * 7);
    const pdx = ptr.x - ptr.sx, pdy = ptr.y - ptr.sy;
    const pointerMoving = Math.abs(pdx) + Math.abs(pdy) > 0.0005;
    ptr.sx += pdx * pk; ptr.sy += pdy * pk;
    let any = false;
    // Read every position first...
    for (const s of scenes) if (s.active) { s.raw = -s.el.getBoundingClientRect().top; any = true; }
    // ...then write.
    for (const s of scenes) {
      if (!s.active) continue;
      if (s.sp === null || s.jump) { s.sp = s.raw; s.jump = false; }
      else s.sp += (s.raw - s.sp) * (1 - Math.exp(-dt * s.k));
      if (Math.abs(s.raw - s.sp) < 0.35) s.sp = s.raw;
      if (s.sp !== s.drawn || s.dirty || (s.pointer && pointerMoving) || s.always) {
        s.update(s.sp, dt, now); s.drawn = s.sp; s.dirty = false;
      }
    }
    rafId = any ? requestAnimationFrame(tick) : 0;
  }
  const layouts = [];
  let resizeQueued = false;
  const relayout = () => { layouts.forEach((fn) => fn()); scenes.forEach((s) => (s.dirty = true)); kick(); };
  addEventListener("resize", () => {
    if (resizeQueued) return; resizeQueued = true;
    requestAnimationFrame(() => { resizeQueued = false; relayout(); });
  });

  /* ---------- Intro: remove the overlay once it has opened ---------- */
  const intro = $("[data-intro]");
  if (intro) {
    if (html.classList.contains("intro-on") && MOTION) setTimeout(() => intro.remove(), 2600);
    else intro.remove();
  }

  /* ---------- Nav: a full bar over the hero, a floating island after it that names the section ---------- */
  const nav = $("[data-nav]");
  const island = $("[data-island]");
  const navBar = $("[data-nav-bar]");
  const islandLabel = $("[data-island-label]");
  const hero = $("[data-hero]");
  if (nav && hero) {
    const sentinel = document.createElement("div");
    sentinel.style.cssText = "position:absolute;left:0;top:70vh;width:1px;height:1px;pointer-events:none";
    hero.appendChild(sentinel);
    new IntersectionObserver(([e]) => {
      const on = !e.isIntersecting && e.boundingClientRect.top < 0;
      nav.classList.toggle("is-island", on);
      island.inert = !on; navBar.inert = on;
    }).observe(sentinel);

    const labelled = $$("[data-label]");
    const seen = new Set();
    let currentLabel = islandLabel ? islandLabel.textContent : "";
    const setLabel = (text) => {
      if (!islandLabel || text === currentLabel) return;
      currentLabel = text;
      if (!MOTION || !islandLabel.animate) { islandLabel.textContent = text; return; }
      islandLabel.animate([{ transform: "none", opacity: 1 }, { transform: "translateY(-100%)", opacity: 0 }], { duration: 200, easing: "cubic-bezier(.7,0,.84,0)" }).onfinish = () => {
        islandLabel.textContent = currentLabel;
        islandLabel.animate([{ transform: "translateY(100%)", opacity: 0 }, { transform: "none", opacity: 1 }], { duration: 460, easing: "cubic-bezier(.16,1,.3,1)" });
      };
    };
    const labelIO = new IntersectionObserver((entries) => {
      for (const e of entries) e.isIntersecting ? seen.add(e.target) : seen.delete(e.target);
      const top = labelled.filter((el) => seen.has(el)).pop();
      if (top) setLabel(top.dataset.label);
    }, { rootMargin: "-50% 0px -50% 0px" });
    labelled.forEach((el) => labelIO.observe(el));
  }

  /* ---------- 1. Hero: the headline is windows onto the street; scrolling falls through the full stop ---------- */
  const NS = "http://www.w3.org/2000/svg";
  const veil = $("[data-veil]");
  if (hero && veil) {
    const pin = $(".hero__pin", hero);
    const inner = $(".hero__inner", hero);
    const holes = $("[data-veil-holes]", veil);
    const edges = $("[data-veil-edges]", veil);
    const zooms = $$("[data-veil-zoom]", veil);
    const world = $("[data-hero-world]");
    const foot = $("[data-hero-foot]");
    const cue = $(".scroll-cue", foot);
    const shade = $("[data-hero-shade]");
    let g = null, W = 0, H = 0, heroScene = null;

    const text = (str, x, y, size) => {
      const t = document.createElementNS(NS, "text");
      t.setAttribute("x", f(x, 2)); t.setAttribute("y", f(y, 2)); t.setAttribute("font-size", f(size, 2));
      t.textContent = str; return t;
    };
    function build(force) {
      const w = pin.clientWidth, h = pin.clientHeight;
      const bottom = foot.offsetTop - cue.offsetHeight / 2 - 14;
      if (!force && g && w === W && h === H && bottom === g.bottom) return;
      W = w; H = h;
      veil.style.display = "";
      veil.setAttribute("viewBox", `0 0 ${W} ${H}`);
      veil.classList.add("is-measuring");
      holes.textContent = ""; edges.textContent = "";
      const stacked = W < 768 && H > W;
      const top = stacked ? clamp(bottom - 48, 68, 86) : 88;
      const availH = Math.max(24, bottom - top);
      const lines = html.lang === "en" && stacked && availH > W * .5 ? ["Look", "up"] : [window.rumaziText("Look up")];
      const probes = lines.map((l) => { const t = text(l, 0, 0, 100); holes.appendChild(t); return t.getComputedTextLength(); });
      holes.textContent = "";
      const dotK = 0.16, dotGap = 0.05;
      const widest = Math.max(...probes.map((w100, i) => w100 / 100 + (i === lines.length - 1 ? dotGap + dotK : 0)));
      const pad = parseFloat(getComputedStyle(inner).paddingLeft) || 24;
      const availW = W - pad * 2;
      const lineH = 0.86, block = (lines.length - 1) * lineH + 0.94;
      const fs = Math.min(availW / widest, availH / block);
      const yTop = stacked ? top + (availH - block * fs) * 0.5 : bottom - block * fs;
      const x = pad - fs * 0.035;
      let lastBase = 0, lastW = 0;
      lines.forEach((l, i) => {
        const base = yTop + fs * 0.74 + i * lineH * fs;
        holes.appendChild(text(l, x, base, fs));
        edges.appendChild(text(l, x, base, fs));
        lastBase = base; lastW = (probes[i] / 100) * fs;
      });
      const d = dotK * fs, dx = x + lastW + dotGap * fs, dy = lastBase - d;
      for (const parent of [holes, edges]) {
        const r = document.createElementNS(NS, "rect");
        r.setAttribute("x", f(dx, 2)); r.setAttribute("y", f(dy, 2)); r.setAttribute("width", f(d, 2)); r.setAttribute("height", f(d, 2)); r.setAttribute("rx", f(d * 0.16, 2));
        parent.appendChild(r);
      }
      const dash = Math.round(fs * 9);
      $$("text, rect", edges).forEach((el) => { el.style.strokeDasharray = dash; el.style.setProperty("--dash", dash); });
      g = { cx: dx + d / 2, cy: dy + d / 2, smax: (Math.hypot(W, H) / d) * 1.35, PH: h, bottom };
      veil.classList.remove("is-measuring");
      if (heroScene) heroScene.dirty = true;
    }
    build(true);
    const fontsReady = document.fonts ? document.fonts.ready : Promise.resolve();
    Promise.race([fontsReady, new Promise((r) => setTimeout(r, 1500))]).then(() => { build(true); kick(); });
    layouts.push(() => build(false));
    // Validation messages and the city picker can move the stamp without resizing the window.
    new ResizeObserver(() => build(false)).observe(foot);

    const setZoom = (tf) => zooms.forEach((z) => z.setAttribute("transform", tf));
    if (MOTION) {
      cue.addEventListener("click", (event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        const next = $(cue.hash);
        next.focus({ preventScroll: true });
        next.scrollIntoView({ behavior: "smooth" });
      });

      const film = world.querySelector(".hero-motion");
      let fullFrame = false;
      let onScreen = true;
      function syncFilm() {
        if (fullFrame && onScreen && !document.hidden) {
          film.play().catch(() => {});
        } else {
          film.pause();
          if (!fullFrame && film.currentTime > 0) film.currentTime = 0;
        }
      }
      film.addEventListener("loadeddata", () => film.classList.add("ready"), {once:true});
      film.src = "assets/video/tokyo-hero.mp4";
      film.preload = "auto";
      new IntersectionObserver(([entry]) => {
        onScreen = entry.isIntersecting;
        syncFilm();
      }).observe(pin);
      document.addEventListener("visibilitychange", syncFilm);
      heroScene = scene(hero, {
        pointer: true,
        update(px) {
          if (!g) return;
          const Z = g.PH * 1.3;
          const t = clamp(px / Z), st = clamp((px - Z) / g.PH);
          const s = Math.pow(g.smax, easeSine(t));
          const m = sstep(0, 0.7, t);
          const rest = 1 - sstep(0, 0.25, t);
          const tx = lerp(g.cx, W / 2, m) + ptr.sx * 7 * rest, ty = lerp(g.cy, H / 2, m) + ptr.sy * 5 * rest;
          setZoom(`translate(${f(tx, 2)} ${f(ty, 2)}) scale(${f(s, 4)}) translate(${f(-g.cx, 2)} ${f(-g.cy, 2)})`);
          edges.style.opacity = f(1 - sstep(0.3, 0.7, t));
          const open = t >= 0.999;
          veil.style.display = open ? "none" : "";
          if (open !== fullFrame) {
            fullFrame = open;
            syncFilm();
          }
          world.style.setProperty("--ws", f(lerp(1.16, 1.02, easeOut(t)), 4));
          world.style.setProperty("--wx", f(-ptr.sx * 22 * rest, 2) + "px");
          world.style.setProperty("--wy", f(-ptr.sy * 14 * rest, 2) + "px");
          foot.style.opacity = f(1 - sstep(0, 0.2, t));
          foot.style.setProperty("--foot-y", f(t * 70, 1) + "px");
          foot.style.pointerEvents = t > 0.12 ? "none" : "";
          foot.style.visibility = t > 0.22 ? "hidden" : "";
          shade.style.opacity = f(1 - 0.65 * sstep(0.1, 0.9, t));
          pin.style.setProperty("--place-o", f(Math.max(1 - sstep(0, 0.18, t), sstep(0.82, 1, t))));
          pin.style.setProperty("--dim", f(st * 0.7));
          pin.style.transform = st > 0 ? `scale(${f(1 - 0.07 * st, 4)})` : "";
          pin.style.borderRadius = st > 0 ? `${f(st * 28, 1)}px` : "";
        },
      });
    }
  }

  /* ---------- 4. Manifesto: words come into focus as you read; two phrases act out what they say ---------- */
  const manSection = $("[data-manifesto-section]");
  const man = $("[data-manifesto]");
  if (man) {
    man.setAttribute("aria-label", man.textContent.replace(/\s+/g, " ").trim());
    const words = [];
    const wrap = (node, into, ctx) => {
      node.textContent.split(/(\s+)/).forEach((part) => {
        if (!part) return;
        if (/^\s+$/.test(part)) { into.appendChild(document.createTextNode(" ")); return; }
        const w = document.createElement("span");
        w.className = "w"; w.setAttribute("aria-hidden", "true"); w.textContent = part;
        if (ctx) w.style.setProperty("--i", ctx.count++);
        into.appendChild(w); words.push(w);
      });
    };
    const frag = document.createDocumentFragment();
    [...man.childNodes].forEach((node) => {
      if (node.nodeType === 3) wrap(node, frag);
      else { const k = node.cloneNode(false); k.setAttribute("aria-hidden", "true"); wrap(node, k, { count: 0 }); frag.appendChild(k); }
    });
    man.textContent = ""; man.appendChild(frag);
    const kinetic = $$("[data-kinetic]", man).map((k) => ({ el: k, lastWord: words.indexOf($$(".w", k).pop()) }));
    if (MOTION && manSection) {
      let offset = 0, textH = 0;
      const measure = () => { offset = man.offsetTop; textH = man.offsetHeight; };
      measure(); layouts.push(measure);
      scene(manSection, {
        k: 12,
        update(px) {
          const top = offset - px, vh = innerHeight;
          const p = clamp((vh * 0.86 - top) / (textH + vh * 0.3));
          const head = p * (words.length + 3);
          words.forEach((w, i) => w.style.setProperty("--o", f(clamp((head - i) / 3))));
          kinetic.forEach((k) => k.el.classList.toggle("is-on", head - k.lastWord > 3.2));
        },
      });
    }
  }

  /* ---------- 5. Product: the chapter in the middle of the screen drives the phone ---------- */
  const product = $("[data-product]");
  if (product) {
    const screens = $$("[data-screen]", product);
    const chaps = $$("[data-chapter]", product);
    const pops = $$("[data-pop]", product);
    const phone = $("[data-phone]", product);
    let cur = -1;
    const show = (i) => {
      if (i === cur) return;
      cur = i;
      screens.forEach((s, j) => s.classList.toggle("is-on", j === i));
      chaps.forEach((c, j) => c.classList.toggle("is-on", j === i));
      pops.forEach((p, j) => p.classList.toggle("is-on", j === i));
    };
    show(0);
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) if (e.isIntersecting) show(+e.target.dataset.chapter);
    }, { rootMargin: "-45% 0px -45% 0px" });
    chaps.forEach((c) => io.observe(c));
    if (MOTION) {
      const stage = $(".product__stage", product);
      let len = 1, narrow = false;
      const measure = () => { len = Math.max(1, product.offsetHeight - innerHeight); narrow = innerWidth < 768; };
      measure(); layouts.push(measure);
      scene(product, {
        pointer: true, k: 6,
        update(px) {
          const p = clamp(px / len);
          const swing = narrow ? 9 : 16;
          const ry = lerp(-swing, swing, easeSine(p)) + ptr.sx * 8;
          const rx = 5 - ptr.sy * 6 - Math.sin(p * Math.PI) * 3;
          phone.style.setProperty("--ry", f(ry, 2));
          phone.style.setProperty("--rx", f(rx, 2));
          stage.style.setProperty("--ry", f(ry, 2));
        },
      });
    }
  }

  /* ---------- 3. Cities: the clocks and the list. With motion, the zoom is part of the journey below ---------- */
  const cities = $("[data-cities]");
  const cityButtons = cities ? $$("[data-city-index]", cities) : [];
  let currentCity = 0;
  const selectCity = (i) => {
    if (i === currentCity) return;
    currentCity = i;
    cityButtons.forEach((b, j) => b.setAttribute("aria-pressed", String(j === i)));
    dispatchEvent(new CustomEvent("rumazi:city", { detail: { index: i, lat: +cityButtons[i].dataset.lat, lng: +cityButtons[i].dataset.lng } }));
  };
  if (cities) {
    const fmt = {};
    const tickClock = () => cityButtons.forEach((b) => {
      const el = b.querySelector("[data-tz]"); const tz = el.dataset.tz;
      fmt[tz] ||= new Intl.DateTimeFormat(document.documentElement.lang, { hour: "2-digit", minute: "2-digit", timeZone: tz });
      el.textContent = fmt[tz].format(new Date());
    });
    tickClock(); setInterval(tickClock, 15000);
    if (!MOTION) cityButtons.forEach((b, i) => b.addEventListener("click", () => selectCity(i)));
  }

  /* ---------- 2 + 3. The journey ----------
     One scroll timeline, measured in screen heights (u) from the top of the phone section. The phone
     screen goes dark under a window shade, the phone turns into a plane window, the shade lifts on a
     runway at night, the plane takes off and climbs into cloud, the camera leaves through the window,
     and the cloud parts over the four city stamps, which then zoom one into the next.
     The view outside is drawn on a canvas; the cabin wall is an SVG with a hole cut in it. Scroll sets
     the phase (speed, pitch, height); the ground moves in real time at that speed, so stopping on the
     runway keeps the lights streaming past. The camera comes down through the cloud onto Shibuya
     Crossing, which is the layer just outside the Tokyo stamp, so the zoom carries straight on from
     the street into the stamps. The section heights in styles.css follow these numbers. */
  const journey = $("[data-journey]");
  if (MOTION && journey && cities) {
    const T = {
      col: [0, 0.35], text: [0.28, 0.48], on: 0.38, wall: [0.4, 0.6], shadeDown: [0.5, 0.64], morph: [0.6, 0.86],
      shadeUp: [0.86, 1.04], roll: [1.06, 2], rotate: [1.84, 2.2], climb: [2, 3.2], line: [1.06, 1.3, 2.2, 2.45],
      push: [3.15, 3.75], clear: [3.7, 4.3], off: 4.32, place: [4.08, 4.32, 4.86, 5.06], title: [4.42, 4.68],
      drop: [4.5, 4.8], zoom: [4.9, 9], dim: [9, 10],
    };
    const feed = $("[data-feed]", journey);
    const fpin = $(".feed__pin", feed);
    const target = $("[data-feed-target]", feed);
    const flight = $("[data-flight]", journey);
    const cabinSvg = $("[data-cabin]", flight);
    const sky = $("[data-sky]", flight);
    const ctx = sky.getContext("2d");
    const q = (k) => $(`[data-cab-${k}]`, flight);
    const cab = { light: q("light"), room: q("room"), wall: q("wall"), ring: q("ring"), rim: q("rim"), clip: q("clip"), shade: q("shade"), lip: q("lip"), glass: q("glass"), pane: q("pane"), vent: q("vent") };
    const cpin = $(".cities__pin", cities);
    const stamps = $$("[data-stamp]", cities);
    const stampsBox = $("[data-stamps]", cities);
    const arrival = $("[data-arrival]", cities);
    const arrivalPlace = $("[data-arrival-place]", cities);
    cities.classList.add("is-zoom");

    // Write a style value only when it changes.
    const memo = new WeakMap();
    const sv = (el, k, v) => {
      let m = memo.get(el); if (!m) memo.set(el, (m = {}));
      if (m[k] === v) return; m[k] = v;
      if (k[0] === "-") el.style.setProperty(k, v); else el.style[k] = v;
    };
    const attrs = (el, o) => { for (const k in o) el.setAttribute(k, typeof o[k] === "number" ? f(o[k], 1) : o[k]); };
    const rr = (x, y, w, h, r) => {
      r = Math.max(0, Math.min(r, w / 2, h / 2));
      const x0 = f(x - w / 2, 1), x1 = f(x + w / 2, 1), y0 = f(y - h / 2, 1), y1 = f(y + h / 2, 1), R = f(r, 1);
      const xa = f(x - w / 2 + r, 1), xb = f(x + w / 2 - r, 1), ya = f(y - h / 2 + r, 1), yb = f(y + h / 2 - r, 1);
      return `M${xa} ${y0}H${xb}A${R} ${R} 0 0 1 ${x1} ${ya}V${yb}A${R} ${R} 0 0 1 ${xb} ${y1}H${xa}A${R} ${R} 0 0 1 ${x0} ${yb}V${ya}A${R} ${R} 0 0 1 ${xa} ${y0}Z`;
    };

    // Sprites: light glows and cloud puffs, drawn once.
    const sprite = (size, paint) => { const c = document.createElement("canvas"); c.width = c.height = size; paint(c.getContext("2d"), size); return c; };
    const glowOf = (rgb) => sprite(64, (g, s) => {
      const r = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
      r.addColorStop(0, `rgba(${rgb},1)`); r.addColorStop(0.16, `rgba(${rgb},.5)`); r.addColorStop(0.45, `rgba(${rgb},.1)`); r.addColorStop(1, `rgba(${rgb},0)`);
      g.fillStyle = r; g.fillRect(0, 0, s, s);
    });
    const GLOW = { white: glowOf("255,238,208"), red: glowOf("255,72,52"), strobe: glowOf("250,250,255") };
    // A puff is many faint, overlapping soft blobs, so it reads as vapour rather than as balls.
    const PUFF = [0, 1, 2].map(() => sprite(192, (g, s) => {
      for (let i = 0; i < 18; i++) {
        const t = rand() * Math.PI * 2, d = Math.sqrt(rand()) * s * 0.14;
        const x = s / 2 + Math.cos(t) * d * 1.3, y = s / 2 + Math.sin(t) * d * 0.75, r = s * (0.15 + rand() * 0.13);
        const gr = g.createRadialGradient(x, y, 0, x, y, r);
        gr.addColorStop(0, "rgba(212,203,182,.13)"); gr.addColorStop(0.55, "rgba(212,203,182,.06)"); gr.addColorStop(1, "rgba(212,203,182,0)");
        g.fillStyle = gr; g.fillRect(0, 0, s, s);
      }
    }));
    // The wing, seen from a seat just behind it on the left side, in window widths from the window centre.
    const WING = [[0.8, 0.6], [-0.29, 0.085], [-0.318, -0.02], [-0.338, -0.024], [-0.35, 0.1], [-0.362, 0.118], [0.1, 1], [0.8, 1]];
    const TIP = [-0.338, 0.098];

    let W = 0, H = 0, U = 1, DPR = 1, G = null, groups = [], puffs = [], geoKey = "", cleared = true, flightOn = false, camX = 0;
    let fogGrad = null, wingGrad = null;

    function buildWorld() {
      const span = (Math.hypot(G.winW, G.winH) * 1.2) / G.f; // metres of view per metre of depth
      G.span = span; G.spanAll = (Math.hypot(W, H) * 1.3) / G.f;
      groups = [];
      const group = (color, a, size, extra) => { const gp = Object.assign({ color, a, size, list: [] }, extra); groups.push(gp); return gp; };
      const row = (gp, Z, spacing, frac = 1) => {
        const P = Z * span, n = Math.max(1, Math.round((P * frac) / spacing)), step = frac === 1 ? 1 / n : spacing / P, x0 = rand();
        for (let k = 0; k < n; k++) gp.list.push({ Z, xi: (x0 + k * step) % 1 });
      };
      const scatter = (gp, n, z0, z1) => { for (let k = 0; k < n; k++) gp.list.push({ Z: Math.pow(10, lerp(z0, z1, rand())), xi: rand() }); };
      // Runway edge lights right outside, taxiway blues behind them, the apron, then the city to the horizon.
      row(group("#fff1d6", 1, 3, { glow: true }), 24, 11);
      const blue = group("#8ab0e0", 0.9, 1.9);
      row(blue, 64, 20); row(blue, 92, 22);
      row(group("#7fa3d6", 0.65, 1.5), 130, 28);
      const apron = group("#ffd9a0", 0.8, 1.7);
      scatter(apron, 26, 2.4, 2.85); row(apron, 420, 7, 0.22);
      const sodium = group("#f2b25c", 0.85, 1.6), sodium2 = group("#e5a24e", 0.6, 1.25), white = group("#f1e8d4", 0.7, 1.3), far = group("#d9a868", 0.42, 1);
      for (let k = 0; k < 18; k++) { const Z = Math.pow(10, lerp(2.95, 3.9, rand())); row(Z < 3000 ? sodium : sodium2, Z, 26 + rand() * 20, 0.04 + rand() * 0.08); }
      scatter(sodium, 90, 2.9, 3.4); scatter(white, 110, 3, 3.7); scatter(sodium2, 160, 3.3, 4); scatter(far, 240, 3.8, 4.45);
      scatter(group("#ff5a46", 1, 2.2, { blink: true }), 5, 3, 3.6);
      // Cloud: puffs in a layer from 520 m to 830 m, out to 2.6 km.
      puffs = [];
      for (let k = 0, n = G.mobile ? 50 : 84; k < n; k++) {
        puffs.push({ Z: Math.pow(10, lerp(1.6, 3.42, rand())), xi: rand(), Y: lerp(520, 830, rand()), R: lerp(110, 290, rand()), s: k % 3, a: lerp(0.3, 0.75, rand()), yo: lerp(-280, 240, rand()) });
      }
    }

    function build() {
      W = flight.clientWidth; H = flight.clientHeight; U = fpin.clientHeight || H;
      if (!W || !H) return;
      const mobile = W < 768;
      const phH = mobile ? Math.min(U * 0.55, 520) : Math.min(U * 0.74, 660), phW = Math.round(phH * 0.49), pad = mobile ? 7 : 9;
      fpin.style.setProperty("--phone-w", phW + "px");
      fpin.style.setProperty("--phone-h", Math.round(phH) + "px");
      const colEnd = (phH - pad * 2) / 2 - (target.offsetTop + target.offsetHeight / 2);
      let winH = (mobile ? 0.5 : 0.6) * H, winW = winH * 0.68;
      if (winW > W * 0.62) { winW = W * 0.62; winH = winW / 0.68; }
      const ring = winW * 0.16;
      G = {
        mobile, phW, phH, pad, colEnd, scrR: mobile ? 32 : 40, phR: mobile ? 38 : 48,
        winW, winH, winR: winW * 0.42, ring, f: winH * 1.05, gmax: (1.06 * Math.hypot(W, H)) / winW,
      };
      flight.style.setProperty("--pane-w", Math.round(winW + ring * 2 + 8) + "px");
      flight.style.setProperty("--pane-h", Math.round(winH + ring * 2 + 8) + "px");
      DPR = Math.min(1.5, devicePixelRatio || 1);
      sky.width = Math.round(W * DPR); sky.height = Math.round(H * DPR);
      cleared = true;
      fogGrad = ctx.createLinearGradient(0, 0, 0, H);
      fogGrad.addColorStop(0, "#22231d"); fogGrad.addColorStop(0.6, "#2e2d25"); fogGrad.addColorStop(1, "#3d3628");
      wingGrad = ctx.createLinearGradient(0.05, 0.08, 0.3, 0.85);
      wingGrad.addColorStop(0, "#2c2b24"); wingGrad.addColorStop(0.35, "#191a16"); wingGrad.addColorStop(1, "#0c0d0b");
      cabinSvg.setAttribute("viewBox", `0 0 ${W} ${H}`);
      buildWorld();
      geoKey = "";
      if (js) js.dirty = true;
    }
    let js = null;
    build();
    layouts.push(build);

    const EXP = 1 / 22; // seconds of motion blur on the lights
    function drawView(u, dt, now, V) {
      const { cx, cy, hw, hh, g, pushE, clearT } = V;
      const rollT = clamp((u - T.roll[0]) / (T.roll[1] - T.roll[0]));
      const climbT = clamp((u - T.climb[0]) / (T.climb[1] - T.climb[0]));
      const v = (u < T.roll[1] ? 78 * Math.pow(rollT, 0.85) : 78 + 10 * climbT) * (1 - pushE);
      camX += v * dt;
      const h = 5 + 760 * Math.pow(climbT, 2.1);
      const fog = pushE > 0 ? 1 : sstep(430, 640, h);
      const pitch = 0.2 * sstep(T.rotate[0], T.rotate[1], u) * (1 - 0.35 * sstep(2.5, 3.1, u)) * (1 - pushE);
      const F = G.f, yh = -0.04 * G.winH, full = pushE > 0;
      const c = Math.cos(pitch), s = Math.sin(pitch);
      const rot = () => ctx.setTransform(DPR * c, DPR * s, -DPR * s, DPR * c, DPR * cx, DPR * cy);
      const R = full ? Math.hypot(W, H) / 2 + 8 : Math.hypot(hw, hh) / 2 + 8;

      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 1; ctx.globalCompositeOperation = "source-over";
      ctx.clearRect(0, 0, sky.width, sky.height);
      cleared = false;
      ctx.save();
      if (!full) { ctx.beginPath(); ctx.rect((cx - hw / 2 - 2) * DPR, (cy - hh / 2 - 2) * DPR, (hw + 4) * DPR, (hh + 4) * DPR); ctx.clip(); }

      if (fog < 0.999) {
        rot();
        // An overcast night: low cloud lit from below by the city, a warm haze on the horizon.
        const top = yh - 1.1 * G.winH, len = 1.8 * G.winH, at = (y) => clamp((y - top) / len);
        const sk = ctx.createLinearGradient(0, top, 0, top + len);
        sk.addColorStop(0, "#0b0c0a"); sk.addColorStop(at(yh - 0.42 * G.winH), "#17180f");
        sk.addColorStop(at(yh - 0.07 * G.winH), "#2b281d"); sk.addColorStop(at(yh), "#3f3726");
        sk.addColorStop(at(yh + 0.012 * G.winH), "#0e0f0c"); sk.addColorStop(1, "#060705");
        ctx.fillStyle = sk; ctx.fillRect(-R, -R, R * 2, R * 2);
        // Ground lights. Each wraps on a period that grows with its distance, so every light stays near the window.
        const ga = 1 - fog, glows = [];
        for (const gp of groups) {
          let a = gp.a * ga;
          if (gp.blink) a *= now % 1500 < 700 ? 1 : 0.12;
          if (a < 0.01) continue;
          ctx.globalAlpha = a; ctx.fillStyle = gp.color; ctx.beginPath();
          const sz = gp.size;
          for (const l of gp.list) {
            const y = yh + (F * h) / l.Z;
            if (y > R) continue;
            const P = l.Z * G.span, X = ((((l.xi * P - camX) % P) + P) % P) - P / 2;
            const x = (F * X) / l.Z, L = Math.min(700, (F * v * EXP) / l.Z);
            if (x - sz > R || x + L < -R) continue;
            ctx.rect(x - sz / 2, y - sz / 2, sz + L, sz);
            if (gp.glow) glows.push(x, y, L);
          }
          ctx.fill();
        }
        if (glows.length) {
          ctx.globalCompositeOperation = "lighter"; ctx.globalAlpha = 0.55 * ga;
          for (let i = 0; i < glows.length; i += 3) ctx.drawImage(GLOW.white, glows[i] - 24, glows[i + 1] - 24, 48 + glows[i + 2], 48);
          ctx.globalCompositeOperation = "source-over";
        }
      }

      // The wing belongs to the plane, so it ignores the pitch and leaves with the window.
      const wingA = (1 - 0.72 * fog) * (1 - pushE);
      const k = G.winW * g, flex = sstep(T.roll[1] - 0.1, T.climb[0] + 0.4, u);
      const wing = () => ctx.setTransform(DPR * k, 0, 0, DPR * k, DPR * cx, DPR * cy - DPR * k * 0.014 * flex);
      if (wingA > 0.01) {
        wing();
        ctx.globalAlpha = wingA;
        ctx.beginPath(); WING.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); ctx.closePath();
        ctx.fillStyle = wingGrad; ctx.fill();
        ctx.beginPath(); ctx.moveTo(WING[0][0], WING[0][1]); ctx.lineTo(WING[1][0], WING[1][1]);
        ctx.lineWidth = 1.4 / k; ctx.strokeStyle = "rgba(255,236,200,.13)"; ctx.stroke();
      }

      // Inside the cloud
      if (fog > 0) {
        ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
        ctx.globalAlpha = fog; ctx.fillStyle = fogGrad; ctx.fillRect(0, 0, W, H);
      }
      const puffA = (0.4 + 0.6 * fog) * (1 - sstep(0, 0.8, clearT));
      if (puffA > 0.01) {
        rot();
        const dz = 1500 * Math.pow(pushE, 1.5) + 1100 * clearT, spread = 1 + 0.7 * clearT, big = Math.max(W, H) * 1.6;
        for (const p of puffs) {
          const Z = 40 + ((((p.Z - dz - 40) % 2590) + 2590) % 2590);
          const r = (F * p.R) / Z;
          if (r > big) continue;
          const a = p.a * puffA * sstep(40, 170, Z) * (1 - sstep(lerp(1900, 650, pushE), 2630, Z));
          if (a < 0.01) continue;
          const P = p.Z * G.spanAll, X = ((((p.xi * P - camX) % P) + P) % P) - P / 2;
          // Leaving through the window, the cloud surrounds the camera above and below.
          const yr = lerp(p.Y - h, p.yo, sstep(0, 0.5, pushE));
          const x = ((F * X) / Z) * spread, y = (yh - (F * yr) / Z) * spread;
          if (Math.abs(x) - r > R || Math.abs(y) - r > R) continue;
          ctx.globalAlpha = a;
          ctx.drawImage(PUFF[p.s], x - r * 1.15, y - r * 0.6, r * 2.3, r * 1.2);
        }
      }

      // Wingtip lights: a steady red, and a white strobe that lights up the cloud around it.
      if (wingA > 0.01 || fog > 0) {
        wing();
        ctx.globalCompositeOperation = "lighter";
        const tipA = (1 - pushE) * (1 - 0.5 * fog);
        ctx.globalAlpha = tipA; ctx.drawImage(GLOW.red, TIP[0] - 0.045, TIP[1] - 0.045, 0.09, 0.09);
        const t = now % 1300, flash = t < 50 ? 1 : t > 170 && t < 215 ? 0.75 : 0;
        if (flash) {
          const r = 0.22 + 0.9 * fog;
          ctx.globalAlpha = flash * (1 - pushE) * (0.9 - 0.4 * fog);
          ctx.drawImage(GLOW.strobe, TIP[0] - 0.01 - r, TIP[1] + 0.01 - r, r * 2, r * 2);
        }
        ctx.globalCompositeOperation = "source-over";
      }

      // The cloud parts from the middle, over the cities underneath.
      if (clearT > 0) {
        ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
        const edge = 0.5 * Math.max(W, H), R1 = lerp(0, Math.hypot(W, H) * 0.55 + edge, easeIO(clearT));
        const hole = ctx.createRadialGradient(W / 2, H / 2, Math.max(0, R1 - edge), W / 2, H / 2, Math.max(1, R1));
        hole.addColorStop(0, "rgba(0,0,0,1)"); hole.addColorStop(1, "rgba(0,0,0,0)");
        ctx.globalCompositeOperation = "destination-out"; ctx.globalAlpha = 1;
        ctx.fillStyle = hole; ctx.fillRect(0, 0, W, H);
        ctx.globalCompositeOperation = "source-over";
      }
      ctx.restore();
    }

    function clearSky() {
      if (cleared) return;
      ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, sky.width, sky.height); cleared = true;
    }

    function updateFlight(u, dt, now) {
      const m = easeIO(clamp((u - T.morph[0]) / (T.morph[1] - T.morph[0])));
      const pushE = clamp((u - T.push[0]) / (T.push[1] - T.push[0]));
      const clearT = clamp((u - T.clear[0]) / (T.clear[1] - T.clear[0]));
      const g = 1 / (1 - (1 - 1 / G.gmax) * Math.pow(pushE, 1.15));
      const cx = W / 2, cy = lerp(U / 2, H / 2, m);
      const hw = lerp(G.phW - 2 * G.pad, G.winW, m) * g, hh = lerp(G.phH - 2 * G.pad, G.winH, m) * g, hr = lerp(G.scrR, G.winR, m) * g;
      const ow = lerp(G.phW, G.winW + 2 * G.ring, m) * g, oh = lerp(G.phH, G.winH + 2 * G.ring, m) * g, orr = lerp(G.phR, G.winR + G.ring, m) * g;
      const sh = sstep(T.shadeDown[0], T.shadeDown[1], u) * (1 - sstep(T.shadeUp[0], T.shadeUp[1], u));

      // The cabin wall. The phone's bezel becomes the window's reveal and its screen becomes the glass.
      sv(cabinSvg, "display", pushE >= 1 ? "none" : "");
      sv(cab.room, "opacity", f(sstep(T.wall[0], T.wall[1], u)));
      const key = `${f(m, 4)}|${f(g, 4)}|${f(sh, 4)}|${W}|${H}`;
      if (key !== geoKey && pushE < 1) {
        geoKey = key;
        const hole = rr(cx, cy, hw, hh, hr), outer = rr(cx, cy, ow, oh, orr);
        cab.wall.setAttribute("d", `M-60 -60H${W + 60}V${H + 60}H-60Z${outer}`);
        cab.ring.setAttribute("d", outer + hole);
        cab.rim.setAttribute("d", outer);
        cab.clip.setAttribute("d", hole);
        attrs(cab.light, { cx, cy: cy - 0.14 * oh, r: 1.6 * oh });
        const x0 = cx - hw / 2, y0 = cy - hh / 2, lipH = 0.04 * hh, ins = 0.05 * hw;
        attrs(cab.shade, { x: x0, y: y0, width: hw, height: sh * hh });
        attrs(cab.lip, { x: x0, y: y0 + sh * hh - lipH, width: hw, height: sh > 0.01 ? lipH : 0 });
        attrs(cab.glass, { x: x0, y: y0, width: hw, height: hh });
        cab.pane.setAttribute("d", rr(cx, cy, hw - ins * 2, hh - ins * 2, hr - ins));
        attrs(cab.vent, { cx, cy: cy + hh / 2 - ins - 0.08 * hh });
        const detail = f(m * (1 - sh) * (1 - pushE));
        cab.pane.style.opacity = detail; cab.vent.style.opacity = detail; cab.glass.style.opacity = f(1 - pushE);
      }
      // A rumble through the cabin on the runway
      const onGround = u > T.roll[0] && u < T.roll[1] + 0.03;
      const rumble = onGround ? 0.9 * Math.pow(clamp((u - T.roll[0]) / (T.roll[1] - T.roll[0])), 0.85) : 0;
      const jx = rumble * (Math.sin(now * 0.061) * 0.6 + Math.sin(now * 0.17) * 0.4), jy = rumble * (Math.sin(now * 0.083 + 1) * 0.7 + Math.sin(now * 0.23) * 0.3);
      sv(cab.room, "transform", rumble ? `translate(${f(jx, 2)}px,${f(jy, 2)}px)` : "");

      sv(flight, "--line-o", f(sstep(T.line[0], T.line[1], u) * (1 - sstep(T.line[2], T.line[3], u))));
      if (u >= T.shadeDown[1]) drawView(u, dt, now, { cx, cy, hw, hh, g, pushE, clearT });
      else clearSky();
    }

    // The cities: layer k sits at scale S^(z-k), turned a little, so each stamp is printed inside the last.
    const N = stamps.length, ZOOM = 0.66, THETA = 9;
    const zOf = (p) => {
      const seg = Math.min(N - 1, Math.floor(p * N)), w = p * N - seg;
      return { z: -1 + seg + (w < ZOOM ? easeIO(w / ZOOM) : 1), hold: w < ZOOM ? 0 : (w - ZOOM) / (1 - ZOOM) };
    };
    function updateCities(u) {
      const S = W < 768 ? 3.3 : 3.7;
      const zp = (u - T.zoom[0]) / (T.zoom[1] - T.zoom[0]);
      let z = -1, hold = 0;
      if (zp >= 0) ({ z, hold } = zOf(Math.min(1, zp)));
      // The street: as the cloud parts the camera keeps coming down onto it, then the zoom takes it on as layer -1.
      const land = easeOut(sstep(T.clear[0], T.clear[1] + 0.1, u)), ae = z + 1;
      sv(arrival, "--av", z >= 0 ? "hidden" : "visible");
      sv(arrival, "--as", f(Math.pow(S, ae) * lerp(0.88, 1, land), 5));
      sv(arrival, "--ar", f(-THETA * ae));
      const titleIn = sstep(T.title[0], T.title[1], u);
      sv(arrival, "--scrim", f(0.35 + 0.65 * titleIn));
      sv(arrivalPlace, "--place-o", f(sstep(T.place[0], T.place[1], u) * (1 - sstep(T.place[2], T.place[3], u))));
      // The title and the Tokyo stamp land on the street
      const drop = sstep(T.drop[0], T.drop[1], u);
      sv(stampsBox, "--stamps-o", f(drop));
      sv(stampsBox, "--stamps-k", f(lerp(1.7, 1, easeOut(drop)), 4));
      stamps.forEach((el, k) => {
        const e = z - k, s = Math.pow(S, e);
        const vis = s > 0.025 && !(k < N - 1 && z >= k + 1);
        sv(el, "--vis", vis ? "visible" : "hidden");
        if (!vis) return;
        sv(el, "--s", f(s, 5));
        sv(el, "--r", f(-THETA * e));
        sv(el, "--shadow", f(1 - sstep(0.6, 1, s)));
      });
      sv(cpin, "--title-o", f((1 - sstep(-0.85, -0.5, z)) * titleIn));
      sv(cpin, "--bar-o", f(sstep(-0.55, -0.15, z)));
      const i = clamp(Math.round(z), 0, N - 1);
      selectCity(i);
      cityButtons.forEach((b, j) => sv(b, "--hold", j === i && Math.abs(z - i) < 0.02 ? f(Math.max(0.04, hold)) : "0.04"));
      const st = clamp((u - T.dim[0]) / (T.dim[1] - T.dim[0]));
      sv(cpin, "--dim", f(st * 0.7));
      sv(cpin, "transform", st > 0 ? `scale(${f(1 - 0.07 * st, 4)})` : "");
      sv(cpin, "borderRadius", st > 0 ? `${f(st * 28, 1)}px` : "");
    }

    js = scene(journey, {
      k: 7,
      update(px, dt, now) {
        if (!G) return;
        const u = px / U;
        // The phone: the feed scrolls to the post, then the line beside it steps aside.
        sv(fpin, "--col-y", f(lerp(0, G.colEnd, easeOut(sstep(T.col[0], T.col[1], u))), 1) + "px");
        const b = sstep(T.text[0], T.text[1], u);
        sv(fpin, "--before-o", f(1 - b));
        sv(fpin, "--before-x", f(b * 90, 1));
        // The flight
        const on = u > T.on && u < T.off;
        if (on !== flightOn) { flightOn = on; flight.classList.toggle("is-on", on); }
        js.always = on && u >= T.shadeDown[1];
        if (on) updateFlight(u, dt, now); else clearSky();
        updateCities(u);
      },
    });

    // City buttons jump to that city's stamp. A long jump lands at once rather than replaying the flight.
    const goTo = (i) => {
      const top = journey.getBoundingClientRect().top + scrollY;
      const to = T.zoom[0] + (T.zoom[1] - T.zoom[0]) * ((i + ZOOM + (1 - ZOOM) * 0.3) / N);
      if (Math.abs(to - (scrollY - top) / U) > 2.5) js.jump = true;
      scrollTo({ top: top + to * U, behavior: "instant" });
      js.dirty = true; kick();
    };
    cityButtons.forEach((b, i) => {
      b.addEventListener("click", () => goTo(i));
      // Keyboard focus brings the list into view on that city
      b.addEventListener("focus", () => { if (b.matches(":focus-visible")) goTo(i); });
    });
  }

  /* ---------- 6. Close: a holographic stamp that catches the light ---------- */
  const holo = $("[data-holo]");
  if (holo) {
    new IntersectionObserver(([e], o) => { if (e.isIntersecting) { holo.classList.add("is-in"); o.disconnect(); } }, { threshold: 0.4 }).observe(holo);
    if (MOTION) {
      const card = $("[data-holo-card]", holo);
      let hx = 0, hy = 0;
      scene($("[data-close]"), {
        always: true,
        update(_px, dt, now) {
          let tx, ty;
          if (ptr.live && fineMQ.matches) {
            const r = holo.getBoundingClientRect();
            ty = clamp((ptr.cx - (r.left + r.width / 2)) / (innerWidth * 0.35), -1, 1) * 22;
            tx = -clamp((ptr.cy - (r.top + r.height / 2)) / (innerHeight * 0.35), -1, 1) * 16;
          } else {
            ty = Math.sin(now / 1300) * 14; tx = Math.cos(now / 1700) * 8;
          }
          const k = 1 - Math.exp(-dt * 6);
          hx += (tx - hx) * k; hy += (ty - hy) * k;
          card.style.setProperty("--hx", f(hx, 2));
          card.style.setProperty("--hy", f(hy, 2));
          card.style.setProperty("--gx", f(50 + hy * 2.4, 1) + "%");
          card.style.setProperty("--gy", f(50 - hx * 2.4, 1) + "%");
          holo.style.setProperty("--hy", f(hy, 2));
        },
      });
    }
  }

  /* ---------- Reveal on enter ---------- */
  const revealIO = new IntersectionObserver((entries) => {
    for (const e of entries) if (e.isIntersecting) { e.target.classList.add("is-in"); revealIO.unobserve(e.target); }
  }, { rootMargin: "0px 0px -10% 0px", threshold: 0.1 });
  $$(".reveal").forEach((el) => revealIO.observe(el));

  /* ---------- Magnetic buttons, with a gold fill that enters from the pointer's side ---------- */
  if (MOTION && fineMQ.matches) {
    $$(".magnetic").forEach((btn) => {
      const place = (e) => {
        const r = btn.getBoundingClientRect();
        btn.style.setProperty("--fx", f(((e.clientX - r.left) / r.width) * 100, 1) + "%");
        btn.style.setProperty("--fy", f(((e.clientY - r.top) / r.height) * 100, 1) + "%");
        return r;
      };
      btn.addEventListener("pointerenter", place);
      btn.addEventListener("pointermove", (e) => {
        const r = place(e);
        btn.style.setProperty("--mx", f((e.clientX - (r.left + r.width / 2)) * 0.22, 1) + "px");
        btn.style.setProperty("--my", f((e.clientY - (r.top + r.height / 2)) * 0.3, 1) + "px");
      });
      btn.addEventListener("pointerleave", (e) => { place(e); btn.style.setProperty("--mx", "0px"); btn.style.setProperty("--my", "0px"); });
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
  const roots = $$("[data-waitlist-root]");
  const joinButtons = $$("[data-join-jump]");
  const joinLabels = $$("[data-join-label]");

  const paintDone = (state, focusRoot) => {
    roots.forEach((root) => {
      const form = root.querySelector("[data-waitlist]");
      const done = root.querySelector("[data-done]");
      form.hidden = true; done.hidden = false;
      done.querySelectorAll(".chip").forEach((c) => c.setAttribute("aria-pressed", String(c.dataset.city === state.city)));
      done.querySelector("[data-done-body]").textContent = state.city
        ? window.rumaziText(state.city) + " · " + window.rumaziText("We’ll notify you when this city opens.")
        : window.rumaziText("Which city should we open for you first?");
    });
    joinButtons.forEach((b) => b.classList.add("is-joined"));
    joinLabels.forEach((l) => (l.textContent = window.rumaziText("You’re on the list")));
    if (focusRoot) focusRoot.querySelector(".done__title")?.focus({ preventScroll: true });
  };
  const renderDone = (state, focusRoot) => {
    if (MOTION && document.startViewTransition && focusRoot) document.startViewTransition(() => paintDone(state, focusRoot));
    else paintDone(state, focusRoot);
  };

  roots.forEach((root) => {
    const form = root.querySelector("[data-waitlist]");
    const input = form.querySelector("input[type=email]");
    const btn = form.querySelector("button[type=submit]");
    const msg = form.querySelector(".waitlist__msg");
    const setError = (text) => {
      form.classList.remove("is-invalid");
      if (text) { void form.offsetWidth; form.classList.add("is-invalid"); }
      input.setAttribute("aria-invalid", text ? "true" : "false");
      msg.textContent = window.rumaziText(text || "");
    };
    input.addEventListener("input", () => { if (form.classList.contains("is-invalid")) setError(""); });
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const email = input.value.trim();
      if (!email) { setError("Enter your email address to join."); input.focus(); return; }
      if (!EMAIL_RE.test(email)) { setError("That doesn’t look like a full email address. Try name@example.com."); input.focus(); return; }
      setError("");
      form.classList.add("is-loading");
      btn.disabled = true; btn.setAttribute("aria-label", window.rumaziText("Joining the waitlist"));
      try {
        await send({ email, city: null, source: root.closest("section")?.className.split(" ")[0] || "page" });
        const state = { email, city: null, at: new Date().toISOString() };
        store.set(state);
        renderDone(state, root);
      } catch {
        setError("We couldn’t add you just now. Check your connection and try again.");
      } finally {
        form.classList.remove("is-loading");
        btn.disabled = false; btn.removeAttribute("aria-label");
      }
    });
    root.querySelectorAll(".chip").forEach((chip) => {
      chip.addEventListener("click", () => {
        const state = store.get() || {};
        state.city = state.city === chip.dataset.city ? null : chip.dataset.city;
        store.set(state);
        paintDone(state);
        if (state.city && window.RUMAZI_WAITLIST_ENDPOINT && state.email) send({ email: state.email, city: state.city, source: "city" }).catch(() => {});
      });
    });
  });
  const saved = store.get();
  if (saved && saved.email) paintDone(saved);

  /* Join buttons in the nav: go to the nearest form */
  joinButtons.forEach((navBtn) => navBtn.addEventListener("click", () => {
    const atTop = scrollY < innerHeight * 0.15;
    const root = atTop ? hero?.querySelector("[data-waitlist-root]") : document.getElementById("join");
    if (!root) return;
    if (!atTop) root.scrollIntoView({ behavior: MOTION ? "smooth" : "auto", block: "center" });
    const field = root.querySelector("input");
    const wait = atTop ? 0 : 800;
    if (field && !field.closest("[hidden]")) setTimeout(() => field.focus({ preventScroll: true }), wait);
    else setTimeout(() => root.querySelector(".done__title")?.focus({ preventScroll: true }), wait);
  }));

  /* ---------- Photo credits ---------- */
  const dlg = $("[data-credits]");
  $("[data-credits-open]")?.addEventListener("click", () => dlg?.showModal());
  $("[data-credits-close]")?.addEventListener("click", () => dlg?.close());
  dlg?.addEventListener("click", (e) => { if (e.target === dlg) dlg.close(); });

  /* Placeholder links */
  $$("[data-todo]").forEach((a) => a.addEventListener("click", (e) => e.preventDefault()));

  kick();
})();
