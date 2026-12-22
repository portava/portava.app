// summarize-sim.mjs <runs dir> [out.csv] — tables from the raw launches. Rules fixed before the full run was read:
//  * compared by round (every round ran each version once, in rotating order); the interval is a 99% bootstrap over rounds;
//  * "faster"/"slower" needs the interval to exclude zero AND a change of at least 3%; anything else is "inconclusive", and
//    fewer than 8 rounds is "too few rounds";
//  * a launch that failed is kept in the raw file, counted below, and leaves its whole round out of that set.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
const [,, dir, csv] = process.argv, PAIRS = [['before', 'after'], ['before', 'release'], ['after', 'release']], VS = ['before', 'after', 'release'];
const load = (f) => { try { return readFileSync(`${dir}/${f}`, 'utf8').trim().split('\n').map(JSON.parse); } catch { return []; } };
const q = (a, p) => { const s = a.filter(Number.isFinite).sort((x, y) => x - y); return s.length ? s[Math.max(0, Math.ceil(p * s.length) - 1)] : NaN; };
const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length, sd = (a) => { const m = mean(a); return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1)); };
const f = (x) => Number.isFinite(x) ? Math.abs(x) >= 100 ? x.toFixed(0) : x.toFixed(1) : '–';
let seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
const rows = [['set', 'metric', 'baseline', 'candidate', 'n_baseline', 'n_candidate', 'p50_baseline', 'p50_candidate', 'p50_change', 'p50_pct', 'p50_lo', 'p50_hi', 'p95_baseline', 'p95_candidate', 'p95_change', 'p95_pct', 'p95_lo', 'p95_hi', 'verdict_p50', 'verdict_p95']];
// data: version -> round -> [values]
function compare(a, b, p) {
  const R = Object.keys(a).filter((r) => a[r].length && b[r]?.length), all = (x, rs) => rs.flatMap((r) => x[r]);
  const base = q(all(a, R), p), d = q(all(b, R), p) - base, boot = [];
  for (let i = 0; i < 1500; i++) { const rs = R.map(() => R[Math.floor(rnd() * R.length) % R.length]); boot.push(q(all(b, rs), p) - q(all(a, rs), p)); }
  const lo = q(boot, 0.005), hi = q(boot, 0.995), pct = 100 * d / base;
  return { d, pct, lo, hi, verdict: R.length < 8 ? 'too few rounds' : (lo > 0 || hi < 0) && Math.abs(pct) >= 3 ? d < 0 ? 'lower' : 'higher' : 'inconclusive' };
}
function table(set, title, metrics) {
  console.log(`\n### ${title}\n\n| Metric | ${VS.map((v) => `${v}: p50 / p95 (n, IQR, SD)`).join(' | ')} |\n|---|${'---:|'.repeat(VS.length)}`);
  for (const [name, by] of metrics) console.log(`| ${name} | ${VS.map((v) => { const x = Object.values(by[v] ?? {}).flat(); return x.length ? `${f(q(x, .5))} / ${f(q(x, .95))} (${x.length}, ${f(q(x, .75) - q(x, .25))}, ${f(sd(x))})` : '–'; }).join(' | ')} |`);
  console.log(`\n| Metric | ${PAIRS.map(([a, b]) => `${a} → ${b}: p50; p95`).join(' | ')} |\n|---|${'---|'.repeat(PAIRS.length)}`);
  for (const [name, by] of metrics) console.log(`| ${name} | ${PAIRS.map(([a, b]) => { if (!by[a] || !by[b]) return '–'; const x = compare(by[a], by[b], .5), y = compare(by[a], by[b], .95), A = Object.values(by[a]).flat(), B = Object.values(by[b]).flat();
    rows.push([set, name, a, b, A.length, B.length, q(A, .5), q(B, .5), x.d, x.pct, x.lo, x.hi, q(A, .95), q(B, .95), y.d, y.pct, y.lo, y.hi, x.verdict, y.verdict]);
    const s = (z) => `${z.d > 0 ? '+' : ''}${f(z.d)} (${z.pct > 0 ? '+' : ''}${f(z.pct)}%) [${f(z.lo)}, ${f(z.hi)}] ${z.verdict}`; return `${s(x)}; ${s(y)}`; }).join(' | ')} |`);
}
/** Launches of whole rounds only. */
function complete(all, set) {
  const bad = new Set(all.filter((d) => !d.ok).map((d) => d.file + d.round)), rounds = new Set(all.map((d) => d.file + d.round));
  const seen = {}; for (const d of all) (seen[d.file + d.round] ??= new Set()).add(d.v); for (const r of rounds) if (seen[r].size < VS.length) bad.add(r);
  const ls = all.map((d) => d.load);
  console.log(`\n## ${set}\n\n${rounds.size} rounds, ${all.length} launches, ${all.filter((d) => !d.ok).length} failed, ${bad.size} rounds left out. 1-minute load p5/p50/p95: ${[.05, .5, .95].map((p) => f(q(ls, p))).join(' / ')}.`);
  for (const d of all.filter((x) => !x.ok)) console.log(`- failed: ${d.file} round ${d.round} ${d.v}, load ${f(d.load)}: ${d.why}; last step ${d.steps?.at(-1)?.name ?? 'none'} ${d.steps?.at(-1)?.error ?? ''}`);
  return all.filter((d) => !bad.has(d.file + d.round));
}
const collect = (ds, pick) => { const o = {}; for (const d of ds) { const x = [pick(d)].flat().filter(Number.isFinite); ((o[d.v] ??= {})[d.file + ':' + d.round] ??= []).push(...x); } return o; };
const files = readdirSync(dir), read = (k) => files.filter((x) => new RegExp(`^${k}(-\\d+)?\\.ndjson$`).test(x)).flatMap((x) => load(x).map((d) => ({ ...d, file: x })));
const long = (s) => s.long.reduce((t, [, d]) => t + d, 0), worst = (s) => Math.max(0, ...s.long.map(([, d]) => d));
const step = (d, name) => d.steps.filter((s) => s.name === name);
// ── cold ──
let ds = read('cold'); if (ds.length) { ds = complete(ds, 'Cold opens: a new process each time'); const t = (d) => d.steps[0];
  table('cold', 'Cold app open', [['launch to JS start, ms', collect(ds, (d) => d.boot.wall0 - d.launch)], ['launch to home shown, ms', collect(ds, (d) => d.boot.wall0 + d.boot.home.frame - d.launch)], ['JS start to home shown, ms', collect(ds, (d) => d.boot.home.frame)], ['home commits', collect(ds, (d) => d.boot.home.commits)], ['home requests', collect(ds, (d) => d.boot.home.reqs.length)]]);
  table('cold', 'First Trip Detail in a new process', [['title shown, ms', collect(ds, (d) => t(d).frame.content)], ['readiness shown, ms', collect(ds, (d) => t(d).frame.ready)], ['last commit, ms', collect(ds, (d) => t(d).settle)], ['JS frames over 25 ms, total ms', collect(ds, (d) => long(t(d)))], ['longest JS frame, ms', collect(ds, (d) => worst(t(d)))], ['commits', collect(ds, (d) => t(d).commits)], ['requests', collect(ds, (d) => t(d).reqs.length)]]);
  for (const k of [...new Set(ds.map((d) => d.file))]) { const p = ds.filter((d) => d.file === k); console.log(`\n${k} alone, readiness shown p50 / p95: ${VS.map((v) => { const x = p.filter((d) => d.v === v).map((d) => t(d).frame.ready); return `${v} ${f(q(x, .5))} / ${f(q(x, .95))} (${x.length})`; }).join(', ')}`); }
  const calm = ds.filter((d) => { const g = ds.filter((e) => e.file === d.file && e.round === d.round); return Math.max(...g.map((e) => e.load)) < 20; });
  if (calm.length > 60) table('cold, load under 20', 'The same first Trip Detail, rounds with load under 20 only', [['readiness shown, ms', collect(calm, (d) => t(d).frame.ready)], ['launch to home shown, ms', collect(calm, (d) => d.boot.wall0 + d.boot.home.frame - d.launch)]]);
}
// ── six screens ──
const JOURNEYS = { Discovery: ['discovery'], 'Buddy search': ['buddies'], 'Trail details': ['trail'], 'Trip Detail': ['trip'], 'Booking refusal': ['booking', 'booking:submit'], 'Payer conflict': ['payer:trip', 'payer:review', 'payer:decide'] }, PER = 16;
ds = read('mixed'); if (ds.length) { ds = complete(ds, 'Six-screen mixed run'); for (const d of ds) d.steps.forEach((s, i) => { s.cycle = Math.floor(i / PER); });
  for (const [phase, keep] of [['first pass in a process', (s) => s.cycle === 0], ['repeat passes', (s) => s.cycle > 0]]) {
    const cyc = (d) => [...new Set(d.steps.filter(keep).map((s) => s.cycle))], sum = (g) => (d) => cyc(d).map((c) => g(d.steps.filter((s) => s.cycle === c)));
    const j = (names, g) => sum((ss) => ss.filter((s) => names.includes(s.name)).reduce((t, s) => t + g(s), 0)), every = Object.values(JOURNEYS).flat();
    table(`mixed, ${phase}`, `Per screen, ${phase}: time to content, ms (stages added for booking and payer)`, [...Object.entries(JOURNEYS).map(([n, ss]) => [n, collect(ds, j(ss, (s) => s.frame.content))]), ['**All six added**', collect(ds, j(every, (s) => s.frame.content))]]);
    table(`mixed, ${phase}`, `Other marks, ${phase}`, [['Trip readiness shown, ms', collect(ds, j(['trip'], (s) => s.frame.ready))], ['Trail sections shown, ms', collect(ds, j(['trail'], (s) => s.frame.sections))], ['Booking form, ms', collect(ds, j(['booking'], (s) => s.frame.content))], ['Booking confirm to refusal, ms', collect(ds, j(['booking:submit'], (s) => s.frame.content))], ['Payer decision to current terms, ms', collect(ds, j(['payer:decide'], (s) => s.frame.content))], ['JS frames over 25 ms per pass, total ms', collect(ds, sum((ss) => ss.reduce((t, s) => t + long(s), 0)))], ['commits per pass', collect(ds, sum((ss) => ss.reduce((t, s) => t + s.commits, 0)))], ['requests per pass', collect(ds, sum((ss) => ss.reduce((t, s) => t + s.reqs.length, 0)))]]);
  }
  console.log('\n### Requests by screen, repeat passes\n\nMedian requests, and the share that repeat an identical method and address inside the same step.\n\n| Screen | ' + VS.join(' | ') + ' |\n|---|---|---|---|');
  const dup = (s) => { const c = {}; for (const r of s.reqs) { const k = r.m + ' ' + r.u.replace(/_=\d+/, '_'); c[k] = (c[k] ?? 0) + 1; } return c; };
  for (const phase of [0, 1]) for (const n of ['discovery', 'buddies', 'trail', 'trip', 'booking', 'payer:trip']) console.log(`| ${n}, ${phase ? 'repeat' : 'first'} | ${VS.map((v) => { const ss = ds.filter((d) => d.v === v).flatMap((d) => d.steps.filter((s) => s.name === n && (phase ? s.cycle > 0 : s.cycle === 0))); return `${f(q(ss.map((s) => s.reqs.length), .5))}, ${f(q(ss.map((s) => Object.values(dup(s)).reduce((t, c) => t + c - 1, 0)), .5))} repeats`; }).join(' | ')} |`);
  console.log('\nAddresses asked more than once in one step (median count, first pass):\n'); for (const v of VS) for (const n of ['discovery', 'discovery:back', 'trip']) { const ss = ds.filter((d) => d.v === v).flatMap((d) => d.steps.filter((s) => s.name === n && s.cycle === 0)), keys = {}; for (const s of ss) for (const [k, c] of Object.entries(dup(s))) if (c > 1) (keys[k] ??= []).push(c); console.log(`- ${v}, ${n}: ${Object.entries(keys).filter(([, c]) => c.length > ss.length / 2).map(([k, c]) => `${k.replace(/af0+-0000-4000-8000-0+/g, '#').slice(0, 90)} ×${q(c, .5)}`).join('; ') || 'none'}`); }
  console.log('\n### Accumulation: state at home after each pass (medians)\n\n| | ' + ['pass 1', 'pass 2', 'pass 6', 'pass 12', 'change per pass, 2 to 12 (median of launches; range)'].join(' | ') + ' |\n|---|---|---|---|---|---|');
  const at = (d, c) => d.steps.filter((s) => s.cycle === c && s.census)[0]?.census, slope = (ys) => { const n = ys.length, mx = (n - 1) / 2, my = mean(ys); return ys.reduce((t, y, i) => t + (i - mx) * (y - my), 0) / ys.reduce((t, _, i) => t + (i - mx) ** 2, 0); };
  for (const [k, unit] of [['intervals', 1], ['appState', 1], ['sockets', 1], ['fibers', 1], ['allocated', 1048576], ['heap', 1048576]]) for (const v of VS) { const mine = ds.filter((d) => d.v === v), g = (c) => f(q(mine.map((d) => at(d, c)?.[k] / unit), .5)), sl = mine.map((d) => slope(Array.from({ length: 11 }, (_, i) => at(d, i + 1)[k] / unit))); console.log(`| ${k}${unit > 1 ? ', MB' : ''}, ${v} | ${g(0)} | ${g(1)} | ${g(5)} | ${g(11)} | ${q(sl, .5).toFixed(3)} (${Math.min(...sl).toFixed(3)} to ${Math.max(...sl).toFixed(3)}) |`); }
  for (const v of VS) console.log(`\n${v}: process footprint at the end ${ds.filter((d) => d.v === v).map((d) => d.mem.footprint).join(', ')}; booking writes ${ds.filter((d) => d.v === v).map((d) => d.writes.booking).join(', ')}; payer writes ${ds.filter((d) => d.v === v).map((d) => d.writes.payer).join(', ')} for 12 passes; JS errors ${ds.filter((d) => d.v === v).reduce((t, d) => t + d.errors.length, 0)}`);
}
// ── pulls, changed facts, faults ──
ds = read('pull'); if (ds.length) { ds = complete(ds, 'Pull to refresh, changed facts and a failed read');
  const rd = (s) => s.reqs.filter((r) => /\/readiness(\?|$)/.test(r.u));
  console.log('\n| Step | ' + VS.map((v) => `${v}: readiness requests (count × launches)`).join(' | ') + ' |\n|---|---|---|---|');
  const names = [...new Set(ds[0].steps.map((s) => s.name))]; for (const n of names.filter((x) => !/away|twice$/.test(x))) console.log(`| ${n} | ${VS.map((v) => { const c = {}; for (const d of ds.filter((e) => e.v === v)) for (const s of step(d, n)) { const k = rd(s).length; c[k] = (c[k] ?? 0) + 1; } return Object.entries(c).map(([k, m]) => `${k} × ${m}`).join(', '); }).join(' | ')} |`);
  table('pull', 'Pull to fresh readiness shown, ms', [0, 20, 150, 400].map((ms) => [`reply held ${ms} ms`, collect(ds, (d) => step(d, `pull:${ms}`).map((s) => s.frame.fresh))]));
  table('pull', 'Requests per pull', [['all requests', collect(ds, (d) => step(d, 'pull:20').map((s) => s.reqs.length))]]);
  console.log('\n| Old words still on screen after | ' + VS.join(' | ') + ' |\n|---|---|---|---|'); for (const n of names) if (ds[0].steps.find((s) => s.name === n).shows) console.log(`| ${n} | ${VS.map((v) => { const ss = ds.filter((d) => d.v === v).flatMap((d) => step(d, n)); return `${ss.filter((s) => Object.values(s.shows).some(Boolean)).length} of ${ss.length}`; }).join(' | ')} |`);
}
// ── away and back ──
ds = read('resume'); if (ds.length) { ds = complete(ds, 'Background to foreground on Trip Detail, same process');
  const rs = (d) => step(d, 'resume'), active = (s) => s.states?.findLast((e) => e[0] === 'active')?.[1] ?? NaN, back = (d) => rs(d).map((s, i) => { const a = s.states?.findLast((e) => e[0] === 'active'); return a ? a[2] - d.resumes[i]?.t : NaN; });
  table('resume', 'Warm app open', [['asked to open to first JS frame, ms', collect(ds, back)], ['requests per return', collect(ds, (d) => rs(d).map((s) => s.reqs.length))], ['commits per return', collect(ds, (d) => rs(d).map((s) => s.commits))],
    ['active to last commit, ms', collect(ds, (d) => rs(d).map((s) => s.wall + s.settle - active(s)))], ['active to last reply, ms', collect(ds, (d) => rs(d).map((s) => Math.max(...s.reqs.filter((r) => r.d != null).map((r) => s.wall + r.t + r.d)) - active(s)))],
    ['JS frames over 25 ms after active, total ms', collect(ds, (d) => rs(d).map((s) => s.long.filter(([a]) => s.wall + a >= active(s)).reduce((t, [, x]) => t + x, 0)))],
    ['a manual pull afterwards, requests', collect(ds, (d) => step(d, 'after:pull').map((s) => s.reqs.length))], ['a manual pull afterwards, changed facts shown, ms', collect(ds, (d) => step(d, 'after:pull').map((s) => Math.max(s.frame.content, s.frame.ready)))]]);
  console.log('\n| After returning | ' + VS.join(' | ') + ' |\n|---|---|---|---|'); for (const [k, w] of [['anyTrip', 'the trip is on screen'], ['newTitle', 'the title changed meanwhile is shown'], ['newReady', 'the readiness changed meanwhile is shown']]) console.log(`| ${w} | ${VS.map((v) => { const ss = ds.filter((d) => d.v === v).flatMap(rs); return `${ss.filter((s) => s.shows?.[k]).length} of ${ss.length}`; }).join(' | ')} |`);
  for (const v of VS) { const m = ds.filter((d) => d.v === v); console.log(`\n${v}: timers ${m.map((d) => d.steps.filter((s) => s.census).map((s) => s.census.intervals).join('-')).slice(0, 3).join(', ')}; app-state listeners ${m.map((d) => d.steps.filter((s) => s.census).map((s) => s.census.appState).join('-')).slice(0, 3).join(', ')}; live JS memory change over five returns, MB ${m.map((d) => { const c = d.steps.filter((s) => s.census); return ((c.at(-1).census.allocated - c[0].census.allocated) / 1048576).toFixed(2); }).join(', ')}`); }
}
if (csv) writeFileSync(csv, rows.map((r) => r.map((x) => typeof x === 'number' ? +x.toFixed(3) : `"${x}"`).join(',')).join('\n') + '\n');
