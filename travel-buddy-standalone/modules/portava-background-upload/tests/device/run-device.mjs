#!/usr/bin/env node
/**
 * Drives DeviceHarness on one adb device. Puts HTTPS in front of a LOCAL
 * Supabase Storage server (real signed uploads, no hosted project), answers the
 * harness's requests, and performs the taps a person would.
 *   SERIAL APK TLS_KEY TLS_CERT STORAGE_URL SERVICE_ROLE_KEY OUT  node run-device.mjs
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { join } from 'node:path';

const env = (name) => process.env[name] || (() => { throw new Error(`${name} is required`); })();
const [SERIAL, APK, OUT, KEY] = ['SERIAL', 'APK', 'OUT', 'SERVICE_ROLE_KEY'].map(env);
const STORAGE = new URL(env('STORAGE_URL'));
if (!['127.0.0.1', 'localhost'].includes(STORAGE.hostname)) throw new Error('STORAGE_URL must be a local Storage server');
const PKG = 'com.passporttravelbuddy.app';
const PORT = 8443;
const BUCKET = 'device-harness';
const EXPECTED = 6;
mkdirSync(OUT, { recursive: true });
const adb = (...args) => execFileSync('adb', ['-s', SERIAL, ...args], { encoding: 'utf8', timeout: 180_000, maxBuffer: 64 * 1024 * 1024 });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const log = (line) => { console.log(line); appendFileSync(join(OUT, 'device-harness.log'), `${new Date().toISOString()} ${line}\n`); };
const auth = { authorization: `Bearer ${KEY}`, apikey: KEY };
const storage = async (path, init = {}) => {
  const response = await fetch(new URL(`/storage/v1${path}`, STORAGE), { ...init, headers: { ...auth, ...init.headers } });
  if (!response.ok) throw new Error(`storage ${path}: ${response.status} ${await response.text()}`);
  return response;
};
const draining = new Set();
const incomplete = new Set();
const complete = new Set();
/** Object name → whether the app was on screen ('front') or not ('away') when Storage accepted it. */
const accepted = new Map();
const received = new Map();
const atHome = new Map();
function launcherFocused() {
  const focus = adb('shell', 'dumpsys', 'window').split('\n').find(line => line.includes('mCurrentFocus='));
  return Boolean(focus && /launcher/i.test(focus));
}
const results = [];
let finish;
const finished = new Promise((resolve) => { finish = resolve; });

