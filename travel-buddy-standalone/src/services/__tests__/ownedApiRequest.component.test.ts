import { getCrewCall, getEventRoom, joinCall, endCall, startGroupCall, getActiveCall, leaveCall, removeParticipant, setParticipantRole } from '../calls.ts';
// NOTE: SDK transport only; real observer, token checks and HTTP implementation run.
jest.mock('../../lib/supabase.ts', () => {
  const listeners = new Set();
  return { isSupabaseConfigured: true, supabase: { auth: { listeners, onAuthStateChange: (listener: unknown) => { listeners.add(listener); return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } }; } } } };
});
import { addComment, editComment, deleteComment, likeComment } from '../postEngagement.ts';
import { readLiveComments, readLiveReplies } from '../commentActivity.ts';
import { acceptRequest, declineRequest, cancelRequest } from '../requests.ts';
import { acceptTripInvite, declineTripInvite, getPendingTripInvites, updateTrip } from '../trips.ts';
import { acceptTripInvite as acceptFromFriends } from '../friends.ts';
import { act, renderHook, waitFor } from '@testing-library/react-native';
import { usePendingTripInvites } from '../../hooks/useBackend.ts';
import { rsvpEvent, acceptWaitlistOffer, deleteDraft, listEvents, readEventBookmarks, saveEvent, selfCheckIn, unsaveEvent } from '../events.ts';
import { blockUser } from '../blocks.ts';
import { deleteMessage, editThreadMessage, getSavedMessages, getUnreadCounts, leaveThread, openDirectThread, retryTranslation } from '../messaging.ts';
import { sendTypedMessage } from '../../features/telegraph/kinds/kindsApi.ts';
import { postQuickState } from '../../features/telegraph/coordination/coordinationApi.ts';
import { fetchOwnedApi, requestNotSent } from '../ownedApiRequest.ts';
import { signInMissing } from '../signInMissing.ts';
import { fetchSharedContext } from '../../features/telegraph/sharedContext/api.ts';
import { askConversation, searchTelegraph } from '../../features/telegraph/services/telegraphSearch.ts';
import { fetchRecap, saveMessageAsMemoryDraft } from '../../features/telegraph/memory/memoryApi.ts';
import { resolveShareProjections } from '../../features/telegraph/sharing/shareApi.ts';
import { captureMessagingOwnerRequest } from '../messagingOwnerRequest.ts';
import { _setTestSupabase, _resetTestSupabase } from '../apiToken.ts';
import { seedObservedOwnerSession, disposeObservedOwnerSession, observedOwnerAccessToken, emitObservedAuthEvent, observedOwnerSession } from './observedOwnerSessionFixture.ts';
import { openDiscoveryLease, setDiscoveryViewerFromSession } from '../discoveryViewerScope.ts';
import { createPlanItem, fetchPlanEditableTrips } from '../../features/trips/planning/tripPlan.ts';
import { createRoutePlan } from '../routePlan.ts';
import { inviteToSharedMoment } from '../sharedMoments.ts';
const realFetch = globalThis.fetch;
const realBase = process.env.EXPO_PUBLIC_API_BASE_URL;
const token = observedOwnerAccessToken('owner-a', 'session-a');
const tokenReply = () => ({ data: { session: { access_token: token, expires_at: Math.floor(Date.now() / 1000) + 3600 } } });
function sdk(getSession: () => Promise<unknown> = async () => tokenReply()) { _setTestSupabase({ auth: { getSession } } as any); }
function deferred<T>() { let resolve!: (value: T) => void; return { promise: new Promise<T>(done => { resolve = done; }), resolve: (value: T) => resolve(value) }; }
const fetchMock = jest.fn();
beforeEach(() => {
  setDiscoveryViewerFromSession('owner-a'); seedObservedOwnerSession('owner-a', 'session-a'); sdk();
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  fetchMock.mockReset(); fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({ ok: true }) }); globalThis.fetch = fetchMock;
});
afterEach(() => { disposeObservedOwnerSession(); setDiscoveryViewerFromSession(null); _resetTestSupabase(); jest.useRealTimers(); globalThis.fetch = realFetch; if (realBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = realBase; });

for (const name of ['account', 'session'] as const) {
  it(`refuses token acquisition that crosses a ${name} change`, async () => {
    const pending = deferred<unknown>(); sdk(() => pending.promise);
    const result = fetchOwnedApi('/api/route-plans', { method: 'POST', body: {} }).catch(() => null);
    emitObservedAuthEvent('SIGNED_IN', observedOwnerSession(name === 'account' ? 'owner-b' : 'owner-a', 'session-b'));
    pending.resolve(tokenReply());
    expect(await result).toBeNull(); expect(fetchMock).not.toHaveBeenCalled();
  });
}
it('a token that cannot be had ends this request only, and one of another login ends the owner too', async () => {
  const owner = captureMessagingOwnerRequest()!;
  const send = () => fetchOwnedApi('/api/route-plans', { owner, method: 'POST', body: {} });
  for (const none of [async () => ({ data: { session: null } }), async () => { throw new Error('offline'); }]) {
    sdk(none);
    expect(requestNotSent(await send().catch(error => error))).toBe(true);
    expect(owner.isCurrent()).toBe(true);
  }
  sdk(); expect((await send()).ok).toBe(true); expect(fetchMock).toHaveBeenCalledTimes(1);

  const other = observedOwnerAccessToken('owner-b', 'session-b');
  sdk(async () => ({ data: { session: { access_token: other, expires_at: Math.floor(Date.now() / 1000) + 3600 } } }));
  expect(requestNotSent(await send().catch(error => error))).toBe(true);
  expect(owner.isCurrent()).toBe(false); expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('only a missing token is marked as a missing sign-in', async () => {
  const send = (options = {}) => fetchOwnedApi('/api/route-plans', { method: 'POST', body: {}, ...options }).catch(error => error);
  sdk(async () => ({ data: { session: null } }));
  expect(signInMissing(await send())).toBe(true);
  sdk();
  expect(signInMissing(await send({ mayLeave: () => false }))).toBe(false);
  expect(signInMissing(await send({ isCurrent: () => false }))).toBe(false);
  fetchMock.mockRejectedValue(new TypeError('Network request failed'));
  expect(signInMissing(await send())).toBe(false);
});

it('a chat screen names a missing sign-in as the reason, not the connection', async () => {
  const owner = captureMessagingOwnerRequest()!;
  sdk(async () => ({ data: { session: null } }));
  const answers: Record<string, any> = {
    context: await fetchSharedContext('t1'), search: await searchTelegraph('ferry' as any), ask: await askConversation('t1', 'when?'),
    recap: await fetchRecap('t1'), projections: await resolveShareProjections('t1', [{ kind: 'EVENT', id: 'e1' }] as any),
    notice: await sendTypedMessage('t1', 'DECISION' as any, { question: 'Ferry?' }), saved: await getSavedMessages(),
  };
  const reason = ({ error, code }: any) => error ?? code;
  const { notice, ...reads } = answers;
  expect(reason(notice)).toBe('unauthenticated');
  for (const [name, a] of Object.entries(reads)) expect([name, reason(a)]).toEqual([name, 'sign_in_unchecked']); // never the word of a refusal
  expect(answers.recap.message).toBe('We could not check your sign-in, so nothing was loaded. Try again.');
  expect(fetchMock).not.toHaveBeenCalled(); expect(owner.isCurrent()).toBe(true);
});

it('a change without a token says that nothing was changed, and the owner of a poll outlives a read without one', async () => {
  const owner = captureMessagingOwnerRequest()!;
  sdk(async () => ({ data: { session: null } }));
  const unchecked = 'We could not check your sign-in, so nothing was changed. Try again.';
  for (const change of [() => deleteMessage('m1'), () => leaveThread('t1'), () => openDirectThread('u2'), () => retryTranslation('m1', 'owner-a')]) {
    expect(await change()).toEqual({ ok: false, data: null, errorKind: 'sign_in_unchecked', message: unchecked });
  }
  expect(await editThreadMessage('t1', 'm1', 'new')).toEqual({ ok: false, data: null, code: 'sign_in_unchecked', message: unchecked });
  expect(await saveMessageAsMemoryDraft('m1')).toEqual({ ok: false, error: 'sign_in_unchecked', message: unchecked });
  expect(await getUnreadCounts(owner)).toMatchObject({ ok: false, errorKind: 'sign_in_unchecked' });
  expect(owner.isCurrent()).toBe(true); expect(fetchMock).not.toHaveBeenCalled();
  // A token of another login is no missing token: it ends the owner, and stays a refusal.
  sdk(async () => ({ data: { session: { access_token: observedOwnerAccessToken('owner-b', 'session-b'), expires_at: Math.floor(Date.now() / 1000) + 3600 } } }));
  expect(await getUnreadCounts(owner)).toEqual({ ok: false, data: null, errorKind: 'unauthenticated' });
  expect(owner.isCurrent()).toBe(false); expect(fetchMock).not.toHaveBeenCalled();
});

it('an edit that had left the phone when the token was lost is not said to be undone', async () => {
  fetchMock.mockImplementation(async () => {
    sdk(async () => ({ data: { session: null } })); setDiscoveryViewerFromSession(null); // another request found no token
    return { ok: true, status: 200, json: async () => ({ id: 'm1', body: 'new' }) };
  });
  expect(await editThreadMessage('t1', 'm1', 'new')).toEqual({ ok: false, data: null, code: 'sign_in_unchecked' });
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it.each(['block', 'leave'])('stops a conversation %s if login changes during token lookup', async action => {
  const pending = deferred<unknown>();
  sdk(() => pending.promise);
  const attempt = action === 'block' ? blockUser('other') : leaveThread('thread');
  emitObservedAuthEvent('SIGNED_IN', observedOwnerSession('owner-b', 'session-b'));
  pending.resolve(tokenReply());
  expect((await attempt).ok).toBe(false);
  expect(fetchMock).not.toHaveBeenCalled();
});

it.each(['block', 'leave'])('accepts a conversation %s for the same signed-in owner', async action => {
  if (action === 'block') fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({
    blocked: true, userId: 'other', cleanup: { complete: false, residual: ['thread'] },
  }) });
  const result = action === 'block' ? await blockUser('other') : await leaveThread('thread');
  expect(result.ok).toBe(true);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(fetchMock.mock.calls[0][0]).toBe('https://api.test/api/' +
    (action === 'block' ? 'users/other/block' : 'threads/thread/leave'));
});

it.each([{ blocked: true, userId: 'stranger' }, { blocked: false, userId: 'other' }, { ok: true }])(
  'refuses to report a block with the wrong receipt %p', async body => {
    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => body });
    expect((await blockUser('other')).ok).toBe(false);
  });

it('does not report departure from an indeterminate response', async () => {
  fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({ ok: false }) });
  expect(await leaveThread('thread')).toMatchObject({ ok: false, unconfirmed: true });
});

