import React from 'react';
import { Alert, AppState } from 'react-native';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

// Retain the actual callback supplied to the native control across unmounts.
const mockPressHandlers = new Map<string, () => void>();
jest.mock('react-native', () => {
  const actual = jest.requireActual('react-native');
  const react = jest.requireActual<typeof import('react')>('react');
  function RecordedTouchableOpacity(props: { testID?: string; onPress?: () => void }) {
    if (props.testID && props.onPress) mockPressHandlers.set(props.testID, props.onPress);
    return react.createElement(actual.TouchableOpacity, props);
  }
  return new Proxy(actual, {get(target, name, receiver) {
    return name === 'TouchableOpacity' ? RecordedTouchableOpacity : Reflect.get(target, name, receiver);
  }});
});
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('../../../src/hooks/useRequireAdmin', () => ({
  ...jest.requireActual('../../../src/hooks/useRequireAdmin'),
  useRequireAdmin: jest.fn(),
}));
let mockRole: 'admin' | 'user' | null = 'admin';
let mockViewer = 'admin-one';
jest.mock('../../../src/context/SessionContext', () => ({
  ...jest.requireActual('../../../src/context/SessionContext'),
  useSession: () => ({ isAuthed: true, loading: false, userId: mockViewer, roleLoaded: mockRole !== null, role: mockRole }),
}));
jest.mock('../../../src/services/apiToken', () => ({
  ...jest.requireActual('../../../src/services/apiToken'),
  freshToken: jest.fn(async () => require('../../../src/services/__tests__/observedOwnerSessionFixture.ts').observedOwnerAccessToken('admin-one','initial')),
}));

// Only the SDK transport is synthetic. Exercise the app's sign-in observer.
jest.mock('../../../src/lib/supabase.ts', () => {
  const actual = jest.requireActual('../../../src/lib/supabase.ts');
  const listeners = new Set();
  return { ...actual, isSupabaseConfigured: true, supabase: { ...actual.supabase, auth: {
    ...actual.supabase.auth, listeners,
    onAuthStateChange: (listener: unknown) => {
      listeners.add(listener);
      return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } };
    },
  } } };
});
import { setDiscoveryViewerFromSession } from '../../../src/services/discoveryViewerScope.ts';
import { seedObservedOwnerSession, disposeObservedOwnerSession } from '../../../src/services/__tests__/observedOwnerSessionFixture.ts';

import { emitObservedAuthEvent, observedOwnerSession, observedOwnerAccessToken } from '../../../src/services/__tests__/observedOwnerSessionFixture.ts';
import { freshToken } from '../../../src/services/apiToken';
type Call = { url: string; init?: RequestInit };
let calls: Call[] = [];
type Reply = { status: number; body: unknown };
let responder: (c: Call) => Reply | Promise<Reply>;
const originalFetch = globalThis.fetch;
const originalBase = process.env.EXPO_PUBLIC_API_BASE_URL;

const json = (status: number, body: unknown) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});

beforeEach(() => {
  calls = [];
  mockPressHandlers.clear();
  mockTarget=user;
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  mockRole = 'admin';
  mockViewer = 'admin-one';
  setDiscoveryViewerFromSession('admin-one');
  seedObservedOwnerSession('admin-one','initial');
  jest.mocked(freshToken).mockReset().mockResolvedValue(observedOwnerAccessToken('admin-one','initial'));
  (global as any).fetch = jest.fn(async (url: string, init?: RequestInit) => {
    const c = { url: String(url), init };
    calls.push(c);
    const r = await responder(c);
    return json(r.status, r.body);
  });
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});
afterEach(async () => {
  await cleanup();
  disposeObservedOwnerSession();
  setDiscoveryViewerFromSession(null);
  globalThis.fetch = originalFetch;
  if (originalBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL = originalBase;
  jest.restoreAllMocks();
});
import Reviews from '../trust-reviews';
import Flags from '../gaming-flags';
import Settings from '../trust-settings';
import Detail from '../trust-detail';

let mockTarget = '11111111-1111-4111-8111-111111111111';
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useLocalSearchParams: () => ({ userId: mockTarget }),
}));
const user='11111111-1111-4111-8111-111111111111';
const other='22222222-2222-4222-8222-222222222222';
const key='weight_plan_attendance';
const settings = {id:1,weight_plan_attendance:0.18,weight_host_quality:0.12,weight_communication:0.1,
  weight_respect_safety:0.15,weight_location_honesty:0.13,weight_content_quality:0.08,
  weight_community_value:0.08,weight_guide_accuracy:0.08,weight_passport_auth:0.08,
  decay_half_life_days:90,level_building_trust:35,level_reliable:50,level_trusted:65,
  level_highly_trusted:78,level_city_trusted:90,daily_cap_plan_attend:3,daily_cap_guide_verify:5,
  daily_cap_gem_save:10,weekly_cap_plan_attend:10,weekly_cap_guide_verify:20,weekly_cap_gem_save:40,
  gaming_checkin_cluster_limit:5,gaming_mutual_rate_threshold:0.8,gaming_rapid_jump_points:20};
