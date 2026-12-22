// Lab-only measurement probe. Identical in every version; no app file is changed.
// Observes React commits through the DevTools hook (production React calls it), frames on the JS
// thread through requestAnimationFrame, and requests through fetch. Runs a plan from the runner.
// EXPO_PUBLIC_LAB_HOST is inlined at bundle time. A phone that cannot reach 127.0.0.1 on the Mac needs it.
const HOST = process.env.EXPO_PUBLIC_LAB_HOST || '127.0.0.1', CONTROL = `http://${HOST}:47331`;
const API = 'https://fixture.invalid', LOCAL = `http://${HOST}:47321`;
const perf = global.performance, t0 = perf.now(), wall0 = Date.now();
const now = () => perf.now() - t0;
const P = { commits: 0, lastCommit: 0, roots: new Set(), reqs: [], inflight: 0, watch: null, walkMs: 0,
  intervals: new Set(), appState: 0, sockets: 0, errors: [], states: [], longFrames: [], frames: 0 };

// ── React commits ──
const visit = (fiber, test) => { // depth-first, no recursion
  let n = fiber; if (!n) return null;
  const top = n;
  for (;;) {
    const p = n.memoizedProps;
    if (p && test(p, n)) return n;
    if (n.child) { n = n.child; continue; }
    while (!n.sibling) { n = n.return; if (!n || n === top) return null; }
    n = n.sibling;
  }
};
const text = (c) => typeof c === 'string' || typeof c === 'number' ? String(c) : Array.isArray(c) ? c.map(text).join('') : '';
const matcher = (m) => m.id ? (p) => p.testID === m.id : m.label ? (p) => p.accessibilityLabel === m.label
  : (p) => p.children != null && typeof p.children !== 'object' ? String(p.children).includes(m.text)
    : Array.isArray(p.children) && text(p.children).includes(m.text);
// Every mounted screen is searched, so the plan gives each step words no retained screen shows.
const find = (m) => { const test = matcher(m); for (const r of P.roots) { const f = visit(r.current, test); if (f) return f; } return null; };
global.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
  supportsFiber: true, renderers: new Map(), isDisabled: false,
  inject() { return 1; }, onCommitFiberUnmount() {}, onPostCommitFiberRoot() {}, setStrictMode() {},
  onCommitFiberRoot(_id, root) {
    const at = now(); P.roots.add(root); P.commits++; P.lastCommit = at;
    const w = P.watch;
    if (w) {
      for (const k of Object.keys(w.marks)) if (w.at[k] == null && find(w.marks[k])) {
        w.at[k] = at; requestAnimationFrame(() => { w.frame[k] = now(); });
      }
      P.walkMs += now() - at;
    }
  },
};
// ── requests ──
const realFetch = global.fetch;
global.fetch = function (input, init) {
  const asked = typeof input === 'string' ? input : input && input.url ? input.url : String(input);
  if (asked.startsWith(CONTROL)) return realFetch(input, init);
  const via = asked.startsWith(API) ? LOCAL + asked.slice(API.length) : asked;
  const rec = { m: ((init && init.method) || (input && input.method) || 'GET').toUpperCase(), u: via.replace(LOCAL, ''), t: now(), s: null, d: null };
  P.reqs.push(rec); P.inflight++;
  const target = typeof input === 'string' || !(input && input.url) ? via : via === asked ? input : new Request(via, input);
  return realFetch(target, init).then((r) => {
    rec.s = r.status; rec.d = now() - rec.t; P.inflight--;
    if (via !== asked) Object.defineProperty(r, 'url', { value: asked });
    return r;
  }, (e) => { rec.s = String(e && e.name); rec.d = now() - rec.t; P.inflight--; throw e; });
};
// ── things that can accumulate ──
const si = global.setInterval, ci = global.clearInterval;
global.setInterval = (...a) => { const h = si(...a); P.intervals.add(h); return h; };
global.clearInterval = (h) => { P.intervals.delete(h); return ci(h); };
const WS = global.WebSocket;
if (WS) global.WebSocket = class extends WS { constructor(...a) { super(...a); P.sockets++; let open = true; const end = () => { if (open) { open = false; P.sockets--; } }; this.addEventListener('close', end); this.addEventListener('error', end); } };
if (global.ErrorUtils) { const h = ErrorUtils.getGlobalHandler(); ErrorUtils.setGlobalHandler((e, fatal) => { P.errors.push(String(e && e.message).slice(0, 200)); h && h(e, fatal); }); }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (ok, ms) => { const end = now() + ms; while (!ok()) { if (now() > end) return false; await sleep(8); } return true; };
// Quiet: nothing in flight and no commit for `quiet` ms, counted from the call at the earliest, so a
// state change React has not applied yet is waited for.
const settled = (quiet, ms) => { const from = now(); return until(() => P.inflight <= 0 && now() - Math.max(P.lastCommit, from) > quiet, ms); };
let prev = 0;
const frame = () => { const t = now(); if (prev && t - prev > 25) P.longFrames.push([prev, t - prev]); prev = t; P.frames++; requestAnimationFrame(frame); };
const heap = () => { try { if (global.gc) global.gc(); const s = global.HermesInternal.getInstrumentedStats(); return { allocated: s.js_allocatedBytes, heap: s.js_heapSize, gcs: s.js_numGCs, gc: !!global.gc }; } catch (e) { return { error: String(e) }; } };
const count = () => { let n = 0; for (const r of P.roots) visit(r.current, () => { n++; return false; }); return n; };
const census = () => ({ intervals: P.intervals.size, appState: P.appState, sockets: P.sockets, fibers: count(), reqs: P.reqs.length, commits: P.commits, ...heap() });
const press = (m, prop) => { // the nearest pressable at or above the match
  let f = find(m); while (f && !(f.memoizedProps && typeof f.memoizedProps[prop || 'onPress'] === 'function')) f = f.return;
  if (!f) throw new Error('nothing to press: ' + JSON.stringify(m));
  if (f.memoizedProps.disabled) throw new Error('disabled: ' + JSON.stringify(m));
  f.memoizedProps[prop || 'onPress']({ nativeEvent: {}, stopPropagation() {}, preventDefault() {}, persist() {} });
};
// Pull to refresh: the RefreshControl handed to the named scroll view, called as the native pull calls it.
const pull = (m) => { const top = find(m); let hit = null; if (top) { const p = top.memoizedProps; hit = p.refreshControl && p.refreshControl.props.onRefresh; if (!hit) { const f = visit(top, (q) => typeof q.onRefresh === 'function'); hit = f && f.memoizedProps.onRefresh; } }
  if (!hit) throw new Error('nothing to pull: ' + JSON.stringify(m)); hit(); };