it('sends only the changed title and requires an acknowledgement for the edited trip', async () => {
  const target = { viewerId:'owner-a', isCurrent: () => true };
  const reply = (id:string) => ({ ok:true, status:200, json: async () => ({ id, title:'Lisboa', owner_id:'owner-a' }) });
  fetchMock.mockResolvedValueOnce(reply('trip-a')).mockResolvedValueOnce(reply('trip-b'));
  expect((await updateTrip('trip-a', { title:'Lisboa' }, target))?.id).toBe('trip-a');
  expect(JSON.parse(fetchMock.mock.calls[0]![1].body)).toEqual({ title:'Lisboa' });
  expect(await updateTrip('trip-a', { title:'Lisboa' }, target)).toBeNull();
});
it.each<[Parameters<typeof updateTrip>[1], string]>([
  [{ startDate: null, endDate: null }, '{"startDate":null,"endDate":null}'],
  [{ startDate: '2027-01-10', endDate: null }, '{"startDate":"2027-01-10","endDate":null}'],
  [{ title: 'Lisboa' }, '{"title":"Lisboa"}'],
])('an editor save puts cleared trip dates on the wire as null and omits untouched ones: %j', async (patch, wire) => {
  fetchMock.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ id: 'trip-a', title: 'Lisboa', owner_id: 'owner-a', start_date: patch.startDate ?? null, end_date: null }) });
  const saved = await updateTrip('trip-a', patch, { viewerId: 'owner-a' });
  expect(fetchMock.mock.calls[0]![1]).toMatchObject({ method: 'PATCH', body: wire });
  expect(saved).toMatchObject({ startDate: patch.startDate ?? null, endDate: null });
});
it('a refused clear is not reported as saved, and the retry sends the same nulls', async () => {
  const clear = { startDate: null, endDate: null };
  fetchMock.mockResolvedValueOnce({ ok: false, status: 503, json: async () => ({}) })
    .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ id: 'trip-a', owner_id: 'owner-a', start_date: null, end_date: null }) });
  expect(await updateTrip('trip-a', clear, { viewerId: 'owner-a' })).toBeNull();
  expect((await updateTrip('trip-a', clear, { viewerId: 'owner-a' }))?.id).toBe('trip-a');
  expect(fetchMock.mock.calls.map(call => JSON.parse(call[1].body))).toEqual([clear, clear]);
});
it('refuses editor saves for a different viewer or retired form, including changes during refresh', async () => {
  const patch = { title:'Owner draft' };
  await expect(updateTrip('trip-a', patch, { viewerId:'owner-b' })).resolves.toBeNull();
  await expect(updateTrip('trip-a', patch, { viewerId:'owner-a', isCurrent: () => false })).resolves.toBeNull();
  const pending = deferred<unknown>();
  sdk(() => pending.promise);
  const saving = updateTrip('trip-a', patch, { viewerId:'owner-a' }).catch(() => null);
  emitObservedAuthEvent('SIGNED_IN', observedOwnerSession('owner-a', 'session-b'));
  pending.resolve(tokenReply());
  expect(await saving).toBeNull();
  expect(fetchMock).not.toHaveBeenCalled();
});
it('rejects response decoding after session replacement', async () => {
  const pending = deferred<unknown>(); fetchMock.mockResolvedValue({ ok: true, status: 200, json: () => pending.promise });
  const response = await fetchOwnedApi('/api/test'); const result = response.json().catch(() => null);
  emitObservedAuthEvent('SIGNED_IN', observedOwnerSession('owner-a', 'other-session')); pending.resolve({ secret: true });
  expect(await result).toBeNull();
});
for (const phase of ['token', 'headers', 'body'] as const) {
  it(`bounds a stalled ${phase} to the same ten-second request deadline, and names a time-out in a way no language changes`, async () => {
    jest.useFakeTimers();
    if (phase === 'token') sdk(() => new Promise(() => {}));
    if (phase === 'headers') fetchMock.mockImplementation(() => new Promise(() => {}));
    if (phase === 'body') fetchMock.mockResolvedValue({ ok: true, status: 200, json: () => new Promise(() => {}) });
    const result = fetchOwnedApi('/api/test').then(response => response.json()).catch((error: Error) => error.name);
    await jest.advanceTimersByTimeAsync(10001);
    expect(await result).toBe('TimeoutError');
    if (phase !== 'token') expect(fetchMock.mock.lastCall[1].signal.aborted).toBe(true);
  });
}
it('cancels even when the fetch implementation ignores AbortSignal', async () => {
  fetchMock.mockImplementation(() => new Promise(() => {}));
  const controller = new AbortController(); const result = fetchOwnedApi('/api/test', { signal: controller.signal }).catch(() => null);
  for (let i = 0; i < 10; i++) await Promise.resolve();
  controller.abort(); expect(await result).toBeNull();
});
it('pins credentials to the configured HTTPS origin and refuses redirects', async () => {
  process.env.EXPO_PUBLIC_API_BASE_URL = 'http://api.test';
  await expect(fetchOwnedApi('/api/test')).rejects.toThrow(); expect(fetchMock).not.toHaveBeenCalled();
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  fetchMock.mockResolvedValue({ ok: true, status: 200, redirected: true, url: 'https://other.test/api/test' });
  await expect(fetchOwnedApi('/api/test')).rejects.toThrow('redirected');
  expect(fetchMock.mock.lastCall[1]).toMatchObject({ redirect: 'error', credentials: 'omit', headers: { Authorization: `Bearer ${token}` } });
});
it('refuses a retired panel before dispatch', async () => {
  await expect(fetchOwnedApi('/api/test', { isCurrent: () => false })).rejects.toThrow(); expect(fetchMock).not.toHaveBeenCalled();
});
it('carries the initiating owner across every Media-to-Trip and invitation executor', async () => {
  const owner = captureMessagingOwnerRequest()!;
  emitObservedAuthEvent('SIGNED_IN', observedOwnerSession('owner-b', 'session-b'));
  await expect(fetchPlanEditableTrips({ owner })).rejects.toThrow();
  await expect(createPlanItem('trip-a', { title: 'Stop' }, { owner })).rejects.toThrow();
  await expect(createRoutePlan({ title: 'Route', routeStyle: 'custom', stops: [] }, { owner })).rejects.toThrow();
  expect(await inviteToSharedMoment('moment-a', 'person-a', null, { owner })).toBe(false);
  expect(fetchMock).not.toHaveBeenCalled();
});
it('treats malformed plan acceptance as unconfirmed rather than successful', async () => {
  fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({}) });
  await expect(createPlanItem('trip-a', { title: 'Stop' })).rejects.toThrow('confirm');
});

