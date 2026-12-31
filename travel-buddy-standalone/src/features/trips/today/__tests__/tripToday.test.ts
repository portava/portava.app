/**
 * §11 Today on the client — the read and the five answers in order.
 * census-trips TR193, TR317, TR319, TR172.
 *
 * Run: node --import tsx/esm --test src/features/trips/today/__tests__/tripToday.test.ts
 */
import { describe, it, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { showClock } from '../../../../lib/meetupTime.ts';

process.env.EXPO_PUBLIC_SUPABASE_URL ??= 'https://test.supabase.co';
process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ??= 'test-anon-key';
process.env.EXPO_PUBLIC_API_BASE_URL = 'http://api.test';

type Mod = typeof import('../tripToday.ts');
let mod: Mod;
let calls: { url: string; init?: RequestInit }[] = [];
let respond: () => Response | Promise<Response> = () => new Response('{}', { status: 200 });
const realFetch = globalThis.fetch;
globalThis.fetch = ((url: string, init?: RequestInit) => { calls.push({ url: String(url), init }); return Promise.resolve(respond()); }) as typeof fetch;
after(() => { globalThis.fetch = realFetch; });

const NOW = Date.parse('2026-09-13T12:00:00Z');

function today(over: Record<string, unknown> = {}) {
  return {
    projectionSchemaVersion: 1, generatedAt: new Date(NOW - 5_000).toISOString(), sourceTripVersion: 9, freshness: 'live',
    tripId: 'trip-1', decisionId: 'd1', stageReading: 'stage 1', stageId: null,
    nowState: { phase: 'FREE_TIME', reason: 'no plan is running and the next commitment is 3 h away', primaryFocus: null },
    health: 'HEALTHY', healthReasons: [],
    currentPlan: null,
    nextCommitment: { id: 'c1', type: 'event', arriveBy: '2026-09-13T16:00:00Z', startsAt: '2026-09-13T16:00:00Z', placeId: 'p1', mustLeaveBy: '2026-09-13T15:20:00Z', windowId: 'w1' },
    freeWindows: [{ id: 'w1', beginsAt: '2026-09-13T12:00:00Z', endsAt: '2026-09-13T15:20:00Z', durationMinutes: 200, certified: false, confidence: 'LOW' }],
    crewSummary: { total: 3, accepted: 3, invited: 0, featureEnabled: true, liveSharing: 1, safeReturnActive: 0, withLocation: 1, detail: null },
    opportunities: { status: 'ok', items: [{ id: 'x1', title: 'Museum' }] },
    unresolvedActions: [], risks: [], riskTriggers: [], pulseSignals: { status: 'no_source', reason: 'none' },
    attention: { mode: 'NORMAL', priority: ['plans', 'discovery'], suppression: { commercial: false, discovery: false, reason: null, detail: null } },
    sensing: { level: 'idle', intervalSeconds: 900, reasons: [], reading: 'idle' },
    answers: { now: 'nowState', next: 'nextCommitment', who: 'crewSummary', canDo: 'freeWindows', changed: 'health' },
    ...over,
  };
}

describe('fetchTripToday', () => {
  before(async () => { mod = await import('../tripToday.ts'); const { _setTestToken } = await import('../../shared/auth.ts'); _setTestToken(async () => 'tok'); });
  beforeEach(() => { calls = []; });

  it('reads /today with the bearer token and accepts a live projection under the envelope', async () => {
    respond = () => new Response(JSON.stringify(today()), { status: 200 });
    const r = await mod.fetchTripToday('trip-1', { now: NOW });
    assert.equal(r.state, 'ok');
    if (r.state === 'ok') { assert.equal(r.today.tripId, 'trip-1'); assert.equal(r.lagSeconds, 5); }
    assert.equal(calls[0]!.url, 'http://api.test/api/trips/trip-1/today');
    assert.equal((calls[0]!.init?.headers as any).Authorization, 'Bearer tok');
  });
  it('a stale projection, or one of another schema, is refused with Appendix B\'s reason and is unavailable, never a quiet day', async () => {
    respond = () => new Response(JSON.stringify(today({ freshness: 'stale' })), { status: 200 });
    const stale = await mod.fetchTripToday('trip-1', { now: NOW });
    assert.equal(stale.state, 'unavailable'); if (stale.state === 'unavailable') assert.equal(stale.reason, 'TRIP_PROJECTION_STALE');
    respond = () => new Response(JSON.stringify(today({ projectionSchemaVersion: 2 })), { status: 200 });
    const other = await mod.fetchTripToday('trip-1', { now: NOW });
    assert.equal(other.state, 'unavailable'); if (other.state === 'unavailable') assert.equal(other.reason, 'TRIP_PROJECTION_SCHEMA_MISMATCH');
  });
  it('feature_disabled is off; any other refusal is unavailable with the server\'s reason; a network failure is unavailable', async () => {
    respond = () => new Response(JSON.stringify({ error: 'feature_disabled', message: 'off' }), { status: 404 });
    assert.equal((await mod.fetchTripToday('trip-1')).state, 'off');
    respond = () => new Response(JSON.stringify({ error: 'degraded_unavailable', reason: 'TRIP_PROJECTION_UNAVAILABLE', message: 'could not read' }), { status: 503 });
    const u = await mod.fetchTripToday('trip-1');
    assert.equal(u.state, 'unavailable'); if (u.state === 'unavailable') { assert.equal(u.reason, 'TRIP_PROJECTION_UNAVAILABLE'); assert.equal(u.detail, 'could not read'); }
    respond = () => { throw new Error('network down'); };
    const n = await mod.fetchTripToday('trip-1');
    assert.equal(n.state, 'unavailable'); if (n.state === 'unavailable') assert.match(n.detail, /network down/);
  });
  it('a body without the shape of Today is unreadable, not a day', async () => {
    respond = () => new Response(JSON.stringify({ projectionSchemaVersion: 1, generatedAt: new Date(NOW).toISOString(), sourceTripVersion: 1, freshness: 'live', tripId: 'trip-1' }), { status: 200 });
    const r = await mod.fetchTripToday('trip-1', { now: NOW });
    assert.equal(r.state, 'unavailable'); if (r.state === 'unavailable') assert.equal(r.detail, 'unreadable response');
  });
});

describe('the five answers, in §11.2\'s order', () => {
  before(async () => { mod = await import('../tripToday.ts'); });
  it('now, next, who, canDo, changed — each from the field the projection names', () => {
    const NOW = Date.parse('2026-09-13T12:00:00Z');
    const a = mod.todayAnswers(today({ timezone: 'UTC' }) as any, NOW);
    assert.deepEqual(a.map((x) => x.key), ['now', 'next', 'who', 'canDo', 'changed']);
    assert.equal(a[0]!.answer, 'Free time. Nothing is planned for right now.');
    assert.equal(a[1]!.answer, `An event, be there by ${showClock('16:00', 'numeric')}. Leave by ${showClock('15:20', 'numeric')}.`);
    assert.equal(a[2]!.answer, '3 on this trip, 1 sharing a location.');
    assert.equal(a[3]!.answer, `Free time: 3 h 20 min, until ${showClock('15:20', 'numeric')} (estimate). 1 idea for it.`);
    assert.equal(a[4]!.answer, 'Nothing has changed.');
  });
  it('a running plan is "now"; no next commitment and no window are said as such; health and unresolved actions are "changed"', () => {
    const a = mod.todayAnswers(today({
      nowState: { phase: 'ACTIVE_PLAN', reason: 'a plan is in progress', primaryFocus: 'plan' },
      currentPlan: { id: 'p1', title: 'Louvre', category: 'activity', status: 'in_progress', startsAt: null, endsAt: null, locationName: 'Paris' },
      nextCommitment: null, freeWindows: [], health: 'ATTENTION', healthReasons: [{ code: 'RISK_OPEN', level: 'ATTENTION', subjectIds: ['r1'], detail: 'one open risk' }],
      unresolvedActions: [{ kind: 'review_risk', subjectIds: ['r1'], detail: 'review the risk', severity: 'normal' }],
    }) as any);
    assert.equal(a[0]!.answer, 'Louvre at Paris');
    assert.equal(a[1]!.answer, 'Nothing with a fixed time comes next.');
    assert.equal(a[3]!.answer, 'No free time was found between your fixed plans.');
    assert.equal(a[4]!.answer, 'Something on this trip needs a look. 1 thing needs a decision.');
  });
  it('repeating plans that could not be read are no answer: what comes next and the free time are then not known', () => {
    const said = (status?: string) => {
      const a = mod.todayAnswers(today({ nextCommitment: null, freeWindows: [], ...(status ? { routineSource: { status, reason: status === 'ok' ? null : 'why' } } : {}) }) as any);
      return [a[1]!.answer, a[3]!.answer];
    };
    const nothing = 'Nothing with a fixed time comes next.', unknown = 'We cannot say when you are free, because we could not check all repeating plans of this trip.';
    assert.deepEqual(said('unread'), ['We cannot say what comes next, because we could not check the repeating plans of this trip.', unknown]);
    assert.deepEqual(said('no_source'), [nothing, unknown]); // no repeating plan can be kept there, and the free time is still held back
    for (const status of ['ok', undefined]) assert.deepEqual(said(status), [nothing, 'No free time was found between your fixed plans.']);
    const w = mod.todayAnswers(today({ timezone: 'UTC', routineSource: { status: 'unread', reason: 'why' } }) as any, NOW);
    assert.match(w[1]!.answer, /^An event, be there by .* Something else may come before it, because we could not check the repeating plans of this trip\.$/); assert.match(w[3]!.answer, /^Free time: /); // what was read is said
  });
  it('"free time" and "nothing is planned" are not claimed while the repeating plans could not be read', () => {
    const said = (phase: string, status?: string) => { const t = today({ currentPlan: null, nowState: { phase, reason: 'r', primaryFocus: null }, ...(status ? { routineSource: { status, reason: null } } : {}) }) as any; return `${mod.todayHeadline(t)}. ${mod.todayWhy(t)}`; };
    for (const phase of ['FREE_TIME', 'REST']) {
      assert.match(said(phase, 'unread'), /There may be one, because we could not check the repeating plans of this trip\.$/);
      assert.doesNotMatch(said(phase, 'unread'), /Free time|othing is planned/);
      for (const status of ['ok', 'no_source', undefined]) assert.match(said(phase, status), /othing is planned/);
    }
    for (const phase of ['ARRIVAL_DAY', 'ACTIVE_PLAN', 'TRANSIT', 'NIGHTLIFE', 'DEPARTURE_DAY', 'DISRUPTED']) assert.equal(said(phase, 'unread'), said(phase, 'ok')); // these hold without them
    const a = mod.todayAnswers(today({ currentPlan: null, routineSource: { status: 'unread', reason: 'why' } }) as any, NOW);
    assert.equal(a[0]!.answer, 'No plan found for now. There may be one, because we could not check the repeating plans of this trip.');
  });
  it('when the §17.2 switch suppresses discovery, "what can I do" is the server\'s suppression sentence and the banner names the priority', () => {
    const t = today({ attention: { mode: 'SAFETY_EVENT', priority: ['safety', 'official_help', 'location_coordination'], suppression: { commercial: true, discovery: true, reason: 'TRIP_DISRUPTION_SUPPRESSED', detail: 'Discovery is paused while a safety event is open' } } }) as any;
    const a = mod.todayAnswers(t);
    assert.equal(a[3]!.answer, 'Discovery is paused while a safety event is open');
    assert.deepEqual(mod.attentionBanner(t), { title: 'Safety first', detail: 'First: staying safe, then official help, then finding each other. Discovery is paused while a safety event is open' });
    assert.equal(mod.attentionBanner(today() as any), null);
    const atRisk = mod.attentionBanner(today({ attention: { mode: 'AT_RISK_MODE', priority: ['logistics', 'affected_commitments', 'recovery'], suppression: { commercial: true, discovery: false, reason: null, detail: null } } }) as any);
    assert.deepEqual(atRisk, { title: 'This trip needs attention', detail: 'First: getting around, then the plans this touches, then getting back on track.' });
  });
  it('the headline is the phase in words, or "not in progress"; crew without the map feature says so', () => {
    assert.equal(mod.todayHeadline(today() as any), 'Free time');
    assert.equal(mod.todayHeadline(today({ nowState: { phase: null, reason: 'the trip has not started', primaryFocus: null } }) as any), 'Not in progress today');
    const a = mod.todayAnswers(today({ crewSummary: { total: 4, accepted: 3, invited: 1, featureEnabled: false, liveSharing: null, safeReturnActive: null, withLocation: null, detail: 'off' } }) as any);
    assert.equal(a[2]!.answer, '3 of 4 on this trip. Where they are is not shared here.');
    for (const [phase, words] of [['ARRIVAL_DAY', 'Arrival day'], ['NIGHTLIFE', 'Night out'], ['DEPARTURE_DAY', 'Departure day'], ['DISRUPTED', 'Something went wrong']]) {
      assert.equal(mod.todayHeadline(today({ nowState: { phase, reason: 'r', primaryFocus: null } }) as any), words);
    }
  });
  it('what the server writes for a developer is put in words, never shown: ids, codes, section marks', () => {
    const id = '8f3c1a2b-0000-4000-8000-000000000001';
    const t = today({
      health: 'DISRUPTED',
      healthReasons: [
        { code: 'TRIP_RISK_REALISED', level: 'DISRUPTED', subjectIds: [id], detail: `risk ${id} has been realised` },
        { code: 'REGROUP_OPEN', level: 'ATTENTION', subjectIds: [], detail: 'regroup checkpoint "Dragon Bridge" is open: 2 of 3 not yet arrived (§11.3)' },
        { code: 'TRIP_TEMPORAL_CONFLICT', level: 'AT_RISK', subjectIds: [id], detail: `PLAN_OVERLAP: ${id} and ${id} overlap` },
        { code: 'SOMETHING_NEW', level: 'ATTENTION', subjectIds: [], detail: `trip_risks ${id}` },
      ],
      unresolvedActions: [
        { kind: 'place_commitment', subjectIds: [id], detail: `commitment ${id} has no start or arrival time and is not on the timeline`, severity: 'normal' },
        { kind: 'resolve_conflict', subjectIds: [id], detail: `PLAN_OVERLAP: ${id} and ${id} overlap`, severity: 'critical' },
        { kind: 'resolve_conflict', subjectIds: [id], detail: `PLAN_OVERLAP: ${id} again`, severity: 'critical' },
      ],
      attention: { mode: 'AT_RISK', priority: ['logistics'], suppression: { commercial: true, discovery: true, reason: 'TRIP_DISRUPTION_SUPPRESSED', detail: 'the trip is AT_RISK: commercial recommendations and entertainment discovery are suppressed (§17.2)' } },
    }) as any;
    assert.equal(mod.todayAnswers(t)[4]!.answer,
      'A risk somebody noted for this trip has happened. Meeting at Dragon Bridge: 2 of 3 not there yet. Two plans overlap in time. Something on this trip needs a look. 3 things need a decision.');
    assert.deepEqual(mod.openThings(t), [
      { text: 'Two plans overlap in time', urgent: true },
      { text: 'Something with a fixed time has no time yet, so it is missing from the plan', urgent: false },
    ]);
    assert.equal(mod.todayAnswers(t)[3]!.answer, 'Ideas are on hold until the problem on this trip is solved.');
    for (const reason of ['trip has no dates', 'trip is cancelled', 'local date 2026-09-13 is outside 2026-10-01..2026-10-05']) {
      assert.match(mod.todayWhy(today({ nowState: { phase: null, reason, primaryFocus: null } }) as any), /^[A-Z][^_§]*\.$/);
      assert.doesNotMatch(mod.todayWhy(today({ nowState: { phase: null, reason, primaryFocus: null } }) as any), /2026/);
    }
  });
  it('without the trip\'s zone (an older server) the phone\'s own clock is used, never world time', () => {
    const iso = '2026-09-13T16:00:00Z', d = new Date(iso);
    const own = showClock(`${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`, 'numeric');
    assert.ok(mod.todayAnswers(today() as any, Date.parse('2026-09-13T15:00:00Z'))[1]!.answer.includes(`be there by ${own}`));
    assert.ok(mod.todayAnswers(today({ timezone: 'Asia/Tokyo' }) as any, Date.parse('2026-09-13T15:00:00Z'))[1]!.answer.includes(`be there by ${showClock('01:00', 'numeric')}`));
  });
});

describe('"Where am I now?" in a layover (census-trips TR425)', () => {
  before(async () => { mod = await import('../tripToday.ts'); });
  const plan = { id: 'p1', title: 'Layover in London (LHR)', category: 'layover', status: 'confirmed', startsAt: null, endsAt: null, locationName: 'Heathrow Airport' };
  const now = (currentPlan: object, phase: string | null) => mod.todayAnswers(today({ currentPlan, nowState: { phase, reason: 'r', primaryFocus: null } }) as any)[0]!.answer;

  it('is the layover, whatever the phase, so that nobody in one is told that nothing is in progress', () => {
    for (const phase of ['ACTIVE_PLAN', 'ARRIVAL_DAY', null]) assert.equal(now({ ...plan, layoverSessionId: 's1' }, phase), 'Layover in London (LHR) at Heathrow Airport');
  });
  it('reads as before when the server does not say that it is this person\'s own', () => {
    for (const other of [plan, { ...plan, layoverSessionId: null }]) assert.equal(now(other, 'ACTIVE_PLAN'), 'Layover in London (LHR) at Heathrow Airport');
  });
  it('the headline does not say either that nothing is in progress, on a day outside the trip', () => {
    const on = (layoverSessionId: string | null) => { const t = today({ currentPlan: { ...plan, layoverSessionId }, nowState: { phase: null, reason: 'local date 2026-09-01 is outside the trip', primaryFocus: null } }) as any; return [mod.todayHeadline(t), mod.todayWhy(t)]; };
    assert.deepEqual(on('s1'), ['In a layover', '']);
    assert.deepEqual(on(null), ['Not in progress today', 'Today is not one of the days of this trip.']);
  });
});
