import React from 'react';
import { Alert } from 'react-native';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { bumpSocialVersion } from '../../../src/hooks/useSocialVersion.ts';
import { setDiscoveryViewerFromSession } from '../../../src/services/discoveryViewerScope.ts';
import { seedObservedOwnerSession, disposeObservedOwnerSession, emitObservedAuthEvent, observedOwnerSession, observedOwnerAccessToken } from '../../../src/services/__tests__/observedOwnerSessionFixture.ts';
import { router } from 'expo-router';
import Timeline from '../timeline.tsx';
import { MemoryCollection } from '../../../src/features/memories/social/MemoryCollection.tsx';
import { RememberTogetherPanel } from '../../../src/features/memories/RememberTogetherPanel.tsx';

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'), router: { back: jest.fn(), push: jest.fn() },
  useFocusEffect: (cb: () => void) => require('react').useEffect(cb, [cb]),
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
const viewer = '11111111-1111-4111-8111-111111111111';
const subject = '22222222-2222-4222-8222-222222222222';
const first = '33333333-3333-4333-8333-333333333333';
const second = '44444444-4444-4444-8444-444444444444';
let mockUser: string | null = viewer;
let mockToken = '';
const original = global.fetch;
const base = process.env.EXPO_PUBLIC_API_BASE_URL;
const calls: { url: string; init?: RequestInit }[] = [];
const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
beforeEach(() => {
  jest.clearAllMocks();
  mockUser = viewer;
  setDiscoveryViewerFromSession(viewer);
  seedObservedOwnerSession(viewer, 'one');
  mockToken = observedOwnerAccessToken(viewer, 'one');
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  calls.length = 0;
  read = defaults;
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    calls.push({url, init});
    return read(url, init);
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

const host = { userId: subject, name: 'Host', handle: null, avatarUrl: null };
const invite = { invitationId: first, host, memoryId: second, memoryTitle: 'Dinner', invitedAt: null };
const suggestion = { id: second, startedAt: '2026-02-02T05:00:00Z', endedAt: null, city: 'Lima',
  country: 'Peru', previewUrls: [], captureCount: 1, state: 'candidate' };
const confirmed = { ok: true, episodeId: second, state: 'confirmed', memoryId: first, replayed: false, mediaAttached: 1 };
const disabled = { ok: false, status: 404, json: async () => ({ error: 'feature_disabled' }) };
function defaults(url: string) {
  if (url.includes('shared-experience-invitations')) return ok({ invitations: [invite] });
  if (url.endsWith('/shared-experience')) return ok({ sharedExperience: { hostMemoryId: first, viewerRole: 'host',
    experienceId: second, members: [{ ...host, userId: viewer, memoryId: first, role: 'host' }],
    pending: [], invitable: [host] } });
  if (url.includes('memory-candidates')) return ok({ candidates: [suggestion] });
  if (url.includes('/trips/me')) return ok({ trips: [{ id: first, name: 'Tour', startDate: '2026-02-01', endDate: '2026-02-03' }] });
  if (url.includes('/users/')) return ok({ memories: [{ id: second, title: 'My own album', ownerId: viewer, state: 'draft' }], nextCursor: null });
  return ok({ timeline: { rows: [], truncated: false } });
}
let read: (url: string, init?: RequestInit) => unknown;
const writes = () => calls.filter(c => c.init?.method !== 'GET');
const press = async (id: string) => { await fireEvent.press(await screen.findByTestId(id)); };
const change = () => emitObservedAuthEvent('SIGNED_IN', observedOwnerSession(viewer, 'next'));
function Detail() {
  return <MemoryCollection>{access => <RememberTogetherPanel access={access} memoryId={first} viewerId={viewer} />}</MemoryCollection>;
}

it.each([
  ['accept', 'shared-invitation-accept-' + first],
  ['decline', 'shared-invitation-decline-' + first],
  ['keep', 'candidate-keep-' + second],
  ['dismiss', 'candidate-dismiss-' + second],
  ['detect', 'candidates-trip-' + first],
  ['pick album', 'shared-invitation-link-' + first],
  ['invite', 'remember-together-invite-' + subject],
])('refuses %s when token refresh hands back the next session', async (action, id) => {
  await render(action === 'invite' ? <Detail /> : <Timeline />);
  if (action === 'detect') await press('candidates-find');
  await screen.findByTestId(id);
  mockToken = observedOwnerAccessToken(viewer, 'next');
  await press(id);
  expect(writes()).toHaveLength(0);
  expect(calls.some(x => x.url.includes('/users/'))).toBe(false);
});

it.each(['success', 'error'])('does not navigate or alert after a late keep %s', async mode => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  let finish!: (body: unknown) => void;
  read = url => url.endsWith('/confirm') ? new Promise(resolve => { finish = resolve; }) : defaults(url);
  await render(<Timeline />);
  await press('candidate-keep-' + second);
  await waitFor(() => expect(writes()).toHaveLength(1));
  await act(async () => { change(); finish(mode === 'success' ? ok(confirmed) : disabled); });
  expect(router.push).not.toHaveBeenCalled();
  expect(alert).not.toHaveBeenCalled();
});

it('checks the active view again when the native confirmation returns', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const panel = await render(<Detail />);
  await press('remember-together-end');
  const finish = alert.mock.calls[0]?.[2]?.[1]?.onPress;
  expect(finish).toBeInstanceOf(Function);
  await panel.unmount();
  await act(async () => { finish?.(); });
  expect(writes()).toHaveLength(0);
});

