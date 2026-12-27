import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { router } from 'expo-router';
import { setDiscoveryViewerFromSession } from '../../../src/services/discoveryViewerScope.ts';
import {
  seedObservedOwnerSession, disposeObservedOwnerSession, observedOwnerAccessToken,
} from '../../../src/services/__tests__/observedOwnerSessionFixture.ts';
import { StampDetailModal } from '../../../src/components/stamps/StampDetailModal.tsx';
import { mapStamp } from '../../../src/services/passportStampMappers.ts';
import StampLink from '../[stampId]';
import { clearPostAuthRedirect, getPostAuthRedirect, postAuthDestination } from '../../../src/lib/postAuthRedirect.ts';

let mockId = 's1';
let mockViewer = 'owner';
let mockToken = '';
const request = jest.fn();

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useLocalSearchParams: () => ({ stampId: mockId }),
  router: { back: jest.fn(), canGoBack: jest.fn(), replace: jest.fn() },
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top:0, bottom:0, left:0, right:0 }),
}));
// NOTE: Use the actual observer, API and route with an SDK event stub and a synthetic account.
jest.mock('../../../src/lib/supabase.ts', () => {
  const sdk = require('../../../src/services/__tests__/observedAuthStub.ts');
  return { ...sdk, supabase: { auth: {
    ...sdk.supabase.auth, getUser: async () => ({ data: { user: { id: mockViewer } } }),
  } } };
});
jest.mock('../../../src/services/apiToken.ts', () => ({
  ...jest.requireActual('../../../src/services/apiToken.ts'), freshToken: async () => mockToken,
}));
// NOTE: no native capture, artwork, animation, clipboard or remote experiment.
jest.mock('../../../src/hooks/useStampShare', () => ({ useStampShare: () => ({ cardRef:null, sharing:false }) }));
// NOTE: the sheet's unrelated admirer feed has its own request lifecycle.
jest.mock('../../../src/components/stamps/StampAdmireBlock.tsx', () => ({ StampAdmireBlock: () => null }));
jest.mock('../../../src/components/StampArtwork', () => ({ StampArtwork: () => null }));
jest.mock('../../../src/components/StampShareCard', () => ({ StampShareCard: () => null }));
jest.mock('../../../src/context/FeatureFlagsContext', () => ({ useFeatureFlags: () => ({ isEnabled: () => false }) }));
jest.mock('../../../src/hooks/useNavBarCollapse', () => ({
  ...jest.requireActual('../../../src/hooks/useNavBarCollapse'), useNavBarScrollHandler: () => undefined, NavBarFiller: () => null }));
jest.mock('expo-clipboard', () => ({ ...jest.requireActual('expo-clipboard'), setStringAsync: jest.fn() }));
// NOTE: keep the sheet mounted without starting a native modal transition in Jest.
jest.mock('react-native', () => {
  const rn = jest.requireActual('react-native');
  return new Proxy(rn, { get(target, prop, receiver) {
    if (prop === 'Modal') return ({children,visible}: {children:React.ReactNode;visible:boolean}) =>
      visible ? require('react').createElement(target.View, null, children) : null;
    return Reflect.get(target, prop, receiver);
  }});
});

const originalFetch = global.fetch;
const originalOrigin = process.env.EXPO_PUBLIC_API_BASE_URL;
const stamp = { id:'s1', userId:'owner', titleOverride:'Tokyo', sourceType:'trip', earnedAt:'2026-01-01T00:00:00Z',
  displayOnPassport:true, isRevoked:false, visibility:'private' };
