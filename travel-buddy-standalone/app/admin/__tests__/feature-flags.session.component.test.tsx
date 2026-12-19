import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import FeatureFlagsScreen from '../feature-flags.tsx';
import { setDiscoveryViewerFromSession } from '../../../src/services/discoveryViewerScope.ts';
import { disposeObservedOwnerSession, seedObservedOwnerSession, observedOwnerAccessToken } from '../../../src/services/__tests__/observedOwnerSessionFixture.ts';

// NOTE: only the SDK, native navigation and network are synthetic.
jest.mock('../../../src/lib/supabase.ts', () => require('../../../src/services/__tests__/observedAuthStub.ts'));
jest.mock('../../../src/services/apiToken.ts', () => ({
  ...jest.requireActual('../../../src/services/apiToken.ts'), freshToken: () => mockToken(),
}));
// NOTE: use the actual admin role gate and its redirects with an explicit test session.
jest.mock('../../../src/context/SessionContext.tsx', () => ({ useSession: () => mockContext }));
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'), useFocusEffect: (fn: () => void) => require('react').useEffect(fn, [fn]),
  router: { replace: jest.fn(), back: jest.fn(), canGoBack: () => true },
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({top:0,left:0,bottom:0,right:0}),
}));

const operator = {isAuthed:true, loading:false, roleLoaded:true, role:'admin', userId:'admin-a'};
let mockContext = operator;
let mockToken: () => Promise<string>;
const base = process.env.EXPO_PUBLIC_API_BASE_URL;
const realFetch = global.fetch;
type Reply = {headers:{get:(key:string) => null};status:number; ok:boolean; json: () => Promise<unknown>};
const wire = (data: unknown, status = 200): Reply => ({ headers:{get:() => null}, ok:status === 200, status, json:async () => data });
const flag = (name:string, enabled = false) => ({flag:name,enabled,description:'Private '+name,updated_at:null});
const list = (name = 'fixture-alpha') => wire({flags:[flag(name),flag('fixture-beta')]});
function history(name:string, actor:string, rowFlag = name) {
  return wire({flag:name, history:[{ id:'change',flag:rowFlag,old_enabled:false,new_enabled:true,
    changed_by_user_id:'operator',changed_by_name:actor,changed_at:'2026-12-15T10:00:00Z' }]});
}
function held() {
  let resolve!: (value: Reply) => void;
  const promise = new Promise<Reply>(done => { resolve = done; });
  return {resolve, promise};
}
let reply: (url:string, init:RequestInit) => Reply | Promise<Reply>;
const requests: {url:string; init:RequestInit}[] = [];
const press = (name:string) => fireEvent.press(screen.getByRole('button',{name}));
const toggle = (name = 'fixture-alpha') => screen.getByRole('switch',{name});
function signIn(id:string) {
  mockContext = {...operator,userId:id};
  mockToken = async () => observedOwnerAccessToken(id, 'session-'+id);
  setDiscoveryViewerFromSession(id);
  seedObservedOwnerSession(id, 'session-'+id);
}
beforeEach(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://admin.test';
  requests.length = 0;
  global.fetch = jest.fn(async (url,init: RequestInit = {}) => {
    requests.push({url:String(url),init});
    return reply(String(url),init);
  }) as unknown as typeof fetch;
  reply = () => list();
  signIn('admin-a');
});
afterEach(async () => {
  await cleanup(); disposeObservedOwnerSession(); setDiscoveryViewerFromSession(null);
  global.fetch = realFetch;
  if (base === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL = base;
});

it.each([{roleLoaded:false},{role:'user'},{isAuthed:false},{userId:'different'}])('does not read private admin rows without current authority %j', async patch => {
  mockContext = {...operator,...patch};
  await render(<FeatureFlagsScreen />);
  expect(requests.length).toBe(0);
  expect(screen.queryByText('Private fixture-alpha')).toBeNull();
});

it('keeps history separate, discards a late previous flag and checks the reply subject', async () => {
  const old = held();
  reply = url => url.endsWith('alpha/history') ? old.promise :
    url.endsWith('beta/history') ? history('fixture-beta','Current reviewer') : list();
  await render(<FeatureFlagsScreen />);
  await screen.findByText('Private fixture-alpha');
  await press('View history for fixture-alpha');
  await waitFor(() => expect(requests).toHaveLength(2));
  await press('Close flag history');
  await press('View history for fixture-beta');
  expect(await screen.findByText(/Current reviewer/)).toBeTruthy();
  await act(async () => { old.resolve(history('fixture-alpha','Earlier reviewer')); });
  expect(screen.queryByText(/Earlier reviewer/)).toBeNull();
  expect(screen.getByText(/Current reviewer/)).toBeTruthy();
  expect(requests.every(r => r.init.method === 'GET' && r.init.cache === 'no-store')).toBe(true);
});

it.each(['envelope','entry'])('withholds history for an unrelated %s', async level => {
  reply = url => url.endsWith('/history') ? history(level === 'entry' ? 'fixture-alpha':'other','Unrelated actor','other') : list();
  await render(<FeatureFlagsScreen />);
  await screen.findByText('Private fixture-alpha');
  await press('View history for fixture-alpha');
  expect(await screen.findByTestId('flag-history-error')).toBeTruthy();
  expect(screen.queryByText(/Unrelated actor/)).toBeNull();
});
it('removes the old list and open history on access loss', async () => {
  reply = url => url.endsWith('/history') ? history('fixture-alpha','Former actor') : list();
  const ui = await render(<FeatureFlagsScreen />);
  await screen.findByText('Private fixture-alpha');
  await press('View history for fixture-alpha');
  await screen.findByText(/Former actor/);
  mockContext = {...operator,role:'user'};
  await ui.rerender(<FeatureFlagsScreen />);
  expect(screen.queryByText('Private fixture-alpha')).toBeNull();
  expect(screen.queryByText(/Former actor/)).toBeNull();
});
it('retires the old list on another sign-in and ignores its delayed response', async () => {
  const old = held();
  reply = () => old.promise;
  const ui = await render(<FeatureFlagsScreen />);
  await waitFor(() => expect(requests).toHaveLength(1));
  reply = () => list('fixture-new');
  await act(async () => { signIn('admin-b'); });
  await ui.rerender(<FeatureFlagsScreen />);
  await act(async () => { old.resolve(list()); });
  expect(await screen.findByText('Private fixture-new')).toBeTruthy();
  expect(screen.queryByText('Private fixture-alpha')).toBeNull();
});

it('confirms an exact flag once, keeping visible state pending until the acknowledged update', async () => {
  const pending = held();
  reply = (_,init) => init.method === 'PATCH' ? pending.promise : list();
  await render(<FeatureFlagsScreen />);
  await screen.findByText('Private fixture-alpha');
  await act(async () => { void fireEvent(toggle(),'valueChange',true); });
  await waitFor(() => expect(requests.length).toBe(2));
  expect(toggle().props.value).toBe(false);
  expect(toggle().props.accessibilityState).toMatchObject({busy:true,disabled:true});
  await fireEvent(toggle(),'valueChange',true);
  expect(requests.length).toBe(2);
  expect(requests[1].url).toBe('https://admin.test/api/admin/feature-flags/fixture-alpha');
  expect(JSON.parse(String(requests[1].init.body))).toEqual({enabled:true});
  await act(async () => { pending.resolve(wire({flag:flag('fixture-alpha',true)})); });
  expect(toggle().props.value).toBe(true);
  expect(toggle('fixture-beta').props.value).toBe(false);
  expect(requests).toHaveLength(2);
});
it.each(['lost','wrong','opposite'])('reconciles %s acknowledgement by reading the list without resending', async problem => {
  let attempts = 0;
  reply = (_,init) => {
    if (init.method !== 'PATCH') return attempts ? wire({flags:[flag('fixture-alpha',true)]}) : list();
    attempts++;
    if (problem === 'lost') throw new Error('response unavailable');
    return wire({flag:flag(problem === 'wrong' ? 'unrelated' : 'fixture-alpha',problem !== 'opposite')});
  };
  await render(<FeatureFlagsScreen />);
  await screen.findByText('Private fixture-alpha');
  await fireEvent(toggle(),'valueChange',true);
  await waitFor(() => expect(requests).toHaveLength(3));
  await waitFor(() => expect(toggle().props.value).toBe(true));
  expect(screen.queryByText('Private unrelated')).toBeNull();
  expect(attempts).toBe(1);
});
it('withdraws rows and history on a server refusal while the role context is stale', async () => {
  reply = url => url.endsWith('/history') ? wire({error:'forbidden'},403) : list();
  await render(<FeatureFlagsScreen />);
  await screen.findByText('Private fixture-alpha');
  await press('View history for fixture-alpha');
  expect(await screen.findByTestId('feature-flags-error')).toBeTruthy();
  expect(screen.queryByText('Private fixture-alpha')).toBeNull();
  expect(screen.queryByText('Change History')).toBeNull();
});

it.each([401,403])('retires private data even on an empty HTTP %i denial', async status => {
  reply = url => url.endsWith('/history') ? {
    ...wire(null,status), json:async () => {throw new Error('No JSON')},
  } : list();
  await render(<FeatureFlagsScreen />);
  await screen.findByText('Private fixture-alpha');
  await press('View history for fixture-alpha');
  await waitFor(() => expect(screen.queryByText('Private fixture-alpha')).toBeNull());
  expect(screen.getByTestId('feature-flags-error')).toBeTruthy();
  expect(screen.queryByText('Change History')).toBeNull();
});

it('does not call the patch route after access is withdrawn during the token read', async () => {
  const ui = await render(<FeatureFlagsScreen />);
  await screen.findByText('Private fixture-alpha');
  let issue!: (value:string) => void;
  mockToken = () => new Promise(resolve => {issue = resolve;});
  await act(async () => { void fireEvent(toggle(),'valueChange',true); });
  mockContext = {...operator,role:'user'};
  await ui.rerender(<FeatureFlagsScreen />);
  await act(async () => { issue(observedOwnerAccessToken('admin-a','session-admin-a')); });
  expect(requests.filter(request => request.init.method === 'PATCH')).toHaveLength(0);
  expect(screen.queryByText('Private fixture-alpha')).toBeNull();
});

it('does not render conflicting list identities', async () => {
  reply = () => wire({flags:[flag('duplicate'),flag('duplicate',true)]});
  await render(<FeatureFlagsScreen />);
  expect(await screen.findByTestId('feature-flags-error')).toBeTruthy();
  expect(screen.queryByText('Private duplicate')).toBeNull();
});
