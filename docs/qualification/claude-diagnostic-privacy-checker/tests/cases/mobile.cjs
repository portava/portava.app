'use strict';
/** Mobile cases. Same contract as server.cjs: real source in, sinks as text plus what the person sees out. */
const H = require('../lib/harness.cjs');
const C = require('../lib/canaries.cjs');

const jwt = (sub, session) => ['e30', Buffer.from(JSON.stringify({ sub, session_id: session })).toString('base64url'), 'sig'].join('.');
const A_ID = C.userId; const B_ID = C.userId.replace(/a1$/, 'b2');
const tokenA = jwt(A_ID, 'session-a'); const tokenB = jwt(B_ID, 'session-b');
const env = { process: { env: { EXPO_PUBLIC_API_BASE_URL: 'https://api.example.invalid' } } };
const REAL_FAILURE = ['src/services/serviceFailure.ts', 'src/lib/serviceErrorLog.ts', 'src/lib/errorCopy.ts'];

function sentry(fail) {
  const crumbs = []; const events = [];
  const scope = {}; let current = null;
  const api = {
    addBreadcrumb: (b) => { if (fail) throw new Error('breadcrumb store failed'); crumbs.push(JSON.stringify(b)); },
    withScope: (f) => { current = { extra: {}, tags: {} }; f({ setUser: (u) => { current.user = u; }, setExtra: (k, v) => { current.extra[k] = v; }, setTag: (k, v) => { current.tags[k] = v; } }); },
    captureException: (e) => events.push(JSON.stringify({ message: e.message, stack: e.stack, ...current })),
  };
  return { module: { getSentry: () => api }, crumbs, events, scope };
}

/** The two helpers directly, over every shape a caller can hand them. */
async function serviceHelpers(root, plant) {
  const con = H.collectConsole(); const s = sentry(plant === 'sentryFails');
  const m = H.load('src/services/serviceFailure.ts', { root, side: 'mobile', real: REAL_FAILURE, stubs: { 'src/lib/sentry.ts': s.module }, globals: con });
  const circular = { note: C.note }; circular.self = circular;
  const response = {
    none: undefined, nullish: null, code: 'forbidden', message: `Note was rejected: ${C.note}`, nested: { issue: { note: C.note } }, array: ['x', C.note], circular,
    query: `GET https://api.example.invalid/api/places/search?q=${C.search}&lat=${C.lat}`, long: `${'x'.repeat(5000)} ${C.note}`, sentryFails: C.note,
  };
  const thrown = { network: new TypeError('Network request failed'), thrown: new Error(`Unexpected token in ${C.note}`), thrownText: C.note, errorName: Object.assign(new Error('x'), { name: C.note }) };
  const copy = plant in thrown ? m.thrownFailure('tripCrewLocation', thrown[plant]) : m.serviceFailure('tripCrewLocation', { status: 409, statusText: 'Conflict' }, response[plant], 'Please retry.');
  return { sinks: { device_log: H.printed(con.lines), breadcrumb: s.crumbs }, visible: copy };
}

/** Real service files on top of the helpers, with an in-memory server reply. */
async function serviceCallers(root, plant) {
  const con = H.collectConsole(); const s = sentry();
  const reply = { status: 400, message: `These user IDs are not accepted trip members: ${B_ID}` };
  const table = {
    crewShare: ['src/features/trips/crew/tripCrewLocation.ts', (m) => m.startLiveShare('trip-1', { duration: '1h', allowedMemberIds: [B_ID] })],
    crewThrow: ['src/features/trips/crew/tripCrewLocation.ts', (m) => m.getCrewMap('trip-1'), new Error(`bad body near ${C.note}`)],
    blocksThrow: ['src/services/blocks.ts', (m) => m.blockUser(B_ID), new Error(`bad body near ${C.note}`)],
    reportsThrow: ['src/services/reports.ts', (m) => m.submitReport({ targetUserId: B_ID, reason: 'other', details: 'x' }), new Error(`bad body near ${C.note}`)],
    clean: ['src/features/trips/crew/tripCrewLocation.ts', (m) => m.getCrewMap('trip-1'), null, 200],
  }[plant];
  const [file, call, fail, status] = table;
  const m = H.load(file, {
    root, side: 'mobile', real: REAL_FAILURE,
    stubs: { 'src/lib/sentry.ts': s.module, 'src/services/apiToken.ts': { freshToken: async () => 'synthetic-token' }, 'src/lib/supabase.ts': { supabase: {}, isSupabaseConfigured: true }, 'src/services/discoveryViewerScope.ts': { invalidateDiscoveryCaches() {} } },
    globals: { ...con, ...env, fetch: async () => { if (fail) throw fail; return { ok: status === 200, status: status || reply.status, statusText: 'Bad Request', json: async () => (status === 200 ? { members: [] } : { error: 'invalid_payload', message: reply.message }) }; } },
  });
  const out = await call(m);
  return { sinks: { device_log: H.printed(con.lines), breadcrumb: s.crumbs }, visible: out, otherMember: B_ID };
}

