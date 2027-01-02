import React from 'react';
import { AppState } from 'react-native';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { mapProjection } from '../../../services/passportProjection.ts';
import TrustScreen from '../TrustScreen.tsx';
import { bumpSocialVersion } from '../../../hooks/useSocialVersion.ts';
import { invalidateDiscoveryCaches, setDiscoveryViewerFromSession } from '../../../services/discoveryViewerScope.ts';
import { seedObservedOwnerSession, disposeObservedOwnerSession, emitObservedAuthEvent, observedOwnerSession, observedOwnerAccessToken } from '../../../services/__tests__/observedOwnerSessionFixture.ts';

// NOTE: intentionally exhaustive — controlled SDK session and current viewer.
jest.mock('../../../lib/supabase.ts', () => require('../../../services/__tests__/observedAuthStub.ts'));
// NOTE: intentionally exhaustive — allow an auth change without moving the target.
jest.mock('../../../context/SessionContext.tsx', () => ({ useSession: () => ({ userId: mockUser }) }));
jest.mock('../../../services/apiToken.ts', () => ({
  ...jest.requireActual('../../../services/apiToken.ts'), freshToken: jest.fn(async () => mockToken),
}));
// The default test router only runs on mount. Follow real refocus and target changes.
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useFocusEffect: (cb: () => void) => require('react').useEffect(cb, [cb]),
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('../passportTelemetry.ts', () => ({ ...jest.requireActual('../passportTelemetry.ts'), trackTrustSummaryViewed: jest.fn() }));
import { trackTrustSummaryViewed } from '../passportTelemetry.ts';

const me = '11111111-1111-4111-8111-111111111111';
const them = '22222222-2222-4222-8222-222222222222';
const third = '33333333-3333-4333-8333-333333333333';
let mockUser = me;
let mockToken: string;
const original = global.fetch;
const base = process.env.EXPO_PUBLIC_API_BASE_URL;
const requests: string[] = [];
function data(id: string) {
  return {
    userId: id, identity: { userId: id, handle: id === them ? 'mai' : 'lin' },
    viewerContext: id === mockUser ? 'self' : 'following',
    trust: { label: id === them ? 'First traveler' : 'New traveler', score: id === mockUser ? 81 : null,
      ...(id === mockUser ? { recoveryHints: ['Owner guidance'] } : {}), confidence: 'high', strengths: [] },
    capabilities: { actions: { can_view_trust: true } }, credentials: [],
  };
}
const good = (value: unknown) => ({ ok: true, status: 200, json: async () => value });
const denied = { ok: false, status: 403, json: async () => ({ message: 'Internal review detail' }) };
const extras = (label = 'City guide') => good({ contributions: { level: label }, viewerContext: 'following',
  verifiedBuddyReviews: { asBuddy: 2, asTraveler: 1, averageAsBuddy: 4.5 } });
