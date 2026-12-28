/**
 * Discovery audience lab — issued, visible and acted-on community recommendations
 * across a change of access, through the mounted routes, a local PostgREST and
 * the replayed schema. Use the disposable database procedure in
 * docs/qualification/discovery-surface-evidence.md. This toggles a local fixture flag.
 *
 * Synthetic people only. The bearer is the synthetic user id (the same stub the
 * existing tripContinuity.http.db.test.ts uses); the gateway JWT is minted from
 * a per-run random secret. Loopback only.
 */
import assert from 'node:assert/strict';
import {spawn, type ChildProcess} from 'node:child_process';
import {createHmac, randomBytes, randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {writeFileSync} from 'node:fs';
import {createServer, type Server} from 'node:net';
import {after, before, describe, it} from 'node:test';
import express from 'express';
import {createClient} from '@supabase/supabase-js';
import {pressedPostgresServer} from './pressedPostgres.ts';
import {legacyActor, legacyCases, actionTime, historicalActor, historicalKeys} from './discoveryLegacyCases.ts';
import {loadLearnedShifts} from '../../lib/discoveryCandidates/outcomeLearning.ts';
import {exec, rows, scalar, seedUser, jsonLiteral, LOCAL_DB_URL} from './localDb.ts';
import {_setTestClient} from '../../lib/http.ts';
import {getServiceClient, _setTestServiceClient} from '../../lib/supabase.ts';
import {DiscoveryServePoint, logDiscoveryServe, invalidateServeLogFlagCache} from '../../lib/discoveryServeLog.ts';
import discovery from '../../routes/discovery.ts';
import rankEvents from '../../routes/rankEvents.ts';

const binary = process.env['AUDIENCE_LAB_POSTGREST'];
const evidencePath = process.env['AUDIENCE_LAB_EVIDENCE'];
const CITY = 'Audience Lab ' + randomUUID().slice(0, 8);

type Done = {method: string; path: string; status: number};
const evidence: Record<string, unknown>[] = [];
const people: Record<string, string> = {};
const places: Record<string, string> = {};
const issued: Record<string, Record<string, string>> = {s1: {}, s2: {}};
const sessions: Record<string, string> = {};
let pg: ChildProcess | undefined;
let server: Server | undefined;
let api = '';
const completed: Done[] = [];
let inflight = 0;
let beforeWrite: ((method: string, path: string) => Promise<void>) | undefined;

function note(id: string, fields: Record<string, unknown>) { evidence.push({schedule: id, ...fields}); }
/** Name every serve A has received by its session, in serve order (s1, s2, then re-serves r3, r4 ...). */
function labelSessions() {
  const known = new Set(Object.values(sessions));
  for (const r of rows<{session_id: string}>(`SELECT session_id FROM rank_events WHERE user_id='${people['A']}' AND outcome <> 'analytics'
      GROUP BY session_id ORDER BY min(served_at)`)) {
    if (!known.has(r.session_id)) { sessions['r' + (Object.keys(sessions).length + 1)] = r.session_id; known.add(r.session_id); }
  }
}
const labelOf = (session: string) => Object.keys(sessions).find(k => sessions[k] === session) ?? '?';

/** Barrier: resolve when the gateway has finished a request matching `pred`. Never a guessed sleep. */
async function until(pred: (d: Done) => boolean, label: string, from = 0) {
  const deadline = Date.now() + 5000;
  for (;;) {
    if (completed.slice(from).some(pred)) return;
    if (Date.now() > deadline) throw new Error('barrier timed out: ' + label);
    await new Promise(resolve => setImmediate(resolve));
  }
}
/** Barrier: no gateway request in flight across two event-loop turns. */
async function idle() {
  const deadline = Date.now() + 5000;
  let quiet = 0;
  while (quiet < 2) {
    if (Date.now() > deadline) throw new Error('gateway never went idle');
    await new Promise(resolve => setImmediate(resolve));
    quiet = inflight === 0 ? quiet + 1 : 0;
  }
}

async function call(actor: string, method: string, path: string, body?: object) {
  const res = await fetch(api + path, {method, headers: {authorization: 'Bearer ' + actor, 'content-type': 'application/json'},
    body: body && JSON.stringify(body)});
  const text = await res.text();
  let json: unknown = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  return {status: res.status, body: json};
}

const exposures = (item: string) => rows<{id: string; session_id: string; recommendation_id: string; outcome: string;
  first_visible_at: string | null; item_kind: string | null}>(
  `SELECT id, session_id, recommendation_id, outcome, first_visible_at, item_kind FROM rank_events
   WHERE user_id='${people['A']}' AND item_id='${item}' AND outcome <> 'analytics' ORDER BY served_at, position`);
const analytics = (item: string) => Number(scalar(`SELECT count(*) FROM rank_events WHERE user_id='${people['A']}' AND item_id='${item}' AND outcome='analytics'`));
const saves = (actor: string, item: string) => Number(scalar(`SELECT count(*) FROM discovery_place_saves WHERE user_id='${actor}' AND place_id='${item}'`));
const savedCount = (item: string) => Number(scalar(`SELECT saved_count FROM discovery_places WHERE id='${item}'`));

async function serve(label: 's1' | 's2' | 's11') {
  const from = completed.length;
  const r = await call(people['A']!, 'GET', '/api/discovery/community?city=' + encodeURIComponent(CITY) + '&limit=20');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  if (label !== 's11') await until(d => d.method === 'POST' && d.path.startsWith('/rank_events'), 'serve-log insert ' + label, from);
  await idle();
  const items = (r.body as {items: {id: string; recommendationId?: string}[]}).items;
  return items;
}

describe('Discovery audience lab — persistence across a change of access', () => {
  before(async () => {
    assert.ok(binary, 'Set AUDIENCE_LAB_POSTGREST to the lab PostgREST executable');
    const target = pressedPostgresServer(LOCAL_DB_URL);
    assert.ok(['127.0.0.1', 'localhost'].includes(target.hostname), 'loopback database only');
    assert.match(target.pathname, /^\/discovery_audience_[a-f0-9]{32}$/, 'requires its own disposable clone');
    const probe = createServer().listen(0, '127.0.0.1'); await once(probe, 'listening');
    const address = probe.address(); assert.ok(address && typeof address === 'object');
    await new Promise<void>(resolve => probe.close(() => resolve()));
    const origin = 'http://127.0.0.1:' + address.port, secret = randomBytes(32).toString('hex');
    const head = [{alg: 'HS256', typ: 'JWT'}, {role: 'service_role', exp: Math.floor(Date.now() / 1000) + 600}]
      .map(p => Buffer.from(JSON.stringify(p)).toString('base64url')).join('.');
    const service = head + '.' + createHmac('sha256', secret).update(head).digest('base64url');
    pg = spawn(binary!, [], {env: {PATH: process.env.PATH, PGRST_DB_URI: target.toString(), PGRST_DB_ANON_ROLE: 'anon',
      PGRST_SERVER_HOST: '127.0.0.1', PGRST_SERVER_PORT: String(address.port), PGRST_JWT_SECRET: secret}, stdio: 'ignore'});
    for (const n of ['A', 'B', 'C', 'O']) people[n] = seedUser('lab_' + n.toLowerCase());
    const ids = new Set([...Object.values(people), legacyActor, historicalActor]);
    const tracked: typeof fetch = async (url, init) => {
      const u = new URL(String(url).replace('/rest/v1/', '/'));
      assert.equal(u.hostname, '127.0.0.1', 'gateway must be loopback');
      inflight++;
      try {
        await beforeWrite?.((init?.method ?? 'GET').toUpperCase(), u.pathname);
        const res = await fetch(u, init);
        completed.push({method: (init?.method ?? 'GET').toUpperCase(), path: u.pathname + u.search, status: res.status});
        return res;
      } finally { inflight--; }
    };
    const client = createClient(origin, service, {auth: {persistSession: false, autoRefreshToken: false}, global: {fetch: tracked}});
    client.auth.getUser = (async (token?: string) => ({data: {user: token && ids.has(token)
      ? {id: token, app_metadata: {}, user_metadata: {}} : null}, error: null})) as typeof client.auth.getUser;
    _setTestClient(client, true); _setTestServiceClient(client);
    let ready = false;
    for (let i = 0; i < 200 && pg.exitCode === null && !ready; i++) {
      try { ready = (await fetch(origin + '/feature_flags?limit=0', {headers: {Authorization: 'Bearer ' + service}})).ok; } catch {}
      if (!ready) await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.ok(ready, 'local PostgREST is serving');
    exec(`INSERT INTO feature_flags(flag,enabled) VALUES('discovery_serve_log_enabled',true)
          ON CONFLICT(flag) DO UPDATE SET enabled=true`);
    invalidateServeLogFlagCache();
    const author: Record<string, string> = {Q_ctrl: 'C', P_block: 'B', P_mod: 'C', P_key: 'C'};
    let minute = 0;
    for (const [name, who] of Object.entries(author)) {
      places[name] = randomUUID();
      // Distinct created_at keeps the serve order deterministic (newest first).
      exec(`INSERT INTO discovery_places(id,city,name,place_type,category,submitted_by,status,saved_count,created_at)
            VALUES('${places[name]}','${CITY}','${name}','traveler_pick','for_you','${people[who]}','active',0,
                   now() - interval '${++minute} minutes')`);
    }
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { Object.assign(req, {log: {warn() {}, error() {}, debug() {}, info() {}, child() { return this; }}}); next(); });
    app.use('/api', discovery, rankEvents);
    server = app.listen(0, '127.0.0.1') as unknown as Server;
    await once(server, 'listening');
    const bound = server.address(); assert.ok(bound && typeof bound === 'object');
    api = 'http://127.0.0.1:' + bound.port;
  });

  after(async () => {
    if (evidencePath) writeFileSync(evidencePath, JSON.stringify({city: CITY, people, places, sessions, issued, evidence}, null, 2));
    // The entire isolated database is discarded after this run. Never issue cleanup SQL against a rejected target.
    server?.close();
    pg?.kill('SIGKILL'); // PostgREST does not always end on SIGTERM, and it keeps nothing
    if (pg && pg.exitCode === null) await once(pg, 'exit');
  });

  it('S0 issues two stamped serves whose stamps are the durable exposure tokens', async () => {
    for (const label of ['s1', 's2'] as const) {
      const items = await serve(label);
      assert.deepEqual(items.map(i => i.id).sort(), Object.values(places).sort());
      for (const i of items) {
        assert.match(i.recommendationId ?? '', /^[A-Za-z0-9_-]{22}$/);
        const name = Object.keys(places).find(k => places[k] === i.id)!;
        issued[label]![name] = i.recommendationId!;
      }
    }
    for (const [name, id] of Object.entries(places)) {
      const r = exposures(id);
      assert.equal(r.length, 2, name + ' has one exposure per serve');
      assert.deepEqual(r.map(x => x.recommendation_id), [issued['s1']![name], issued['s2']![name]]);
      assert.ok(r.every(x => x.outcome === 'impression' && x.first_visible_at === null));
      sessions['s1'] ??= r[0]!.session_id; sessions['s2'] ??= r[1]!.session_id;
    }
    note('S0', {viewer: 'A', serves: ['s1', 's2'], sessions, issued, rows: 8});
  });

  it('S1 a visible issued card records exactly its own exposure', async () => {
    const r = await call(people['A']!, 'POST', '/api/rank-events/visible',
      {surface: 'discovery', item_id: places['Q_ctrl'], recommendation_id: issued['s2']!['Q_ctrl'], session_id: null});
    const after = exposures(places['Q_ctrl']!);
    note('S1', {viewer: 'A', item: 'Q_ctrl', exposure: 's2', status: r.status, first_visible: after.map(x => x.first_visible_at !== null)});
    assert.equal(r.status, 204);
    assert.deepEqual(after.map(x => x.first_visible_at !== null), [false, true]);
  });

  it('S2 another viewer cannot use A\'s stamp', async () => {
    const r = await call(people['O']!, 'POST', '/api/rank-events/visible',
      {surface: 'discovery', item_id: places['Q_ctrl'], recommendation_id: issued['s1']!['Q_ctrl'], session_id: null});
    const after = exposures(places['Q_ctrl']!);
    note('S2', {viewer: 'O', item: 'Q_ctrl', exposure: 's1 of A', status: r.status, first_visible: after.map(x => x.first_visible_at !== null)});
    assert.equal(r.status, 409);
    assert.equal(after[0]!.first_visible_at, null);
  });

  it('S3 a stamp naming another item is refused where identity is defined', async () => {
    const r = await call(people['A']!, 'POST', '/api/rank-events/visible',
      {surface: 'discovery', item_id: places['P_key'], recommendation_id: issued['s2']!['Q_ctrl'], session_id: null});
    note('S3', {viewer: 'A', item: 'P_key', exposure: 'tok(Q_ctrl,s2)', status: r.status,
      p_key_visible: exposures(places['P_key']!).map(x => x.first_visible_at !== null)});
    assert.equal(r.status, 409);
    assert.ok(exposures(places['P_key']!).every(x => x.first_visible_at === null));
  });

  it('S4 an older page\'s legitimate receipt is kept on its own row', async () => {
    const r = await call(people['A']!, 'POST', '/api/rank-events/visible',
      {surface: 'discovery', item_id: places['Q_ctrl'], recommendation_id: issued['s1']!['Q_ctrl'], session_id: sessions['s1']});
    const after = exposures(places['Q_ctrl']!);
    note('S4', {viewer: 'A', item: 'Q_ctrl', exposure: 's1', status: r.status, first_visible: after.map(x => x.first_visible_at !== null)});
    assert.equal(r.status, 204);
    assert.deepEqual(after.map(x => x.first_visible_at !== null), [true, true]);
  });

  it('S5 after the author blocks A, the retained card earns no impression, outcome or save', async () => {
    exec(`INSERT INTO blocks(blocker_id,blocked_id) VALUES('${people['B']}','${people['A']}')`);
    const items = await call(people['A']!, 'GET', '/api/discovery/community?city=' + encodeURIComponent(CITY));
    await idle();
    const servedNow = (items.body as {items: {id: string}[]}).items.map(i => i.id);
    const before = {count: savedCount(places['P_block']!), rows: exposures(places['P_block']!)};
    labelSessions();
    const visible = await call(people['A']!, 'POST', '/api/rank-events/visible',
      {surface: 'discovery', item_id: places['P_block'], recommendation_id: issued['s2']!['P_block'], session_id: null});
    const outcome = await call(people['A']!, 'POST', '/api/rank-events/outcome',
      {surface: 'discovery', item_id: places['P_block'], outcome: 'save', recommendation_id: issued['s2']!['P_block'], client_event_id: randomUUID()});
    await idle();
    const saved = await call(people['A']!, 'POST', '/api/discovery/community/' + places['P_block'] + '/save');
    const after = exposures(places['P_block']!);
    note('S5', {viewer: 'A', item: 'P_block', source: 'community place by B', change: 'B blocks A', exposure: 's2',
      reserved_after_block: servedNow.includes(places['P_block']!),
      visible: visible.status, outcome: outcome.status, outcome_body: outcome.body, community_save: saved.status, community_body: saved.body,
      rows_after: after.map(x => ({serve: labelOf(x.session_id), outcome: x.outcome, visible: x.first_visible_at !== null})),
      analytics_rows: analytics(places['P_block']!), save_rows: saves(people['A']!, places['P_block']!),
      saved_count: {before: before.count, after: savedCount(places['P_block']!)}});
    assert.equal(servedNow.includes(places['P_block']!), false, 'the serve path already withholds the blocked author');
    assert.equal(visible.status, 409, 'S5b visible impression after block');
    assert.ok([404, 409].includes(outcome.status), 'S5c outcome credit after block');
    assert.ok(after.every(x => x.outcome === 'impression' && x.first_visible_at === null), 'S5b/c durable rows unchanged');
    assert.equal(analytics(places['P_block']!), 0, 'S5c no analytics row');
    assert.notEqual(saved.status, 200, 'S5d community save after block');
    assert.equal(saves(people['A']!, places['P_block']!), 0, 'S5d no durable save row');
    assert.equal(savedCount(places['P_block']!), before.count, 'S5d saved_count credit');
  });

  it('S6 after moderation removes the source, the retained card earns no impression or save', async () => {
    exec(`UPDATE discovery_places SET status='removed' WHERE id='${places['P_mod']}'`);
    const items = await call(people['A']!, 'GET', '/api/discovery/community?city=' + encodeURIComponent(CITY));
    await idle();
    const servedNow = (items.body as {items: {id: string}[]}).items.map(i => i.id);
    labelSessions();
    const before = savedCount(places['P_mod']!);
    const visible = await call(people['A']!, 'POST', '/api/rank-events/visible',
      {surface: 'discovery', item_id: places['P_mod'], recommendation_id: issued['s2']!['P_mod'], session_id: null});
    const saved = await call(people['A']!, 'POST', '/api/discovery/community/' + places['P_mod'] + '/save');
    const after = exposures(places['P_mod']!);
    note('S6', {viewer: 'A', item: 'P_mod', change: 'status active -> removed', exposure: 's2',
      reserved_after_change: servedNow.includes(places['P_mod']!), visible: visible.status, community_save: saved.status,
      rows_after: after.map(x => ({serve: labelOf(x.session_id), outcome: x.outcome, visible: x.first_visible_at !== null})),
      save_rows: saves(people['A']!, places['P_mod']!), saved_count: {before, after: savedCount(places['P_mod']!)}});
    assert.equal(servedNow.includes(places['P_mod']!), false);
    assert.equal(visible.status, 409, 'S6b visible impression after removal');
    assert.ok(after.every(x => x.first_visible_at === null), 'S6b durable rows unchanged');
    assert.notEqual(saved.status, 200, 'S6c community save after removal');
    assert.equal(saves(people['A']!, places['P_mod']!), 0, 'S6c no save row');
    assert.equal(savedCount(places['P_mod']!), before, 'S6c saved_count credit');
  });

  it('S7 an unstamped save credits no never-visible exposure', async () => {
    const r = await call(people['A']!, 'POST', '/api/rank-events/outcome',
      {surface: 'discovery', item_id: places['P_key'], outcome: 'save', client_event_id: randomUUID()});
    await idle();
    const after = exposures(places['P_key']!);
    note('S7', {viewer: 'A', item: 'P_key', path: 'keyless (unstamped marker / detail sheet)', status: r.status, body: r.body,
      rows_after: after.map(x => ({serve: labelOf(x.session_id), outcome: x.outcome, visible: x.first_visible_at !== null})),
      analytics_rows: analytics(places['P_key']!)});
    assert.ok(after.every(x => x.outcome === 'impression'), 'S7 never-visible exposure received outcome credit');
  });

  it('S8 a claimed save on an exposure that was never visible earns no credit', async () => {
    const r = await call(people['A']!, 'POST', '/api/rank-events/outcome',
      {surface: 'discovery', item_id: places['P_key'], outcome: 'save', recommendation_id: issued['s1']!['P_key'], client_event_id: randomUUID()});
    await idle();
    const row = exposures(places['P_key']!)[0]!;
    note('S8', {viewer: 'A', item: 'P_key', exposure: 's1', status: r.status, row_after: {outcome: row.outcome, visible: row.first_visible_at !== null}});
    assert.ok([404, 409].includes(r.status), 'S8 unseen exposure credited');
    assert.equal(row.outcome, 'impression');
  });

  it('S9/S10 a dismissal retry keeps its event; another viewer cannot replay it', async () => {
    const key = randomUUID();
    const body = {surface: 'discovery', item_id: places['Q_ctrl'], outcome: 'dismiss', recommendation_id: issued['s2']!['Q_ctrl'], client_event_id: key};
    const first = await call(people['A']!, 'POST', '/api/rank-events/outcome', body);
    await idle();
    const retry = await call(people['A']!, 'POST', '/api/rank-events/outcome', body);
    await idle();
    const replay = await call(people['O']!, 'POST', '/api/rank-events/outcome', body);
    await idle();
    const r = exposures(places['Q_ctrl']!).filter(x => [issued['s1']!['Q_ctrl'], issued['s2']!['Q_ctrl']].includes(x.recommendation_id));
    const keyed = Number(scalar(`SELECT count(*) FROM rank_events WHERE outcome_client_event_id='${key}'`));
    note('S9', {viewer: 'A', item: 'Q_ctrl', exposure: 's2', key, first: first.status, retry: retry.status, retry_body: retry.body});
    note('S10', {viewer: 'O', replayed_key: key, status: replay.status, rows_after: r.map(x => x.outcome), keyed_rows: keyed});
    assert.equal(first.status, 200); assert.equal(retry.status, 200);
    assert.deepEqual(retry.body, {ok: true, duplicate: true});
    assert.ok([404, 409].includes(replay.status));
    assert.deepEqual(r.map(x => x.outcome), ['impression', 'dismiss']);
    assert.equal(keyed, 1);
  });

  it('S12 positive control: a current source can still be saved once', async () => {
    const before = savedCount(places['Q_ctrl']!);
    const a = await call(people['A']!, 'POST', '/api/discovery/community/' + places['Q_ctrl'] + '/save');
    const again = await call(people['A']!, 'POST', '/api/discovery/community/' + places['Q_ctrl'] + '/save');
    note('S12', {viewer: 'A', item: 'Q_ctrl', first: a.status, again: again.status, save_rows: saves(people['A']!, places['Q_ctrl']!),
      saved_count: {before, after: savedCount(places['Q_ctrl']!)}});
    assert.equal(a.status, 200); assert.equal(again.status, 200);
    assert.equal(saves(people['A']!, places['Q_ctrl']!), 1);
    assert.equal(savedCount(places['Q_ctrl']!), before + 1);
  });

  it('S13 refuses an unmatched or unseen trip add, then credits the exact visible stamp once', async () => {
    const actor = people['A']!;
    const item = places['P_key']!;
    const stamp = issued['s1']!['P_key']!;
    const post = (body: Record<string, unknown>) => call(actor, 'POST', '/api/rank-events/outcome', body);
    const base = {surface: 'discovery', item_id: item, outcome: 'trip_add'};
    const body = {...base, recommendation_id: stamp, client_event_id: randomUUID()};
    assert.equal((await post(body)).status, 409);
    assert.equal((await call(actor, 'POST', '/api/rank-events/visible',
      {surface: 'discovery', item_id: item, recommendation_id: stamp, session_id: sessions['s1']})).status, 204);
    assert.equal((await post({...base, client_event_id: randomUUID()})).status, 409);
    assert.equal((await post({...body, session_id: sessions['s2']})).status, 409);
    assert.equal((await post({...body, session_id: sessions['s1']})).status, 200);
    await idle();
    const credited = exposures(item);
    assert.equal(credited.filter(r => r.recommendation_id === stamp && r.outcome === 'trip_add').length, 1);
    assert.ok(credited.every(r => r.recommendation_id === stamp || r.outcome === 'impression'));
    const receipt = await post({...body, session_id: sessions['s1']});
    assert.deepEqual(receipt.body, {ok: true, duplicate: true});
    note('S13', {stamp, receipt: receipt.body});
  });

  it('S14 a different visible exposure can earn a save on its own receipt', async () => {
    const actor = people['A']!, item = places['Q_ctrl']!, stamp = issued['s1']!['Q_ctrl']!;
    const result = await call(actor, 'POST', '/api/rank-events/outcome', {
      surface: 'discovery', item_id: item, outcome: 'save', recommendation_id: stamp, client_event_id: randomUUID(),
    });
    assert.equal(result.status, 200);
    await idle();
    assert.equal(exposures(item).find(row => row.recommendation_id === stamp)?.outcome, 'save');
    note('S14', {stamp, status: result.status});
  });

  it('S15 the same UUID issued by a separate feed stays independent of a removed community place', async () => {
    const actor = people['A']!, item = places['P_mod']!, sessionId = randomUUID();
    await logDiscoveryServe(getServiceClient(), {
      userId: actor, sessionId, servePoint: DiscoveryServePoint.FEED, items: [{id: item}], route: '/discovery/feed',
    });
    await idle();
    const feed = exposures(item).find(row => row.session_id === sessionId)!;
    assert.ok(feed?.recommendation_id);
    const visible = await call(actor, 'POST', '/api/rank-events/visible', {
      surface: 'discovery', item_id: item, recommendation_id: feed.recommendation_id, session_id: sessionId,
    });
    assert.equal(visible.status, 204);
    assert.ok(exposures(item).every(row => (row.session_id === sessionId) === !!row.first_visible_at));
    note('S15', {item, sessionId, status: visible.status});
  });

  it('S11 a stamped response without a durable serve row earns nothing', async () => {
    exec(`UPDATE feature_flags SET enabled=false WHERE flag='discovery_serve_log_enabled'`);
    invalidateServeLogFlagCache();
    try {
    const before = Number(scalar(`SELECT count(*) FROM rank_events WHERE user_id='${people['A']}' AND outcome <> 'analytics'`));
    const items = await serve('s11');
    const after = Number(scalar(`SELECT count(*) FROM rank_events WHERE user_id='${people['A']}' AND outcome <> 'analytics'`));
    // S9 marked Q_ctrl "Not interested", so it is no longer served; P_key still is.
    assert.deepEqual([items.some(i => i.id === places['Q_ctrl']), items.some(i => i.id === places['P_key'])], [false, true]);
    const q = items.find(i => i.id === places['P_key'])!;
    const visible = await call(people['A']!, 'POST', '/api/rank-events/visible',
      {surface: 'discovery', item_id: q.id, recommendation_id: q.recommendationId, session_id: null});
    note('S11', {viewer: 'A', serve_log: 'off', stamped: items.every(i => /^[A-Za-z0-9_-]{22}$/.test(i.recommendationId ?? '')),
      rows_before: before, rows_after: after, visible: visible.status});
    assert.ok(items.every(i => /^[A-Za-z0-9_-]{22}$/.test(i.recommendationId ?? '')), 'the response is still stamped');
    assert.equal(after, before, 'no durable exposure was written');
    assert.equal(visible.status, 409, 'a stamp without a row earns no impression');
    } finally {
      exec(`UPDATE feature_flags SET enabled=true WHERE flag='discovery_serve_log_enabled'`);
      invalidateServeLogFlagCache();
    }
  });
  it('S16 a later mute stops new credit but preserves the original visible save and its receipt', async () => {
    const actor = people['A']!, item = places['Q_ctrl']!;
    const stamp = issued['s1']!['Q_ctrl']!;
    const before = exposures(item);
    const key = scalar(`SELECT outcome_client_event_id FROM rank_events WHERE user_id='${actor}' AND recommendation_id='${stamp}'`);
    assert.ok(key);
    exec(`INSERT INTO user_mutes(muter_id, muted_id) VALUES('${actor}','${people['C']}')`);
    const original = {surface: 'discovery', item_id: item, recommendation_id: stamp, outcome: 'save', client_event_id: key};
    const retry = await call(actor, 'POST', '/api/rank-events/outcome', original);
    assert.deepEqual(retry.body, {ok: true, duplicate: true});
    const add = await call(actor, 'POST', '/api/rank-events/outcome', {...original, client_event_id: randomUUID(), outcome: 'trip_add'});
    assert.equal(add.status, 409);
    const save = await call(actor, 'POST', '/api/discovery/community/' + places['P_key'] + '/save');
    assert.equal(save.status, 404);
    assert.equal(saves(actor, places['P_key']!), 0);
    await idle();
    assert.deepEqual(exposures(item), before);
    note('S16', {item, retry: retry.body, blockedAdd: add.status, blockedBookmark: save.status});
  });

  // Pause exactly at the gateway, after the route has made its last read.
  // These cases run last so no earlier schedule depends on the new fixture rows.
  const savesPath = (id: string) => '/api/discovery/community/' + id + '/save';
  const saving = (method: string, path: string) => method === 'POST' &&
    (path === '/discovery_place_saves' || path === '/rpc/discovery_save_community_place');

  function newPlace() {
    const id = randomUUID();
    exec(`INSERT INTO discovery_places(id,city,name,place_type,submitted_by)
          VALUES('${id}','${CITY}','Race fixture','traveler_pick','${people['C']}')`);
    return id;
  }

  for (const which of ['visible', 'outcome', 'bookmark'] as const) {
    it('an access change after the last API read stops the ' + which + ' write', async () => {
      const actor = people['O']!, author = people['C']!, item = newPlace();
      const session = randomUUID(), key = randomUUID();
      await logDiscoveryServe(getServiceClient(), {
        userId: actor, sessionId: session, servePoint: DiscoveryServePoint.COMMUNITY,
        items: [{id: item}], route: '/discovery/community',
      });
      await idle();
      const where = `user_id='${actor}' AND session_id='${session}' AND item_id='${item}'`;
      const token = scalar(`SELECT recommendation_id FROM rank_events WHERE ${where}`);
      assert.ok(token);
      const card = {surface: 'discovery', item_id: item, recommendation_id: token, session_id: session};
      if (which === 'outcome') {
        assert.equal((await call(actor, 'POST', '/api/rank-events/visible', card)).status, 204);
      }
      const seen = () => scalar(`SELECT COALESCE(first_visible_at::text,'unset') FROM rank_events WHERE ${where} AND outcome <> 'analytics'`);
      const original = seen();
      let changed = false;
      beforeWrite = async (method, path) => {
        if (changed) return;
        if (which === 'visible' && path === '/rpc/discovery_note_visible') {
          exec(`INSERT INTO blocks(blocker_id,blocked_id) VALUES('${author}','${actor}')`);
        } else if (which === 'outcome' && method === 'PATCH' && path === '/rank_events') {
          exec(`INSERT INTO user_mutes(muter_id,muted_id) VALUES('${actor}','${author}')`);
        } else if (which === 'bookmark' && saving(method, path)) {
          exec(`UPDATE discovery_places SET status='removed' WHERE id='${item}'`);
        } else return;
        changed = true;
      };
      try {
        const result = which === 'bookmark'
          ? await call(actor, 'POST', savesPath(item))
          : await call(actor, 'POST', '/api/rank-events/' + which,
              which === 'visible' ? card : {...card, outcome: 'save', client_event_id: key});
        await idle();
        const events = rows(`SELECT outcome,first_visible_at FROM rank_events WHERE ${where}`);
        const receipts = Number(scalar(`SELECT count(*) FROM rank_event_outcome_receipts WHERE user_id='${actor}' AND client_event_id='${key}'`));
        note('withdraw-' + which, {changed, status: result.status, events, receipts, saves: saves(actor, item), count: savedCount(item)});
        assert.equal(changed, true, 'the barrier was actually crossed');
        assert.equal(result.status, which === 'bookmark' ? 404 : 409);
        assert.equal(events.length, 1);
        assert.equal(seen(), original);
        assert.equal(scalar(`SELECT outcome FROM rank_events WHERE ${where}`), 'impression');
        assert.equal(receipts, 0);
        assert.equal(saves(actor, item), 0);
        assert.equal(savedCount(item), 0);
      } finally {
        beforeWrite = undefined;
        exec(`DELETE FROM blocks WHERE blocker_id='${author}' AND blocked_id='${actor}';
              DELETE FROM user_mutes WHERE muter_id='${actor}' AND muted_id='${author}'`);
      }
    });
  }

  it('concurrent distinct bookmarks and duplicate deliveries count each traveler once', async () => {
    const item = newPlace(), viewers = [people['O']!, people['B']!, people['B']!];
    let arrived = 0, release!: () => void;
    const start = new Promise<void>(resolve => { release = resolve; });
    const timeout = setTimeout(release, 5000);
    beforeWrite = async (method, path) => {
      if (!saving(method, path)) return;
      if (++arrived === viewers.length) release();
      await start;
    };
    try {
      const results = await Promise.all(viewers.map(v => call(v, 'POST', savesPath(item))));
      const count = savedCount(item);
      note('concurrent-bookmarks', {arrived, count, results});
      assert.equal(arrived, viewers.length);
      for (const result of results) assert.deepEqual(result.body, {ok: true, placeId: item});
      for (const id of new Set(viewers)) assert.equal(saves(id, item), 1);
      assert.equal(count, 2);
    } finally {
      clearTimeout(timeout);
      beforeWrite = undefined;
    }
  });

  it('legacy Discovery credit requires the exact visible exposure before save or trip add', async t => {
    // The app clock equals the concrete EvidenceStore transcript. PostgreSQL
    // receives the same prior visibility timestamps without fabricating a UI event.
    t.mock.timers.enable({apis:['Date'], now:actionTime * 1000});
    const actor = legacyActor;
    exec(`INSERT INTO auth.users(id,email) VALUES ('${actor}', 'legacy_evidence@local.test');
          INSERT INTO profiles(id,handle,name) VALUES ('${actor}','legacy_evidence','Synthetic legacy viewer')`, {single:true});
    const failures: string[] = [];
    for (const input of legacyCases) {
      const {item, action, name, selected, other, request, expected} = input;
      const insert = (r: typeof selected | typeof other) => exec(`
        INSERT INTO rank_events(id,user_id,item_id,surface,item_kind,position,features,session_id,recommendation_id,
                                outcome,served_at,first_visible_at)
        VALUES('${r.id}','${actor}','${item}','discovery','place',0,${jsonLiteral(r.features)},'${r.session}',
               ${r.token ? `'${r.token}'` : 'NULL'},'impression',to_timestamp(${r.served}),
               ${r.visible === null ? 'NULL' : `to_timestamp(${r.visible})`})`);
      // Meet the actual minimum for the learned-shift reader. These rows
      // remain impressions, with no action by this actor.
      exec(`INSERT INTO rank_events(user_id,item_id,surface,item_kind,position,features,session_id,outcome,served_at)
            SELECT '${people['C']}','${item}','discovery','place',0,'{"servePoint":7}',gen_random_uuid(),
                   'impression',to_timestamp(${actionTime}-100-g) FROM generate_series(1,19) g`);
      insert(selected);
      if (input.includeOther) insert(other);
      const snapshot = async () => {
        await idle();
        const state = rows<{id:string;outcome:string;seen:number|null;session:string;token:string|null}>(`
          SELECT id,outcome,extract(epoch from first_visible_at) AS seen,session_id AS session,recommendation_id AS token
          FROM rank_events WHERE user_id='${actor}' AND item_id='${item}' ORDER BY id`);
        const receipts = rows<{rank_event_id:string}>(`SELECT rank_event_id FROM rank_event_outcome_receipts
          WHERE user_id='${actor}' AND item_id='${item}'`);
        const learned = await loadLearnedShifts(getServiceClient(), [item], actionTime*1000);
        const shift = learned.shifts.get(item);
        assert.ok(shift, name + ' reader was not exercised: ' + JSON.stringify(learned.report));
        return {state, receipts, shift};
      };
      const initial = await snapshot();
      assert.equal(initial.shift.positive, 0);
      const send = () => call(actor, 'POST', '/api/rank-events/outcome', request);
      const first = await send();
      const after = await snapshot();
      if (input.kind === 'delayed') {
        exec(`UPDATE rank_events SET first_visible_at=to_timestamp(${actionTime+1}) WHERE id='${selected.id}'`);
      }
      let replay = null;
      if (expected) {
        if (!input.includeOther) insert(other);
        // Discard the first response, retry once another serve exists, then
        // change only the session and verify that the old key cannot move.
        const again = await send();
        const retained = await snapshot();
        const changed = await call(actor, 'POST', '/api/rank-events/outcome', {...request,session_id:other.session});
        const retargeted = await call(actor, 'POST', '/api/rank-events/outcome', {...request,recommendation_id:other.token});
        const final = await snapshot();
        replay = {again, retained, changed, retargeted, final};
        if (again.status !== 200 || !(again.body as {duplicate?: boolean}).duplicate
            || retained.shift.positive !== 1 || retained.receipts.length !== 1
            || retained.state.find(r => r.id === other.id)?.outcome !== 'impression'
            || changed.status !== 409 || retargeted.status !== 409 || JSON.stringify(retained) !== JSON.stringify(final)) failures.push(name+' replay');
      }
      const stored = after.state.find(r => r.id === selected.id);
      note('legacy-'+name, {input, initial, first, after, replay});
      if (expected) {
        if (first.status !== 200 || stored?.outcome !== action || after.shift.positive !== 1
            || after.receipts.length !== 1 || after.receipts[0]?.rank_event_id !== selected.id
            || after.state.filter(r => r.outcome === 'analytics').length !== Number(action === 'save')) failures.push(name);
      } else if (![404,409].includes(first.status) || JSON.stringify(initial) !== JSON.stringify(after)) failures.push(name);
    }
    assert.deepEqual(failures, []);
  });

  it('retains pre-fix receipts without creating visibility or positive credit retroactively', async t => {
    t.mock.timers.enable({apis:['Date'], now:actionTime * 1000});
    const actor = historicalActor;
    exec(`INSERT INTO auth.users(id,email) VALUES ('${actor}','past_evidence@local.test');
          INSERT INTO profiles(id,handle,name) VALUES ('${actor}','past_evidence','Synthetic historical viewer')`, {single:true});
    const failures: string[] = [];
    for (const action of ['save','trip_add']) {
      for (const format of ['bare','unseen','before-serve','after-action','visible']) {
        const {item,rank,event,session,token} = historicalKeys(action, format);
        const seen = format === 'before-serve' ? actionTime-31 : format === 'after-action' ? actionTime-2
          : format === 'visible' ? actionTime-20 : null;
        // Recreate an old action and let the existing 3420 trigger issue its actual receipt.
        exec(`INSERT INTO rank_events(user_id,item_id,surface,item_kind,position,features,session_id,outcome,served_at)
              SELECT '${people['C']}','${item}','discovery','place',0,'{}',gen_random_uuid(),'impression',
                     to_timestamp(${actionTime}-100-g) FROM generate_series(1,19) g;
              INSERT INTO rank_events(id,user_id,item_id,surface,item_kind,position,features,session_id,recommendation_id,
                                      outcome,served_at,first_visible_at)
              VALUES('${rank}','${actor}','${item}','discovery','place',0,'{}','${session}',
                     ${token ? `'${token}'` : 'NULL'},'impression',to_timestamp(${actionTime-30}),
                     ${seen === null ? 'NULL' : `to_timestamp(${seen})`});
              UPDATE rank_events SET outcome='${action}', outcome_at=to_timestamp(${actionTime-10}),
                     outcome_client_event_id='${event}' WHERE id='${rank}'`, {single:true});
        const snapshot = async () => {
          await idle();
          const receipt = rows(`SELECT * FROM rank_event_outcome_receipts WHERE user_id='${actor}' AND client_event_id='${event}'`);
          const exposure = rows(`SELECT * FROM rank_events WHERE id='${rank}'`);
          const analytics = rows(`SELECT session_id, recommendation_id, extract(epoch from served_at) AS at FROM rank_events
              WHERE user_id='${actor}' AND item_id='${item}' AND outcome='analytics'`);
          const learned = await loadLearnedShifts(getServiceClient(), [item], actionTime*1000);
          return {receipt,exposure,analytics,shift:learned.shifts.get(item)};
        };
        const first = await snapshot();
        const request = {surface:'discovery',item_id:item,outcome:action,session_id:session,
          ...(token ? {recommendation_id:token} : {}),client_event_id:event};
        const retry = await call(actor, 'POST', '/api/rank-events/outcome', request);
        const again = await snapshot();
        const qualified = format === 'visible';
        if (qualified && action === 'save') assert.deepEqual(again.analytics,
          [{session_id:session,recommendation_id:token,at:actionTime-10}]);
        note('historical-'+action+'-'+format,{first,retry,again});
        if (first.receipt.length !== 1 || first.exposure.length !== 1 || first.analytics.length
            || retry.status !== 200 || !(retry.body as {duplicate?: boolean}).duplicate
            || JSON.stringify(first.receipt) !== JSON.stringify(again.receipt)
            || JSON.stringify(first.exposure) !== JSON.stringify(again.exposure)
            || first.shift?.positive !== Number(qualified) || again.shift?.positive !== Number(qualified)
            || again.shift?.served !== 20 || again.analytics.length !== Number(qualified && action === 'save'))
          failures.push(action+'-'+format);
      }
    }
    assert.deepEqual(failures, []);
  });

  it('Live Pulse persists only the observed session and entity before a real save or RSVP', async () => {
    const { buildLivePulseServeRows, logLivePulseServe } = await import('../../lib/rankLog.ts');
    const actor = people['A']!, other = people['B']!;
    const item = randomUUID(), profile = randomUUID(), buddy = randomUUID();
    const cards = [
      { item_type:'hidden_gem', item_id:item }, { item_type:'event', item_id:item },
      { item_type:'available_buddy', item_id:profile, _rankItemId:buddy },
      { item_type:'compass', item_id:item }, { item_type:'safe_return', item_id:randomUUID() },
    ];
    const serve = async () => {
      const session = randomUUID(), logged = buildLivePulseServeRows(cards, actor, session, new Date().toISOString());
      assert.equal(logged.length, 3);
      const errors: unknown[] = [];
      await logLivePulseServe(logged, err => errors.push(err));
      assert.deepEqual(errors, []);
      return logged.map((row, i) => ({ surface:'live_pulse', recommendation_id:row.recommendation_id,
        item_id:cards[i]!.item_id, session_id:session }));
    };
    const [gem, event, buddyCard] = await serve();
    const [next] = await serve();
    assert.ok(gem && event && buddyCard && next);
    assert.equal(new Set([gem, event, buddyCard, next].map(row => row.recommendation_id)).size, 4);
    const visible = (body:object, who=actor) => call(who, 'POST', '/api/rank-events/visible', body);
    const credit = (body:object) => call(actor, 'POST', '/api/rank-events/outcome', body);
    for (const row of exposures(item)) assert.equal(row.first_visible_at, null);
    assert.equal((await visible({ ...gem, session_id:next.session_id })).status, 409);
    assert.equal((await visible(gem,other)).status, 409);
    assert.equal((await visible({ ...buddyCard, item_id:buddy })).status, 409);
    assert.equal((await visible(buddyCard)).status, 204);
    assert.ok(exposures(buddy)[0]?.first_visible_at);
    assert.equal(exposures(profile).length, 0);
    assert.equal((await visible(gem)).status, 204);
    const first = exposures(item)[0]!.first_visible_at;
    assert.ok(first);
    assert.deepEqual(exposures(item).map(row => !!row.first_visible_at), [true,false,false,false]);
    const save = { ...gem, outcome:'save', client_event_id:randomUUID() };
    const going = { ...event, outcome:'rsvp', client_event_id:randomUUID() };
    assert.equal((await credit(going)).status, 409);
    assert.equal((await credit({ ...save, recommendation_id:next.recommendation_id })).status, 409);
    assert.equal((await credit(save)).status, 200);
    await idle();
    assert.equal((await credit(save)).status, 200);
    await idle();
    assert.equal(analytics(item), 1);
    assert.equal((await visible(gem)).status, 204, 'redelivery after analytics is idempotent');
    assert.equal(exposures(item)[0]!.first_visible_at, first);
    assert.equal((await visible(event)).status, 204);
    assert.equal((await credit(going)).status, 200);
    await idle();
    assert.deepEqual(exposures(item).map(row => row.outcome), ['save','rsvp','impression','impression']);
    // The existing analytics mapping emits a companion for save. RSVP
    // changes the exposure itself and has no separate analytics event.
    assert.equal(analytics(item), 1);
    assert.equal(scalar(`SELECT recommendation_id FROM rank_events WHERE user_id='${actor}'
      AND item_id='${item}' AND outcome='analytics'`), gem.recommendation_id);
    assert.equal(scalar(`SELECT count(*) FROM rank_event_outcome_receipts WHERE user_id='${actor}'
      AND item_id='${item}' AND surface='live_pulse'`), '2');
    note('live-pulse-viewport', {sessions:2, served:6, visible:3, outcomes:2, analytics:1});
  });

  it('a counter failure rolls back the user bookmark and the identical retry can succeed', async () => {
    const actor = people['O']!, item = newPlace();
    exec(`CREATE FUNCTION public.fixture_reject_count() RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN RAISE EXCEPTION 'synthetic counter failure'; END $$;
          CREATE TRIGGER fixture_count BEFORE UPDATE OF saved_count ON discovery_places
          FOR EACH ROW WHEN (NEW.id='${item}') EXECUTE FUNCTION public.fixture_reject_count();`);
    try {
      const result = await call(actor, 'POST', savesPath(item));
      note('failed-count', {result, saves: saves(actor, item), count: savedCount(item)});
      assert.deepEqual(result.body, {ok: false, reason: 'unavailable'});
      assert.equal(saves(actor, item), 0);
      assert.equal(savedCount(item), 0);
    } finally {
      exec('DROP TRIGGER fixture_count ON discovery_places; DROP FUNCTION public.fixture_reject_count();');
    }
    for (let n = 0; n < 2; n++) {
      assert.deepEqual((await call(actor, 'POST', savesPath(item))).body, {ok: true, placeId: item});
      assert.equal(saves(actor, item), 1);
      assert.equal(savedCount(item), 1);
    }
  });

});