const response = (data: unknown, status = 200) => ({ status, ok: status === 200, json:async () => data });
const unavailable = response({},404);
function signIn(user: string) {
  mockViewer = user;
  mockToken = observedOwnerAccessToken(user,'session-' + user);
  setDiscoveryViewerFromSession(user);
  seedObservedOwnerSession(user,'session-' + user);
}
beforeEach(() => {
  jest.clearAllMocks();
  mockId = 's1';
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  signIn('owner');
  global.fetch = request.mockReset().mockResolvedValue(unavailable);
});
afterEach(async () => {
  await cleanup();
  disposeObservedOwnerSession();
  setDiscoveryViewerFromSession(null);
  global.fetch = originalFetch;
  if (originalOrigin === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL = originalOrigin;
});

it.each([true, false])('leaves the stamp for the actual caller or Passport, history = %s', async warm => {
  jest.mocked(router.canGoBack).mockReturnValue(warm);
  await render(<StampLink />);
  await fireEvent.press(await screen.findByText('Go back'));
  if (warm) {
    expect(router.back).toHaveBeenCalledTimes(1);
    expect(router.replace).not.toHaveBeenCalled();
  } else {
    expect(router.back).not.toHaveBeenCalled();
    expect(router.replace).toHaveBeenCalledWith('/(tabs)/passport');
  }
  expect(screen.getByRole('button', { name:'Back' })).toBeTruthy();
});

it('retains a functioning header after a retry and respects non-owner access', async () => {
  jest.mocked(router.canGoBack).mockReturnValue(true);
  request.mockResolvedValueOnce(unavailable).mockResolvedValueOnce(response({stamp:{ ...stamp, userId:'other', visibility:'public' }}));
  await render(<StampLink />);
  await fireEvent.press(await screen.findByText('Try again'));
  expect(await screen.findByText('Tokyo')).toBeTruthy();
  expect(screen.queryByLabelText('Show on Passport')).toBeNull();
  await fireEvent.press(screen.getByRole('button', {name:'Back'}));
  expect(router.back).toHaveBeenCalledTimes(1);
});

it.each(['page', 'sheet'])('the Passport switch of the %s keeps its name and value while it is saved, and says it is busy', async where => {
  request.mockResolvedValueOnce(response({ stamp }));
  await render(where === 'page' ? <StampLink /> : <StampDetailModal visible isOwner stamp={mapStamp(stamp as never)} onClose={jest.fn()} />);
  const passport = () => screen.getByRole('switch', { name: 'Show on Passport' });
  await screen.findByText('Show on Passport');
  request.mockImplementation(() => new Promise(() => {}));
  await act(async () => { void fireEvent(passport(), 'valueChange', false); });
  expect(passport().props.value).toBe(true);
  expect(passport().props).toMatchObject({ disabled: true, accessibilityState: { busy: true }, accessibilityHint: 'Saving' });
});

it('removes owner content and controls when switching accounts on the same link', async () => {
  request.mockResolvedValueOnce(response({ stamp }));
  await render(<StampLink />);
  expect(await screen.findByLabelText('Show on Passport')).toBeTruthy();
  await act(async () => { signIn('other'); });
  expect(screen.queryByText('Tokyo')).toBeNull();
  expect(screen.queryByLabelText('Show on Passport')).toBeNull();
  expect(await screen.findByText('Try again')).toBeTruthy();
});

it('ignores the previous link when its reply arrives after the new link was refused', async () => {
  let release!: (response: unknown) => void;
  request.mockImplementationOnce(() => new Promise(done => { release=done; }));
  const view = await render(<StampLink />);
  await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
  mockId = 's2';
  await view.rerender(<StampLink />);
  await screen.findByText('Try again');
  await act(async () => { release(response({stamp})); });
  expect(screen.queryByText('Tokyo')).toBeNull();
  expect(screen.queryByLabelText('Show on Passport')).toBeNull();
});

it.each([{id:'wrong'}, {visibility:undefined}, {isRevoked:undefined}, {displayOnPassport:undefined}])(
  'withholds unverified stamp content %j', async patch => {
    request.mockResolvedValueOnce(response({ stamp: { ...stamp, ...patch } }));
    await render(<StampLink />);
    expect(screen.queryByText('Tokyo')).toBeNull();
    expect(screen.queryByText('Share')).toBeNull();
    expect(await screen.findByText('Try again')).toBeTruthy();
  });

it('reconciles a mismatched visibility reply before allowing sharing', async () => {
  request.mockResolvedValueOnce(response({stamp})).mockResolvedValueOnce(response({id:'another',visibility:'public'}))
    .mockResolvedValueOnce(response({stamp}));
  await render(<StampLink />);
  await fireEvent.press(await screen.findByText('Public'));
  expect(screen.queryByText('Share')).toBeNull();
  expect(request).toHaveBeenCalledTimes(3);
  expect(request.mock.calls[1][1].method).toBe('PATCH');
  expect(await screen.findByText(/could not confirm/i)).toBeTruthy();
});

it('rechecks an uncertain display change without repeating the write', async () => {
  request.mockResolvedValueOnce(response({stamp})).mockRejectedValueOnce(new Error('missing response'))
    .mockResolvedValueOnce(response({stamp:{...stamp,displayOnPassport:false}}));
  await render(<StampLink />);
  await fireEvent(await screen.findByLabelText('Show on Passport'), 'valueChange', false);
  expect((await screen.findByLabelText('Show on Passport')).props.value).toBe(false);
  expect(request.mock.calls.map(([,options]) => options.method ?? 'GET')).toEqual(['GET','PATCH','GET']);
});

it('honors a matching receipt once and allows sharing only after the reply', async () => {
  let finish!: (response: unknown) => void;
  request.mockResolvedValueOnce(response({stamp})).mockImplementationOnce(() => new Promise(done => { finish=done; }));
  await render(<StampLink />);
  const change = await screen.findByText('Public');
  await act(async () => { void fireEvent.press(change); });
  await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
  expect(screen.queryByText('Share')).toBeNull();
  await act(async () => { finish(response({ id: 's1', visibility: 'public' })); });
  expect(await screen.findByText('Share')).toBeTruthy();
  expect(request).toHaveBeenCalledTimes(2);
});

function OwnerSheet() {
  const [current, setCurrent] = React.useState(() => mapStamp({ ...stamp, visibility:'public' }));
  return <StampDetailModal visible isOwner stamp={current} onClose={jest.fn()} onStampUpdated={setCurrent} />;
}

it('withholds sharing in the Passport sheet while a privacy change is pending and reconciles a lost reply', async () => {
  let finish!: (result: unknown) => void;
  request.mockImplementationOnce(() => new Promise(done => { finish=done; })).mockResolvedValueOnce(response({stamp}));
  await render(<OwnerSheet />);
  expect(await screen.findByText('Share')).toBeTruthy();
  const change = screen.getByText('Private');
  await act(async () => { void fireEvent.press(change); });
  await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
  const visibleDuringWrite = !!screen.queryByText('Share');
  await act(async () => { finish(response({}, 503)); });
  expect(visibleDuringWrite).toBe(false);
  expect(screen.queryByText('Share')).toBeNull();
  expect(request.mock.calls.map(([,options]) => options.method ?? 'GET')).toEqual(['PATCH','GET']);
});

it('withholds sharing when a privacy write and its read both fail, then retries only the read', async () => {
  request.mockResolvedValueOnce(response({},503)).mockResolvedValueOnce(response({},503))
    .mockResolvedValueOnce(response({stamp}));
  await render(<OwnerSheet />);
  await fireEvent.press(await screen.findByText('Private'));
  expect(screen.queryByText('Share')).toBeNull();
  await fireEvent.press(screen.getByRole('button', {name:'Check settings again'}));
  expect(request.mock.calls.map(([,options]) => options.method ?? 'GET')).toEqual(['PATCH','GET','GET']);
  expect(screen.queryByText('Share')).toBeNull();
  expect(screen.getByRole('button',{name:'Private',selected:true})).toBeTruthy();
});

describe('a stamp link opened while signed out', () => {
  beforeEach(() => {
    clearPostAuthRedirect();
    disposeObservedOwnerSession();
    setDiscoveryViewerFromSession(null);
  });

  it('offers Sign in, and signing in returns to the stamp', async () => {
    const view = await render(<StampLink />);
    expect(await screen.findByText('Sign in to view this stamp.')).toBeTruthy();
    expect(screen.queryByText('Try again')).toBeNull();
    expect(getPostAuthRedirect()).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Sign in' }));
    expect(router.replace).toHaveBeenCalledWith('/(auth)/sign-in');
    expect(postAuthDestination()).toBe('/stamp/s1');
    expect(request).not.toHaveBeenCalled();

    // Back on the stamp after signing in: it loads and the detour is finished.
    await view.unmount();
    signIn('owner');
    request.mockResolvedValueOnce(response({ stamp }));
    await render(<StampLink />);
    expect(await screen.findByText('Tokyo')).toBeTruthy();
    expect(getPostAuthRedirect()).toBeNull();
  });

  it('keeps an unusual id as one path segment', async () => {
    mockId = 'a/b c';
    await render(<StampLink />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Sign in' }));
    expect(postAuthDestination()).toBe('/stamp/a%2Fb%20c');
  });
});