let read: (path: string) => unknown;
beforeEach(() => {
  jest.clearAllMocks();
  mockUser = me;
  setDiscoveryViewerFromSession(me);
  seedObservedOwnerSession(me, 'initial');
  mockToken = observedOwnerAccessToken(me, 'initial');
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  requests.length = 0;
  read = path => path.endsWith('/projection') ? good({ projection: data(them) }) : extras();
  global.fetch = jest.fn(async (url: string) => {
    requests.push(url);
    return read(url);
  }) as unknown as typeof fetch;
});
afterEach(async () => {
  await cleanup();
  jest.useRealTimers();
  disposeObservedOwnerSession();
  setDiscoveryViewerFromSession(null);
  global.fetch = original;
  if (base === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL = base;
});

it('resolves the handle once and uses only the resolved traveler for reputation and telemetry', async () => {
  await render(<TrustScreen userId="@mai" />);
  await screen.findByText('City guide');
  expect(screen.getByText('Verified Buddy service')).toBeTruthy();
  expect(requests).toEqual(['https://api.test/api/passport/%40mai/projection', 'https://api.test/api/passport/' + them + '/contributions']);
  expect(trackTrustSummaryViewed).toHaveBeenCalledWith({ subjectId: them, hasScore: false });
  for (const [,init] of (global.fetch as jest.Mock).mock.calls) expect(init).toMatchObject({ cache: 'no-store', credentials: 'omit', redirect: 'error' });
});

it.each(['subject','identity','access','restricted','self','token'])('rejects mismatched %s before loading reputation', async kind => {
  const p = data(them);
  if (kind === 'subject') p.userId = third;
  if (kind === 'identity') p.identity.userId = third;
  if (kind === 'access') p.capabilities.actions.can_view_trust = false;
  if (kind === 'restricted') Object.assign(p, { restricted: { reason: 'blocked' } });
  if (kind === 'self') p.viewerContext = 'self';
  if (kind === 'token') mockToken = observedOwnerAccessToken(me, 'replaced');
  read = path => path.endsWith('/projection') ? good({ projection: p }) : extras();
  await render(<TrustScreen userId={them} />);
  expect(screen.queryByText('First traveler')).toBeNull();
  expect(screen.queryByText('City guide')).toBeNull();
  expect(requests).toHaveLength(kind === 'token' ? 0 : 1);
  expect(trackTrustSummaryViewed).not.toHaveBeenCalled();
});

it('keeps scores and recovery advice confined to the resolved self view', async () => {
  read = path => path.endsWith('/projection') ? good({ projection: { ...data(them), trust: data(me).trust } }) : good(null);
  const view = await render(<TrustScreen userId={them} />);
  await screen.findByText('New traveler');
  expect(screen.queryByText('Owner guidance')).toBeNull();
  expect(screen.queryByText('81')).toBeNull();
  read = path => path.endsWith('/projection') ? good({ projection: data(me) }) : good(null);
  await view.rerender(<TrustScreen />);
  await screen.findByText('Owner guidance');
  expect(screen.getByText('81')).toBeTruthy();
});

it.each(['unfollow', 'scope', 'session', 'switch'])('retires Trust, contributions and released review counts on %s', async kind => {
  await render(<TrustScreen userId={them} />);
  await screen.findByText('City guide');
  read = () => denied;
  await act(async () => {
    if (kind === 'unfollow') bumpSocialVersion();
    else if (kind === 'scope') invalidateDiscoveryCaches();
    else {
      if (kind === 'switch') mockUser = third;
      setDiscoveryViewerFromSession(mockUser);
      mockToken = observedOwnerAccessToken(mockUser, 'new');
      emitObservedAuthEvent('SIGNED_IN', observedOwnerSession(mockUser, 'new'));
    }
  });
  expect(screen.queryByText('First traveler')).toBeNull();
  expect(screen.queryByText('City guide')).toBeNull();
  expect(screen.queryByText('Verified Buddy service')).toBeNull();
  expect(screen.queryByText('Internal review detail')).toBeNull();
});

it.each(['projection', 'contributions'])('discards a late %s from the previous subject', async slow => {
  let finish!: () => void;
  const gate = new Promise<void>(resolve => { finish = resolve; });
  read = async path => {
    const old = path.includes(them);
    if (old && path.endsWith('/'+slow)) await gate;
    return path.endsWith('/projection') ? good({ projection: data(old ? them : third) }) : extras(old ? 'City guide' : 'New guide');
  };
  const view = await render(<TrustScreen userId={them} />);
  await waitFor(() => expect(requests.some(x => x.endsWith('/'+slow))).toBe(true));
  await view.rerender(<TrustScreen userId={third} />);
  await screen.findByText('New guide');
  await act(async () => { finish(); });
  expect(screen.queryByText('First traveler')).toBeNull();
  expect(screen.queryByText('City guide')).toBeNull();
  expect(screen.getByText('New traveler')).toBeTruthy();
});

it('refreshes at the dynamic cutoff and supports a new authorized retry', async () => {
  jest.useFakeTimers();
  await render(<TrustScreen userId={them} />);
  await screen.findByText('City guide');
  read = () => denied;
  await act(async () => { jest.advanceTimersByTime(30_000); });
  expect(screen.queryByText('First traveler')).toBeNull();
  expect(screen.queryByText('Verified Buddy service')).toBeNull();
  read = path => path.endsWith('/projection') ? good({ projection: data(them) }) : extras('Restored');
  await fireEvent.press(screen.getByText('Tap to retry'));
  await screen.findByText('Restored');
});

it.each(['blocked', 'changed audience'])('honors a newer %s response while loading contributions', async change => {
  read = path => path.endsWith('/projection') ? good({ projection: data(them) }) : good(change === 'blocked'
    ? { contributions: null, restricted: true }
    : { contributions: { level: 'Hidden' }, viewerContext: 'public', verifiedBuddyReviews: { asBuddy: 4, asTraveler: 1 } });
  await render(<TrustScreen userId={them} />);
  expect(screen.queryByText('First traveler')).toBeNull();
  expect(screen.queryByText('Verified Buddy service')).toBeNull();
  expect(screen.queryByText('Hidden')).toBeNull();
  expect(screen.getByText('Tap to retry')).toBeTruthy();
});

it('does not show released counts when the contribution read changes session during decoding', async () => {
  read = path => path.endsWith('/projection') ? good({ projection: data(them) }) : {
    ok: true, status: 200, json: async () => {
      read = () => denied;
      emitObservedAuthEvent('SIGNED_IN', observedOwnerSession(me, 'new'));
      return extras().json();
    },
  };
  await render(<TrustScreen userId={them} />);
  expect(screen.queryByText('City guide')).toBeNull();
  expect(screen.queryByText('Verified Buddy service')).toBeNull();
});

it('retains an authorized summary on an ordinary contribution outage without inventing ratings', async () => {
  read = path => path.endsWith('/projection') ? good({ projection: data(them) }) : { ok: false, status: 503 };
  await render(<TrustScreen userId={them} />);
  expect(screen.getByText('First traveler')).toBeTruthy();
  expect(screen.queryByText('Verified Buddy service')).toBeNull();
});

it('clears private content in the background and rechecks on return', async () => {
  const handlers = new Set<(value: string) => void>();
  const spy = jest.spyOn(AppState, 'addEventListener').mockImplementation((event, fn) => {
    const callback = fn as (value: string) => void;
    if (event === 'change') handlers.add(callback);
    return { remove: () => { handlers.delete(callback); } };
  });
  try {
    await render(<TrustScreen userId={them} />);
    await screen.findAllByText('City guide');
    const before = requests.length;
    read = () => denied;
    await act(async () => { handlers.forEach(fn => fn('background')); });
    expect(screen.queryAllByText('City guide')).toHaveLength(0);
    expect(requests).toHaveLength(before);
    await act(async () => { handlers.forEach(fn => fn('active')); });
    expect(requests.length).toBeGreaterThan(before);
    expect(screen.queryAllByText('City guide')).toHaveLength(0);
  } finally { spy.mockRestore(); }
});

it('keeps the Passport preview aligned with the Trust screen for hidden scores and unmeasured confidence', () => {
  const p = { ...data(them), trust: { ...data(me).trust, confidence: null } };
  expect(mapProjection(p).trust?.score).toBeNull();
  expect(mapProjection(p).trust?.confidence).toBeNull();
  expect(mapProjection(data(me)).trust?.score).toBe(81);
  expect(mapProjection({ ...p, capabilities: { actions: {} } }).trust).toBeNull();
  expect(mapProjection({ ...p, restricted: { reason: 'blocked' } }).trust).toBeNull();
});