for (const write of [
  () => addComment('post', 'private draft'), () => editComment('post', 'comment', 'edited draft'),
  () => deleteComment('post', 'comment'), () => likeComment('post', 'comment'),
]) {
  it('refuses a comment mutation if token acquisition crosses to another account', async () => {
    const pending = deferred<unknown>(); sdk(() => pending.promise);
    const result = write();
    emitObservedAuthEvent('SIGNED_IN', observedOwnerSession('owner-b', 'session-b'));
    pending.resolve(tokenReply());
    expect(await result).toBeNull(); expect(fetchMock).not.toHaveBeenCalled();
  });
}
it('preserves comments-disabled refusal and accepted write contracts', async () => {
  fetchMock.mockResolvedValueOnce({ok: false, status: 403, json: async () => ({error: 'comments_disabled', message: 'Disabled'})});
  expect(await addComment('post', 'draft')).toEqual({error: 'comments_disabled'});
  const comment = {id: 'comment', body: 'accepted'};
  fetchMock.mockResolvedValueOnce({ok: true, status: 200, json: async () => ({ok: true, comment, commentCount: 2})});
  expect(await addComment('post', 'accepted')).toMatchObject({comment, commentCount: 2});
  expect(JSON.parse(fetchMock.mock.lastCall[1].body)).toEqual({body: 'accepted'});
});
const commentRow = {id: 'comment', body: 'readable', createdAt: '2026-11-12T00:00:00Z', updatedAt: null,
  author: {id: 'owner-a', handle: '@owner', name: 'Owner', avatarUrl: null}, canDelete: true};
for (const target of ['comments', 'replies'] as const) {
  const read = () => target === 'comments' ? readLiveComments('post', {}) : readLiveReplies('post', 'comment', {});
  it(`decodes checked ${target} and keeps empty success distinct from malformed/network/refused reads`, async () => {
    for (const rows of [[commentRow], []]) {
      fetchMock.mockResolvedValueOnce({ok: true, status: 200, json: async () => ({ok: true, [target]: rows})});
      expect(await read()).toEqual({ok: true, [target]: rows});
    }
    fetchMock.mockResolvedValueOnce({ok: true, status: 200, json: async () => ({ok: true, [target]: [{...commentRow, author: {...commentRow.author, name: null, handle: null}}]})});
    expect(await read()).toEqual({ok: true, [target]: [{...commentRow, author: {...commentRow.author, name: '', handle: ''}}]});
    for (const data of [{}, {[target]: [{id: 'bad'}]}, {ok: false, [target]: []}]) {
      fetchMock.mockResolvedValueOnce({ok: true, status: 200, json: async () => data});
      expect(await read()).toEqual({ok: false, denied: false});
    }
    fetchMock.mockRejectedValueOnce(new Error('network failed'));
    expect(await read()).toEqual({ok: false, denied: false});
    for (const status of [401, 403, 404, 410, 500]) {
      fetchMock.mockResolvedValueOnce({ok: false, status, json: async () => ({})});
      expect(await read()).toEqual({ok: false, denied: status !== 500});
    }
  });
  it(`refuses ${target} decoded after its post panel closes`, async () => {
    let active = true; const body = deferred<unknown>();
    fetchMock.mockResolvedValueOnce({ok: true, status: 200, json: () => body.promise});
    const pending = target === 'comments' ? readLiveComments('post', {isCurrent: () => active}) : readLiveReplies('post', 'comment', {isCurrent: () => active});
    for (let i = 0; i < 20; i++) await Promise.resolve();
    active = false; body.resolve({ok: true, [target]: [commentRow]});
    expect(await pending).toEqual({ok: false, denied: false});
  });
}


describe('recovering trip invitation responses', () => {
  const rev='a'.repeat(64);
  const reply=(data:unknown,status=200)=>({ok:status===200,status,json:async()=>data});
  const headers=()=>fetchMock.mock.lastCall[1].headers;
  it('uses the same reviewed key after losing a response and moving between screens',async()=>{
    fetchMock.mockRejectedValueOnce(new Error('Network request failed'));
    const lost=await acceptRequest('trip_invite','trip',{invitationRevision:rev});
    expect(lost.ok).toBe(false);
    const key=headers()['Idempotency-Key'];
    expect(key).toBe('invitation-accept-'+rev);
    expect(headers()['X-Trip-Invitation-Revision']).toBe(rev);
    const accepted=reply({tripId:'trip',status:'accepted',role:'member'});
    fetchMock.mockResolvedValue(accepted);
    await acceptTripInvite('trip',rev);
    expect(headers()['Idempotency-Key']).toBe(key);
    expect((await acceptFromFriends('trip',rev)).ok).toBe(true);
    expect(headers()['Idempotency-Key']).toBe(key);
    await acceptTripInvite('trip','b'.repeat(64));
    expect(headers()['Idempotency-Key']).not.toBe(key);
    fetchMock.mockResolvedValue(reply({tripId:'trip',status:'declined'}));
    await declineTripInvite('trip',rev);
    const decline=headers()['Idempotency-Key'];
    expect(decline).not.toBe(key);
    expect((await declineRequest('trip_invite','trip',{invitationRevision:rev})).ok).toBe(true);
    expect(headers()['Idempotency-Key']).toBe(decline);
    expect(fetchMock).toHaveBeenCalledTimes(6);
  });
  it('requires an exact acknowledgement and preserves the expired invitation signal',async()=>{
    fetchMock.mockResolvedValue(reply({tripId:'other',status:'accepted',role:'member'}));
    await expect(acceptTripInvite('trip',rev)).rejects.toThrow('confirm');
    fetchMock.mockResolvedValue(reply({tripId:'trip',status:'accepted',role:'member'}));
    expect((await acceptRequest('trip_invite','trip',{invitationRevision:rev})).ok).toBe(false);
    const cancel=()=>cancelRequest('trip_invite','trip',{inviteeId:'guest',invitationRevision:rev});
    fetchMock.mockResolvedValue(reply({tripId:'trip',status:'cancelled',inviteeId:'other'}));
    expect((await cancel()).ok).toBe(false);
    fetchMock.mockResolvedValue(reply({tripId:'trip',status:'cancelled',inviteeId:'guest'}));
    expect((await cancel()).ok).toBe(true);
    expect(headers()['Idempotency-Key']).toBe('invitation-cancel-'+rev);
    expect(JSON.parse(fetchMock.mock.lastCall[1].body)).toEqual({inviteeId:'guest'});
    expect((await cancelRequest('trip_invite','trip|guest',{invitationRevision:rev})).ok).toBe(true);
    expect(fetchMock.mock.lastCall[0]).toBe('https://api.test/api/me/requests/trip_invite/trip/cancel');
    const count=fetchMock.mock.calls.length;
    for (const id of ['trip|other','trip|','trip|guest|other']) {
      expect((await cancelRequest('trip_invite',id,{inviteeId:'guest',invitationRevision:rev})).ok).toBe(false);
    }
    expect(fetchMock).toHaveBeenCalledTimes(count);
    fetchMock.mockResolvedValue(reply({error:'gone'},410));
    await expect(acceptTripInvite('trip',rev)).rejects.toMatchObject({code:'gone'});
  });
  it('does not start a stale request or publish a pending response after account replacement',async()=>{
    await expect(acceptTripInvite('trip',rev,()=>false)).rejects.toThrow();
    await expect(acceptTripInvite('trip','bad')).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
    const decoding=deferred<void>();
    const pending=deferred<unknown>();
    fetchMock.mockResolvedValue({ok:true,status:200,json:()=>{decoding.resolve();return pending.promise;}});
    const accept=acceptTripInvite('trip',rev).then(()=>true,()=>false);
    await decoding.promise;
    emitObservedAuthEvent('SIGNED_IN', observedOwnerSession('owner-b','session-b'));
    pending.resolve({tripId:'trip',status:'accepted',role:'member'});
    expect(await accept).toBe(false);
  });
  it('discards a delayed invitation list after a same-account session replacement',async()=>{
    const pending=deferred<unknown>();
    const decoding=deferred<void>();
    fetchMock.mockResolvedValue({ok:true,status:200,json:()=>{decoding.resolve();return pending.promise;}});
    const list=getPendingTripInvites().catch(()=>null);
    await decoding.promise;
    emitObservedAuthEvent('SIGNED_IN',observedOwnerSession('owner-a','session-b'));
    pending.resolve({invites:[{tripId:'private'}]});
    expect(await list).toBeNull();
  });
});


