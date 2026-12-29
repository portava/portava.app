import { captureMessagingOwnerRequest } from '../messagingOwnerRequest.ts';
import { formConversationGroup } from '../messaging.ts';
import { getMessagePermission, sendMessageRequest, getIncomingMessageRequests, getOutgoingRequestStatus, acceptMessageRequest, declineMessageRequest, cancelMessageRequest, getMyThreads, getThreadMessages, resumeThreadMessages, sendTyping, retryTranslation } from '../messaging.ts';
import { realCryptoPort } from '../../lib/e2ee/realPort.ts';
import { seedObservedOwnerSession, disposeObservedOwnerSession, observedOwnerAccessToken } from './observedOwnerSessionFixture.ts';
import { setDiscoveryViewerFromSession } from '../discoveryViewerScope.ts';
jest.mock('../../lib/supabase.ts', () => {
  const listeners = new Set();
  return { isSupabaseConfigured: true, supabase: { auth: { listeners, onAuthStateChange: (listener: unknown) => { listeners.add(listener); return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } }; } } } };
});
// NOTE: only the token transport is synthetic; owner observation remains real.
jest.mock('../apiToken.ts', () => ({ freshToken: async () => require('./observedOwnerSessionFixture.ts').observedOwnerAccessToken('owner-a', 'session-a'), isCurrentSessionToken: async () => true }));
// NOTE: native operations are suspended here to test the real request/owner fences; SQLCipher has its own integration suite.
jest.mock('../../lib/e2ee/realPort.ts', () => ({ realCryptoPort: {
  isNative: () => true, hasGroupSession: jest.fn(), decryptFromThread: jest.fn(), reconcileMessage: jest.fn(),
} }));
const port=jest.mocked(realCryptoPort), originalFetch=global.fetch;
const row={id:'one',threadId:'thread',msgType:'text',subtype:null,ciphertext:'opaque',body:'unsafe fallback',displayBody:'old translation',originalBody:'old original',deleted:false};
beforeEach(()=>{
 setDiscoveryViewerFromSession('owner-a');seedObservedOwnerSession('owner-a','session-a');
 process.env.EXPO_PUBLIC_API_BASE_URL='https://api.test';
 port.hasGroupSession.mockReset().mockResolvedValue(true);port.decryptFromThread.mockReset().mockResolvedValue('decrypted');port.reconcileMessage.mockReset().mockResolvedValue(undefined);
 global.fetch=jest.fn(async()=>({ok:true,status:200,headers:{get:()=>null},json:async()=>({threadId:'thread',messages:[row]})} as unknown as Response));
});
afterEach(()=>{global.fetch=originalFetch;disposeObservedOwnerSession();setDiscoveryViewerFromSession(null);});
it('hydrates only the authorized row and replaces every stale plaintext display field',async()=>{
 const response=await getThreadMessages('thread');expect(response.ok).toBe(true);
 expect(response.data?.messages[0]).toMatchObject({body:'decrypted',displayBody:'decrypted',originalBody:'decrypted',e2eeFailed:false});
 expect(port.reconcileMessage).toHaveBeenCalledWith('thread','one','opaque',false,expect.objectContaining({ownerId:'owner-a',sessionId:'session-a'}));
});
it.each(['history','resume'])('discards late %s decryption after an account switch',async(surface)=>{
 let release!:(value:string)=>void;port.decryptFromThread.mockImplementation(()=>new Promise(resolve=>{release=resolve;}));
 const work=surface==='history'?getThreadMessages('thread'):resumeThreadMessages('thread',0);
 for(let i=0;i<300&&!release;i++)await Promise.resolve();expect(release).toBeDefined();
 setDiscoveryViewerFromSession('owner-b');seedObservedOwnerSession('owner-b','session-b');release('private from old account');
 expect(await work).toMatchObject({ok:false,data:null,errorKind:'unauthenticated'});
});
it('native key/storage failure renders an unreadable row without server fallback text',async()=>{
 port.hasGroupSession.mockRejectedValue(new Error('native storage unavailable'));
 const response=await getThreadMessages('thread');
 expect(response.data?.messages[0]).toMatchObject({body:'',displayBody:'',originalBody:'',e2eeFailed:true});
 expect(port.decryptFromThread).not.toHaveBeenCalled();
});
it('canonical tombstones erase cached bodies even when the server omits ciphertext',async()=>{
 global.fetch=jest.fn(async()=>({ok:true,status:200,json:async()=>({threadId:'thread',messages:[{...row,deleted:true,ciphertext:null}]})} as unknown as Response));
 const response=await getThreadMessages('thread');expect(response.data?.messages[0]).toMatchObject({deleted:true,body:'',displayBody:'',originalBody:''});
 expect(port.reconcileMessage).toHaveBeenCalledWith('thread','one',null,true,expect.objectContaining({ownerId:'owner-a'}));
 expect(port.decryptFromThread).not.toHaveBeenCalled();
});

