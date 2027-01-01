import React from 'react';
import { Alert, AppState } from 'react-native';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { ActiveSafeReturnCard } from '../safeReturn/ActiveSafeReturnCard.tsx';
import { setDiscoveryViewerFromSession } from '../../services/discoveryViewerScope.ts';
import { disposeObservedOwnerSession, seedObservedOwnerSession, observedOwnerAccessToken } from '../../services/__tests__/observedOwnerSessionFixture.ts';
import * as safeReturnApi from '../../services/safeReturn.ts';
import type { SafeReturnSession } from '../../services/safeReturn.ts';

jest.mock('../../lib/supabase.ts', () => require('../../services/__tests__/observedAuthStub.ts'));
jest.mock('../../services/apiToken.ts', () => ({
  ...jest.requireActual('../../services/apiToken.ts'), freshToken: async () => mockToken,
}));
const mockMessagePush = jest.fn();
beforeEach(() => { mockMessagePush.mockClear(); });
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'), useRouter: () => ({push:mockMessagePush}),
  useFocusEffect:(fn:()=>void) => require('react').useEffect(fn,[fn]),
}));

const originalFetch=global.fetch;
const originalBase=process.env.EXPO_PUBLIC_API_BASE_URL;
let mockToken='';
function signIn(user:string) {
  mockToken = observedOwnerAccessToken(user,'session-'+user);
  setDiscoveryViewerFromSession(user);
  seedObservedOwnerSession(user,'session-'+user);
}
const session = (id='timer-a'):SafeReturnSession => ({
  id, status:'active', escalationLevel:2, timerStartAt:null,timerEndAt:null,
  trustedCircleEnabled:true,liveShareEnabled:true,notifyHostEnabled:false,notifyTripCrewEnabled:false,
  planItemId:null,tripId:null,triggerReason:null,emergencyNote:null,closedAt:null,
  createdAt:'2026-12-16T10:00:00Z',updatedAt:'2026-12-16T10:00:00Z',
});
const card = (id='timer-a',compact=false) => <ActiveSafeReturnCard session={session(id)} compact={compact} />;
const row = (id='a',recipientName:string|null='Trusted friend') => ({
  id,recipientName,startedAt:'2026-12-16T10:00:00Z',expiresAt:'2099-01-01T00:00:00Z' as string|null,
});
const response = (body:unknown,status=200) => ({status,ok:status>=200 && status<300,json:async()=>body});
let rows: ReturnType<typeof row>[];
let read:(path:string)=>unknown;
let stop:(id:string)=>unknown;
let start:()=>unknown;
let contacts:()=>unknown;
const requests:string[]=[];
const writeIds:string[]=[];
const ack = (id:string) => response({ok:true,share:{id,status:'stopped'}});
function pendingReply() {
  let finish!:(data:unknown)=>void;
  const promise = new Promise(done => {finish=done;});
  return {finish,promise};
}
const page = (shares=rows, sessionId='timer-a', next:string|null=null) => response({sessionId,shares,next});
const press = (name:string|RegExp) => fireEvent.press(screen.getByRole('button',{name}));
const answer = () => jest.mocked(Alert.alert).mock.calls.at(-1)?.[2]?.find(b=>b.style==='destructive')?.onPress;
async function confirm(name=/Stop sharing/) {
  await press(name);
  const yes=answer();
  expect(yes).toBeDefined();
  await act(async()=>{await yes?.();});
}
beforeEach(() => {
  jest.spyOn(Alert,'alert').mockImplementation(()=>{});
  signIn('owner');
  process.env.EXPO_PUBLIC_API_BASE_URL='https://sender.test';
  requests.length=writeIds.length=0;
  rows=[row()];
  read=()=>page();
  stop=id=>{rows=rows.filter(s=>s.id!==id);return ack(id);};
  contacts=()=>response({contacts:[{id:'friend',contactUserId:'f',contactName:'Trusted friend',canReceiveLiveLocation:true}]});
  start=()=>{rows=[row()];return response({ok:true,share:{...row(),status:'active',sessionId:'timer-a',recipientContactId:'friend',recipientUserId:'f'},recipientNotified:true},201);};
  global.fetch=jest.fn(async (url,init:RequestInit={})=>{
    const target=new URL(String(url),'https://sender.test');
    const path=target.pathname+target.search;
    requests.push(path);
    if (target.pathname.endsWith('/live-shares')) return read(path);
    if (path.endsWith('/contacts')) return contacts();
    if (path.endsWith('/live-share/start')) return start();
    if (path.endsWith('/live-share/stop')) {
      const {shareId}=JSON.parse(String(init.body));
      writeIds.push(shareId);
      return stop(shareId);
    }
    throw new Error('Unexpected path');
  }) as unknown as typeof fetch;
});
afterEach(async()=>{
  await cleanup();disposeObservedOwnerSession();setDiscoveryViewerFromSession(null);
  global.fetch=originalFetch;
  if (originalBase===undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL=originalBase;
  jest.restoreAllMocks();jest.useRealTimers();
});

test.each([false,true])('a fresh mount after restart can stop the original share (compact=%s)',async compact=>{
  const first=await render(card());
  await first.findByText('with Trusted friend');
  await first.unmount();
  const view=await render(card('timer-a',compact));
  if (compact) await press(/Open Safe Return/);
  await view.findByText('with Trusted friend');
  await confirm();
  await waitFor(()=>expect(view.queryByText('with Trusted friend')).toBeNull());
  expect(writeIds).toEqual(['a']);
  expect(requests).toContain('/api/me/safe-return/sessions/timer-a/live-share/stop');
  expect(requests.some(url=>url.endsWith('/start'))).toBe(false);
  if (compact) {
    await press('Close Safe Return');
    expect(screen.getByRole('button',{name:/Open Safe Return/})).toBeTruthy();
    expect(screen.queryByText('Share Location Now')).toBeNull();
  }
});

test.each([
  ['none_recorded',"They can't see an area yet: the app doesn't know which city you are in. Choose your city, or tell them where you are."],
  ['unavailable',"We couldn't check whether they see your area."],
  ['known','They see the city you are in, never your exact place.'],
])('the sender reads whether their contacts see an area (%s)',async (areaStatus,said)=>{
  read=()=>response({sessionId:'timer-a',shares:rows,next:null,seen:{areaStatus,areaObservedAt:new Date().toISOString(),areaFreshness:'LIVE'}});
  await render(card());
  expect(await screen.findByText(said)).toBeTruthy();
  expect(screen.getAllByText(/^They |^We couldn't/)).toHaveLength(1);
});

test('no share, or an older server that does not say, makes no claim about the area',async()=>{
  await render(card());
  await screen.findByText('with Trusted friend');
  expect(screen.queryByText(/^They |^We couldn't/)).toBeNull();
  await cleanup();
  read=()=>response({sessionId:'timer-a',shares:[],next:null,seen:{areaStatus:'none_recorded'}});
  await render(card());
  await waitFor(()=>expect(screen.queryByLabelText('Checking location shares')).toBeNull());
  expect(screen.queryByText(/^They /)).toBeNull();
});

test('a share without an end time, which an older server can still list, stays there to be stopped',async()=>{
  rows=[{...row(),expiresAt:null}];
  await render(card());
  await screen.findByText('with Trusted friend');
  await confirm();
  await waitFor(()=>expect(screen.queryByText('with Trusted friend')).toBeNull());
  expect(writeIds).toEqual(['a']);
});

test('a failed stop stays actionable, and a retry reconciles a lost response',async()=>{
  let attempt=0;
  stop=()=>{if (++attempt===2) rows=[];return response({},503);};
  await render(card());
  await screen.findByText('with Trusted friend');
  await confirm();
  expect(await screen.findByText(/Could not confirm the stop/)).toBeTruthy();
  expect(screen.getByText('with Trusted friend')).toBeTruthy();
  await confirm();
  await waitFor(()=>expect(screen.queryByText('with Trusted friend')).toBeNull());
  expect(writeIds).toEqual(['a','a']);
});

test('duplicate grant IDs are rejected, and a retry loads more than one grant for a contact',async()=>{
  read=()=>page([row(),row()]);
  await render(card());
  await screen.findByText('Retry shares');
  expect(screen.queryByText('with Trusted friend')).toBeNull();
  read=path=>path.endsWith('?after=a')?page([row('b')]):page([row()],'timer-a','a');
  await press('Retry shares');
  await press('More shares');
  expect(screen.getAllByText('with Trusted friend')).toHaveLength(2);
  expect(screen.getAllByRole('button',{name:/Stop sharing/})).toHaveLength(2);
  await confirm(/Stop sharing.*2/);
  expect(writeIds).toEqual(['b']);
  expect(screen.getByText('with Trusted friend')).toBeTruthy();
});

test.each([401,403,503])('an unreadable list (%i) does not say nobody has access',async status=>{
  read=()=>response({shares:[]},status);
  await render(card());
  expect(await screen.findByText('Retry shares')).toBeTruthy();
  expect([screen.queryAllByText('Could not check who can see your area. Sharing may still be active.').length, screen.queryAllByText(/no open shares/i).length]).toEqual([1, 0]); // an empty list says nothing at all
  read=()=>page([row('a',null)]);
  await press('Retry shares');
  await confirm();
  expect(writeIds).toEqual(['a']);
});

test('a response for another timer is discarded',async()=>{
  read=()=>page(rows,'timer-b');
  await render(card());
  await screen.findByText('Retry shares');
  expect(screen.queryByText('with Trusted friend')).toBeNull();
});

test('a new timer ignores old responses and stale stop prompts',async()=>{
  const delayed=pendingReply();
  const view=await render(card());
  await screen.findByText('with Trusted friend');
  await press(/Stop sharing/);
  const yes=answer();
  expect(yes).toBeDefined();
  read=()=>delayed.promise;
  await view.rerender(card('timer-b'));
  read=()=>page([row('b','Current contact')],'timer-c');
  await view.rerender(card('timer-c'));
  await screen.findByText('with Current contact');
  await act(async()=>{delayed.finish(page(rows,'timer-b'));await yes?.();});
  expect(screen.queryByText('with Trusted friend')).toBeNull();
  expect(screen.getByText('with Current contact')).toBeTruthy();
  expect(writeIds).toEqual([]);
});

test('a changed account retires the old contact and the pending stop',async()=>{
  await render(card());
  await screen.findByText('with Trusted friend');
  await press(/Stop sharing/);
  const yes=answer();
  expect(yes).toBeDefined();
  read=()=>response({},404);
  await act(async()=>{signIn('next');await yes?.();});
  expect(screen.queryByText('with Trusted friend')).toBeNull();
  expect(writeIds).toEqual([]);
});

test('a background transition retires the sender page and rechecks on return',async()=>{
  const spy=jest.spyOn(AppState,'addEventListener');
  await render(card());
  await screen.findByText('with Trusted friend');
  async function change(value:string) {
    await act(async()=>{for(const [event,fn] of spy.mock.calls) if (event==='change') (fn as (s:string)=>void)(value);});
  }
  await change('background');
  expect(screen.queryByText('with Trusted friend')).toBeNull();
  rows=[row('b','Current contact')];
  await change('active');
  expect(await screen.findByText('with Current contact')).toBeTruthy();
});

test.each([false,true])('a submitted share is recovered without a second send (lost=%s)',async lost=>{
  rows=[];
  if(lost) start=()=>{rows=[row()];throw new Error('lost');};
  await render(card());
  await fireEvent.press(screen.getByText('Share Location'));
  await screen.findByText('with Trusted friend');
  expect(requests.filter(p=>p.endsWith('/start'))).toHaveLength(1);
  const titles=jest.mocked(Alert.alert).mock.calls.map(c=>c[0]);
  if(lost) expect(titles).not.toContain('Sharing started');
  else expect(titles).toContain('Sharing started');
  await confirm();
  expect(writeIds).toEqual(['a']);
});

test('an earlier account cannot start a share after a late contact read',async()=>{
  const delayed=pendingReply();
  contacts=()=>delayed.promise;
  await render(card());
  await act(async()=>{void fireEvent.press(screen.getByText('Share Location'));});
  await waitFor(()=>expect(requests.some(p=>p.endsWith('/contacts'))).toBe(true));
  expect(screen.getByRole('button',{name:'Share Location',disabled:true,busy:true})).toBeTruthy();
  read=()=>response({},404);
  await act(async()=>{
    signIn('next');
    delayed.finish(response({contacts:[{id:'friend',contactUserId:'f',contactName:'Trusted friend',canReceiveLiveLocation:true}]}));
  });
  expect(requests.filter(p=>p.endsWith('/start'))).toEqual([]);
});

test.each([200,503])('a misleading start acknowledgement (%i) requires verification without replay',async status=>{
  rows=[];
  start=()=>{
    rows=[row()];
    return response({ok:true,share:{...row(),status:status===200?'stopped':'active'},recipientNotified:true},status);
  };
  await render(card());
  await fireEvent.press(screen.getByText('Share Location'));
  expect(await screen.findByText('with Trusted friend')).toBeTruthy();
  expect(jest.mocked(Alert.alert).mock.calls.map(c=>c[0])).toEqual(['Sharing unconfirmed']);
  expect(requests.filter(p=>p.endsWith('/start'))).toHaveLength(1);
});

test('the same contact picker cannot be used again after changing accounts',async()=>{
  contacts=()=>response({contacts:['Ana','Ben'].map(name=>({
    id:name,contactName:name,contactUserId:name,canReceiveLiveLocation:true,
  }))});
  await render(card());
  await fireEvent.press(screen.getByText('Share Location'));
  const choose=jest.mocked(Alert.alert).mock.calls.at(-1)?.[2]?.find(b=>b.text==='Ben')?.onPress;
  expect(choose).toBeDefined();
  read=()=>response({},403);
  await act(async()=>{signIn('next');await choose?.();});
  expect(requests.filter(p=>p.endsWith('/start'))).toEqual([]);
  expect(screen.queryByText('with Trusted friend')).toBeNull();
});

test('repeated confirmation during a slow stop sends once and keeps the other share available',async()=>{
  rows=[row(),row('b','Other')];
  const delayed=pendingReply();
  stop=()=>delayed.promise;
  await render(card());
  await screen.findByText('with Other');
  await press(/Stop sharing.*Trusted friend/);
  const yes=answer();
  expect(yes).toBeDefined();
  await act(async()=>{void yes?.();void yes?.();});
  await waitFor(()=>expect(writeIds).toEqual(['a']));
  expect(screen.getByRole('button',{name:/Stop sharing.*Trusted friend/,busy:true,disabled:true})).toBeTruthy();
  expect(screen.getByRole('button',{name:/Stop sharing.*Other/,disabled:false})).toBeTruthy();
  await act(async()=>{delayed.finish(ack('a'));});
  await waitFor(()=>expect(screen.queryByText('with Trusted friend')).toBeNull());
  expect(screen.getByText('with Other')).toBeTruthy();
  expect(writeIds).toEqual(['a']);
});

test('a late page cannot undo an acknowledged stop on the previous page',async()=>{
  const delayed=pendingReply();
  read=path=>path.endsWith('?after=a')?delayed.promise:page([row()],'timer-a','a');
  await render(card());
  await screen.findByText('with Trusted friend');
  await press('More shares');
  await confirm();
  await act(async()=>{delayed.finish(page([row('b','Other')]));});
  await screen.findByText('with Other');
  expect(screen.queryByText('with Trusted friend')).toBeNull();
  expect(writeIds).toEqual(['a']);
});

test('the selected person travels with the chosen contact row',async()=>{
  rows=[];
  contacts=()=>response({contacts:['Ana','Ben'].map(name=>({
    id:'contact-'+name,contactName:name,contactUserId:'user-'+name,canReceiveLiveLocation:true,
  }))});
  start=()=>response({ok:true,share:{...row(),status:'active',sessionId:'timer-a',recipientContactId:'contact-Ben',
    recipientUserId:'user-Ben'},recipientNotified:true},201);
  await render(card());
  await fireEvent.press(screen.getByText('Share Location'));
  const choose=jest.mocked(Alert.alert).mock.calls.at(-1)?.[2]?.find(b=>b.text==='Ben')?.onPress;
  expect(choose).toBeDefined();
  await act(async()=>{await choose?.();});
  const sent=jest.mocked(global.fetch).mock.calls.find(([path])=>String(path).endsWith('/live-share/start'));
  expect(JSON.parse(String(sent?.[1]?.body))).toEqual({recipientContactId:'contact-Ben',reviewedRecipientUserId:'user-Ben'});
  expect(jest.mocked(Alert.alert).mock.calls.at(-1)?.[0]).toBe('Sharing started');
});

test.each([
  {sessionId:'timer-b'}, {recipientContactId:'someone-else'}, {recipientUserId:'another'},
  {recipientUserId:null}, {recipientUserId:undefined},
])('a mismatched or incomplete start receipt %j is reconciled without resending',async patch=>{
  rows=[];
  start=()=>{
    rows=[row()];
    return response({ok:true,share:{...row(),status:'active',sessionId:'timer-a',recipientContactId:'friend',
      recipientUserId:'f',...patch},recipientNotified:true},201);
  };
  await render(card());
  await fireEvent.press(screen.getByText('Share Location'));
  expect(await screen.findByText('with Trusted friend')).toBeTruthy();
  expect(jest.mocked(Alert.alert).mock.calls.map(c=>c[0])).toEqual(['Sharing unconfirmed']);
  expect(requests.filter(p=>p.endsWith('/start'))).toHaveLength(1);
});

test('missing recipient information does not become an unreviewed start',async()=>{
  contacts=()=>response({contacts:[{id:'friend',contactName:'Trusted friend',canReceiveLiveLocation:true}]});
  await render(card());
  await fireEvent.press(screen.getByText('Share Location'));
  expect(requests.filter(p=>p.endsWith('/start'))).toEqual([]);
  expect(jest.mocked(Alert.alert).mock.calls.at(-1)?.[0]).toBe('There was a problem');
});

test('an unresolved recovery asks for review and cannot silently start another share', async () => {
  const request = jest.spyOn(safeReturnApi, 'startLiveShare').mockResolvedValue({ok:false, error:'share_changed'});
  try {
    await render(card());
    await fireEvent.press(screen.getByText('Share Location'));
    expect(request).toHaveBeenCalledTimes(1);
    expect(Alert.alert).toHaveBeenCalledWith('Check your shares', expect.stringContaining('before starting a new share'));
  } finally {
    request.mockRestore();
  }
});

test('when the server gives receipts, each of its answers has its own text and none claims an active share', async () => {
  const id = (n:number) => '00000000-0000-4000-8000-'+String(n).padStart(12,'0');
  const store = new Map<string,string>();
  const native = require('expo-secure-store') as typeof import('expo-secure-store');
  jest.spyOn(native,'getItemAsync').mockImplementation(async key=>store.get(key)??null);
  jest.spyOn(native,'setItemAsync').mockImplementation(async(key,value)=>{store.set(key,value);});
  jest.spyOn(native,'deleteItemAsync').mockImplementation(async key=>{store.delete(key);});
  signIn(id(1));
  rows=[];
  read=()=>page(rows,id(5));
  contacts=()=>response({shareReceipts:true,contacts:[{id:id(3),contactUserId:id(4),contactName:'Trusted friend',canReceiveLiveLocation:true}]});
  const sent=()=>jest.mocked(global.fetch).mock.calls.filter(([url])=>String(url).endsWith('/live-share/start'))
    .map(([,init])=>JSON.parse(String(init?.body)).reviewedShare);
  const active=()=>response({ok:true,requestId:sent().at(-1).requestId,replayed:false,recipientNotified:true,
    share:{id:id(6),status:'active',sessionId:id(5),recipientContactId:id(3),recipientUserId:id(4),expiresAt:'2099-01-01T00:00:00Z'}},201);
  const alerts=()=>jest.mocked(Alert.alert).mock.calls;
  await render(card(id(5)));
  const share=async(reply:()=>unknown)=>{start=reply;const n=alerts().length;await fireEvent.press(screen.getByText('Share Location'));await waitFor(()=>expect(alerts().length).toBe(n+1));return alerts().at(-1)!;};
  expect((await share(()=>response({error:'conflict',reason:'contact_changed'},409)))[0]).toBe('Contact changed');
  expect((await share(()=>response({error:'invalid_payload'},400)))[0]).toBe('Sharing did not start');
  expect(alerts().map(c=>c[1]).join(' ')).not.toMatch(/may already be active/);
  // The reply is lost, the share is stopped, and the person chooses the same contact again.
  expect((await share(()=>{throw new Error('lost');}))[0]).toBe('Sharing unconfirmed');
  expect((await share(()=>sent().at(-1).recoverOnly?response({error:'conflict',reason:'ended'},409):active()))[0]).toBe('Sharing started');
  expect(sent().map(s=>s.recoverOnly)).toEqual([false,false,false,true,false]);
  expect(store.size).toBe(0);
});

test('a reassigned contact requires fresh selection without automatic resubmission',async()=>{
  rows=[];
  start=()=>response({error:'conflict'},409);
  await render(card());
  await fireEvent.press(screen.getByText('Share Location'));
  expect(jest.mocked(Alert.alert).mock.calls.map(c=>c[0])).toEqual(['Contact changed']);
  expect(requests.filter(p=>p.endsWith('/start'))).toHaveLength(1);
});

test.each([false, true])('messaging dismisses Safe Return without stopping sharing (compact=%s)', async compact => {
  await render(card('timer-a', compact));
  if (compact) await press(/Open Safe Return/);
  await screen.findByText('with Trusted friend');
  if (!compact) await press('Emergency help');
  await fireEvent.press(screen.getByText('Message Trusted Circle'));
  expect(screen.queryByText('Message Trusted Circle')).toBeNull();
  expect(mockMessagePush).not.toHaveBeenCalled();
  await waitFor(() => expect(mockMessagePush).toHaveBeenCalledWith('/(tabs)/messages'));
  expect(writeIds).toEqual([]);
});

test.each([
  [false, false, false, 'Missed check-in alerts are set for you only.'],
  [false, true, false, 'Missed check-in alerts enabled for trip host.'],
  [false, false, true, 'Missed check-in alerts enabled for trip crew.'],
  [true, true, true, 'Missed check-in alerts enabled for trusted contacts, trip host, trip crew.'],
] as const)('shows configured missed check-in recipients (%s, %s, %s)', async (trustedCircleEnabled, notifyHostEnabled, notifyTripCrewEnabled, message) => {
  const view = await render(<ActiveSafeReturnCard compact session={{...session(), tripId:'trip', trustedCircleEnabled, notifyHostEnabled, notifyTripCrewEnabled}} />);
  await press(/Open Safe Return/);
  expect(await view.findByText(message)).toBeTruthy();
});

test.each(['the server cannot say whether it was stored', 'the reply is lost'])('a start is unconfirmed when %s: check the shares, never a second start', async why => {
  rows=[];
  start=()=>{
    rows=[row()];
    if (why === 'the reply is lost') throw new Error('Network request failed');
    return response({error:'degraded_unavailable',retryable:true,message:'We could not confirm that sharing started.'},503);
  };
  await render(card());
  await fireEvent.press(screen.getByText('Share Location'));
  expect(await screen.findByText('with Trusted friend')).toBeTruthy();
  expect(jest.mocked(Alert.alert).mock.calls.map(c=>[c[0],c[1]])).toEqual([['Sharing unconfirmed',
    'Check your location shares before trying again. Sharing may already be active, and an earlier share to this contact may have ended. They may not have been told.']]);
  expect(requests.filter(p=>p.endsWith('/start'))).toHaveLength(1);
  await confirm();
  expect(writeIds).toEqual(['a']);
});
