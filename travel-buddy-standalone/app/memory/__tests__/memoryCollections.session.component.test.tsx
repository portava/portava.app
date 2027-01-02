import React from 'react';
import { AppState } from 'react-native';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { bumpSocialVersion } from '../../../src/hooks/useSocialVersion.ts';
import { invalidateDiscoveryCaches, setDiscoveryViewerFromSession } from '../../../src/services/discoveryViewerScope.ts';
import { seedObservedOwnerSession, disposeObservedOwnerSession, emitObservedAuthEvent, observedOwnerSession, observedOwnerAccessToken } from '../../../src/services/__tests__/observedOwnerSessionFixture.ts';
import Saved from '../saved.tsx';
import Timeline from '../timeline.tsx';
import People from '../people-history.tsx';
import Place from '../place-history.tsx';
import { ProfileMemoryAlbums } from '../../../src/features/memories/social/ProfileMemoryAlbums.tsx';

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'), router: { back: jest.fn(), push: jest.fn() },
  useFocusEffect: (cb: () => void) => require('react').useEffect(cb, [cb]),
  useLocalSearchParams: () => ({ personId: mockTarget, placeId: mockTarget, name: 'Old contact', label: 'Private label' }),
}));
// NOTE: intentionally exhaustive — a controlled SDK with the real app sign-in observer.
jest.mock('../../../src/lib/supabase.ts', () => require('../../../src/services/__tests__/observedAuthStub.ts'));
// NOTE: intentionally exhaustive — the UI sign-in and the credential can change independently.
jest.mock('../../../src/context/SessionContext', () => ({ useSession: () => ({ userId: mockUser }) }));
jest.mock('../../../src/services/apiToken.ts', () => ({
  ...jest.requireActual('../../../src/services/apiToken.ts'), freshToken: jest.fn(async () => mockToken),
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
// NOTE: intentionally exhaustive — these header actions have independent suites.
jest.mock('../../../src/features/memories/candidates/CandidateInbox.tsx', () => ({ CandidateInbox: () => null }));
jest.mock('../../../src/features/memories/SharedExperienceInvitations.tsx', () => ({ SharedExperienceInvitations: () => null }));

const viewer = '11111111-1111-4111-8111-111111111111';
const subject = '22222222-2222-4222-8222-222222222222';
const first = '33333333-3333-4333-8333-333333333333';
const second = '44444444-4444-4444-8444-444444444444';
let mockUser: string | null = viewer;
let mockTarget = subject;
let mockToken = '';
const original = global.fetch;
const base = process.env.EXPO_PUBLIC_API_BASE_URL;
const calls: { url: string; init?: RequestInit }[] = [];
function Profile() { return <ProfileMemoryAlbums userId={mockTarget} />; }
const screens = [['saved', Saved], ['timeline', Timeline], ['people', People], ['place', Place], ['profile', Profile]] as const;
const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
const denied = { ok: false, status: 403, json: async () => ({ message: 'private diagnostic' }) };
function album(id = first, title = 'Private album') {
  return { id, title, ownerId: subject, state:'published', savedByMe:true, visibility:'public',
    createdAt: '2026-09-01T00:00:00Z', locationCity:'Paris', items: [], cover: null };
}
function listed(id = first, title = 'Private album', target = subject) {
  const page = { rows: [{ memory_id: id, title, occurred_at: '2026-09-01T00:00:00Z' }], truncated: false };
  return ok({ history: { ...page, placeId: target }, sharedHistory: { ...page, personId: target }, timeline: page,
    memories: [album(id, title)], truncated: false, nextCursor: null });
}
let read: (url: string) => unknown;
beforeEach(() => {
  jest.clearAllMocks();
  mockUser = viewer;
  mockTarget = subject;
  setDiscoveryViewerFromSession(viewer);
  seedObservedOwnerSession(viewer, 'one');
  mockToken = observedOwnerAccessToken(viewer, 'one');
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  calls.length = 0;
  read = () => listed();
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    calls.push({url, init});
    return read(url);
  }) as unknown as typeof fetch;
});
afterEach(async () => {
  await cleanup();
  jest.restoreAllMocks();
  disposeObservedOwnerSession();
  setDiscoveryViewerFromSession(null);
  global.fetch = original;
  if (base === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL = base;
});
for (const [name, Screen] of screens) {
  it(name + ' retires visible content, rechecks on return and withholds a denied read', async () => {
    const listener = jest.spyOn(AppState, 'addEventListener');
    const change = (state: 'background' | 'active') => act(async () => {
      for (const [type, handle] of listener.mock.calls) if (type === 'change') handle(state);
    });
    await render(<Screen />);
    await screen.findByText('Private album');
    read = () => denied;
    await change('background');
    expect(screen.queryByText('Private album')).toBeNull();
    await change('active');
    expect(calls).toHaveLength(2);
    expect(screen.queryByText('Private album')).toBeNull();
    expect(screen.queryByText('private diagnostic')).toBeNull();
    expect(screen.getByTestId(name === 'profile' ? 'profile-memories-error' : 'memory-rows-error')).toBeTruthy();
  });
  it(name + ' refuses a delayed result after another login by the same account', async () => {
    let finish!: (value: unknown) => void;
    read = () => new Promise(resolve => { finish = resolve; });
    await render(<Screen />);
    await waitFor(() => expect(calls).toHaveLength(1));
    await act(async () => {
      emitObservedAuthEvent('SIGNED_IN', observedOwnerSession(viewer, 'two'));
      finish(listed());
    });
    expect(screen.queryByText('Private album')).toBeNull();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.init?.signal?.aborted).toBe(true);
  });
  it(name + ' rechecks a visible card after a relationship or consent change', async () => {
    await render(<Screen />);
    await screen.findByText('Private album');
    read = () => listed(second, 'Current album');
    await act(async () => bumpSocialVersion());
    expect(screen.queryByText('Private album')).toBeNull();
    expect(screen.getByText('Current album')).toBeTruthy();
    read = () => denied;
    await act(async () => invalidateDiscoveryCaches());
    expect(screen.queryByText('Current album')).toBeNull();
    expect(calls).toHaveLength(3);
    expect(calls.every(c => c.init?.cache === 'no-store' && c.init?.redirect === 'error')).toBe(true);
  });
  it(name + ' never dispatches with another session token', async () => {
    mockToken = observedOwnerAccessToken(viewer, 'two');
    await render(<Screen />);
    expect(calls).toHaveLength(0);
    expect(screen.queryByText('Private album')).toBeNull();
  });
}

it.each([People, Place])('binds the history rows and title to the current subject', async Screen => {
  let finish!: (value: unknown) => void;
  read = url => url.endsWith(subject) ? new Promise(resolve => { finish = resolve; }) : listed(second, 'Current album', second);
  const view = await render(<Screen />);
  await waitFor(() => expect(calls).toHaveLength(1));
  mockTarget = second;
  await view.rerender(<Screen />);
  await screen.findByText('Current album');
  await act(async () => finish(listed()));
  expect(screen.queryByText('Private album')).toBeNull();
  expect(screen.getByText('Current album')).toBeTruthy();
});
it.each([People, Place])('refuses history for an unrelated subject', async Screen => {
  read = () => listed(first, 'Private album', second);
  await render(<Screen />);
  expect(screen.queryByText('Private album')).toBeNull();
  expect(screen.getByTestId('memory-rows-error')).toBeTruthy();
});
it('hides the previous name when a session switches to an unrelated viewer', async () => {
  const view = await render(<People />);
  await screen.findByText('Private album');
  mockUser = second;
  await act(async () => {
    setDiscoveryViewerFromSession(second);
    emitObservedAuthEvent('SIGNED_IN', observedOwnerSession(second, 'two'));
  });
  await view.rerender(<People />);
  expect(screen.queryByText(/Old contact/)).toBeNull();
  expect(screen.queryByText('Private album')).toBeNull();
  expect(calls).toHaveLength(1);
});

it.each(['denied', 'blocked', 'wrong owner', 'stalled cursor', 'malformed', 'overlap', 'success'])('rechecks the album continuation (%s)', async mode => {
  read = url => {
    if (!url.includes('cursor=')) return ok({ memories: [album()], nextCursor: '2026-09-01T00:00:00Z' });
    if (mode === 'denied') return denied;
    if (mode === 'blocked') return ok({ memories: [] });
    if (mode === 'overlap') return ok({ memories: [album()], nextCursor: null });
    if (mode === 'malformed') return ok({});
    const next = album(second, 'Next album');
    if (mode === 'wrong owner') next.ownerId = first;
    return ok({ memories: [next], nextCursor: mode === 'stalled cursor' ? '2026-09-01T00:00:00Z' : null });
  };
  await render(<Profile />);
  await fireEvent.press(await screen.findByTestId('profile-memories-more'));
  if (mode === 'success') {
    expect(screen.getByText('Next album')).toBeTruthy();
    expect(screen.getByText('Private album')).toBeTruthy();
  } else {
    expect(screen.queryByText('Next album')).toBeNull();
    expect(screen.queryByText('Private album')).toBeNull();
    expect(screen.getByTestId('profile-memories-error')).toBeTruthy();
  }
});
