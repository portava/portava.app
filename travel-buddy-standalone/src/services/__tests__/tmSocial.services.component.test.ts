/**
 * TM-social lane — the client service halves of the lists and actions this lane
 * put on screen (PLAT-F11, PLAT-F14, PLAT-F16, PLAT-F37, PASS-F09, MAP-F08).
 *
 * Each wrapper is pinned against the route contract it calls, and against the
 * one failure shape that matters for it: a failed read is an error (never an
 * empty list / "not saved" / "0 earned"), and a refusal keeps its status so
 * the screen can say which refusal it was.
 *
 * Run with: pnpm test:component
 */
process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';

// NOTE: intentionally exhaustive — the real Supabase client pulls react-native
// native internals that crash under jest-expo.
jest.mock('../../lib/supabase', () => ({ supabase: {}, isSupabaseConfigured: true }));
jest.mock('../apiToken', () => ({
  ...jest.requireActual('../apiToken'),
  freshToken: jest.fn(async () => 'tok'),
}));

const mockLoginCurrent = jest.fn(() => true);
const mockToken = jest.fn(async () => 'tok');
jest.mock('../messagingOwnerRequest.ts', () => ({
  ...jest.requireActual('../messagingOwnerRequest.ts'),
  captureMessagingLogin: () => ({isCurrent:mockLoginCurrent}),
  messagingOwnerToken: () => mockToken(),
}));
const { postNeedHelp } = require('../circle.ts');
const { removeCircleMember } = require('../friends.ts');
const { toSaveStatus, getMySavedProfiles } = require('../saves.ts');
const { getMyStampCollections, getStampCatalog } = require('../stamps.ts');
const { addGemToPlan } = require('../hiddenGems.ts');
const { toProfileTabPage, getProfileTabPage } = require('../profileTabs.ts');
const { gemPlanOutcomeFromError } = require('../../components/gems/GemTripPlanPicker.tsx');

type Call = { url: string; init: RequestInit };
let calls: Call[] = [];
function respond(status: number, body: unknown) {
  (global as any).fetch = jest.fn(async (url: string, init: RequestInit = {}) => {
    calls.push({ url, init });
    return { ok: status >= 200 && status < 300, status, json: async () => body };
  });
}

beforeEach(() => { calls = []; });

describe('MAP-F08 postNeedHelp', () => {
  it('POSTs to the context need-help route and is ok only on acknowledged', async () => {
    respond(200, { acknowledged: true, message: 'x' });
    await expect(postNeedHelp('event', 'ev-1')).resolves.toEqual({ ok: true, data: { acknowledged: true } });
    expect(calls[0].url).toBe('https://api.test/api/circle/contexts/event/ev-1/need-help');
    expect(calls[0].init.method).toBe('POST');
  });
  it('a 429 keeps its status', async () => {
    respond(429, { error: 'rate_limited' });
    await expect(postNeedHelp('trip', 't-1')).resolves.toEqual({ ok: false, error: 'rate_limited', status: 429 });
  });
  it('a 200 without acknowledged is not a success', async () => {
    respond(200, {});
    const r = await postNeedHelp('trip', 't-1');
    expect(r.ok).toBe(false);
  });

  // Review of 352c344f1: from the server's answer to the words on the screen, through the real service.
  const { needHelpFailureCopy } = require('../../components/circle/needHelpCopy.ts');
  const shown = async () => {
    const r = await postNeedHelp('trip', 't-1');
    const copy = needHelpFailureCopy({ reason: r.error, status: r.status }, 'trip');
    return [r.error, copy.title, copy.retry];
  };
  it.each([
    [200, { acknowledged: false, reason: 'no_host' }, ['no_host', 'Alert not sent', false]],
    [200, { acknowledged: false, reason: 'requester_is_host' }, ['requester_is_host', 'Alert not sent', false]],
    [200, { acknowledged: false, reason: 'host_unreachable' }, ['host_unreachable', 'Alert not sent', false]],
    [200, { acknowledged: false, reason: 'not_sent' }, ['not_sent', 'Alert not sent', true]],
    [200, { acknowledged: false, reason: 'delivery_uncertain' }, ['delivery_uncertain', 'Alert status unknown', false]],
    [200, { acknowledged: false }, ['unreadable_answer', 'Alert status unknown', false]],
    // Review of 923fe290f: a 500 of ours may follow a stored alert, unless it is one of the route's two refusals before the host step. (This row pinned "not sent".)
    [500, { error: 'internal' }, ['internal', 'Alert status unknown', false]],
    [500, { error: 'db_error' }, ['db_error', 'Alert not sent', true]],
    [503, { error: 'server_not_configured' }, ['server_not_configured', 'Alert not sent', true]],
    [500, null, ['unreadable_answer', 'Alert status unknown', false]],
    [502, { error: 'bad gateway' }, ['unreadable_answer', 'Alert status unknown', false]],
    [504, null, ['unreadable_answer', 'Alert status unknown', false]],
  ])('a %s answer %j reaches the screen as %j', async (status, body, expected) => {
    respond(status, body);
    await expect(shown()).resolves.toEqual(expected);
  });
  it('the host texts differ by reason', async () => {
    const bodies = ['no_host', 'requester_is_host', 'host_unreachable'].map((reason) => needHelpFailureCopy({ reason, status: 200 }, 'trip').body);
    expect(new Set(bodies).size).toBe(3);
  });
  it('a body that cannot be read, and a request that throws, have an unknown outcome', async () => {
    (global as any).fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => { throw new Error('cut off'); } }));
    await expect(shown()).resolves.toEqual(['unreadable_answer', 'Alert status unknown', false]);
    (global as any).fetch = jest.fn(async () => { throw new Error('connection dropped'); });
    await expect(shown()).resolves.toEqual(['no_answer', 'Alert status unknown', false]);
  });
  it('no answer inside ten seconds: the app stops waiting and says the outcome is unknown', async () => {
    jest.useFakeTimers();
    try {
      (global as any).fetch = jest.fn(() => new Promise(() => {}));
      const pending = shown();
      await jest.advanceTimersByTimeAsync(9_999);
      let settled = false; void pending.then(() => { settled = true; });
      await Promise.resolve();
      expect(settled).toBe(false);
      await jest.advanceTimersByTimeAsync(2);
      await expect(pending).resolves.toEqual(['no_answer', 'Alert status unknown', false]);
    } finally { jest.useRealTimers(); }
  });
});

