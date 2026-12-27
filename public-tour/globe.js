/* Launch-city globe. WebGL via cobe.
   Turns to the city picked in the list; drag to spin. Loads when the cities are near and renders only while on screen. */
const root = document.querySelector("[data-globe]");
const canvas = root?.querySelector("canvas");

const CITIES = [...document.querySelectorAll("[data-city-index]")].map((b) => [+b.dataset.lat, +b.dataset.lng]);
const toAngles = ([lat, lng]) => [Math.PI - ((lng * Math.PI) / 180 - Math.PI / 2), (lat * Math.PI) / 180];
const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

let paused = false, picked = null;
window.addEventListener("rumazi:motion", (e) => { paused = e.detail.paused; });
window.addEventListener("rumazi:city", (e) => { picked = e; });

if (root && canvas && CITIES.length) {
  await new Promise((near) => {
    const io = new IntersectionObserver((seen) => { const e = seen[seen.length - 1]; if (e.isIntersecting) { io.disconnect(); near(); } }, { rootMargin: "150% 0px" });
    io.observe(root);
  });
  try {
    const { default: createGlobe } = await import("./assets/vendor/cobe-0.6.3.mjs");
    let [phi, theta] = toAngles(CITIES[0]);
    let [tPhi, tTheta] = [phi, theta];
    let width = 0, visible = false, dragX = null, dragPhi = 0, idleSince = performance.now();
    let selected = 0;

    const markers = () => CITIES.map((loc, i) => ({ location: loc, size: i === selected ? 0.09 : 0.045 }));
    const measure = () => { width = canvas.offsetWidth; };
    measure();
    window.addEventListener("resize", measure);

    // cobe wants the drawing size in device pixels, so scale by the screen's real pixel ratio.
    const DPR = Math.min(2, window.devicePixelRatio || 1);
    const globe = createGlobe(canvas, {
      devicePixelRatio: DPR,
      width: width * DPR, height: width * DPR,
      phi, theta: theta * 0.6, dark: 1, diffuse: 1.15,
      mapSamples: 22000, mapBrightness: 5.2, mapBaseBrightness: 0.02,
      baseColor: [0.2, 0.22, 0.17],
      markerColor: [0.94, 0.72, 0.29],
      glowColor: [0.16, 0.18, 0.11],
      opacity: 0.92, scale: 1,
      markers: markers(),
      onRender(state) {
        if (dragX === null && !reduce && !paused && performance.now() - idleSince > 4500) tPhi += 0.0016;
        phi += (tPhi - phi) * 0.06;
        theta += (tTheta * 0.6 - theta) * 0.06;
        state.phi = phi; state.theta = theta;
        state.width = width * DPR; state.height = width * DPR;
        state.markers = markers();
      },
    });
    globe.toggle(false);
    new IntersectionObserver((seen) => { const e = seen[seen.length - 1]; visible = e.isIntersecting; globe.toggle(visible); }, { rootMargin: "200px 0px" }).observe(root);
    requestAnimationFrame(() => root.classList.add("is-ready"));

    const turnTo = (e) => {
      selected = e.detail.index;
      const [p, t] = toAngles([e.detail.lat, e.detail.lng]);
      // take the short way round
      const twoPi = Math.PI * 2;
      let d = ((p - tPhi) % twoPi + twoPi * 1.5) % twoPi - Math.PI;
      tPhi += d; tTheta = t; idleSince = performance.now();
    };
    window.addEventListener("rumazi:city", turnTo);
    if (picked) turnTo(picked);

    canvas.addEventListener("pointerdown", (e) => { dragX = e.clientX; dragPhi = tPhi; canvas.setPointerCapture(e.pointerId); canvas.style.cursor = "grabbing"; });
    canvas.addEventListener("pointermove", (e) => { if (dragX !== null) tPhi = dragPhi + (e.clientX - dragX) / 180; });
    const end = () => { dragX = null; idleSince = performance.now(); canvas.style.cursor = ""; };
    canvas.addEventListener("pointerup", end);
    canvas.addEventListener("pointercancel", end);
  } catch (err) {
    root.hidden = true; // the city list still works without the globe
  }
}