const row=(id=user)=>({id,user_id:id,review_type:'gaming_suspected',status:'open',metadata:{pattern:'rapid_jump'},created_at:'2026-12-02T00:00:00Z'});
const detail={userId:user,profile:{userId:user,public_level:'reliable_traveler',overall_score:60,categories:{hosting:null}},
  caps:[],capsUnavailable:false,restrictions:[],openReviews:[],events:[{id:other,event_type:'no_show',category:'plan_attendance',
    delta:-2,severity:'medium',status:'pending_review',created_at:'2026-11-12T00:00:00Z'}]};
const ok=(body:unknown)=>({status:200,body});
const read=()=>ok({page:1,total:1,reviews:[row()],flags:[row()],settings,...detail});
const posted=()=>calls.filter(c=>['PUT','POST'].includes(c.init?.method??''));
function hold<T>() {
  let resolve!:(value:T)=>void;
  const promise=new Promise<T>(r=>{resolve=r;});
  return {promise,resolve};
}
async function reason(text:string) {
  await fireEvent.changeText(await screen.findByTestId('reason-input'),text);
  await fireEvent.press(screen.getByTestId('reason-confirm-btn'));
}
const pages=[['flags',Flags,user],['reviews',Reviews,user],['settings',Settings,'Trust Settings'],['detail',Detail,'Confirm']] as const;
for(const [title,Screen,item] of pages) {
  it(title+' waits for the admin role, then retires data on role loss',async()=>{
    mockRole=null;
    responder=read;
    const view=await render(<Screen/>);
    await act(async()=>{});
    expect(calls).toHaveLength(0);
    expect(screen.queryByTestId('reason-input')).toBeNull();
    mockRole='admin';
    await view.rerender(<Screen/>);
    if(title==='detail') await reason('review this user');
    await screen.findByText(item);
    mockRole='user';
    await view.rerender(<Screen/>);
    expect(screen.queryByText(item)).toBeNull();
  });
  it(title+' drops a delayed response across a second login by the same operator',async()=>{
    const later=hold<Reply>();
    responder=()=>later.promise;
    await render(<Screen/>);
    if(title==='detail') await reason('review this user');
    await waitFor(()=>expect(calls).toHaveLength(1));
    await act(async()=>{
      emitObservedAuthEvent('SIGNED_IN', observedOwnerSession('admin-one','new-session'));
      later.resolve(read());
    });
    expect(screen.queryByText(item)).toBeNull();
    await screen.findByText('Return to the admin console');
    expect(calls).toHaveLength(1);
  });
}
it('drops the private record and reason when the reviewed user changes',async()=>{
  responder=read;
  const view=await render(<Detail/>);
  await reason('check first account');
  await screen.findByText('Confirm');
  mockTarget=other;
  await view.rerender(<Detail/>);
  expect(screen.queryByText('Confirm')).toBeNull();
  expect(screen.getByTestId('reason-input').props.value).toBe('');
  expect(calls).toHaveLength(1);
});
it('requires the same subject on a detail response',async()=>{
  responder=()=>ok({...detail,userId:other});
  await render(<Detail/>);
  await reason('account action');
  await screen.findByTestId('trust-detail-error');
  expect(screen.queryByText('Confirm')).toBeNull();
});
it('preserves unmeasured categories, refuses incomplete caps and retains the audit reason on retry',async()=>{
  responder=()=>ok({...detail,capsUnavailable:true});
  await render(<Detail/>);
  await reason('check caps on account');
  await screen.findByTestId('trust-detail-error');
  responder=read;
  await fireEvent.press(screen.getByText('Retry'));
  await screen.findByText('Confirm');
  expect(screen.getByText('Not measured')).toBeTruthy();
  expect(calls.map(c=>new Headers(c.init?.headers).get('X-Admin-Access-Reason'))).toEqual(['check caps on account','check caps on account']);
});
it('keeps the original access reason when an acknowledged decision refreshes the record',async()=>{
  responder=c=>c.init?.method==='POST'?ok({ok:true,eventId:other,status:'confirmed'}):read();
  await render(<Detail/>);
  await reason('review account history');
  await fireEvent.press(await screen.findByText('Confirm'));
  await reason('confirmed by organizer');
  await waitFor(()=>expect(calls).toHaveLength(3));
  expect(new Headers(calls[2]!.init?.headers).get('X-Admin-Access-Reason')).toBe('review account history');
  expect(JSON.parse(String(calls[1]!.init?.body))).toEqual({reason:'confirmed by organizer'});
});
it('withholds a private record while a failed decision is being reconciled',async()=>{
  responder=c=>c.init?.method==='POST'?ok({ok:false}):read();
  await render(<Detail/>);
  await reason('review account');
  await fireEvent.press(await screen.findByText('Confirm'));
  await reason('confirmed');
  await screen.findByTestId('trust-detail-error');
  expect(screen.queryByText('Confirm')).toBeNull();
  expect(posted()).toHaveLength(1);
});
it('refuses a partial settings read instead of inventing zeros',async()=>{
  responder=()=>ok({settings:{id:1}});
  await render(<Settings/>);
  await screen.findByTestId('trust-settings-error');
  expect(screen.queryByText('Save')).toBeNull();
  responder=read;
  await fireEvent.press(screen.getByText('Retry'));
  await screen.findByDisplayValue('0.18');
});
it.each(['wrong key','wrong value','no row'])('requires the exact setting receipt for %s',async kind=>{
  responder=c=>c.init?.method!=='PUT'?read():ok({
    settings:kind==='no row'?{}:{...settings,[key]:kind==='wrong value'?0.19:0.2},
    updated:{key:kind==='wrong key'?'weight_host_quality':key,value:0.2}});
  await render(<Settings/>);
  await fireEvent.changeText(await screen.findByDisplayValue('0.18'),'0.2');
  await fireEvent.press(screen.getByText('Save'));
  await screen.findByTestId('trust-settings-error');
  expect(Alert.alert).not.toHaveBeenCalledWith('Saved',expect.anything());
  expect(posted()).toHaveLength(1);
});
it.each([['0.2'],['0,2']])('refuses a numeric prefix and waits for one acknowledged edit, typed as %s',async typed=>{
  const deferred=hold<Reply>();
  responder=c=>c.init?.method==='PUT'?deferred.promise:read();
  await render(<Settings/>);
  const field=await screen.findByDisplayValue('0.18');
  await fireEvent.changeText(field,'0.2 trailing');
  await fireEvent.press(screen.getByText('Save'));
  expect(posted()).toHaveLength(0);
  await fireEvent.changeText(field,typed);
  await fireEvent.press(screen.getByText('Save'));
  await waitFor(()=>expect(posted()).toHaveLength(1));
  expect(JSON.parse(String(posted()[0]!.init!.body))).toMatchObject({value:0.2});
  expect(Alert.alert).not.toHaveBeenCalledWith('Saved',expect.anything());
  await act(async()=>deferred.resolve(ok({settings:{...settings,[key]:0.2},updated:{key,value:0.2}})));
  await waitFor(()=>expect(Alert.alert).toHaveBeenCalledWith('Saved',expect.anything()));
});
it('discards a stale list after selecting an existing review category',async()=>{
  const delayed=hold<Reply>();
  responder=c=>c.url.includes('type=admin_override')?ok({page:1,total:1,reviews:[{...row(other),review_type:'admin_override'}]}):delayed.promise;
  await render(<Reviews/>);
  await waitFor(()=>expect(calls).toHaveLength(1));
  await fireEvent.press(screen.getByText('Admin override'));
  await screen.findByText(other);
  await act(async()=>delayed.resolve(read()));
  expect(screen.queryByText(user)).toBeNull();
  expect(screen.getByText(other)).toBeTruthy();
});
it('denies a gaming action on an appeal returned in a flag page',async()=>{
  responder=()=>ok({flags:[{...row(),review_type:'appeal'}],total:1,page:1});
  await render(<Flags/>);
  await screen.findByTestId('gaming-flags-error');
  expect(screen.queryByText('Mark Reviewed')).toBeNull();
});
it('clears a flag note on backgrounding and checks permission when returning',async()=>{
  const listener=jest.spyOn(AppState,'addEventListener');
  const send=(state:'active'|'background')=>act(async()=>{
    for(const [type,handle] of listener.mock.calls) if(type==='change') handle(state);
  });
  responder=read;
  await render(<Flags/>);
  await fireEvent.press(await screen.findByText('Mark Reviewed'));
  await fireEvent.changeText(screen.getByTestId('reason-input'),'private note');
  await send('background');
  expect(screen.queryByTestId('reason-input')).toBeNull();
  responder=()=>({status:403,body:{}});
  await send('active');
  await screen.findByTestId('gaming-flags-error');
  expect(screen.queryByText(user)).toBeNull();
});

