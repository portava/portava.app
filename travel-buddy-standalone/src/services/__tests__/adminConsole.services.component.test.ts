/**
 * Admin console service (testing-mode WP-21).
 *
 * Covers the two things the admin screens rely on:
 *   - a failed or malformed read is `{ ok: false }` — never an empty list, so a
 *     screen cannot show "nothing to review" off a request that did not answer;
 *   - the form builders enforce the server's own schema before a request is
 *     made (routes/admin.ts promoteLiveScopeSchema, routes/airport.ts
 *     adminProfileSchema / cautionZoneSchema), including the rule that a
 *     zone-less live scope is SAID as null.
 *
 * A jest file rather than node:test: anything reaching src/lib/supabase.ts
 * cannot load under tsx (react-native esbuild "Unexpected typeof", see
 * scripts/run-node-tests.mjs KNOWN_BROKEN).
 *
 * Run with: pnpm test:component
 */
process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';

// NOTE: intentionally exhaustive — the real Supabase client pulls react-native
// native internals that crash under jest-expo.
// NOTE: intentionally exhaustive — record SDK events for the real session observer.
jest.mock('../../lib/supabase.ts', () => {
  const listeners = new Set();
  return { isSupabaseConfigured: true, supabase: { auth: {
    listeners,
    onAuthStateChange: (listener: unknown) => {
      listeners.add(listener);
      return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } };
    },
  } } };
});
import { setDiscoveryViewerFromSession } from '../discoveryViewerScope.ts';
import { seedObservedOwnerSession, disposeObservedOwnerSession, observedOwnerAccessToken } from '../__tests__/observedOwnerSessionFixture.ts';
jest.mock('../apiToken', () => ({
  ...jest.requireActual('../apiToken'),
  freshToken: jest.fn(async () => require('./observedOwnerSessionFixture.ts').observedOwnerAccessToken('operator', 'initial')),
}));

const {
  buildAirportProfileBody,
  buildCautionZoneBody,
  buildPromoteBody,
  listGuideApplications,
  listPendingGems,
  listUserStamps, revokeUserStamp, restoreUserStamp, awardStamp,
  setGuideStatus,
  verifyGem,
} = require('../adminConsole.ts');

type Call = { url: string; init: RequestInit };
let calls: Call[] = [];
function respond(status: number, body: unknown) {
  (global as any).fetch = jest.fn(async (url: string, init: RequestInit = {}) => {
    calls.push({ url, init });
    return { ok: status >= 200 && status < 300, status, headers: { get: () => null }, json: async () => body };
  });
}
const bodyOf = (i: number) => JSON.parse(String(calls[i].init.body));

const person = 'bbbbbbbb-0000-4000-8000-000000000002';
const stamp = { id: 'aaaaaaaa-0000-4000-8000-000000000001', user_id: person, is_revoked: false, earned_at: '2026-01-01T00:00:00Z' };

beforeEach(() => {
  calls = [];
  setDiscoveryViewerFromSession('operator');
  seedObservedOwnerSession('operator', 'initial');
});
afterEach(() => {
  disposeObservedOwnerSession();
  setDiscoveryViewerFromSession(null);
});

