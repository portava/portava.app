import React from 'react';
import { AppState } from 'react-native';
import { act, render } from '@testing-library/react-native';
import { router } from 'expo-router';
import { CompassProvider, useCompassContext } from '../../../context/CompassContext.tsx';
import { useCompassFrontload } from '../../../hooks/compass/useCompassFrontload.ts';
import { CompassStatusCard } from '../CompassStatusCard.tsx';
import { _resetDiscoveryViewerScopeForTests, setDiscoveryViewerFromSession, invalidateDiscoveryCaches } from '../../../services/discoveryViewerScope.ts';
import { disposeObservedOwnerSession, emitObservedAuthEvent, observedOwnerSession, seedObservedOwnerSession } from '../../../services/__tests__/observedOwnerSessionFixture.ts';

// NOTE: Observe attempted navigation without a native stack.
jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));
// NOTE: Supply SDK events to the real owner observer.
jest.mock('../../../lib/supabase.ts', () => {
  const listeners = new Set<unknown>();
  return { isSupabaseConfigured: true, supabase: {auth: {listeners,
    onAuthStateChange(listener: unknown) {
      listeners.add(listener);
      return {data:{subscription:{unsubscribe:()=>listeners.delete(listener)}}};
    },
  }}};
});
// NOTE: Vary the active account without a remote login.
jest.mock('../../../context/SessionContext.tsx', () => ({ useSession: () => ({userId:mockViewer,isAuthed:!!mockViewer}) }));
// NOTE: Use a local token for the corresponding session.
jest.mock('../../../services/apiToken.ts', () => ({ freshToken: async () => mockToken }));

const originalFetch = globalThis.fetch;
const base = process.env.EXPO_PUBLIC_API_BASE_URL;
const initialState = AppState.currentState;
let mockViewer: string | null;
let mockToken: string;
let current: ReturnType<typeof useCompassContext>;
let setup: ReturnType<typeof useCompassFrontload>;
function Setup() {
  setup = useCompassFrontload();
  current = useCompassContext();
  return null;
}
function tree(showCard = true) {
  return <CompassProvider><Setup />{showCard && <CompassStatusCard />}</CompassProvider>;
}
function payload(path: string, label: string, boostEnabled: unknown = true) {
  return new Response(JSON.stringify(path.includes('active-reward') ?
    {tier:'local_guide', tierLabel:label, badges:['trusted_guide'], visibilityMessage:'Active', boostEnabled, privateField:'secret'} :
    {tier0:[{type:'feature_flags', tier:0, data:{COMPASS_ENABLED:true}}, {type:'blocked_users',tier:0,data:{blockedUserIds:['secret']}}],
      tier1:[{type:'notification_preview',data:'secret'}]}));
}
function signIn(account: string, session: string) {
  mockViewer = account;
  const auth = observedOwnerSession(account,session);
  mockToken = auth.access_token;
  emitObservedAuthEvent('SIGNED_IN',auth);
  setDiscoveryViewerFromSession(account);
}
beforeEach(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  AppState.currentState = 'active';
  mockViewer = 'alice';
  mockToken = seedObservedOwnerSession('alice','first').access_token;
  setDiscoveryViewerFromSession('alice');
  jest.clearAllMocks();
  globalThis.fetch = jest.fn(async path => payload(String(path),'Alice tier'));
});
afterEach(() => {
  disposeObservedOwnerSession();
  _resetDiscoveryViewerScopeForTests();
  jest.restoreAllMocks();
  globalThis.fetch = originalFetch;
  AppState.currentState = initialState;
  if (base === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL = base;
});
it('loads only tier zero at startup and reads the reward once when Passport opens', async () => {
  const view = await render(tree(false));
  expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  expect(globalThis.fetch).toHaveBeenCalledWith('https://api.test/api/compass/frontload?maxTier=0&only=feature_flags',expect.objectContaining({cache:'no-store'}));
  expect(current.compassEnabled).toBe(true);
  expect(setup.compassEnabled).toBe(true);
  await view.rerender(tree());
  expect(globalThis.fetch).toHaveBeenCalledTimes(2);
  expect(view.getByText('Alice tier')).toBeTruthy();
  expect(JSON.stringify([current.reward,current.feedTier0])).not.toContain('secret');
});
it('retires the visible card and both callbacks across an account switch, then clears on logout', async () => {
  const view = await render(tree());
  let target = view.getByRole('button');
  while (!target.props.onPress && !target.props.onClick && target.parent) target = target.parent;
  const press = target.props.onPress ?? target.props.onClick;
  expect(typeof press).toBe('function');
  const oldNav = setup.postNavEvent;
  globalThis.fetch = jest.fn(async path => payload(String(path),'Bob tier'));
  await act(async () => signIn('bob','second'));
  expect(view.queryByText('Alice tier')).toBeNull();
  expect(view.getByText('Bob tier')).toBeTruthy();
  jest.mocked(globalThis.fetch).mockClear();
  await act(async () => { press(); oldNav('passport'); });
  expect(router.push).not.toHaveBeenCalled();
  expect(globalThis.fetch).not.toHaveBeenCalled();
  await act(async () => {
    mockViewer = null;
    emitObservedAuthEvent('SIGNED_OUT', null);
    setDiscoveryViewerFromSession(null);
  });
  expect(view.queryByText('Bob tier')).toBeNull();
  expect(current.feedTier0).toBeNull();
  expect(current.reward).toBeNull();
  expect(setup.compassEnabled).toBe(false);
});
it.each(['session','permission'])('rejects delayed replies after a %s change with the same viewer', async change => {
  const release: Array<() => void> = [];
  globalThis.fetch = jest.fn(path => new Promise<Response>(resolve => release.push(() => resolve(payload(String(path),'Old tier')))));
  const view = await render(tree());
  expect(release.length).toBeGreaterThan(0);
  globalThis.fetch = jest.fn(async path => payload(String(path),'New tier'));
  await act(async () => {
    if (change === 'session') signIn('alice','replaced');
    else invalidateDiscoveryCaches();
  });
  await act(async () => { release.forEach(done => done()); });
  expect(view.queryByText('Old tier')).toBeNull();
  expect(view.getByText('New tier')).toBeTruthy();
  expect(current.reward?.tierLabel).toBe('New tier');
});
it('clears while hidden, refetches on return and withholds an opted-out or malformed response', async () => {
  const listeners = new Set<(s:'active'|'background')=>void>();
  jest.spyOn(AppState,'addEventListener').mockImplementation((_, listener) => {
    listeners.add(listener);
    return {remove:()=>{listeners.delete(listener);}};
  });
  const view = await render(tree());
  expect(view.getByText('Alice tier')).toBeTruthy();
  await act(async () => { listeners.forEach(send=>send('background')); });
  expect(view.queryByText('Alice tier')).toBeNull();
  expect(current.feedTier0).toBeNull();
  globalThis.fetch = jest.fn(async path => payload(String(path),'Hidden tier',false));
  await act(async () => { listeners.forEach(send=>send('active')); });
  expect(globalThis.fetch).toHaveBeenCalledTimes(2);
  expect(view.queryByText('Hidden tier')).toBeNull();
  globalThis.fetch = jest.fn(async path => String(path).includes('active-reward') ?
    payload(String(path),'Invalid tier','false') : new Response(JSON.stringify({compassEnabled:true,tier0:[]})));
  await act(async () => { invalidateDiscoveryCaches(); });
  expect(current.reward).toBeNull();
  expect(current.compassEnabled).toBe(false);
  expect(view.queryByText('Invalid tier')).toBeNull();
});