it('requires a new reason even if background and return happen together', async () => {
  const listener = jest.spyOn(AppState, 'addEventListener');
  responder = read;
  await render(<Detail />);
  await reason('review initial account');
  await screen.findByText('Confirm');
  await act(async () => {
    for (const [type, handle] of listener.mock.calls) {
      if (type === 'change') {
        handle('background');
        handle('active');
      }
    }
  });
  expect(screen.queryByText('Confirm')).toBeNull();
  expect(screen.getByTestId('reason-input').props.value).toBe('');
  expect(calls).toHaveLength(1);
});

it('does not submit an old restriction after cancelling and reopening the form', async () => {
  responder = read;
  await render(<Detail />);
  await reason('review initial account');
  await fireEvent.press(await screen.findByText('+ Restriction'));
  await fireEvent.changeText(screen.getByPlaceholderText(/Explain why/), 'cancelled reason');
  const submit = mockPressHandlers.get('trust-apply-restriction')!;
  await fireEvent.press(screen.getByText('Cancel'));
  await act(async () => { (Alert.alert as jest.Mock).mock.calls.at(-1)![2].find((b: { text: string }) => b.text === 'Stop').onPress(); });
  await fireEvent.press(screen.getByText('+ Restriction'));
  await act(async () => { submit(); });
  expect(posted()).toHaveLength(0);
  expect(screen.getByPlaceholderText(/Explain why/).props.value).toBe('');
});