describe('reads never turn a failure into an empty queue', () => {
  it('a 500 on the pending-gem queue is ok:false with the server message', async () => {
    respond(500, { error: 'db_error', message: 'A database error occurred. Please try again.' });
    await expect(listPendingGems()).resolves.toEqual({ ok: false, error: 'A database error occurred. Please try again.' });
  });

  it('a 200 without the queue array is ok:false, not []', async () => {
    respond(200, { something: 'else' });
    const r = await listPendingGems();
    expect(r.ok).toBe(false);
  });

  it('an empty queue that DID load is ok:true with []', async () => {
    respond(200, { queue: [] });
    await expect(listPendingGems()).resolves.toEqual({ ok: true, data: [] });
    expect(calls[0].url).toBe('https://api.test/api/admin/hidden-gems/pending');
  });

  it('guide applications: malformed is ok:false', async () => {
    respond(200, { applications: null });
    expect((await listGuideApplications()).ok).toBe(false);
  });

  it("a person's stamps come from the admin per-user route, and a refusal is ok:false", async () => {
    respond(200, { stamps: [stamp], total: 1 });
    await expect(listUserStamps(person)).resolves.toEqual({ ok: true, data: { stamps: [stamp], total: 1 } });
    expect(calls[0].url).toBe(`https://api.test/api/admin/stamps/users/${person}/stamps`);
    respond(403, { error: 'forbidden', message: 'Admin role required' });
    await expect(listUserStamps(person)).resolves.toMatchObject({ ok: false, denied: true, error: 'Admin role required' });
  });

  it.each([
    { stamps: [{ ...stamp, user_id: stamp.id }], total: 1 },
    { stamps: [null], total: 1 },
    { stamps: [{ ...stamp, is_revoked: null }], total: 1 },
    { stamps: [stamp, stamp], total: 2 },
    { stamps: [], total: 3 },
  ])('refuses unusable stamp results %j', async value => {
    respond(200, value);
    expect((await listUserStamps(person)).ok).toBe(false);
  });

  it('drops stale actions and refuses another operator session during token refresh', async () => {
    respond(200, { restored: true });
    expect((await revokeUserStamp(stamp.id, 'reason', () => false)).ok).toBe(false);
    const token = require('../apiToken.ts').freshToken;
    token.mockImplementationOnce(async () => {
      seedObservedOwnerSession('operator', 'replacement');
      return observedOwnerAccessToken('operator', 'replacement');
    });
    expect((await restoreUserStamp(stamp.id, 'reason', () => true)).ok).toBe(false);
    expect(calls.length).toBe(0);
  });

  it('binds each stamp request to the selected record and sends the reviewed fields', async () => {
    respond(201, { awarded: true, userStampId: stamp.id, reason: 'awarded' });
    expect((await awardStamp(person, ' lisbon ', ' test ', () => true)).ok).toBe(true);
    expect(bodyOf(0)).toEqual({ userId: person, definitionSlug: 'lisbon', reason: 'test' });
    respond(200, { revoked: true, reason: 'revoked' });
    expect((await revokeUserStamp(stamp.id, ' test ', () => true)).ok).toBe(true);
    expect(calls[1].url).toBe(`https://api.test/api/admin/stamps/${stamp.id}/revoke`);
    expect(bodyOf(1)).toEqual({ reason: 'test' });
    respond(200, { restored: true, reason: 'restored' });
    expect((await restoreUserStamp(stamp.id, ' restore ', () => true)).ok).toBe(true);
    expect(calls[2].url).toBe(`https://api.test/api/admin/stamps/${stamp.id}/restore`);
    expect(bodyOf(2)).toEqual({ reason: 'restore' });
  });
});

describe('writes carry exactly what the server contract names', () => {
  it('approve sends result=approved and a trimmed note', async () => {
    respond(200, { ok: true });
    await verifyGem('g1', 'approved', '  looks right ');
    expect(calls[0].init.method).toBe('POST');
    expect(calls[0].url).toBe('https://api.test/api/admin/hidden-gems/g1/verify');
    expect(bodyOf(0)).toEqual({ result: 'approved', notes: 'looks right' });
  });

  it('guide approval sets status=active on the admin route', async () => {
    respond(200, { ok: true });
    await setGuideStatus('u1', 'active');
    expect(calls[0].url).toBe('https://api.test/api/admin/local-guides/u1/status');
    expect(bodyOf(0)).toEqual({ status: 'active' });
  });

  it('a 404 from guide approval is ok:false (no profile is not an approval)', async () => {
    respond(404, { error: 'not_found', message: 'This user has no local guide profile' });
    await expect(setGuideStatus('u1', 'active')).resolves.toEqual({ ok: false, error: 'This user has no local guide profile' });
  });
});