it('keeps exits available while disabled and retires their confirmation on a social change', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  read = url => url.endsWith('/shared-experience-invitations') ? disabled
    : url.endsWith('/shared-experience-exits') ? ok({ invitations: [], hosting: [], memberships: [{ experienceId: second, myMemoryId: null }] }) : defaults(url);
  await render(<Timeline />);
  await press('shared-exit-leave-' + second);
  const finish = alert.mock.calls[0]?.[2]?.[1]?.onPress;
  expect(finish).toBeInstanceOf(Function);
  await act(async () => { bumpSocialVersion(); });
  await act(async () => { finish?.(); });
  expect(writes()).toHaveLength(0);
});

it('shows pending once, sends the chosen album once and never reports an opposite answer as consent', async () => {
  let finish!: (value: unknown) => void;
  read = url => url.endsWith('/accept') ? new Promise(resolve => { finish = resolve; }) : defaults(url);
  await render(<Timeline />);
  await press('shared-invitation-link-' + first);
  const pick = await screen.findByTestId('shared-invitation-pick-' + second);
  await act(async () => { await Promise.all([fireEvent.press(pick), fireEvent.press(pick)]); });
  await waitFor(() => expect(writes()).toHaveLength(1));
  expect(JSON.parse(String(writes()[0]?.init?.body))).toEqual({ memoryId: second });
  expect(screen.queryByText(/You are remembering this together/)).toBeNull();
  expect(screen.queryByTestId('shared-invitations-pending')).toBeTruthy();
  await act(async () => { finish(ok({ outcome: 'declined', experienceId: null })); });
  expect(screen.queryByText(/You are remembering this together/)).toBeNull();
  expect(screen.getByText(/could not confirm/i)).toBeTruthy();
});

it('reconciles a confirmed candidate once using its stable operation key', async () => {
  read = url => url.endsWith('/confirm') ? ok(confirmed) : defaults(url);
  await render(<Timeline />);
  await press('candidate-keep-' + second);
  await waitFor(() => expect(router.push).toHaveBeenCalledWith('/memory/' + first));
  expect(writes()).toHaveLength(1);
  expect(writes()[0]?.init?.headers).toEqual(expect.objectContaining({ 'Idempotency-Key': 'memory-candidate:' + second }));
  for (const { init } of calls) {
    expect(init?.cache).toBe('no-store');
    expect(init?.signal).toBeDefined();
    expect(init?.redirect).toBe('error');
  }
});

it('the trip picker reads a dated trip for the active viewer through the same authorized client', async () => {
  const { listMyTrips } = jest.requireActual<typeof import('../../../src/services/trips.ts')>('../../../src/services/trips.ts');
  const signal = new AbortController().signal;
  const trips = await listMyTrips({ signal, isCurrent: () => true });
  expect(trips).toEqual([expect.objectContaining({ id: first, startDate: '2026-02-01', endDate: '2026-02-03' })]);
  expect(calls[0]?.init?.cache).toBe('no-store');
});

it.each([403, 404, 409])('retires an unavailable candidate after HTTP %i before the user can retry', async status => {
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  read = url => url.endsWith('/reject') ? { ok: false, status, json: async () => ({ error: 'not_found' }) } : defaults(url);
  await render(<Timeline />);
  await press('candidate-dismiss-' + second);
  expect(screen.queryByTestId('candidate-' + second)).toBeNull();
  expect(router.push).not.toHaveBeenCalled();
});

it('targets the host album when the host opens a different visible linked Memory', async () => {
  read = (url, init) => init?.method === 'POST' ? ok({ outcome: 'invited', invitationId: first })
    : ok({ sharedExperience: { hostMemoryId: second, viewerRole: 'host', experienceId: subject,
      members: [{ ...host, userId: viewer, memoryId: second, role: 'host' }, { ...host, userId: first, memoryId: first, role: 'participant' }],
      pending: [], invitable: [host] } });
  await render(<Detail />);
  await press('remember-together-invite-' + subject);
  expect(writes().map(w => w.url)).toEqual(['https://api.test/api/memories/' + second + '/shared-experience/invitations']);
});

it('withholds invitations and pending names on an unrelated shared-experience reply', async () => {
  read = () => ok({ sharedExperience: { hostMemoryId: second, viewerRole: 'host', experienceId: subject,
    members: [{ ...host, userId: viewer, role: 'host', memoryId: second }], pending: [], invitable: [host] } });
  await render(<Detail />);
  await screen.findByTestId('remember-together-error');
  expect(screen.queryByText('Host')).toBeNull();
});

it('prevents a late private album list from reopening after a decline', async () => {
  let finish!: (reply: unknown) => void;
  read = url => url.includes('/users/') ? new Promise(resolve => { finish = resolve; })
    : url.endsWith('/decline') ? ok({ outcome: 'declined', experienceId: null }) : defaults(url);
  await render(<Timeline />);
  await press('shared-invitation-link-' + first);
  await waitFor(() => expect(finish).toBeDefined());
  await press('shared-invitation-decline-' + first);
  await act(async () => { finish(defaults('/users/')); });
  expect(screen.queryByText('My own album')).toBeNull();
  expect(writes()).toHaveLength(1);
});

it('keeps a successful confirmation from reaching a different login while decoding its receipt', async () => {
  let finish!: (reply: unknown) => void;
  read = url => url.endsWith('/confirm') ? { ok: true, status: 200, json: () => new Promise(resolve => { finish = resolve; }) } : defaults(url);
  await render(<Timeline />);
  await press('candidate-keep-' + second);
  await waitFor(() => expect(finish).toBeDefined());
  await act(async () => { change(); finish(confirmed); });
  expect(router.push).not.toHaveBeenCalled();
  expect(writes()).toHaveLength(1);
});
