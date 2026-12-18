'use strict';
/**
 * Server cases. Each runs real source and returns the sinks (as text) plus what
 * the caller or person receives. `plant` names the ONE field that carries a canary.
 */
const H = require('../lib/harness.cjs');
const P = require('../lib/pino-model.cjs');
const C = require('../lib/canaries.cjs');

const USER = { id: C.userId };
const okAuth = { requireUser: async () => ({ user: USER, client: {} }), sendError: (res, code, message) => res.status(code === 'db_error' ? 500 : 400).json({ error: code, message: code === 'db_error' ? 'A database error occurred. Please try again.' : message }) };
const finish = (log, root) => { const { options } = P.loggerOptions(root); return log.lines.map((l) => P.serialize(l, options)); };

async function telegraph(root, plant) {
  const router = H.routerStub(); const log = H.collectLogger(); const prompts = [];
  const replies = {
    none: '[{"title":"Walk"', reply: `[{"reason":"Since you wrote ${C.chat}, try`, recipient: `[{"reason":"For you and ${C.person}`,
    request: '[{"title":"Walk"', empty: '', valid: JSON.stringify([{ id: 'r1', title: 'Walk', reason: C.chat }]),
  };
  const openai = { chat: { completions: { create: async (b) => { prompts.push(b); return { choices: [{ message: { content: replies[plant] }, finish_reason: plant === 'empty' ? 'length' : 'length' }] }; } } } };
  H.load('routes/telegraph.ts', { root, side: 'server', stubs: { express: router.module, zod: H.zodStub(), 'lib/http.ts': okAuth, 'lib/supabase.ts': { getServiceClient: () => null }, 'lib/openai.ts': { getOpenAI: () => openai }, 'lib/liveIntelligence.ts': { makeConfidence: () => 'ai' } } });
  const res = H.responseStub();
  await router.find('post', '/telegraph/recommend')({ body: { conversationContext: plant === 'request' ? C.chat : 'hello', recipientName: plant === 'request' ? C.person : 'Sam' }, log: log.logger }, res);
  return { sinks: { server_log: finish(log, root) }, visible: { status: res.statusCode, body: { ...res.body, recommendations: res.body.recommendations && res.body.recommendations.length } }, notes: { prompted: prompts.length } };
}

async function push(root, plant) {
  const log = H.collectLogger();
  const m = H.load('lib/push.ts', { root, side: 'server', stubs: { 'lib/logger.ts': log } });
  const token = plant === 'none' || plant === 'message' ? 'ExponentPushToken[plain]' : C.token;
  const ticket = {
    none: { status: 'ok', id: '1' },
    token: { status: 'error', message: 'The recipient device is not registered', details: { error: 'DeviceNotRegistered' } },
    message: { status: 'error', message: `"${C.token}" is not a registered push notification recipient`, details: { error: 'DeviceNotRegistered' } },
    truncated: { status: 'error', message: `"${C.token.slice(0, -1)}`, details: { error: 'DeviceNotRegistered' } },
    undetailed: { status: 'error' },
  };
  const t = ticket[plant] || ticket.none;
  const fetchImpl = plant === 'network' ? async () => { throw new TypeError('fetch failed'); } : async () => ({ ok: plant !== 'http500', status: plant === 'http500' ? 500 : 200, json: async () => ({ data: [t] }) });
  const result = await m.sendPushNotification([token], { title: 'T', body: plant === 'body' ? C.chat : 'B' }, { fetchImpl });
  return { sinks: { server_log: finish(log, root) }, visible: result };
}