describe('buildPromoteBody', () => {
  const now = new Date('2026-09-29T00:00:00.000Z');
  const base = { zoneId: '', claimType: 'crowd_level', horizonDays: 14, reasoning: 'test city, supervised', assessmentJson: '{"certifiable":false}' };

  it('an empty zone is the zone-less scope, sent as null', () => {
    expect(buildPromoteBody(base, now)).toEqual({
      ok: true,
      body: {
        zoneId: null,
        claimType: 'crowd_level',
        expiresAt: '2026-10-13T00:00:00.000Z',
        evidence: { assessment: { certifiable: false }, reasoning: 'test city, supervised' },
      },
    });
  });

  it('refuses a missing reason, a bad horizon and a non-object assessment', () => {
    expect(buildPromoteBody({ ...base, reasoning: ' ' }, now).ok).toBe(false);
    expect(buildPromoteBody({ ...base, horizonDays: 0 }, now).ok).toBe(false);
    expect(buildPromoteBody({ ...base, horizonDays: Number('x') }, now).ok).toBe(false);
    expect(buildPromoteBody({ ...base, assessmentJson: '[1]' }, now).ok).toBe(false);
    expect(buildPromoteBody({ ...base, assessmentJson: '{' }, now).ok).toBe(false);
    expect(buildPromoteBody({ ...base, claimType: '' }, now).ok).toBe(false);
  });
});

describe('airport form builders', () => {
  const f = { iataCode: 'lis', name: 'Lisbon', city: 'Lisbon', country: 'Portugal', countryCode: 'pt', timezone: '', lat: '38.77', lng: '-9.13', verified: true };

  it('upper-cases codes, parses coordinates, omits an empty timezone', () => {
    expect(buildAirportProfileBody(f)).toEqual({
      ok: true,
      body: { iataCode: 'LIS', name: 'Lisbon', city: 'Lisbon', country: 'Portugal', countryCode: 'PT', lat: 38.77, lng: -9.13, verified: true },
    });
  });

  it('refuses out-of-range or non-numeric coordinates and a bad code', () => {
    expect(buildAirportProfileBody({ ...f, lat: '91' }).ok).toBe(false);
    expect(buildAirportProfileBody({ ...f, lng: 'west' }).ok).toBe(false);
    expect(buildAirportProfileBody({ ...f, lat: '' }).ok).toBe(false);
    expect(buildAirportProfileBody({ ...f, iataCode: 'LISBON' }).ok).toBe(false);
  });

  it('caution zone: default radius 1000, integer 50..50000, needs an airport', () => {
    const z = { iataCode: 'LIS', name: 'Taxi rank', zoneType: 'caution_zone', centerLat: '38.77', centerLng: '-9.13', radiusMeters: '', note: '' };
    const r = buildCautionZoneBody(z);
    expect(r.ok).toBe(true);
    expect(r.body.radiusMeters).toBe(1000);
    expect(buildCautionZoneBody({ ...z, radiusMeters: '10' }).ok).toBe(false);
    expect(buildCautionZoneBody({ ...z, radiusMeters: '100.5' }).ok).toBe(false);
    expect(buildCautionZoneBody({ ...z, iataCode: '' }).ok).toBe(false);
  });
});


it('a failed deletion keeps the warnings the server sent, and only text', async () => {
  const { executeDeletionRequest } = require('../adminConsole.ts');
  const [user, generation, reviewedRequestId] = ['1', '2', '3'].map(n => `${n.repeat(8)}-1111-4111-8111-111111111111`);
  const session = { owner: require('../messagingOwnerRequest.ts').captureMessagingOwnerRequest(), isCurrent: () => true, reviewedRequestId };
  respond(409, { error: 'conflict', message: 'The identity stays', warnings: ['Ask the provider about ref-1', 7, null] });
  await expect(executeDeletionRequest(user, generation, 'Synthetic review', session)).resolves.toMatchObject({ ok: false, error: 'The identity stays', uncertain: false, warnings: ['Ask the provider about ref-1'] });
  respond(409, { error: 'conflict', message: 'The identity stays', warnings: 'not a list' });
  expect((await executeDeletionRequest(user, generation, 'Synthetic review', session)).warnings).toBeUndefined();
});