it('keeps the latest trip invitation list and clears it on session change',async()=>{
  const first=deferred<void>();
  const prior=deferred<unknown>();
  fetchMock.mockResolvedValueOnce({ok:true,status:200,json:()=>{first.resolve();return prior.promise;}});
  const view=await renderHook(()=>usePendingTripInvites());
  await first.promise;
  fetchMock.mockResolvedValueOnce({ok:true,status:200,json:async()=>({invites:[{tripId:'replacement'}]})});
  await act(async()=>{await view.result.current.reload();});
  const snapshot=view.result.current;
  expect(snapshot.invites.map(i=>i.tripId)).toEqual(['replacement']);
  await act(async()=>{prior.resolve({invites:[{tripId:'old'}]});});
  expect(view.result.current.invites.map(i=>i.tripId)).toEqual(['replacement']);
  await act(async()=>{emitObservedAuthEvent('SIGNED_OUT',null);});
  await waitFor(()=>expect(view.result.current.invites).toEqual([]));
  expect(snapshot.isCurrent()).toBe(false);
  await view.unmount();
});

describe('one invitation list for every open screen (19.B5)', () => {
  const list = (...ids: string[]) => ({ ok: true, status: 200, json: async () => ({ invites: ids.map(tripId => ({ tripId })) }) });
  const shown = (view: { result: { current: ReturnType<typeof usePendingTripInvites> } }) => view.result.current.invites.map(i => i.tripId);
  const reads = () => fetchMock.mock.calls.filter(([url]) => url === 'https://api.test/api/me/trip-invites/pending').length;
  async function twoScreens() {
    fetchMock.mockResolvedValueOnce(list('a', 'b')).mockResolvedValueOnce(list('a', 'b'));
    const badge = await renderHook(() => usePendingTripInvites()), trips = await renderHook(() => usePendingTripInvites());
    await waitFor(() => { expect(shown(badge)).toEqual(['a', 'b']); expect(shown(trips)).toEqual(['a', 'b']); });
    fetchMock.mockClear();
    return { badge, trips };
  }

  it.each([
    ['Trips', () => acceptTripInvite('a'), { tripId: 'a', status: 'accepted', role: 'member' }],
    ['Requests', () => declineRequest('trip_invite', 'a'), { tripId: 'a', status: 'declined' }],
    ['Friends', () => acceptFromFriends('a'), { tripId: 'a', status: 'accepted', role: 'member' }],
  ])('an answer from %s updates every open screen with one read', async (_screen, answer, receipt) => {
    const { badge, trips } = await twoScreens();
    fetchMock.mockResolvedValueOnce({ ok: true, status: 200, json: async () => receipt }).mockResolvedValueOnce(list('b'));
    await act(async () => { await answer(); });
    await waitFor(() => { expect(shown(badge)).toEqual(['b']); expect(shown(trips)).toEqual(['b']); });
    expect(reads()).toBe(1);
    await badge.unmount(); await trips.unmount();
  });

  it('a refused answer also refreshes the list, and a cancelled outgoing invitation does not', async () => {
    const { badge, trips } = await twoScreens();
    fetchMock.mockResolvedValueOnce({ ok: false, status: 410, json: async () => ({ error: 'gone' }) }).mockResolvedValueOnce(list('b'));
    await act(async () => { await acceptTripInvite('a').catch(() => {}); });
    await waitFor(() => expect(shown(trips)).toEqual(['b']));
    fetchMock.mockClear();
    fetchMock.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ tripId: 'mine', status: 'cancelled', inviteeId: 'guest' }) });
    await act(async () => { expect((await cancelRequest('trip_invite', 'mine|guest')).ok).toBe(true); });
    expect(reads()).toBe(0);
    await badge.unmount(); await trips.unmount();
  });

  it('a list read on one screen reaches the others, but an older reply never replaces a newer one', async () => {
    const { badge, trips } = await twoScreens();
    const slow = deferred<unknown>();
    fetchMock.mockResolvedValueOnce({ ok: true, status: 200, json: () => slow.promise });
    let older!: Promise<void>;
    await act(async () => { older = badge.result.current.reload(); });
    await waitFor(() => expect(reads()).toBe(1));
    fetchMock.mockResolvedValueOnce(list('c'));
    await act(async () => { await trips.result.current.reload(); });
    expect(shown(badge)).toEqual(['c']);
    expect(badge.result.current.loading).toBe(false);
    await act(async () => { slow.resolve({ invites: [{ tripId: 'a' }] }); await older; });
    expect([shown(badge), shown(trips)]).toEqual([['c'], ['c']]);
    await badge.unmount(); await trips.unmount();
  });

  it('nothing is read or shown for a screen that has closed or an account that has changed', async () => {
    const { badge, trips } = await twoScreens();
    await badge.unmount();
    const reply = deferred<unknown>();
    fetchMock.mockResolvedValueOnce({ ok: true, status: 200, json: () => reply.promise });
    await act(async () => { void trips.result.current.reload(); });
    await act(async () => { emitObservedAuthEvent('SIGNED_OUT', null); reply.resolve({ invites: [{ tripId: 'late' }] }); });
    await waitFor(() => expect(shown(trips)).toEqual([]));
    await trips.unmount();
  });
});

it('binds event saves, removal and draft discard to the initiating session and confirmed response', async () => {
  const context = { owner: captureMessagingOwnerRequest()! };
  const updated = '2026-10-01T12:30:00.123456Z';
  expect((await deleteDraft('one', updated, context)).ok).toBe(true);
  expect(fetchMock).toHaveBeenCalledWith('https://api.test/api/events/drafts/one', expect.objectContaining({
    method: 'DELETE', cache: 'no-store', headers: expect.objectContaining({ 'x-event-draft-revision': updated }),
  }));
  fetchMock.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({}) });
  expect((await deleteDraft('one', updated, context)).ok).toBe(false);
  expect((await saveEvent('market', undefined, context)).ok).toBe(true);
  expect((await unsaveEvent('market', context)).ok).toBe(true);
  emitObservedAuthEvent('SIGNED_IN', observedOwnerSession('owner-a','session-b'));
  expect((await deleteDraft('one', updated, context)).ok).toBe(false);
  expect((await saveEvent('market', undefined, context)).ok).toBe(false);
  expect((await unsaveEvent('market', context)).ok).toBe(false);
  expect(fetchMock).toHaveBeenCalledTimes(4);
});

it('nearby pagination cannot resend coordinates after a session change during decoding', async () => {
  const owner = captureMessagingOwnerRequest()!;
  fetchMock.mockResolvedValueOnce({ ok: true, status: 200, json: async () => {
    emitObservedAuthEvent('SIGNED_IN', observedOwnerSession('owner-b','session-b'));
    return { events: Array.from({ length: 50 }, () => ({ startsAt: '2000-01-01T00:00:00Z' })) };
  } });
  const result = await listEvents({ nearLat: 12, nearLng: 21 }, { owner });
  expect(result.ok).toBe(false);
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('keeps bookmark batches owner-bound and refuses unexpected, ambiguous or late status replies', async () => {
  const owner = captureMessagingOwnerRequest()!;
  const read = () => readEventBookmarks(['market', 'fair'], { owner });
  const row = { id: 'market', saved: true };
  for (const bookmarks of [[row, row], [{ ...row, id: 'elsewhere' }], [{ ...row, saved: 'false' }], null]) {
    fetchMock.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ bookmarks }) });
    expect(await read()).toBeNull();
  }
  fetchMock.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ bookmarks: [row] }) });
  expect(await read()).toEqual(new Map([['market', true]]));
  expect(fetchMock).toHaveBeenCalledWith('https://api.test/api/events/saved/status', expect.objectContaining({
    method: 'POST', cache: 'no-store', body: JSON.stringify({ ids: ['market', 'fair'] }),
  }));
  fetchMock.mockResolvedValueOnce({ ok: true, status: 200, json: async () => {
    emitObservedAuthEvent('SIGNED_IN', observedOwnerSession('owner-a','session-b'));
    return { bookmarks: [row] };
  } });
  expect(await read()).toBeNull();
  expect(await read()).toBeNull();
  expect(fetchMock).toHaveBeenCalledTimes(6);
});