/** geocodeAndFly, cut from app/map/index.tsx. */
async function mapGeocode(root, plant) {
  const con = H.collectConsole(); const flights = []; const requests = [];
  const hit = { lat: '1.5', lon: '2.5', display_name: 'Somewhere' };
  if (plant === 'coordinates') { hit.lat = String(C.lat); hit.lon = String(C.lng); }
  if (plant === 'address') hit.display_name = C.address;
  const fetchImpl = async (url) => {
    requests.push(url);
    if (plant === 'thrown') throw new TypeError(`failed for ${C.search}`);
    return { ok: plant !== 'http', status: plant === 'http' ? 503 : 200, json: async () => (plant === 'empty' ? [] : [hit]) };
  };
  const fn = H.extract('app/map/index.tsx', { root, side: 'mobile', closure: { useCallback: (f) => f, fetch: fetchImpl, console: con.console, cameraRef: { current: plant === 'noCamera' ? null : { easeTo: (x) => flights.push(x) } } } },
    (ts, n) => (ts.isVariableDeclaration(n) && n.name.getText() === 'geocodeAndFly' ? n.initializer : null));
  await fn(['query', 'http', 'empty'].includes(plant) ? C.search : 'lisbon');
  return { sinks: { device_log: H.printed(con.lines) }, visible: { flights, requested: requests.length } };
}

/** The media hook with real token, viewer-scope and timer logic; React is three small functions. */
async function mediaBatch(root, plant) {
  const sent = []; const timers = []; let cleanup; let token = tokenA; let now = 1e12;
  const session = () => ({ access_token: token, expires_at: 9e9 });
  const supabase = { auth: { getSession: async () => ({ data: { session: token ? session() : null } }), refreshSession: async () => ({ data: { session: token ? session() : null } }) } };
  const react = { useRef: (v) => ({ current: v }), useCallback: (f) => f, useEffect: (f) => { cleanup = cleanup || f(); } };
  const opts = {
    root, side: 'mobile', real: ['src/services/apiToken.ts', 'src/services/discoveryViewerScope.ts'],
    stubs: { react, 'src/lib/supabase.ts': { supabase, isSupabaseConfigured: true } },
    globals: { ...env, Date: class extends Date { static now() { return now; } }, setTimeout: (f) => { timers.push(f); return timers.length; }, clearTimeout: (i) => { timers[i - 1] = null; },
      fetch: async (url, init) => { if (plant === 'retry') { sent.push({ as: 'failed' }); throw new TypeError('Network request failed'); } const bearer = init.headers.Authorization.slice(7); sent.push({ as: bearer === tokenA || bearer === renewed ? 'A' : 'B', media: JSON.parse(init.body).events.map((e) => e.payload.media_id) }); return { ok: true }; } },
  };
  const renewed = jwt(A_ID, 'session-a2');
  const scope = H.load('src/services/discoveryViewerScope.ts', opts);
  const hook = H.load('src/hooks/useMediaAnalytics.ts', opts).useMediaAnalytics('surface-1');
  const become = (id, t) => { token = t; scope.setDiscoveryViewerFromSession(id); };
  const runTimers = async () => { for (const t of timers.splice(0)) if (t) t(); for (let i = 0; i < 8; i += 1) await Promise.resolve(); await new Promise((r) => setImmediate(r)); };
  become(A_ID, tokenA);
  hook.record('impression', { media_id: C.media });
  if (plant === 'switch') become(B_ID, tokenB);
  if (plant === 'switchThenRecord') { become(B_ID, tokenB); hook.record('impression', { media_id: 'b-own' }); }
  if (plant === 'switchOnUnmount') { become(B_ID, tokenB); cleanup(); }
  if (plant === 'signedOut') become(null, null);
  if (plant === 'renewed') token = renewed;
  if (plant === 'sameUserBlocks') scope.invalidateDiscoveryCaches();
  if (plant === 'duplicate') hook.record('impression', { media_id: C.media });
  if (plant === 'full') for (let i = 0; i < 9; i += 1) hook.record('save', { media_id: `m${i}` });
  await runTimers(); now += 60000; await runTimers();
  return { sinks: { sent: sent.map((x) => JSON.stringify(x)) }, sent, visible: null };
}

async function crash(root, plant, dev) {
  const con = H.collectConsole(); const s = sentry(); const posts = [];
  const m = H.load('src/lib/crashReporter.ts', { root, side: 'mobile', stubs: { 'src/lib/sentry.ts': s.module }, globals: { ...con, ...env, __DEV__: dev, fetch: (u, i) => { posts.push(i.body); return Promise.resolve({ ok: true }); } } });
  m.reportCrash(new Error(plant === 'message' ? `Cannot render ${C.note}` : 'Cannot render'), plant === 'stack' ? `in Note (${C.note})` : 'in Screen', { userId: 'opaque-user' });
  return { sinks: { device_log: H.printed(con.lines), crash_event: s.events, posted: posts }, visible: null };
}

module.exports = { serviceHelpers, serviceCallers, mapGeocode, mediaBatch, crash, jwt, A_ID, B_ID };