async function tapCancel() {
  adb('shell', 'cmd', 'statusbar', 'expand-notifications');
  for (let attempt = 0; attempt < 12; attempt++) {
    await sleep(500);
    let xml = '';
    try { adb('shell', 'uiautomator', 'dump', '/sdcard/shade.xml'); xml = adb('shell', 'cat', '/sdcard/shade.xml'); } catch { continue; }
    writeFileSync(join(OUT, 'shade.xml'), xml);
    const nodes = [...xml.matchAll(/<node [^>]*>/g)].map(([node]) => ({
      text: /text="([^"]*)"/.exec(node)?.[1], desc: /content-desc="([^"]*)"/.exec(node)?.[1],
      box: /bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(node)?.slice(1).map(Number),
    }));
    const tap = ({ box: [a, b, c, d] }) => adb('shell', 'input', 'tap', String((a + c) >> 1), String((b + d) >> 1));
    const button = nodes.find((n) => n.box && /^cancel$/i.test(n.text ?? ''));
    if (button) {
      writeFileSync(join(OUT, 'shade.png'), execFileSync('adb', ['-s', SERIAL, 'exec-out', 'screencap', '-p'], { maxBuffer: 64 * 1024 * 1024 }));
      tap(button);
      adb('shell', 'cmd', 'statusbar', 'collapse');
      return;
    }
    const expand = nodes.find((n) => n.box && /^expand/i.test(n.desc ?? ''));
    if (expand) tap(expand);
  }
  throw new Error('no Cancel action was found in the notification shade');
}
const harness = {
  async sign({ name }) {
    const signed = await (await storage(`/object/upload/sign/${BUCKET}/${name}`, { method: 'POST', headers: { 'x-upsert': 'true' } })).json();
    return { url: `https://localhost:${PORT}/storage/v1${signed.url}` };
  },
  async verify({ name, start, length }) {
    const bytes = Buffer.from(await (await storage(`/object/${BUCKET}/${name}`)).arrayBuffer());
    const want = Buffer.alloc(length);
    for (let i = 0; i < length; i++) want[i] = (start + i) % 251;
    const sha = (b) => createHash('sha256').update(b).digest('hex');
    log(`stored ${name}: ${bytes.length} bytes sha256 ${sha(bytes)}`);
    return { size: bytes.length, matches: bytes.length === length && sha(bytes) === sha(want) };
  },
  async started({ name }) {
    for (let i = 0; i < 100 && !received.has(name); i++) await sleep(100);
    return { bytes: received.get(name) ?? 0 };
  },
  async aborted({ name, run }) {
    // After native cancellation, drain already-buffered bytes at full speed.
    // Do not close the request here. A fully buffered body must still fail.
    draining.add(name);
    // A timeout is inconclusive. Only an interrupted incoming request counts.
    for (let i = 0; i < 450 && !incomplete.has(name) && !complete.has(name); i++) await sleep(100);
    // A failed lookup cannot prove absence. Require a successful, untruncated
    // listing with all verified parts. Do not pass the run ID as a search
    // prefix: it occurs in the middle of both the control and target names.
    const list = await storage(`/object/list/${BUCKET}`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prefix: '', limit: 100, offset: 0 }),
    });
    const rows = await list.json();
    const valid = Array.isArray(rows) && rows.length < 100 && rows.every((row) => typeof row?.name === 'string');
    const names = new Set(valid ? rows.map((row) => row.name) : []);
    const controls = [0, 1, 2].filter((i) => names.has(`parts-${run}-${i}`)).length;
    const present = names.has(name);
    const absent = valid && controls === 3 && !present;
    const state = { absent, controls, present, listed: valid ? rows.length : null,
      aborted: incomplete.has(name), complete: complete.has(name), bytes: received.get(name) ?? 0 };
    log(`cancel observation ${name}: ${JSON.stringify(state)}`);
    return state;
  },
  async 'tap-cancel'() { await tapCancel(); return {}; },
  async home({ name }) {
    void (async () => {
      await sleep(500);
      adb('shell', 'input', 'keyevent', 'KEYCODE_HOME');
      try {
        await sleep(1000);
        if (!launcherFocused()) throw new Error('no launcher focus after Home');
        atHome.set(name, received.get(name) ?? 0);
        for (let i = 0; i < 600 && !accepted.has(name); i++) await sleep(100);
      } finally {
        adb('shell', 'am', 'start', '-W', '-n', `${PKG}/.MainActivity`);
      }
    })().catch((error) => log(`home: ${error.message}`));
    return {};
  },
  async 'finished-away'({ name }) { return { background: accepted.get(name) === 'away' }; },
  async result(result) { results.push(result); log(`${result.ok ? 'PASS' : 'FAIL'} ${result.name} (${result.ms} ms) ${JSON.stringify(result.detail ?? null)}`); return {}; },
  async done(summary) { finish(summary); return {}; },
};
const server = https.createServer({ key: readFileSync(env('TLS_KEY')), cert: readFileSync(env('TLS_CERT')) }, async (req, res) => {
  const url = new URL(req.url, 'https://localhost');
  if (url.pathname.startsWith('/harness/')) {
    try {
      let body = '';
      for await (const chunk of req) body += chunk;
      const value = await harness[url.pathname.slice(9)](JSON.parse(body));
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(value));
    } catch (error) { log(`host error ${url.pathname}: ${error.message}`); res.writeHead(500).end(); }
    return;
  }
  if (!url.pathname.startsWith('/storage/v1/object/upload/sign/')) { res.writeHead(404).end(); return; }
  const name = url.pathname.split('/').pop();
  const { host: _host, ...headers } = req.headers;
  const upstream = http.request(new URL(req.url, STORAGE), { method: req.method, headers }, (answer) => {
    let where = '';
    if (answer.statusCode === 200 && name.startsWith('slow-home-')) {
      const extra = (received.get(name) ?? 0) - (atHome.get(name) ?? Infinity);
      where = extra > 0 && launcherFocused() ? 'away' : 'unverified';
      accepted.set(name, where);
      log(`Home verification: ${where}, additional bytes: ${Math.max(0, extra)}`);
    }
    log(`storage answered ${answer.statusCode} for ${name} ${where}`);
    res.writeHead(answer.statusCode, answer.headers); answer.pipe(res);
  });
  upstream.on('error', () => res.destroy());
  req.on('close', () => {
    if (req.complete) complete.add(name);
    else if (req.aborted) { incomplete.add(name); upstream.destroy(); }
  });
  let wake = () => {};
  upstream.on('drain', () => wake());
  upstream.on('close', () => wake());
  try {
    for await (const chunk of req) {
      received.set(name, (received.get(name) ?? 0) + chunk.length);
      if (!upstream.write(chunk) && !upstream.destroyed) await new Promise((resolve) => { wake = resolve; });
      // "slow-" objects take about 25 s for 4 MiB, long enough to act on mid-transfer.
      if (name.startsWith('slow-') && !draining.has(name)) await sleep(Math.ceil((chunk.length / (4 * 1024 * 1024)) * 25_000));
    }
    upstream.end();
  } catch { upstream.destroy(); }
});
let summary;
try {
  await storage('/bucket', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: BUCKET, name: BUCKET, public: false }) })
    .catch((error) => { if (!/exists|Duplicate/i.test(error.message)) throw error; });
  await new Promise((resolve) => server.listen(PORT, '127.0.0.1', resolve));
  adb('reverse', `tcp:${PORT}`, `tcp:${PORT}`);
  log(`device ${adb('shell', 'getprop', 'ro.build.fingerprint').trim()} API ${adb('shell', 'getprop', 'ro.build.version.sdk').trim()}`);
  adb('install', '-r', APK);
  if (Number(adb('shell', 'getprop', 'ro.build.version.sdk')) >= 33) adb('shell', 'pm', 'grant', PKG, 'android.permission.POST_NOTIFICATIONS');
  adb('logcat', '-c');
  adb('shell', 'am', 'start', '-W', '-n', `${PKG}/.MainActivity`);
  summary = await Promise.race([finished, sleep(300_000).then(() => ({ failed: -1, setup: 'timed out after 300 s' }))]);
} finally {
  try { writeFileSync(join(OUT, 'harness-logcat.txt'), adb('logcat', '-d')); } catch (error) { log(`logcat: ${error.message}`); }
  server.closeAllConnections(); server.close();
}
const passed = results.filter((r) => r.ok).length;
log(`${passed}/${EXPECTED} cases passed ${JSON.stringify(summary)}`);
writeFileSync(join(OUT, 'device-harness.json'), `${JSON.stringify({ expected: EXPECTED, passed, summary, results }, null, 2)}\n`);
process.exit(passed === EXPECTED && summary.failed === 0 ? 0 : 1);