it('reconciles a mismatched gaming receipt without repeating the decision', async () => {
  responder = c => c.init?.method === 'POST'
    ? ok({ ok: true, reviewId: other, status: 'dismissed' }) : read();
  await render(<Flags />);
  await fireEvent.press(await screen.findByText('Mark Reviewed'));
  await reason('close after review');
  await screen.findByTestId('gaming-flags-error');
  expect(screen.queryByText(user)).toBeNull();
  await fireEvent.press(screen.getByText('Retry'));
  await screen.findByText(user);
  expect(posted()).toHaveLength(1);
});

it('rechecks the operator before posting a decision after delayed token renewal', async () => {
  responder = read;
  await render(<Flags />);
  await fireEvent.press(await screen.findByText('Mark Reviewed'));
  const token = hold<string>();
  jest.mocked(freshToken).mockReturnValueOnce(token.promise);
  await reason('reviewed by first operator');
  await waitFor(() => expect(freshToken).toHaveBeenCalledTimes(2));
  await act(async () => {
    emitObservedAuthEvent('SIGNED_IN', observedOwnerSession('admin-one', 'new-session'));
    token.resolve(observedOwnerAccessToken('admin-one', 'initial'));
  });
  await screen.findByText('Return to the admin console');
  expect(posted()).toHaveLength(0);
});

function firstFlags() {
  return Array.from({ length: 30 }, (_, i) => row(user.slice(0, -5) + String(i).padStart(5, '0')));
}