const arrival = '2026-10-01T18:00:00.123456+00:00';
const attendance = { event_id: 'market', user_id: 'owner-a', checked_in_at: arrival };
const attended = { id: 'market', myAttendanceState: attendance };
it.each([
  [attended, true],
  [{ ...attended, locked: true }, false],
  [{ ...attended, isPrivate: true }, false],
  [{ ...attended, id: 'fair' }, false],
  [{ ...attended, myAttendanceState: { ...attendance, user_id: 'owner-b' } }, false],
  [{ ...attended, myAttendanceState: { ...attendance, event_id: 'other' } }, false],
  [{ ...attended, myAttendanceState: { ...attendance, checked_in_at: '1' } }, false],
  [{ ...attended, myAttendanceState: null }, false],
] as const)('reconciles lost check-in replies with only the initiating attendee and event %#', async (detail, accepted) => {
  const owner = captureMessagingOwnerRequest()!;
  fetchMock.mockRejectedValueOnce(new Error('lost reply'))
    .mockResolvedValueOnce({ ok: true, status: 200, json: async () => detail });
  const result = await selfCheckIn('market', { owner });
  expect(result.ok).toBe(accepted);
  if (accepted) expect(result.data?.checkedInAt).toBe(arrival);
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(fetchMock).toHaveBeenNthCalledWith(1, 'https://api.test/api/events/market/checkin', expect.objectContaining({ method: 'POST' }));
  expect(fetchMock).toHaveBeenNthCalledWith(2, 'https://api.test/api/events/market', expect.objectContaining({ method: 'GET', cache: 'no-store' }));
});

it('accepts a confirmed arrival and reports a closed window without a second request', async () => {
  const owner = captureMessagingOwnerRequest()!;
  fetchMock.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ ok: true, checkedInAt: arrival }) })
    .mockResolvedValueOnce({ ok: false, status: 409, json: async () => ({ message: 'Check-in has closed' }) });
  expect((await selfCheckIn('market', { owner })).data?.checkedInAt).toBe(arrival);
  expect(await selfCheckIn('market', { owner })).toEqual({ ok: false, message: 'Check-in has closed' });
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it('does not reconcile a check-in under a new session after a lost reply', async () => {
  const owner = captureMessagingOwnerRequest()!;
  fetchMock.mockResolvedValueOnce({ ok: true, status: 200, json: async () => {
    emitObservedAuthEvent('SIGNED_IN', observedOwnerSession('owner-a','session-b'));
    return { ok: true, checkedInAt: arrival };
  } });
  expect((await selfCheckIn('market', { owner })).ok).toBe(false);
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

const room = { id: 'abc', contextId: 'market', callType: 'group_voice', contextType: 'event', status: 'active', endedAt: null };
const presence = { session: room, participantCount: 0, canStart: false };
it.each([
  { ...presence, session: { ...room, contextId: 'other' } },
  { ...presence, session: { ...room, contextType: 'trip_crew' } },
  { ...presence, session: { ...room, callType: 'video' } },
  { ...presence, session: { ...room, status: 'ended' } },
  { ...presence, session: { ...room, endedAt: arrival } },
  { ...presence, participantCount: -1 },
  { ...presence, canStart: 'true' },
  { ...presence, session: null, participantCount: 3 },
  {},
])('rejects a mismatched or incomplete event room response %#', async data => {
  const owner = captureMessagingOwnerRequest()!;
  fetchMock.mockResolvedValueOnce({ ok: true, status: 200, json: async () => data });
  expect((await getEventRoom('market', { owner })).data).toBeNull();
});

it('checks event presence with no stored response and rejects a previous session', async () => {
  const owner = captureMessagingOwnerRequest()!;
  fetchMock.mockResolvedValueOnce({ ok: true, status: 200, json: async () => presence });
  expect((await getEventRoom('market', { owner })).data).toEqual(presence);
  expect(fetchMock).toHaveBeenCalledWith('https://api.test/api/calls/group/event/market', expect.objectContaining({
    method: 'GET', cache: 'no-store',
  }));
  fetchMock.mockResolvedValueOnce({ ok: true, status: 200, json: async () => {
    emitObservedAuthEvent('SIGNED_IN', observedOwnerSession('owner-b', 'session-b'));
    return presence;
  } });
  expect((await getEventRoom('market', { owner })).ok).toBe(false);
  expect((await getEventRoom('market', { owner })).ok).toBe(false);
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it('never dispatches a room start under a replacement account', async () => {
  const pending = deferred<unknown>();
  sdk(() => pending.promise);
  const result = startGroupCall({ contextType: 'event', contextId: 'market' });
  emitObservedAuthEvent('SIGNED_IN', observedOwnerSession('owner-b', 'session-b'));
  pending.resolve(tokenReply());
  expect((await result).ok).toBe(false);
  expect(fetchMock).not.toHaveBeenCalled();
});

it('withholds a decoded media grant after the same account signs in again', async () => {
  const pending = deferred<unknown>();
  const reading = deferred<void>();
  fetchMock.mockResolvedValueOnce({ ok: true, status: 200, json: () => { reading.resolve(); return pending.promise; } });
  const result = joinCall('abc');
  await reading.promise;
  emitObservedAuthEvent('SIGNED_IN', observedOwnerSession('owner-a', 'new-session'));
  pending.resolve({ session: room, token: 'fixture' });
  expect((await result).data).toBeNull();
});

it('requires the exact saved restriction before reporting partial media confirmation', async () => {
  const partial = (facts: object) => ({ ok:false, status:503, json:async () => ({error:'media_unconfirmed', ...facts}) });
  fetchMock.mockResolvedValueOnce(partial({})).mockResolvedValueOnce(partial({removed:true}))
    .mockResolvedValueOnce(partial({role:'listener'})).mockResolvedValueOnce(partial({role:'listener'}));
  expect((await removeParticipant('room','p')).error).toBe('unavailable');
  expect((await removeParticipant('room','p')).error).toBe('media_unconfirmed');
  expect((await setParticipantRole('room','p','speaker')).error).toBe('unavailable');
  expect((await setParticipantRole('room','p','listener')).error).toBe('media_unconfirmed');
});

it('keeps call responses private and surfaces only stable denial codes', async () => {
  fetchMock.mockResolvedValueOnce({ ok: false, status: 403, json: async () => ({ error: 'call_denied', reason: 'not_crew_member' }) });
  expect((await endCall('room/7')).error).toBe('not_crew_member');
  expect(fetchMock).toHaveBeenCalledWith('https://api.test/api/calls/room%2F7/end', expect.objectContaining({
    method: 'POST', cache: 'no-store', credentials: 'omit', redirect: 'error',
  }));
  fetchMock.mockResolvedValueOnce({ ok: false, status: 500, json: async () => ({ message: 'private failure details' }) });
  expect((await getActiveCall()).error).not.toContain('private');
});

it('validates crew presence against the requested trip, room type, state and count', async () => {
  const owner = captureMessagingOwnerRequest()!;
  const crew = { ...room, contextType: 'trip_crew' };
  for (const payload of [
    { session: room, participantCount: 2 },
    { session: { ...crew, contextId: 'other' }, participantCount: 2 },
    { session: { ...crew, status: 'ended' }, participantCount: 2 },
    { session: null, participantCount: 1 }, { session: crew, participantCount: -1 },
  ]) {
    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => payload });
    expect((await getCrewCall('market', { owner })).data).toBeNull();
  }
  fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({ session: crew, participantCount: 0 }) });
  expect((await getCrewCall('market', { owner })).data?.session?.id).toBe(crew.id);
});