describe('PLAT-F11 removeCircleMember', () => {
  it('DELETEs /circles/:owner/members/:member', async () => {
    respond(200, { status: 'removed', memberId: 'm-1' });
    const r = await removeCircleMember('o-1', 'm-1');
    expect(r).toEqual({ ok: true, data: { status: 'removed', memberId: 'm-1' } });
    expect(calls[0].url).toBe('https://api.test/api/circles/o-1/members/m-1');
    expect(calls[0].init.method).toBe('DELETE');
  });
  it('a 404 is not_found, a 403 is forbidden — neither is a removal', async () => {
    respond(404, { error: 'not_found' });
    expect((await removeCircleMember('o', 'm')).errorKind).toBe('not_found');
    respond(403, { error: 'forbidden' });
    expect((await removeCircleMember('o', 'm')).errorKind).toBe('forbidden');
  });
});

describe('PLAT-F16 saves', () => {
  it('toSaveStatus reads the route\'s `saved` (the old cast left isSaved undefined)', () => {
    expect(toSaveStatus('u1', { userId: 'u1', saved: true })).toEqual({ userId: 'u1', isSaved: true });
    expect(toSaveStatus('u1', { userId: 'u1', saved: false })).toEqual({ userId: 'u1', isSaved: false });
    expect(toSaveStatus('u1', null)).toEqual({ userId: 'u1', isSaved: false });
  });
  it('getMySavedProfiles maps GET /me/saves', async () => {
    respond(200, { saves: [{ id: 'a', handle: 'ann', name: null, avatarUrl: null, savedAt: '2026-01-01' }] });
    const r = await getMySavedProfiles();
    expect(r).toEqual({ ok: true, data: [{ id: 'a', handle: 'ann', name: null, avatarUrl: null, savedAt: '2026-01-01' }] });
    expect(calls[0].url).toBe('https://api.test/api/me/saves');
  });
  it('a 503 (unreadable blocks) is an error, never an empty list', async () => {
    respond(503, { error: 'degraded_unavailable', message: 'Your block list could not be read' });
    const r = await getMySavedProfiles();
    expect(r.ok).toBe(false);
    expect(r.data).toBeUndefined();
  });
  it('a body without a saves array is an error', async () => {
    respond(200, {});
    expect((await getMySavedProfiles()).ok).toBe(false);
  });
});

describe('PASS-F09 stamp browse', () => {
  it('collections map earned/total', async () => {
    respond(200, { collections: [{ id: 'c1', slug: 's', name: 'Balkans', description: null, iconUrl: null, total: 2, earned: 1, complete: false }] });
    const r = await getMyStampCollections();
    expect(r).toEqual({ ok: true, data: [{ id: 'c1', slug: 's', name: 'Balkans', description: null, iconUrl: null, total: 2, earned: 1, complete: false, items: [] }] }); // an older server sends no items
  });
  it('503 feature_not_available is "disabled", not an outage', async () => {
    respond(503, { error: 'feature_not_available', message: 'Stamp System v2 is not yet enabled.' });
    expect(await getMyStampCollections()).toEqual({ ok: false, disabled: true, message: 'Stamp System v2 is not yet enabled.' });
  });
  it('a db_error is an outage, not "disabled" and not "0 earned"', async () => {
    respond(500, { error: 'db_error', message: 'boom' });
    expect(await getMyStampCollections()).toEqual({ ok: false, disabled: false, message: 'boom' });
  });
  it('catalog maps definitions', async () => {
    respond(200, { definitions: [{ id: 'd1', slug: 'x', name: 'Zagreb', description: null, stamp_type: 'city', category: 'places', rarity: 'common', icon_url: null, city: 'Zagreb', country: 'Croatia' }] });
    const r = await getStampCatalog();
    expect(r.ok && r.data[0]).toMatchObject({ id: 'd1', stampType: 'city', category: 'places', city: 'Zagreb' });
  });
});