it.each(['valid', 'overlap', 'wrong page', 'shifted total'])('validates the second flag page (%s)', async kind => {
  const flags = firstFlags();
  const result = hold<Reply>();
  responder = c => c.url.includes('page=2') ? result.promise : ok({ flags, page: 1, total: 31 });
  await render(<Flags />);
  const next = (await screen.findByTestId('gaming-flags-list')).props.onEndReached;
  await act(async () => { next(); next(); });
  expect(calls).toHaveLength(2);
  await act(async () => result.resolve(ok({
    flags: kind === 'shifted total' ? [] : [kind === 'overlap' ? flags[0] : row(other)],
    page: kind === 'wrong page' ? 3 : 2,
    total: kind === 'shifted total' ? 30 : 31,
  })));
  if (kind === 'valid') {
    expect(screen.getByTestId('gaming-flags-list').props.data).toHaveLength(31);
  } else {
    await screen.findByTestId('gaming-flags-error');
    expect(screen.queryByTestId('gaming-flags-list')).toBeNull();
  }
});

it('shows the unseen flag after the last loaded decision, without an empty queue', async () => {
  const flags = [...firstFlags(), row(other)];
  responder = c => {
    if (c.init?.method === 'POST') {
      const reviewed = flags.shift()!;
      expect(c.url).toContain(reviewed.id);
      return ok({ ok: true, reviewId: reviewed.id, status: 'dismissed' });
    }
    return ok({ flags: flags.slice(0, 30), page: 1, total: flags.length });
  };
  await render(<Flags />);
  await screen.findByTestId('gaming-flags-list');
  for (let i = 0; i < 30; i++) {
    await fireEvent.press(screen.getAllByText('Mark Reviewed')[0]!);
    await fireEvent.press(screen.getByTestId('reason-confirm-btn'));
  }
  expect(posted()).toHaveLength(30);
  await screen.findByText(other);
  expect(calls.filter(c => c.init?.method === 'GET')).toHaveLength(2);
}, 30000);

describe('lifting a restriction', () => {
  const restricted = () => ok({ ...detail, restrictions: [{ id: other, restriction_type: 'messaging', reason: 'Spam', expires_at: null, lifted_at: null, created_at: '2026-12-01T00:00:00Z' }] });
  const seen = (words: string | RegExp) => screen.queryByText(words) !== null;
  /** Opens the record of `user`, looked at by `viewer`. */
  async function open(viewer: string) {
    mockViewer = viewer;
    setDiscoveryViewerFromSession(viewer);
    seedObservedOwnerSession(viewer, 'initial');
    jest.mocked(freshToken).mockResolvedValue(observedOwnerAccessToken(viewer, 'initial'));
    await render(<Detail/>);
    await reason('review account');
    await screen.findByText('Spam');
  }
  it('is not offered on the own record, and the page says who can', async () => {
    responder = restricted;
    await open(user);
    expect([seen('Lift'), seen('This is a restriction of your own. Another administrator has to lift it.')]).toEqual([false, true]);
  });
  const scored = () => ok({ ...detail, caps: [{ id: user, category: 'respect_safety', ceilingScore: 40, reasonCode: 'admin_override', expiresAt: null, createdAt: '2026-12-01T00:00:00Z' }],
    restrictions: [{ id: other, restriction_type: 'messaging', reason: 'Spam', expires_at: null, lifted_at: '2026-12-02T00:00:00Z', created_at: '2026-12-01T00:00:00Z' }] });
  it.each([[user, false], [other, true]])('entries and caps are decided by another administrator, seen by %s', async (viewer, offered) => {
    responder = scored;
    mockViewer = viewer;
    setDiscoveryViewerFromSession(viewer);
    seedObservedOwnerSession(viewer, 'initial');
    jest.mocked(freshToken).mockResolvedValue(observedOwnerAccessToken(viewer, 'initial'));
    await render(<Detail/>);
    await reason('review account');
    await screen.findByText('pending_review');
    expect(['Confirm', 'Dismiss', 'Lift'].map(seen)).toEqual([offered, offered, offered]);
    expect(seen(/your own trust score\. Another administrator/)).toBe(!offered);
  });
  it('is offered for somebody else, and sent', async () => {
    responder = c => c.init?.method === 'POST' ? ok({ ok: true, restrictionId: other, userId: user }) : restricted();
    await open(other);
    expect(seen(/restriction of your own/)).toBe(false);
    await fireEvent.press(screen.getByText('Lift'));
    await reason('served');
    await waitFor(() => expect(posted()).toHaveLength(1));
    expect(posted()[0]!.url).toBe(`https://api.test/api/admin/trust/restrictions/${other}/remove`);
  });
});