import { createStory, confirmStoryPublication } from '../stories.ts';
describe('Story publication receipts', () => {
  const input = { mediaUrl: 'post-media/owner-a/item.jpg', mediaType: 'image/jpeg', tripId: 'trip',
    caption: 'My trip', visibility: 'trip_crew' as const, hideViewerList: true };
  const row = { id: 'story', owner_id: 'owner-a', media_url: input.mediaUrl, media_type: input.mediaType, trip_id: input.tripId,
    caption: input.caption, event_id: null, place_id: null, hidden_user_ids: [], allowed_user_ids: [],
    close_friends_only: false, visibility: input.visibility, hide_viewer_list: true, state: 'active', expires_at: '2099-05-01T00:00:00Z' };
  function response(status: number, body: unknown) {
    fetchMock.mockResolvedValueOnce({ ok: status < 300, status, json: async () => body });
  }
  function mine(stories: unknown[], userId = 'owner-a') { response(200, { author: { userId }, stories }); }
  it('accepts a matching creation receipt and can recover the same result using only the owner read', async () => {
    const owner = captureMessagingOwnerRequest()!;
    response(201, row);
    expect(await createStory(input, owner)).toEqual({ ok: true, story: row });
    fetchMock.mockRejectedValueOnce(new Error('dropped connection'));
    expect(await createStory(input, owner)).toMatchObject({ ok: false, uncertain: true });
    mine([row]);
    expect(await confirmStoryPublication(input, owner)).toEqual(row);
    expect(fetchMock.mock.lastCall[1].headers['X-Story-Upload']).toBe('item.jpg');
    expect(fetchMock.mock.lastCall[1].cache).toBe('no-store');
    expect(fetchMock.mock.calls.map(([url, init]) => [url, init.method])).toEqual([
      ['https://api.test/api/stories', 'POST'], ['https://api.test/api/stories', 'POST'], ['https://api.test/api/me/stories', 'GET'],
    ]);
  });
  it('withholds pending, unreadable, truncated, duplicate, missing and wrong-owner results', async () => {
    const owner = captureMessagingOwnerRequest()!;
    response(202, row);
    expect(await createStory(input, owner)).toMatchObject({ ok: false, uncertain: true });
    response(400, { error: 'invalid_payload' });
    expect(await createStory(input, owner)).toMatchObject({ ok: false });
    response(503, {});
    mine([row], 'other');
    mine([row, row]); mine([]); mine([row, ...Array(99).fill({ owner_id: 'owner-a', media_url: 'another' })]);
    // The first two gave no list of this account's stories, so nothing was looked for.
    for (const told of ['no_answer', 'no_answer', null, null, null]) expect(await confirmStoryPublication(input, owner)).toBe(told);
    expect(fetchMock.mock.calls.slice(2).every(([, init]) => init.method === 'GET')).toBe(true);
  });
  for (const change of [{ owner_id: 'other' }, { media_type: 'video/mp4' }, { trip_id: null }, { visibility: 'public' },
    { caption: null }, { allowed_user_ids: ['another'] }, { hidden_user_ids: ['someone'] }, { close_friends_only: true },
    { hide_viewer_list: false }, { media_url: 'post-media/owner-a/different.jpg' }, { expires_at: '2020-01-01T00:00:00Z' }, { state: 'deleted' }]) {
    it('refuses a different ' + Object.keys(change)[0] + ' on both paths', async () => {
      const owner = captureMessagingOwnerRequest()!;
      response(201, { ...row, ...change }); mine([{ ...row, ...change }]);
      expect(await createStory(input, owner)).toMatchObject({ ok: false, uncertain: true });
      // A list that holds a row of somebody else is not this account's list.
      expect(await confirmStoryPublication(input, owner)).toBe('owner_id' in change ? 'no_answer' : null);
    });
  }
});