describe('PLAT-F37 addGemToPlan', () => {
  it('POSTs the trip id to /hidden-gems/:id/plan', async () => {
    respond(201, { ok: true, planItemId: 'pi-1' });
    await expect(addGemToPlan('g-1', 't-1')).resolves.toEqual({ ok: true, planItemId: 'pi-1' });
    expect(calls[0].url).toBe('https://api.test/api/hidden-gems/g-1/plan');
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ tripId: 't-1' });
  });
  it.each([
    [409, { error: 'duplicate', message: 'This gem is already in your trip plan' }, 'duplicate'],
    [403, { error: 'forbidden', message: 'no' }, 'forbidden'],
    [404, { error: 'not_found', message: 'Trip not found' }, 'not_found'],
    [500, { error: 'db_error', message: 'A database error occurred' }, 'failed'],
  ])('a %s carries its status, so the sheet can tell it apart', async (status, body, outcome) => {
    respond(status as number, body);
    const err = await addGemToPlan('g-1', 't-1').catch((e: unknown) => e);
    expect((err as { status?: number }).status).toBe(status);
    expect(gemPlanOutcomeFromError(err)).toBe(outcome);
  });
});

describe('PLAT-F14 profile tabs', () => {
  it('blocked and unavailable win over items', () => {
    expect(toProfileTabPage(true, 200, { blocked: true, items: [] })).toEqual({ status: 'blocked' });
    expect(toProfileTabPage(true, 200, { unavailable: true, items: [] })).toEqual({ status: 'unavailable' });
  });
  it('an HTTP failure and a body without items are errors, not empty tabs', () => {
    expect(toProfileTabPage(false, 503, { message: 'Your follow relationship could not be read' })).toEqual({ status: 'error', message: 'Your follow relationship could not be read' });
    expect(toProfileTabPage(true, 200, {})).toEqual({ status: 'error', message: 'Unexpected response' });
  });
  it('a page carries its cursor', () => {
    expect(toProfileTabPage(true, 200, { items: [{ id: 'p' }], nextCursor: 'c' })).toEqual({ status: 'ok', items: [{ id: 'p' }], nextCursor: 'c' });
  });
  it('getProfileTabPage strips @ and sends the cursor', async () => {
    respond(200, { items: [], nextCursor: null });
    await getProfileTabPage('circles', '@ann', 'cur');
    expect(calls[0].url).toBe('https://api.test/api/users/ann/circles?limit=20&cursor=cur');
  });
});

describe('Circle host alerts and sign-in failures', () => {
  const refused = {ok:false,status:503,json:async () => ({
    error:'degraded_unavailable',reason:'sign_in_unchecked',retryable:true,
  })};
  beforeEach(() => { jest.useFakeTimers(); mockLoginCurrent.mockReturnValue(true); });
  afterEach(() => { jest.useRealTimers(); mockLoginCurrent.mockReturnValue(true); });

  it('retries only an explicit refusal before the host step', async () => {
    const send = jest.fn().mockResolvedValueOnce(refused)
      .mockResolvedValueOnce({ok:true,status:200,json:async () => ({acknowledged:true})});
    global.fetch = send;
    const result = postNeedHelp('trip','t-1','please call');
    await jest.advanceTimersByTimeAsync(500);
    expect(await result).toEqual({ok:true,data:{acknowledged:true}});
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[0][1].body).toBe(send.mock.calls[1][1].body);
  });

  it('does not dispatch after the sign-in deadline', async () => {
    let finish!: (token:string) => void;
    mockToken.mockReturnValueOnce(new Promise<string>(done => { finish = done; }));
    global.fetch = jest.fn();
    const result = postNeedHelp('trip','t-1');
    await jest.advanceTimersByTimeAsync(10001);
    expect(await result).toEqual({ok:false,error:'sign_in_unchecked'});
    finish('tok');
    await jest.advanceTimersByTimeAsync(1);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('cancels the retry if sign-in changed', async () => {
    global.fetch = jest.fn().mockResolvedValue(refused);
    const result = postNeedHelp('trip','t-1');
    await jest.advanceTimersByTimeAsync(100);
    mockLoginCurrent.mockReturnValue(false);
    await jest.advanceTimersByTimeAsync(500);
    expect(await result).toEqual({ok:false,error:'sign_in_unchecked'});
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it('does not replay an ambiguous failure', async () => {
    respond(503,{error:'degraded_unavailable',retryable:true});
    const result = postNeedHelp('trip','t-1');
    await jest.advanceTimersByTimeAsync(10000);
    expect(await result).toMatchObject({ok:false,status:503});
    expect(calls).toHaveLength(1);
  });
});