async function placeSearch(root, plant) {
  const log = H.collectLogger(); const router = H.routerStub();
  const value = plant === 'query' ? C.search : 'cafe';
  const run = async (route, query, over = {}) => {
    const res = H.responseStub();
    H.load('routes/places.ts', {
      root, side: 'server', cache: new Map(),
      stubs: {
        express: router.module, 'lib/logger.ts': log, 'lib/http.ts': okAuth,
        'lib/rateLimit.ts': { checkRateLimit: () => ({ allowed: !over.limited, retryAfterMs: 900 }) },
        'lib/foursquarePlaces.ts': { searchFoursquare: async () => [] },
        'lib/canonicalLocations.ts': { normalizeLocationName: (s) => { if (over.throwInMerge) throw new Error('merge failed'); return String(s).toLowerCase(); } },
        'lib/apiKeyState.ts': { classifyApiKey: () => 'present', apiKeyFailureReason: () => 'x', apiKeyFailureMessage: () => 'x' },
      },
      globals: { fetch: async () => { throw new TypeError('fetch failed'); }, process: { env: { GOOGLE_MAPS_API_KEY: 'not-a-key' } } },
    });
    const handlers = router.routes.filter((r) => r.path === route); const before = log.lines.length;
    await handlers[handlers.length - 1].handler({ query, ip: plant === 'ip' ? C.ip : '192.0.2.1' }, res);
    return { lines: log.lines.slice(before), body: res.body };
  };
  const a = await run('/places/search', { q: value });
  const b = await run('/places/search', { q: value, type: 'city' }, { throwInMerge: true });
  const c = await run('/places/google-autocomplete', { input: value });
  const d = await run('/places/google-autocomplete', { input: value }, { limited: true });
  const ser = (ls) => finish({ lines: ls }, root);
  return { sinks: { nominatim_rejected: ser(a.lines), search_failed: ser(b.lines), autocomplete_failed: ser(c.lines), autocomplete_limited: ser(d.lines) }, visible: [a.body, b.body, c.body, d.body] };
}

async function foursquare(root, plant) {
  const log = H.collectLogger();
  const m = H.load('lib/foursquarePlaces.ts', { root, side: 'server', stubs: { 'lib/logger.ts': log, 'lib/sentry.ts': { Sentry: { captureMessage() {} } }, 'lib/foursquareApiKey.ts': { getFoursquareApiKey: () => 'not-a-key' } }, globals: { fetch: async () => { throw new TypeError('fetch failed'); } } });
  const out = await m.searchFoursquare(plant === 'query' ? C.search : 'cafe', {});
  return { sinks: { server_log: finish(log, root) }, visible: out };
}

/** plant: 'query' puts the canary in the search box; `stage` picks which of the three catches runs. */
async function discoverySearch(root, plant, stage = 'search') {
  const log = H.collectLogger(); const router = H.routerStub(); const value = plant === 'query' ? C.search : 'cafe';
  const refusals = [];
  const helpers = H.load('lib/inputAssistance/searchQueryHelpers.ts', { root, side: 'server' });
  const { sanitizeQuery } = H.load('lib/inputAssistance/searchCandidates.ts', { root, side: 'server', stubs: { 'lib/logger.ts': log } });
  H.load('routes/discoverySearch.ts', {
    root, side: 'server',
    stubs: {
      express: router.module, 'lib/logger.ts': log, 'lib/http.ts': okAuth, 'lib/supabase.ts': { getServiceClient: () => ({}) },
      'lib/rateLimit.ts': { checkRateLimit: () => ({ allowed: true, retryAfterMs: 0 }) },
      '@workspace/api-zod': { DiscoverySearchQueryParams: { safeParse: (d) => ({ success: true, data: d }) } },
      'lib/inputAssistance/queryNormalizer.ts': { stripEmoji: (s) => s },
      'routes/discoverySearchHelpers.ts': helpers,
      'lib/inputAssistance/searchCandidates.ts': {
        sanitizeQuery, fetchAgeRestrictedSet: async () => new Set(), decodeCursor: () => 0, encodeCursor: () => null,
        searchAll: async () => { throw new Error('search failed'); },
        dispatchSearch: async () => { throw new Error('type unreadable'); },
        dispatchSearchWithCoverage: async () => { throw new Error('search failed'); },
        canonicalToCityResult: (x) => x, mergeCitySuggestions: (x) => x, FAN_SOURCES: [],
      },
      'lib/blocks.ts': { fetchBlockedSet: async () => { if (stage === 'suggest_failed') throw new Error('blocks unreadable'); return new Set(); } },
      'lib/discoveryRefusal.ts': { discoveryRefusal: (...a) => a, logServeUnlessRefused() {}, sendDiscoveryRefusal: (res, body, r) => { refusals.push(r.slice(0, 2)); res.status(200).json(body); } },
    },
  });
  const res = H.responseStub();
  await router.find('get', stage === 'search' ? '/discovery/search' : '/discovery/suggest')({ query: { q: value, type: 'place' }, log: log.logger }, res);
  // Compared as sent: groups come from helpers this case leaves inert, which JSON drops.
  return { sinks: { server_log: finish(log, root) }, visible: JSON.parse(JSON.stringify({ body: res.body, refusals })) };
}