it('waits for a deletion attempt longer than for another change, because one can take minutes', async () => {
  const api = require('../adminConsole.ts');
  const [user, generation, reviewedRequestId] = ['1', '2', '3'].map(n => `${n.repeat(8)}-1111-4111-8111-111111111111`);
  const session = { owner: require('../messagingOwnerRequest.ts').captureMessagingOwnerRequest(), isCurrent: () => true, reviewedRequestId };
  const timers = jest.spyOn(global, 'setTimeout'), longest = async (run: () => Promise<unknown>) => { timers.mockClear(); await run(); return Math.max(...timers.mock.calls.map(([, ms]) => Number(ms ?? 0))); };
  try {
    respond(409, { error: 'conflict', message: 'The identity stays' });
    expect(await longest(() => api.recoverDeletionRequest(user, generation, 'Synthetic review', session))).toBeLessThanOrEqual(10_000);
    // The server waits 34 seconds before the first removal if the account was still open.
    expect(await longest(() => api.executeDeletionRequest(user, generation, 'Synthetic review', session))).toBeGreaterThanOrEqual(180_000);
  } finally { timers.mockRestore(); }
});

describe('terminal deletion receipt reconciliation', () => {
  const session = () => ({ owner: require('../messagingOwnerRequest.ts').captureMessagingOwnerRequest(), isCurrent: () => true });
  const { reconcileDeletionRequest } = require('../adminConsole.ts');
  it('sends only the stable receipt and reviewed generation/reason', async () => {
    respond(200,{ok:true,completed:true,alreadyCompleted:false,deletionRequestId:'receipt-id',generation:'generation-id'});
    await expect(reconcileDeletionRequest('receipt-id','generation-id','Verify interrupted result',session())).resolves.toEqual({ok:true,data:{completed:true,clean:false}});
    expect(calls[0].url).toBe('https://api.test/api/admin/deletion-requests/receipt-id/reconcile');
    expect(bodyOf(0)).toEqual({generation:'generation-id',reason:'Verify interrupted result'});
  });
  it('refuses malformed success and preserves an unsettled server result', async () => {
    respond(200,{ok:true}); expect((await reconcileDeletionRequest('receipt','generation','Verify result',session())).ok).toBe(false);
    respond(409,{error:'conflict',message:'Deletion remains held'});
    await expect(reconcileDeletionRequest('receipt','generation','Verify result',session())).resolves.toEqual({ok:false,error:'Deletion remains held',denied:false,reason:undefined,uncertain:false});
  });
});

it('retires all four deletion operations when the review closes before dispatch', async () => {
  const api = require('../adminConsole.ts');
  const session = { owner: require('../messagingOwnerRequest.ts').captureMessagingOwnerRequest(), isCurrent: () => false };
  respond(200, {requests:[], ok:true, completed:true, recovered:true, accountStatus:'active'});
  for (const result of await Promise.all([
    api.listDeletionRequests(session),
    api.executeDeletionRequest('user','generation','Synthetic review',session),
    api.recoverDeletionRequest('user','generation','Synthetic review',session),
    api.reconcileDeletionRequest('receipt','generation','Synthetic review',session),
  ])) expect(result.ok).toBe(false);
  expect(calls).toHaveLength(0);
});

