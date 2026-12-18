'use strict';
/**
 * Protections already in the app, run on APP_ROOT (default: the frozen snapshot),
 * plus the two conditional findings that are shown at an interface but not patched.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const H = require('./lib/harness.cjs');
const P = require('./lib/pino-model.cjs');
const M = require('./cases/mobile.cjs');
const C = require('./lib/canaries.cjs');
const root = process.env.APP_ROOT || H.FROZEN;
const mobile = { root, side: 'mobile' }; const server = { root, side: 'server' };
const clean = (v) => assert.doesNotMatch(typeof v === 'string' ? v : JSON.stringify(v), /CANARY|canary\.person/);

test('request log path drops queries and bearer segments', () => {
  const { requestLogPath } = P.loggerOptions(root);
  for (const p of [`/api/places/search?q=${C.search}&lat=${C.lat}`, `/api/events/share-link/${C.invite}/preview`, `/api/trips/invite-link/${C.invite}/accept`, `/api/passport/event-passport/${C.invite}`, `/api/invite/${C.invite}`, `/API/Trips/INVITE-LINK/${C.invite}/preview?x=1`, `/api/x#${C.invite}`]) clean(requestLogPath(p));
  assert.match(requestLogPath('/api/trips/42/crew/map?x=1'), /\/api\/trips\/42\/crew\/map$/);
});
test('request log: authorization and cookies are redacted (modelled pino)', () => {
  const { options } = P.loggerOptions(root);
  clean(P.serialize({ level: 'info', msg: 'request', fields: { req: { id: 1, headers: { authorization: C.invite, cookie: C.invite } } } }, options));
});
test('corrupted control: without the redact list the same line leaks', () => {
  assert.match(P.serialize({ level: 'info', msg: 'request', fields: { req: { headers: { authorization: C.invite } } } }, { redact: [] }), /CANARY/);
});
test('API error replies do not repeat database text', () => {
  const { sendError } = H.load('lib/http.ts', { ...server });
  const res = H.responseStub();
  sendError(res, 'db_error', `duplicate key value (${C.row})`);
  assert.equal(res.statusCode, 500); clean(res.body);
});
test('passport telemetry drops free text, places and nested private keys (client and server)', () => {
  const m = H.load('src/features/passport/passportTelemetry.ts', { ...mobile, globals: { __DEV__: false } });
  const raw = { viewerContext: 'public', note: C.note, message: C.chat, nested: [{ email: C.email, lat: C.lat, note: C.note }], count: 3 };
  const out = m.scrubPayload(raw);
  clean(out); assert.equal(out.viewerContext, 'public'); assert.equal(out.count, 3); assert.equal(m.containsDisallowedKey(out), false);
  const s = H.load('lib/passportTelemetry.ts', { ...server });
  clean(s.sanitizePassportPayload(s.normalizeClientPayload({ ...raw, email: C.email, unknown_key: C.note })));
});
test('passport telemetry: the development console prints the event name only', () => {
  const con = H.collectConsole();
  const m = H.load('src/features/passport/passportTelemetry.ts', { ...mobile, globals: { ...con, __DEV__: true } });
  m.trackFollowFromPassport(C.userId);
  assert.equal(con.lines.length, 1); assert.doesNotMatch(H.printed(con.lines)[0], new RegExp(C.userId));
});
test('media telemetry refuses a payload with private keys', () => {
  const m = H.load('src/features/media/telemetry/mediaTelemetry.ts', { ...mobile });
  for (const k of ['caption', 'note', 'message', 'query', 'lat', 'address']) assert.equal(m.hasForbiddenKey({ [k]: 1 }), true, k);
  assert.equal(m.hasForbiddenKey({ media_id: 'x', surface: 'y' }), false);
});
test('input telemetry keeps lengths, never the typed text', () => {
  const { rebuildTelemetryEvent } = H.load('lib/inputAssistance/telemetry.ts', { ...server });
  const policy = { fieldId: 'f', context: 'place', telemetryPolicy: { events: ['query_length_changed'], logRawText: false } };
  const r = rebuildTelemetryEvent({ name: 'query_length_changed', fieldId: 'f', at: 5, props: { length: 29, text: C.search, query: C.search, rawText: C.search, extra: { note: C.note } } }, 's', policy, 'v1', 5);
  assert.equal(r.ok, true); clean(r.row.props);
});
test('map telemetry: scrub, bounded retry, and nothing crosses an account change', async () => {
  const m = H.load('src/features/map/telemetry/mapTelemetry.ts', { ...mobile, real: 'all' });
  const batches = []; const timers = []; let auth; let fail = true;
  m.configureMapTelemetry({ scheduler: { setTimeout: (f) => timers.push(f), clearTimeout() {} }, batchSize: 50 });
  m.bindMapTelemetryOwner('a', (l) => { auth = l; return () => {}; });
  const transport = async (b) => { batches.push(JSON.stringify(b)); if (fail) throw new Error('offline'); };
  m.setMapTelemetryTransport(transport);
  m.emitMapEvent('compass_requested', { displayName: C.person, email: C.email, nested: [{ address: C.address, userId: C.invite }], lat: C.lat, lng: C.lng, surface: 'map' });
  for (let i = 0; i < 4; i += 1) await m.flushMapTelemetry();
  assert.equal(batches.length, 3, 'three attempts, then dropped'); batches.forEach(clean);
  assert.doesNotMatch(batches.join(), new RegExp(String(C.lat)));
  fail = false; batches.length = 0;
  m.emitMapEvent('compass_requested', { surface: 'recorded-as-a' });
  auth('b'); m.setMapTelemetryTransport(transport);
  for (const t of timers.splice(0)) t();
  await m.flushMapTelemetry();
  assert.doesNotMatch(batches.join(), /recorded-as-a/);
});

test('DP-15 map telemetry: the scrubber does not remove free text under other keys, so the typed callers are the guard', () => {
  const m = H.load('src/features/map/telemetry/mapTelemetry.ts', { ...mobile, real: 'all' });
  assert.match(JSON.stringify(m.scrubPayload({ intent: C.search })), /CANARY_SEARCH/);
});

// ── Conditional findings: the interface accepts the text; no real source of it was found ──
test('DP-08 crash reporter: development writes to the console only', async () => {
  const r = await M.crash(root, 'message', true);
  assert.deepEqual([r.sinks.device_log.length, r.sinks.crash_event.length, r.sinks.posted.length], [1, 0, 0]);
});
for (const field of ['message', 'stack']) test(`DP-08 crash reporter: release repeats ${field} to all three sinks`, async () => {
  const r = await M.crash(root, field, false);
  for (const [sink, lines] of Object.entries(r.sinks)) assert.match(lines.join(), /CANARY/, sink);
});
test('DP-08 crash route logs the text of an unauthenticated report', async () => {
  const router = H.routerStub(); const log = H.collectLogger();
  H.load('routes/crashReport.ts', { ...server, stubs: { express: router.module, zod: H.zodStub() }, globals: { process: { env: {} }, setInterval: () => ({ unref() {} }) } });
  const res = H.responseStub();
  await router.find('post', '/crash-report')({ ip: '192.0.2.1', body: { errorMessage: C.note, componentStack: 's' }, log: log.logger }, res);
  assert.deepEqual(res.body, { ok: true }); assert.equal(log.lines[0].fields.errorMessage, C.note);
});
test('DP-09 profile bootstrap: the server sentence reaches the crash event as an exception message', async () => {
  const events = [];
  const api = { withScope: (f) => f({ setUser() {}, setTag() {} }), captureException: (e) => events.push(e.message) };
  const m = H.load('src/services/auth.ts', { ...mobile, stubs: { 'src/lib/sentry.ts': { getSentry: () => api }, 'src/lib/supabase.ts': { supabase: {}, isSupabaseConfigured: true }, 'src/services/apiToken.ts': { freshToken: async () => 't' } },
    globals: { __DEV__: false, process: { env: { EXPO_PUBLIC_API_BASE_URL: 'https://api.example.invalid' } }, fetch: async () => ({ ok: false, status: 400, json: async () => ({ message: C.note }) }) } });
  await m.ensureProfile('u', C.email).catch((e) => m.reportEnsureProfileFailure('x', 'u', e));
  assert.equal(events.length, 1); assert.match(events[0], /400/); assert.match(events[0], /CANARY_NOTE/); assert.doesNotMatch(events[0], /example\.invalid/);
});