for (const offer of [false,true]) {
  const submit = () => offer ? acceptWaitlistOffer('market') : rsvpEvent('market','going');
  it.each([
    [200, { eventId:'market', status:'going' }, true],
    [200, { eventId:'other', status:'going' }, false],
    [200, { eventId:'market', status:'maybe' }, false],
    [200, {}, false],
    [202, { status:'waitlisted', message:'Queued' }, !offer],
    [202, { eventId:'market', status:'going' }, false],
    [409, { eventId:'market', status:'going' }, false],
  ] as const)(`validates the event, response and seat state for offer=${offer} %#`, async (status,data,accepted) => {
    fetchMock.mockResolvedValueOnce({ ok:status<300, status, json:async()=>data });
    expect((await submit()).ok).toBe(accepted);
    expect(fetchMock).toHaveBeenCalledWith('https://api.test/api/events/market/'+(offer?'waitlist/accept':'rsvp'),
      expect.objectContaining({ method:'POST',cache:'no-store',...(offer ? {} : {body:JSON.stringify({status:'going'})}) }));
  });
  it(`rejects a new login during admission (offer=${offer})`, async () => {
    fetchMock.mockResolvedValueOnce({ ok:true, status:200, json:async()=>{
      emitObservedAuthEvent('SIGNED_IN',observedOwnerSession('owner-a','session-b'));
      return { status:'going', eventId:'market' };
    } });
    expect((await submit()).ok).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
}

it('sends the connection ID only in the authenticated room leave body', async () => {
  fetchMock.mockResolvedValueOnce({ok:true,status:200,json:async()=>({status:'active'})});
  const joinId = 'a0000000-0000-4000-8000-000000000001';
  expect((await leaveCall('room/7',joinId)).ok).toBe(true);
  expect(fetchMock).toHaveBeenCalledWith('https://api.test/api/calls/room%2F7/leave',
    expect.objectContaining({method:'POST',body:JSON.stringify({joinId}),cache:'no-store'}));
});

it('negotiates connection-aware departure for both group room entry paths', async () => {
  fetchMock.mockResolvedValue({ok:true,status:200,json:async()=>({session:room})});
  await startGroupCall({contextType:'event',contextId:'market'});
  await joinCall('abc');
  expect(fetchMock).toHaveBeenCalledTimes(2);
  for (const [, request] of fetchMock.mock.calls) {
    expect(JSON.parse(String(request?.body))).toMatchObject({joinVersion:1});
  }
});

import { getLifeChapters } from '../memoryChapters.ts';
import { getTripMemoryRecap } from '../memorySocial.ts';

for (const surface of ['chapters', 'recap'] as const) {
  const tripId = '11111111-1111-4111-8111-111111111111';
  const request = () => {
    const access = { viewerId: 'owner-a', signal: new AbortController().signal, isCurrent: () => true };
    return surface === 'chapters' ? getLifeChapters(access.signal, access) : getTripMemoryRecap(tripId, access);
  };
  const body = surface === 'chapters'
    ? { graph: { levels: { LIFE_CHAPTER: [] }, truncated: false, momentCount: 0, momentsOnRecordedTime: 0 } }
    : { recap: { tripId, rows: [], audience: 'TRIP_RECAP', projectionId: 'TripMemoryProjection' } };
  it(`loads ${surface} privately for the active session`, async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => body });
    expect((await request()).ok).toBe(true);
    expect(fetchMock.mock.calls[0][1].cache).toBe('no-store');
  });
  it(`does not request ${surface} under a later login of the same owner`, async () => {
    const pending = deferred<unknown>();
    sdk(() => pending.promise);
    const result = request();
    emitObservedAuthEvent('SIGNED_IN', observedOwnerSession('owner-a', 'session-b'));
    pending.resolve(tokenReply());
    expect((await result).ok).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it(`withholds ${surface} when the same owner signs in again during decoding`, async () => {
    const pending = deferred<unknown>();
    const started = deferred<boolean>();
    fetchMock.mockResolvedValue({ ok: true, status: 200, json: () => { started.resolve(true); return pending.promise; } });
    const result = request();
    await started.promise;
    emitObservedAuthEvent('SIGNED_IN', observedOwnerSession('owner-a', 'session-b'));
    pending.resolve(body);
    expect((await result).ok).toBe(false);
  });
}

it.each(['/api/users/me/saved-places', '/api/posts/post/share-preview', '/api/post-references/ref', '/api/posts/post/destinations'])(
  'accepts the native transport final URL for %s without reparsing it', async path => {
    const originalURL = globalThis.URL;
    // Use the shipped native implementation, not Node's WHATWG URL. It appends
    // a slash when parsing response.url as an absolute URL without a query.
    globalThis.URL = require('react-native/Libraries/Blob/URL').URL;
    try {
      fetchMock.mockImplementation(async (url: string) => ({ ok: true, status: 200, url, json: async () => ({ ok: true }) }));
      const response = await fetchOwnedApi(path);
      expect(await response.json()).toEqual({ ok: true });
      expect(fetchMock.mock.lastCall[0]).toBe(`https://api.test${path}`);
      fetchMock.mockResolvedValue({ ok: true, status: 200, url: `https://other.test${path}` });
      await expect(fetchOwnedApi(path)).rejects.toThrow('redirected');
    } finally { globalThis.URL = originalURL; }
  },
);

describe('says whether a failed request was ever sent', () => {
  const failure = (options = {}) => fetchOwnedApi('/api/route-plans', { method: 'POST', body: {}, ...options }).then(() => null, (error: unknown) => error);
  describe('optional developer timing', () => {
    const saved = process.env.EXPO_PUBLIC_TRACE_TOKEN_WAIT;
    afterEach(() => {
      if (saved === undefined) delete process.env.EXPO_PUBLIC_TRACE_TOKEN_WAIT;
      else process.env.EXPO_PUBLIC_TRACE_TOKEN_WAIT = saved;
      jest.restoreAllMocks();
    });
    it('measures the token stage only and preserves the original dispatch deadline', async () => {
      jest.useFakeTimers();
      process.env.EXPO_PUBLIC_TRACE_TOKEN_WAIT = '1';
      const measure = jest.spyOn(performance, 'measure');
      const pending = deferred<unknown>();
      sdk(() => pending.promise);
      fetchMock.mockImplementationOnce(() => new Promise(() => {}));
      const result = failure();
      await jest.advanceTimersByTimeAsync(9000);
      pending.resolve(tokenReply());
      await jest.advanceTimersByTimeAsync(0);
      expect(measure).toHaveBeenCalledWith('rumazi.token.ready', { start: 0, end: 9000 });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(1000);
      expect(fetchMock.mock.lastCall[1].signal.aborted).toBe(true);
      expect(requestNotSent(await result)).toBe(false);
    });
    it('records a timed out wait once and never dispatches when the token arrives late', async () => {
      jest.useFakeTimers();
      process.env.EXPO_PUBLIC_TRACE_TOKEN_WAIT = '1';
      const measure = jest.spyOn(performance, 'measure');
      const pending = deferred<unknown>();
      sdk(() => pending.promise);
      const result = failure();
      await jest.advanceTimersByTimeAsync(10000);
      expect(requestNotSent(await result)).toBe(true);
      pending.resolve(tokenReply());
      await jest.advanceTimersByTimeAsync(1000);
      expect(measure).toHaveBeenCalledTimes(1);
      expect(measure).toHaveBeenCalledWith('rumazi.token.unavailable', { start: 0, end: 10000 });
      expect(fetchMock).not.toHaveBeenCalled();
    });
    it('is off by default and profiler failures never prevent dispatch', async () => {
      jest.useFakeTimers();
      const measure = jest.spyOn(performance, 'measure').mockImplementation(() => { throw Error('unsupported'); });
      delete process.env.EXPO_PUBLIC_TRACE_TOKEN_WAIT;
      await fetchOwnedApi('/api/route-plans');
      expect(measure).not.toHaveBeenCalled();
      process.env.EXPO_PUBLIC_TRACE_TOKEN_WAIT = '1';
      await fetchOwnedApi('/api/route-plans');
      expect(measure).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });
  });
  it('a sign-in token that never arrives: not sent', async () => {
    jest.useFakeTimers(); sdk(() => new Promise(() => {}));
    const result = failure();
    await jest.advanceTimersByTimeAsync(10_000);
    expect(requestNotSent(await result)).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('no session, or a screen that already closed: not sent', async () => {
    expect(requestNotSent(await failure({ isCurrent: () => false }))).toBe(true);
    sdk(async () => ({ data: { session: null } }));
    expect(requestNotSent(await failure())).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('a body that cannot be serialized never reaches dispatch', async () => {
    const body: { self?: object } = {};
    body.self = body;
    expect(requestNotSent(await failure({ body }))).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('a reply that never arrives, a dropped connection or an unreadable body: may have been received', async () => {
    fetchMock.mockRejectedValueOnce(new Error('Network request failed'));
    expect(requestNotSent(await failure())).toBe(false);
    fetchMock.mockResolvedValueOnce({ ok: true, status: 200, json: async () => { throw new Error('cut short'); } });
    const response = await fetchOwnedApi('/api/route-plans', { method: 'POST', body: {} });
    expect(requestNotSent(await response.json().catch((error: unknown) => error))).toBe(false);
    jest.useFakeTimers(); fetchMock.mockImplementationOnce(() => new Promise(() => {}));
    const result = failure();
    await jest.advanceTimersByTimeAsync(10_000);
    expect(requestNotSent(await result)).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});

describe('Telegraph safety messages', () => {
  const refused = { ok:false, status:503, json:async () => ({
    error:'degraded_unavailable', reason:'sign_in_unchecked',retryable:true,
  }) };
  const receipt = {id:'message',msgType:'safety',subtype:'need_help',threadId:'thread',kind:'SAFETY',senderId:'owner-a'};
  const send = () => sendTypedMessage('thread','SAFETY',{kind:'need_help',label:'I need help'});

  it('sends again only after a confirmed pre-action refusal', async () => {
    jest.useFakeTimers();
    fetchMock.mockResolvedValueOnce(refused).mockResolvedValueOnce({ok:true,status:201,json:async()=>receipt});
    const answer = send();
    await jest.advanceTimersByTimeAsync(500);
    expect(await answer).toEqual({ok:true,data:receipt});
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][1].body).toEqual(fetchMock.mock.calls[1][1].body);
  });

  it('cannot retry across a login change', async () => {
    jest.useFakeTimers();
    fetchMock.mockResolvedValueOnce(refused);
    const answer = send();
    await jest.advanceTimersByTimeAsync(100);
    emitObservedAuthEvent('SIGNED_IN', observedOwnerSession('owner-a','different'));
    await jest.advanceTimersByTimeAsync(500);
    expect(await answer).toMatchObject({ok:false,error:'not_sent'});
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('treats a lost reply and mismatched receipts as uncertain without replay', async () => {
    fetchMock.mockRejectedValueOnce(new Error('lost'));
    const wrong = [{...receipt,subtype:'check_in'},{...receipt,id:''},{...receipt,msgType:'text'},
      {...receipt,threadId:'other'},{...receipt,senderId:'other'},{...receipt,kind:'ACTION'}];
    for (const invalid of wrong) {
      fetchMock.mockResolvedValueOnce({ok:true,status:201,json:async()=>invalid});
    }
    for (let i=1;i<=wrong.length+1;i++) {
      expect(await send()).toMatchObject({ok:false,error:'unconfirmed',unconfirmed:true});
      expect(fetchMock).toHaveBeenCalledTimes(i);
    }
    // Each press repeated the first one, so the server can tell that it is no second call for help.
    const ids = fetchMock.mock.calls.map(call => JSON.parse(call[1].body).clientId);
    expect(ids[0]).toEqual(expect.any(String));
    expect(new Set(ids).size).toBe(1);
  });

  it('a refusal of a repeated call says nothing about the first one, whose answer was lost', async () => {
    fetchMock.mockRejectedValueOnce(new Error('lost'))
      .mockResolvedValueOnce({ok:false,status:429,json:async()=>({error:'rate_limited',message:'Not sent.'})});
    await send();
    const again = await send();
    expect(again).toMatchObject({ok:false,error:'unconfirmed',unconfirmed:true});
    expect(JSON.stringify(again)).not.toMatch(/not sent/i);
  });

  it('the same call again while the first is on its way hears of the first, and sends nothing more', async () => {
    let lose!: (reason: Error) => void;
    fetchMock.mockReturnValueOnce(new Promise((_resolve, reject) => { lose = reject; }))
      .mockResolvedValueOnce({ok:false,status:429,json:async()=>({error:'rate_limited',message:'Not sent.'})})
      .mockResolvedValueOnce({ok:true,status:201,json:async()=>receipt});
    const answers = Promise.all([send(), send()]);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    lose(new Error('lost'));
    for (const answer of await answers) expect(answer).toMatchObject({ok:false,error:'unconfirmed',unconfirmed:true});
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(await send()).toMatchObject({ok:false,error:'unconfirmed'});
    expect(await send()).toMatchObject({ok:true});
    expect(new Set(fetchMock.mock.calls.map(call => JSON.parse(call[1].body).clientId)).size).toBe(1);
  });

  it('a call that was removed from the chat meanwhile was not sent now, and the next one is new', async () => {
    fetchMock.mockRejectedValueOnce(new Error('lost'))
      .mockResolvedValueOnce({ok:true,status:200,json:async()=>({...receipt,deleted:true})})
      .mockResolvedValueOnce({ok:true,status:201,json:async()=>receipt});
    await send();
    const removed = await send();
    expect(removed).toMatchObject({ok:false,error:'removed'});
    expect(removed).not.toHaveProperty('unconfirmed');
    expect(await send()).toMatchObject({ok:true});
    const [first,second,third] = fetchMock.mock.calls.map(call => JSON.parse(call[1].body).clientId);
    expect([second === first, third === first]).toEqual([true, false]);
  });

  it('is sent while a failed token refresh has made Discovery anonymous for the same login', async () => {
    openDiscoveryLease(null);
    expect(captureMessagingOwnerRequest()).toBeNull();
    fetchMock.mockResolvedValueOnce({ok:true,status:201,json:async()=>receipt});
    expect(await send()).toEqual({ok:true,data:receipt});
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe(`Bearer ${token}`);
    // Every message goes by the login alone, not only a call for help.
    fetchMock.mockResolvedValueOnce({ok:true,status:201,json:async()=>({id:'notice'})});
    expect(await sendTypedMessage('thread','ANNOUNCEMENT',{})).toMatchObject({ok:true});
    expect(fetchMock).toHaveBeenCalledTimes(2);
    emitObservedAuthEvent('SIGNED_OUT', null);
    expect(await sendTypedMessage('thread','ANNOUNCEMENT',{})).toMatchObject({ok:false,error:'unauthenticated'});
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('is refused before any request once that login has ended', async () => {
    openDiscoveryLease(null);
    emitObservedAuthEvent('SIGNED_OUT', null);
    expect(await send()).toMatchObject({ok:false,error:'not_sent'});
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('a refusal from before the write is not sent, with its reason, and leaves no doubt behind', async () => {
    fetchMock.mockResolvedValueOnce({ok:false,status:503,json:async()=>({error:'degraded_unavailable',message:'The conversation could not be checked.'})})
      .mockResolvedValueOnce({ok:false,status:403,json:async()=>({error:'forbidden',message:'Not a member.'})})
      .mockResolvedValueOnce({ok:false,status:403,json:async()=>{ throw new Error('not JSON'); }});
    const answers = [await send(), await send(), await send()];
    expect(answers).toEqual([
      {ok:false,error:'degraded_unavailable',message:'Your status was not sent. The conversation could not be checked.'},
      {ok:false,error:'forbidden',message:'Your status was not sent. Not a member.'},
      {ok:false,error:'403',message:'Your status was not sent.'},
    ]);
  });

  it.each([500, 502, 504, 408])('a %i can follow the write, so it stays unconfirmed', async status => {
    fetchMock.mockResolvedValueOnce({ok:false,status,json:async()=>({error:'db_error',message:'Not sent.'})})
      .mockResolvedValueOnce({ok:true,status:201,json:async()=>receipt});
    expect(await send()).toMatchObject({ok:false,error:'unconfirmed',unconfirmed:true});
    expect(await send()).toMatchObject({ok:true}); // ends the try
  });

  it('does not repeat ordinary typed messages', async () => {
    fetchMock.mockResolvedValueOnce(refused);
    expect(await sendTypedMessage('thread','ANNOUNCEMENT',{})).toMatchObject({ok:false});
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('Telegraph quick states', () => {
  const receipt = (state: string) => ({ ok:true, status:201, json:async () => ({
    id:'message',msgType:'coordination',subtype:state.toLowerCase(),threadId:'thread',kind:'COORDINATION',senderId:'owner-a',
  }) });
  const refuse = (status: number, body: object) => ({ ok:false, status, json:async () => body });
  const ids = () => fetchMock.mock.calls.map(call => JSON.parse(call[1].body).clientId);
  const help = () => postQuickState('thread', 'NEED_HELP');

  it('a call for help goes to the coordination door by the login alone, while Discovery is anonymous', async () => {
    openDiscoveryLease(null);
    fetchMock.mockResolvedValueOnce(receipt('NEED_HELP'));
    expect(await help()).toMatchObject({ok:true,data:{id:'message'}});
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.test/api/threads/thread/coordination');
    expect(init.headers.Authorization).toBe(`Bearer ${token}`);
    expect(JSON.parse(init.body)).toMatchObject({kind:'COORDINATION',payload:{state:'NEED_HELP'},clientId:expect.any(String)});
  });

  it('is not sent under another login that comes while it waits for its token', async () => {
    const pending = deferred<unknown>(); sdk(() => pending.promise);
    const answer = help();
    emitObservedAuthEvent('SIGNED_IN', observedOwnerSession('owner-b', 'session-b'));
    pending.resolve(tokenReply());
    expect(await answer).toMatchObject({ok:false,error:'not_sent',message:'Your request for help was not sent. Check your sign-in and try again.'});
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('ends after ten seconds as unconfirmed, and the next press repeats it under the same id', async () => {
    jest.useFakeTimers();
    fetchMock.mockReturnValueOnce(new Promise(() => {}))
      .mockResolvedValueOnce(refuse(429, {error:'rate_limited',message:'Not sent.'}))
      .mockResolvedValueOnce(receipt('NEED_HELP')).mockResolvedValueOnce(receipt('NEED_HELP'));
    const answer = help();
    await jest.advanceTimersByTimeAsync(10_001);
    expect(await answer).toEqual({ok:false,error:'unconfirmed',unconfirmed:true});
    expect(await help()).toEqual({ok:false,error:'unconfirmed',unconfirmed:true});
    expect(await help()).toMatchObject({ok:true});
    expect(await help()).toMatchObject({ok:true});
    const [first, second, third, fourth] = ids();
    expect([second === first, third === first, fourth === first]).toEqual([true, true, false]);
  });

  it('the same press again while the first is on its way, after the chat was closed and opened, sends nothing more', async () => {
    let lose!: (reason: Error) => void;
    fetchMock.mockReturnValueOnce(new Promise((_resolve, reject) => { lose = reject; })).mockResolvedValueOnce(refuse(429, {error:'rate_limited',message:'Not sent.'})).mockResolvedValueOnce(receipt('NEED_HELP'));
    const answers = Promise.all([help(), help()]);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    lose(new Error('lost'));
    const unclear = {ok:false,error:'unconfirmed',unconfirmed:true};
    expect(await answers).toEqual([unclear, unclear]); // a refusal of the second would say nothing about the first
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(await help()).toEqual(unclear);
    expect(await help()).toMatchObject({ok:true});
    expect(new Set(ids()).size).toBe(1);
  });

  const safety = (kind: string) => ({ ok:true, status:201, json:async () => ({
    id:'message',msgType:'safety',subtype:kind,threadId:'thread',kind:'SAFETY',senderId:'owner-a',
  }) });
  it.each([
    ['"Arrived" in the panel', () => receipt('ARRIVED'), () => postQuickState('thread', 'ARRIVED')],
    ['"I\'m OK" in the safety bar', () => safety('check_in'), () => sendTypedMessage('thread', 'SAFETY', {kind:'check_in',label:"I'm OK"})],
  ])('a confirmed %s in between makes the next call for help a new one', async (_what, answer, say) => {
    fetchMock.mockRejectedValueOnce(new Error('lost')).mockResolvedValueOnce(answer()).mockResolvedValueOnce(receipt('NEED_HELP'));
    await help(); expect(await say()).toMatchObject({ok:true}); await help();
    expect(new Set(ids()).size).toBe(3);
  });

  it('a call for help in the safety bar, too, is a new one after a confirmed status in the panel', async () => {
    const call = () => sendTypedMessage('thread', 'SAFETY', {kind:'need_help',label:'I need help'});
    fetchMock.mockRejectedValueOnce(new Error('lost')).mockResolvedValueOnce(receipt('ARRIVED')).mockResolvedValueOnce(safety('need_help'));
    await call(); await postQuickState('thread', 'ARRIVED'); await call();
    expect(new Set(ids()).size).toBe(3);
  });

  it.each([
    ['was not sent', () => Promise.resolve(refuse(403, {error:'forbidden',message:'Not a member.'}))],
    ['is not confirmed', () => Promise.reject(new Error('lost'))],
  ])('a status in between that %s leaves the repeated call for help the same one', async (_what, answer) => {
    fetchMock.mockRejectedValueOnce(new Error('lost')).mockImplementationOnce(answer).mockResolvedValueOnce(receipt('NEED_HELP'));
    await help(); await postQuickState('thread', 'ARRIVED'); await help();
    expect(ids()[2]).toBe(ids()[0]);
    expect(ids()[1]).not.toBe(ids()[0]);
  });

  it('a status pressed before the call for help, or in another chat, does not end it when it is confirmed', async () => {
    const slow = deferred<unknown>();
    fetchMock.mockReturnValueOnce(slow.promise).mockRejectedValueOnce(new Error('lost'))
      .mockResolvedValueOnce({ ok:true, status:201, json:async () => ({ id:'m2',msgType:'coordination',subtype:'arrived',threadId:'other',kind:'COORDINATION',senderId:'owner-a' }) })
      .mockResolvedValueOnce(receipt('NEED_HELP'));
    const before = postQuickState('thread', 'ON_MY_WAY');
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await help();
    slow.resolve(receipt('ON_MY_WAY'));
    expect(await before).toMatchObject({ok:true});
    expect(await postQuickState('other', 'ARRIVED')).toMatchObject({ok:true});
    await help();
    expect(ids()[3]).toBe(ids()[1]);
  });

  it('a status said again after a different one is a new message', async () => {
    fetchMock.mockRejectedValueOnce(new Error('lost')).mockResolvedValueOnce(receipt('ARRIVED')).mockResolvedValueOnce(receipt('ON_MY_WAY'));
    await postQuickState('thread', 'ON_MY_WAY'); await postQuickState('thread', 'ARRIVED'); await postQuickState('thread', 'ON_MY_WAY');
    expect(new Set(ids()).size).toBe(3);
  });

  it('a refusal says that it was not sent, and why', async () => {
    fetchMock.mockResolvedValueOnce(refuse(503, {error:'degraded_unavailable',message:'The conversation could not be checked.'}))
      .mockResolvedValueOnce(refuse(403, {error:'forbidden',message:'Not a member.'}));
    expect(await help()).toMatchObject({ok:false,message:'Your request for help was not sent. The conversation could not be checked.'});
    expect(await postQuickState('thread', 'ON_MY_WAY')).toMatchObject({ok:false,message:'“On my way” was not sent. Not a member.'});
  });
});