describe('reviewed deletion receipts', () => {
  const api = require('../adminConsole.ts');
  const userId = '11111111-1111-4111-8111-111111111111';
  const generation = '22222222-2222-4222-8222-222222222222';
  const deletionRequestId = '33333333-3333-4333-8333-333333333333';
  const session = () => ({ owner: require('../messagingOwnerRequest.ts').captureMessagingOwnerRequest(), isCurrent: () => true, reviewedRequestId: deletionRequestId });
  const reason = 'Synthetic approved request';
  const steps = [
    'erase_account_media_events', 'erase_canonical_account_media', 'erase_account_composer_uploads',
    'erase_derived_memory', 'pseudonymise_layover_events', 'delete_layover_crew_memberships',
    'anonymise_layover_objective_sources', 'delete_layover_sessions', 'erase_sensing_credentials_and_devices',
    'erase_private_map_controls', 'confirm_account_media_empty', 'anonymise_profile',
    'confirm_account_media_before_auth', 'mark_account_state', 'prepare_auth_deletion',
    'auth_delete_user', 'mark_request_completed',
  ].map(step => ({ step, ok: true }));
  const receipt = { ok: true, userId, generation, deletionRequestId, stepCount: steps.length,
    executedAt: '2026-12-17T11:25:00Z', steps, warnings: [] };
  const run = () => api.executeDeletionRequest(userId, generation, reason, session());

  it.each([
    ['negative acknowledgement', {ok:false}], ['missing identity', {userId:undefined}],
    ['wrong person', {userId:deletionRequestId}], ['wrong generation', {generation:userId}],
    ['wrong receipt', {deletionRequestId:userId}], ['no timestamp', {executedAt:null}],
    ['truncated', {steps:steps.slice(0,-1)}], ['missing terminal step', {steps:steps.slice(0,-1),stepCount:steps.length-1}],
    ['duplicate terminal step', {steps:[...steps,steps.at(-1)], stepCount:steps.length+1}],
    ['failed media', {steps:steps.map(s => s.step==='erase_canonical_account_media'?{...s,ok:false}:s)}],
    ['invalid count', {steps:steps.map(s=>({...s,count:-1}))}], ['invalid warnings', {warnings:[null]}],
  ])('withholds success on %s', async (_case, patch) => {
    respond(200, Object.assign({},receipt,patch));
    expect(await run()).toMatchObject({ok:false, uncertain:true});
    expect(calls).toHaveLength(1);
  });

  it('retains the provider response when the durable completion confirmed a lost acknowledgement', async () => {
    const actual = {...receipt,steps:steps.map(s => s.step==='auth_delete_user'?{...s,ok:false}:s)};
    respond(200,actual);
    expect(await run()).toEqual({ok:true,data:{...actual,clean:false}});
  });

  it('refuses an execution without the reviewed receipt before dispatch', async () => {
    const result = await api.executeDeletionRequest(userId, generation, reason, { ...session(), reviewedRequestId: undefined });
    expect(result.ok).toBe(false);
    expect(calls).toHaveLength(0);
  });

  it('keeps best-effort failures visible on an otherwise confirmed receipt', async () => {
    const actual = { ...receipt, steps: [{step: 'delete_devices', ok: false}, ...steps],
      stepCount: steps.length + 1, warnings: ['Device cleanup unconfirmed'] };
    respond(200, actual);
    expect(await run()).toEqual({ok:true,data:{...actual,clean:false}});
  });

  it('says clean only for an empty list of marks', async () => {
    for (const [marks, clean] of [[[], true], [['storage-unconfirmed'], false], [null, false], [undefined, false], ['', false], [{}, false]]) {
      respond(200, {...receipt, marks});
      expect((await run()).data.clean).toBe(clean);
      respond(200, {ok:true,completed:true,alreadyCompleted:true,deletionRequestId,generation,marks});
      expect(await api.reconcileDeletionRequest(deletionRequestId,generation,reason,session())).toEqual({ok:true,data:{completed:true,clean,marks}});
    }
  });

  it('requires the prepared dispatch and a later successful terminal confirmation', async () => {
    for (const name of ['prepare_auth_deletion','mark_request_completed']) {
      respond(200,{...receipt,steps:steps.map(s => s.step === name ? {...s,ok:false}:s)});
      expect(await run()).toMatchObject({ok:false,uncertain:true});
    }
    respond(200,{...receipt,steps:[...steps].reverse()});
    expect(await run()).toMatchObject({ok:false,uncertain:true});
  });

  it('rejects unbound or contradictory recovery and reconciliation results', async () => {
    for (const body of [{ok:false}, {generation:userId}, {deletionRequestId:generation, userId:generation}]) {
      respond(200,{ok:true,completed:true,alreadyCompleted:false,recovered:true,accountStatus:'active',generation,deletionRequestId,userId,...body});
      expect(await api.reconcileDeletionRequest(deletionRequestId,generation,reason,session())).toMatchObject({ok:false,uncertain:true});
      expect(await api.recoverDeletionRequest(userId,generation,reason,session())).toMatchObject({ok:false,uncertain:true});
    }
    respond(200,{ok:true,recovered:true,accountStatus:'deactivated',userId,generation});
    expect((await api.recoverDeletionRequest(userId,generation,reason,session())).ok).toBe(true);
  });

  it('tells a released attempt from a finished deletion, and takes no answer that is both or neither', async () => {
    const released = {ok:true,completed:false,released:true,alreadyReleased:false,deletionRequestId,generation};
    for (const alreadyReleased of [false,true]) {
      respond(200,{...released,alreadyReleased});
      expect(await api.reconcileDeletionRequest(deletionRequestId,generation,reason,session())).toEqual({ok:true,data:{released:true,alreadyReleased}});
    }
    for (const wrong of [{completed:true},{completed:undefined},{released:false},{released:'yes'},{alreadyReleased:undefined},{generation:userId},{deletionRequestId:userId},{ok:false}]) {
      respond(200,{...released,...wrong});
      expect(await api.reconcileDeletionRequest(deletionRequestId,generation,reason,session())).toMatchObject({ok:false,uncertain:true});
    }
  });

  it('takes the offer to release only for an attempt with an account and no dispatch', async () => {
    const row = {id:deletionRequestId,deletion_request_id:deletionRequestId,user_id:userId,status:'executing',
      requested_at:receipt.executedAt,scheduled_at:null,recovery_generation:generation,recovery_verified:true,execution_started_at:receipt.executedAt,can_reconcile:false};
    for (const can_release of [true,false,undefined]) {
      respond(200,{requests:[{...row,can_release}]}); expect((await api.listDeletionRequests(session())).ok).toBe(true);
    }
    for (const wrong of [{status:'failed'},{status:'pending'},{can_reconcile:true},{can_reconcile:true,user_id:null},{can_release:'yes'}]) {
      respond(200,{requests:[{...row,can_release:true,...wrong}]}); expect((await api.listDeletionRequests(session())).ok).toBe(false);
    }
  });

  it('rejects ambiguous queues but keeps separate anonymous terminal receipts', async () => {
    const row = {id:deletionRequestId,deletion_request_id:deletionRequestId,user_id:userId,status:'pending',
      requested_at:receipt.executedAt,scheduled_at:null,recovery_generation:generation,recovery_verified:true,execution_started_at:null,can_reconcile:false};
    const other = {...row,id:generation,deletion_request_id:generation,recovery_generation:userId};
    for (const rows of [[row,row],[row,other],[{...row,id:userId}], [null],
        [row,{...other,user_id:generation,recovery_generation:generation}], [{...row,requested_at:'unknown'}], [{...row,status:'unknown'}],
        [{...row,user_id:null}],[{...row,can_reconcile:true}]]) {
      respond(200,{requests:rows});
      expect((await api.listDeletionRequests(session())).ok).toBe(false);
    }
    const anonymous = [row,other].map(r=>({...r,status:'executing',can_reconcile:true,user_id:null}));
    respond(200,{requests:anonymous});
    expect(await api.listDeletionRequests(session())).toEqual({ok:true,data:anonymous});
    // Only a server that says so has deletion switched off. An older one says nothing, and may delete.
    for (const [said, off] of [[false,true],[true,undefined],[undefined,undefined],['false',undefined],[null,undefined]]) {
      respond(200,{requests:anonymous,deletion_enabled:said});
      expect(await api.listDeletionRequests(session())).toEqual({ok:true,data:anonymous,switchedOff:off});
    }
  });
});