it('typing binds the expected viewer and sends no presence for another account',async()=>{
 await sendTyping('thread',true,'owner-b');expect(global.fetch).not.toHaveBeenCalled();
 await sendTyping('thread',true,'owner-a');expect(global.fetch).toHaveBeenCalledTimes(1);
 expect(global.fetch).toHaveBeenCalledWith('https://api.test/api/threads/thread/typing',expect.objectContaining({method:'POST',body:JSON.stringify({typing:true})}));
});

it('withholds historical live payloads from inbox, conversation, group chat, replies and reconnect', async () => {
  const body = JSON.stringify({ type: 'live_reference', subject: { type: 'place', name: 'private venue' }, claims: [] });
  const live = { ...row, ciphertext: null, msgType: 'card', subtype: 'live_reference', body, originalBody: body, displayBody: body };
  const reply = { ...row, id: 'two', ciphertext: null, replyToId: 'one', replyToBody: body };
  global.fetch = jest.fn(async (url) => ({ok:true,status:200,json:async()=>String(url).includes('/me/threads')
    ? { threads: [{ id:'thread', lastMessagePreview: live }] } : { messages:[live,reply] }} as unknown as Response));
  const results = await Promise.all([getMyThreads(), getThreadMessages('thread'), getThreadMessages('thread', undefined, 'group_chat'), resumeThreadMessages('thread', 0)]);
  expect(results.every(r => r.ok)).toBe(true);
  expect(JSON.stringify(results)).not.toContain('private venue');
  expect(results[1].data?.messages.map(m => m.id)).toEqual(['one','two']);
  expect(results[1].data?.messages[0].body).toBe('Shared a live update.');
});

it('discards an inbox read completed under a different session for the same viewer', async () => {
  let finish!: () => void;
  global.fetch = jest.fn(async () => ({
    ok: true, status: 200,
    json: () => new Promise(resolve => { finish = () => resolve({ threads: [{ id: 'private' }] }); }),
  } as unknown as Response));
  const request = getMyThreads();
  for (let i = 0; i < 300 && !finish; i++) await Promise.resolve();
  expect(finish).toBeDefined();
  seedObservedOwnerSession('owner-a', 'replacement-session');
  finish();
  expect(await request).toMatchObject({ ok: false, data: null, errorKind: 'unauthenticated' });
});

it('never dispatches for another viewer or accepts a retry receipt from a retired login', async () => {
  expect(await retryTranslation('msg', 'owner-b')).toMatchObject({ ok: false, errorKind: 'unauthenticated' });
  expect(global.fetch).not.toHaveBeenCalled();
  let finish!: () => void;
  const gate = new Promise<void>(resolve => { finish = resolve; });
  let started = false;
  global.fetch = jest.fn(async () => {
    started = true;
    await gate;
    return { ok: true, status: 202, json: async () => ({ status: 'retry_queued', messageId: 'msg' }) } as Response;
  });
  const request = retryTranslation('msg', 'owner-a');
  for (let i = 0; i < 300 && !started; i++) await Promise.resolve();
  expect(started).toBe(true);
  seedObservedOwnerSession('owner-a', 'replacement-session');
  finish();
  expect(await request).toMatchObject({ ok: false, data: null, errorKind: 'unauthenticated' });
});

it.each([
  ['permission', () => getMessagePermission('peer')], ['send', () => sendMessageRequest('peer','private')],
  ['incoming', () => getIncomingMessageRequests()], ['outgoing', () => getOutgoingRequestStatus('peer')],
  ['accept', () => acceptMessageRequest('request')], ['decline', () => declineMessageRequest('request')],
  ['cancel', () => cancelMessageRequest('request')],
] as const)('discards %s when the account changes during the response body', async (_label, read) => {
  let resolve!: (r: unknown) => void;
  global.fetch = jest.fn(async () => ({ok:true,status:200,json:() => new Promise(r => { resolve = r; })} as unknown as Response));
  const work = read();
  for (let i=0; i<100 && !resolve; i++) await Promise.resolve();
  expect(resolve).toBeDefined();
  setDiscoveryViewerFromSession('owner-b'); seedObservedOwnerSession('owner-b','session-b');
  resolve({requestId:'request',threadId:'thread',requests:[{previewText:'private'}]});
  expect(await work).toMatchObject({ok:false,data:null,errorKind:'unauthenticated'});
});

it('sends the id of a new group as a header, so that a server from before it makes the group too', async () => {
  await formConversationGroup('thread', { userIds: ['new'], title: 'Pier', requestId: 'one-form' }, captureMessagingOwnerRequest()!);
  await formConversationGroup('thread', { userIds: ['new'] }, captureMessagingOwnerRequest()!);
  const [first, second] = jest.mocked(global.fetch).mock.calls.map(([url, init]) => ({ url, body: JSON.parse(String(init!.body)), headers: init!.headers as Record<string, string> }));
  expect(first).toMatchObject({ url: 'https://api.test/api/threads/thread/add-people', headers: { 'Idempotency-Key': 'one-form' } });
  expect(first.headers.Authorization).toMatch(/^Bearer /);
  expect(first.body).toEqual({ userIds: ['new'], title: 'Pier' });
  expect(second.headers).not.toHaveProperty('Idempotency-Key');
});
