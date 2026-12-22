// run.mjs <kind> <rounds> <out.ndjson> [versions]  — launches versions in rotating order and records every launch, failed ones too.
import http from 'node:http'; import { execFile, spawn } from 'node:child_process'; import { promisify } from 'node:util';
import { appendFileSync, readFileSync, statfsSync } from 'node:fs'; import os from 'node:os'; import { plans } from './plans.mjs';
const x = promisify(execFile), U = process.env.LAB_DEVICE, L = process.env.LAB, target = process.env.LAB_TARGET ?? 'sim';
if (!U || !L) { console.error('set LAB (work folder) and LAB_DEVICE (simulator UDID, iPhone UDID or adb serial)'); process.exit(2); }
const [,, kind, rounds, out, vs = 'before,after,release'] = process.argv, versions = vs.split(',');
const sim = (...a) => x('xcrun', ['simctl', ...a], { timeout: 60000 }).catch((e) => ({ stdout: '', err: String(e.stderr || e.message).slice(0, 300) }));
// Same three verbs for every target. Only `sim` has been run; `ios` and `android` wait for a phone.
const APP = (id) => target === 'android' ? `${id}/com.passporttravelbuddy.app.MainActivity` : id;
const pids = {}, verbs = {
  sim: sim,
  ios: async (v, ...a) => { const id = a.at(-1), dc = (...c) => x('xcrun', ['devicectl', 'device', 'process', ...c], { timeout: 60000 }), f = os.tmpdir() + '/lab-launch.json';
    if (v === 'terminate') return pids[id] ? dc('terminate', '--device', U, '--pid', String(pids[id])).catch(() => {}) : {};
    try { await dc('launch', '--device', U, '-j', f, ...(a.includes('--terminate-running-process') ? ['--terminate-existing'] : []), id); const pid = JSON.parse(readFileSync(f)).result.process.processIdentifier; pids[id] = pid; return { stdout: ': ' + pid }; }
    catch (e) { return { stdout: '', err: String(e.stderr || e.message).slice(0, 300) }; } },
  android: (v, ...a) => { const id = a.at(-1), adb = (...c) => x('adb', ['-s', U, ...c], { timeout: 60000 }).catch((e) => ({ stdout: '', err: String(e.stderr || e.message).slice(0, 300) }));
    if (v === 'terminate') return adb('shell', 'am', 'force-stop', id); if (id === 'com.apple.Preferences') return adb('shell', 'input', 'keyevent', 'KEYCODE_HOME');
    return adb('shell', 'am', 'start', '-W', ...(a.includes('--terminate-running-process') ? ['-S'] : []), '-n', APP(id)).then((o) => ({ ...o, stdout: /Status: ok/.test(o.stdout) ? o.stdout + ': 1' : '' })); },
}, act = verbs[target];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const fx = spawn('node', [new URL('./fixture-server.mjs', import.meta.url).pathname, '47321', out.replace(/\.ndjson$/, '') + '.server.ndjson', '20'], { stdio: 'inherit' });
let plan = null, done = null, ctx = null, resumes = [];
const ctl = http.createServer((q, r) => { if (q.url === '/plan') { r.setHeader('content-type', 'application/json'); return r.end(JSON.stringify(plan)); }
  if (q.url === '/ready') { r.end('{}'); return void plan.onReady(ctx); }
  const c = []; q.on('data', (d) => c.push(d)); q.on('end', () => { r.end('{}'); done && done(JSON.parse(Buffer.concat(c))); }); }).listen(47331, process.env.LAB_BIND ?? '127.0.0.1');
const state = (o) => fetch('http://127.0.0.1:47321/__state', { method: 'POST', body: JSON.stringify(o) }).then((r) => r.json());
await wait(700); let bad = 0;
// A round waits up to 90 s for the shared Mac to calm down; the wait comes before the round, never between its versions.
const calm = Number(process.env.CALM ?? 40), gate = async () => { const t = Date.now(); while (os.loadavg()[0] > calm && Date.now() - t < 90000) await wait(3000); return Date.now() - t; };
let gated = 0;
// START continues an interrupted set in a new file with the rotation where it stopped.
const START = Number(process.env.START ?? 0);
for (let round = START; round < START + Number(rounds); round++) for (let i = 0; i < versions.length; i++) {
  if (i === 0) { gated = await gate(); const f = statfsSync(L); if (f.bavail * f.bsize < 1.5e9) { console.log('stopped: disk'); fx.kill(); process.exit(3); } }
  const v = versions[(i + round) % versions.length], id = 'com.lab.perf.' + v, p = plans[kind]({ v, round, state });
  await state({ reset: 1 }); plan = { run: `${kind}-${round}-${v}`, ...p }; const load = os.loadavg()[0]; const got = new Promise((r) => { done = r; });
  resumes = []; ctx = { sim: act, U, id, wait, note: (o) => resumes.push(o) }; const launch = Date.now(), l = await act('launch', '--terminate-running-process', U, id), pid = (l.stdout.match(/: (\d+)/) || [])[1], launched = Date.now();
  if (!pid) { console.error(v, l.err); fx.kill(); process.exit(2); }
  const res = await Promise.race([got, wait(p.limit ?? 60000)]); let mem = {};
  if (pid && target === 'sim' && kind !== 'cold') { const f = await x('footprint', ['-p', pid], { timeout: 20000 }).catch(() => ({ stdout: '' })); mem = { footprint: (f.stdout.match(/Footprint: ([\d.]+ \w+)/) || [])[1], rssKb: Number((await x('ps', ['-o', 'rss=', '-p', pid]).catch(() => ({ stdout: '' }))).stdout) || null }; }
  const s = await state({}); await act('terminate', U, id);
  const ok = !!res && res.run === plan.run && (kind === 'signin' || res.boot.home.ok) && res.steps.length === p.steps.length && res.steps.every((q) => q.ok); if (!ok) bad++;
  appendFileSync(out, JSON.stringify({ kind, round, order: i, v, launch, launched, pid, load, gated, ok, mem, writes: s.writes, resumes, why: ok ? undefined : !res ? 'no result before the limit ' + (l.err || '') : 'step or home not reached', ...res }) + '\n');
  if (Number(rounds) < 3 || round % 10 === 0 || !ok) console.log(round, v, ok ? 'ok' : 'FAILED', 'load', load.toFixed(1), res ? `home ${Math.round(res.boot.wall0 + res.boot.home.frame - launch)} ` + res.steps.map((q) => `${q.name}:${Object.values(q.frame).map(Math.round)}/${q.reqs.length}`).join(' ') + (ok ? '' : ' ' + JSON.stringify(res.steps.at(-1)?.error)) : '');
  await wait(300);
}
console.log('failed launches', bad); fx.kill(); ctl.close(); process.exit(0);