const fixture = (o) => realFetch(LOCAL + '/__state', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(o) });
async function run(step, router) {
  if (step.fx) await fixture(step.fx); // change what the backend answers, before the clock starts
  // One measured step: do something, stamp each mark on the commit that first shows it, then wait for quiet.
  const w = { marks: step.marks || {}, at: {}, frame: {} };
  const c0 = P.commits, r0 = P.reqs.length, l0 = P.longFrames.length, f0 = P.frames; P.walkMs = 0; P.watch = w;
  const start = now(); let error = null;
  try {
    if (step.go) router[step.how || 'push'](step.go);
    else if (step.back) router.back();
    else if (step.press) press(step.press, step.prop);
    else if (step.pull) pull(step.pull);
    else if (step.wait) await sleep(step.wait);
    else if (step.resume) { const k = P.states.length; realFetch(CONTROL + '/ready'); if (!await until(() => P.states.slice(k).some((q) => q[0] === 'background') && P.states.at(-1)[0] === 'active' && P.states.at(-1).length > 2, 40000)) throw new Error('did not come back'); }
    else if (step.signIn) { const s = require('./src/lib/supabase').supabase; const r = await s.auth.signInWithPassword(step.signIn); if (r.error) throw r.error; }
  } catch (e) { error = String((e && e.message) || e); }
  const handler = now() - start;
  const seen = await until(() => Object.keys(w.marks).every((k) => w.frame[k] != null), step.timeout || 15000);
  const quiet = step.noSettle ? true : await settled(step.quiet || 300, step.timeout || 15000);
  P.watch = null;
  const rel = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, +(v - start).toFixed(3)]));
  const out = { name: step.name, wall: wall0 + start, ok: !error && seen && quiet, error, handler: +handler.toFixed(3), at: rel(w.at), frame: rel(w.frame),
    settle: +(P.lastCommit - start).toFixed(3), commits: P.commits - c0, walkMs: +P.walkMs.toFixed(3), frames: P.frames - f0,
    long: P.longFrames.slice(l0).map(([a, d]) => [+(a - start).toFixed(1), +d.toFixed(1)]),
    reqs: P.reqs.slice(r0).map((r) => ({ m: r.m, u: r.u, t: +(r.t - start).toFixed(1), s: r.s, d: r.d == null ? null : +r.d.toFixed(1) })) };
  if (step.census) out.census = census();
  if (step.shows) out.shows = Object.fromEntries(Object.entries(step.shows).map(([k, m]) => [k, !!find(m)]));
  if (step.resume) out.states = P.states.slice(-4);
  if (step.dump) { const seenText = new Set(); for (const r of P.roots) visit(r.current, (p) => { const s = (p.testID ? '#' + p.testID + ' ' : '') + text(p.children).slice(0, 70); if (s) seenText.add(s); return false; }); out.texts = [...seenText].slice(0, step.dump); }
  return out;
}
global.__labProbe = { async start(router, RN) {
  const add = RN.AppState.addEventListener.bind(RN.AppState);
  RN.AppState.addEventListener = (...a) => { P.appState++; const s = add(...a); let on = true; return { remove() { if (on) { on = false; P.appState--; } s.remove(); } }; };
  add('change', (s) => { const e = [s, wall0 + now()]; P.states.push(e); if (s === 'active') requestAnimationFrame(() => e.push(wall0 + now())); });
  requestAnimationFrame(frame);
  const plan = await realFetch(CONTROL + '/plan').then((r) => r.json()).catch(() => null);
  if (!plan) return;
  const st = perf.rnStartupTiming || {};
  const boot = { wall0, entry: t0, startup: { start: st.startTime, runtime: st.initializeRuntimeStart, js: st.executeJavaScriptBundleEntryPointStart, end: st.endTime } };
  // Home: the first commit that shows it, however early the plan arrived.
  const w = { marks: { home: plan.home }, at: {}, frame: {} }; P.watch = w;
  if (find(plan.home)) { w.at.home = P.lastCommit; w.frame.home = now(); boot.lateMark = true; }
  const home = await until(() => w.frame.home != null, plan.homeTimeout || 20000); P.watch = null;
  await settled(500, 20000);
  boot.home = { ok: home, at: w.at.home, frame: w.frame.home, settle: P.lastCommit, commits: P.commits, reqs: P.reqs.map((r) => ({ ...r })) };
  const steps = [];
  for (const s of plan.steps) { const r = await run(s, router); steps.push(r); if (!r.ok && !s.optional) break; if (s.gap) await sleep(s.gap); }
  const body = JSON.stringify({ run: plan.run, boot, steps, errors: P.errors, states: P.states });
  await realFetch(CONTROL + '/done', { method: 'POST', body }).catch(() => {});
} };