/** Real handler of POST /profile/ensure, with a database error that quotes the rejected row. */
async function profileEnsure(root, plant) {
  const log = H.collectLogger(); const router = H.routerStub();
  const error = { code: '23514', message: 'new row for relation "profiles" violates check constraint "profiles_name_check"', hint: null, details: null };
  if (plant === 'details') error.details = `Failing row contains (${C.userId}, ${C.row}, ${C.email}).`;
  const asClass = plant === 'class';
  const value = asClass ? Object.assign(new Error(error.message), { name: 'PostgrestError', code: '23505', details: `Key (handle)=(${C.row}) already exists.`, hint: null }) : error;
  const sc = { from: () => ({ upsert: async () => ({ error: value }) }) };
  H.load('routes/profile.ts', { root, side: 'server', stubs: { express: router.module, zod: H.zodStub(), 'lib/http.ts': okAuth, 'lib/supabase.ts': { getServiceClient: () => sc } } });
  const res = H.responseStub();
  await router.find('post', '/profile/ensure')({ body: { email: C.email, name: 'N' }, log: log.logger }, res);
  return { sinks: { server_log: finish(log, root) }, raw: log.lines, visible: { status: res.statusCode, body: res.body } };
}

/** The two keys under which the app logs a database write error, through the real redact list. */
async function errorKeys(root, plant) {
  const { options } = P.loggerOptions(root);
  const pg = { code: '23514', message: 'violates check constraint "trip_notes_len"', hint: 'shorten it', details: `Failing row contains (${C.note}).` };
  const fields = {
    err: { err: pg }, error: { error: pg },
    cause: { err: Object.assign(new Error('outer'), { cause: pg }) },
  }[plant];
  return { sinks: { server_log: [P.serialize({ level: 'error', fields, msg: 'write failed' }, options)] }, visible: pg.details };
}

async function mockSms(root, plant) {
  const log = H.collectLogger();
  const m = H.load('services/phoneVerification/smsProvider.ts', { root, side: 'server', stubs: { 'lib/logger.ts': log }, globals: { process: { env: { NODE_ENV: 'development', SMS_PROVIDER: 'mock' } } } });
  const r = await m.getSmsProvider().send({ to: plant === 'to' ? C.phone : '+15550100100', body: plant === 'body' ? C.note : 'code' });
  return { sinks: { server_log: finish(log, root) }, visible: { r, outbox: m._mockSentMessages().map((x) => ({ to: x.to, body: x.body })) } };
}

/** The geotag-credit statement of POST /posts, cut from the handler by the syntax tree. */
async function geotag(root, plant) {
  const log = H.collectLogger(); const writes = [];
  const sc = { from: (t) => ({ update: (v) => ({ eq: async () => writes.push([t, v]) }) }) };
  const run = H.extract('routes/posts.ts', {
    root, side: 'server',
    closure: { verdict: { locationVerified: true }, venueName: plant === 'none' ? 'Cafe' : C.venue, getServiceClient: () => sc, isGeotagCreditRateLimited: async () => 'unknown', user: USER, data: { id: 'post-1' }, logDelayedEvent: async () => {}, req: { log: log.logger }, sens: 'x' },
  }, (ts, n, sf) => (ts.isIfStatement(n) && n.expression.getText(sf) === 'verdict.locationVerified && venueName' ? n : null));
  await run();
  return { sinks: { server_log: finish(log, root) }, visible: writes };
}

module.exports = { telegraph, push, placeSearch, foursquare, discoverySearch, profileEnsure, errorKeys, mockSms, geotag, okAuth, finish };
