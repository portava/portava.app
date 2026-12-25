/**
 * The appeals page of the administrators: every appeal with what was given as evidence, in both forms.
 *
 * The page, the queue and the services are real. The network and the login are not. A web link is a page that the
 * person chose, so nothing may load it, and only a press opens it, in the browser.
 */
import React from 'react';
import { Linking } from 'react-native';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react-native';

jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('../../../src/hooks/useRequireAdmin', () => ({ ...jest.requireActual('../../../src/hooks/useRequireAdmin'), useRequireAdmin: jest.fn() }));
let mockRole = 'admin';
jest.mock('../../../src/context/SessionContext', () => ({
  ...jest.requireActual('../../../src/context/SessionContext'),
  useSession: () => ({ isAuthed: true, loading: false, userId: 'admin-one', roleLoaded: true, role: mockRole }),
}));
jest.mock('../../../src/services/apiToken', () => ({
  ...jest.requireActual('../../../src/services/apiToken'),
  freshToken: jest.fn(async () => require('../../../src/services/__tests__/observedOwnerSessionFixture.ts').observedOwnerAccessToken('admin-one', 'initial')),
}));
// Only the SDK transport is synthetic. Exercise the app's sign-in observer.
jest.mock('../../../src/lib/supabase.ts', () => {
  const actual = jest.requireActual('../../../src/lib/supabase.ts');
  const listeners = new Set();
  return { ...actual, isSupabaseConfigured: true, supabase: { ...actual.supabase, auth: {
    ...actual.supabase.auth, listeners,
    onAuthStateChange: (listener: unknown) => { listeners.add(listener); return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } }; },
  } } };
});
// NOTE: intentional stub — the shared one leaves out whether a picture may stay on the device, and that a screen reader finds it.
jest.mock('expo-image', () => ({ Image: (props: object) => jest.requireActual('react').createElement(jest.requireActual('react-native').View, props) }));
import { setDiscoveryViewerFromSession } from '../../../src/services/discoveryViewerScope.ts';
import { seedObservedOwnerSession, disposeObservedOwnerSession } from '../../../src/services/__tests__/observedOwnerSessionFixture.ts';
import AdminAppealsScreen from '../appeals';

const A1 = '11111111-1111-4111-8111-111111111111', LINK = 'https://example.com/album?id=1', PHOTO = 'https://storage.test/1.jpg?token=t';
const appeal = (over: object = {}) => ({
  id: A1, appellantId: 'u-1', appellant: { handle: 'bob', displayName: 'Bob', avatarUrl: null }, targetType: 'account_warning', targetId: 'w-1',
  reason: 'It was not me.', evidence: { kind: 'none' }, state: 'submitted', moderatorId: null, resolutionNote: null, createdAt: '2026-12-24T10:00:00Z', updatedAt: '2026-12-24T10:00:00Z', ...over,
});
type Reply = { status: number; body: unknown };
let calls: string[] = [];
let queue: (address: URL) => Reply, evidence: () => Reply | Promise<Reply>;
const originalFetch = globalThis.fetch, base = process.env.EXPO_PUBLIC_API_BASE_URL;
const page = (appeals: object[], total = appeals.length): Reply => ({ status: 200, body: { appeals, total, page: 1, limit: 30 } });

beforeEach(() => {
  calls = [];
  mockRole = 'admin';
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  setDiscoveryViewerFromSession('admin-one');
  seedObservedOwnerSession('admin-one', 'initial');
  evidence = () => { throw new Error('nobody asked for it'); };
  globalThis.fetch = jest.fn(async (url: string) => {
    calls.push(String(url));
    const { status, body } = await (String(url).endsWith('/evidence') ? evidence() : queue(new URL(String(url))));
    return { ok: status < 300, status, json: async () => body };
  }) as unknown as typeof fetch;
  jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
});
afterEach(async () => {
  await cleanup();
  disposeObservedOwnerSession();
  setDiscoveryViewerFromSession(null);
  jest.mocked(Linking.openURL).mockRestore();
  globalThis.fetch = originalFetch;
  if (base === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = base;
});
async function show(over: object) {
  queue = () => page([appeal(over)]);
  await render(<AdminAppealsScreen />);
  await screen.findByTestId(`appeal-${A1}`);
}
const press = (role: 'button' | 'link', name: string) => act(async () => { fireEvent.press(screen.getByRole(role, { name })); });
const pictures = () => screen.queryAllByRole('image').map((p) => [p.props.accessibilityLabel, p.props.source, p.props.cachePolicy]);
const looks = () => calls.filter((url) => url === `https://api.test/api/appeals/${A1}/evidence`).length;

it('lists what was appealed, by whom and why, beginning with those nobody has looked at', async () => {
  await show({});
  expect(calls).toEqual(['https://api.test/api/appeals?page=1&limit=30&state=submitted']);
  for (const words of ['1 appeal', 'Account warning', /Bob · @bob · .* · Submitted/, 'It was not me.', 'No evidence was given.']) expect(screen.getByText(words)).toBeTruthy();
});

describe('a photo', () => {
  it('opens only when it is asked for, does not stay on the device, and goes again', async () => {
    evidence = () => ({ status: 200, body: { photo: { state: 'ok', url: PHOTO } } });
    await show({ evidence: { kind: 'photo' } });
    expect([looks(), pictures()]).toEqual([0, []]);
    await press('button', 'Show photo of this appeal');
    expect([looks(), pictures()]).toEqual([1, [['Photo of this appeal', PHOTO, 'none']]]);
    await press('button', 'Hide photo of this appeal');
    expect(pictures()).toEqual([]);
  });

  it.each([
    ['gone', /no longer exists/], ['unavailable', /could not be read right now/], ['not_opened', /not a photo the appellant uploaded/],
  ])('that is %s says so', async (state, words) => {
    evidence = () => ({ status: 200, body: { photo: { state } } });
    await show({ evidence: { kind: 'photo' } });
    await press('button', 'Show photo of this appeal');
    expect([screen.queryByText(words) !== null, pictures()]).toEqual([true, []]);
  });

  it.each([
    ['the server refuses', { status: 403, body: { error: 'own_booking' } }],
    ['the answer is not understood', { status: 200, body: { photo: { state: 'ok', url: 'javascript:alert(1)' } } }],
  ])('when %s, the administrator reads it', async (_what, answer) => {
    evidence = () => answer;
    await show({ evidence: { kind: 'photo' } });
    await press('button', 'Show photo of this appeal');
    expect([screen.getByRole('alert').props.children, pictures()]).toEqual(['The photos could not be loaded. Try again.', []]);
  });
});

describe('a web link', () => {
  it('is shown in full with the host it leads to, is not loaded, and opens when it is pressed', async () => {
    await show({ evidence: { kind: 'link', url: LINK, host: 'example.com' } });
    expect(screen.getByText(LINK)).toBeTruthy();
    expect([pictures(), jest.mocked(Linking.openURL).mock.calls, calls.filter((url) => url.includes('example.com')), looks()]).toEqual([[], [], [], 0]);
    await press('link', 'Open the link on example.com');
    expect(jest.mocked(Linking.openURL).mock.calls).toEqual([[LINK]]);
  });

  it('that cannot be opened says so', async () => {
    jest.mocked(Linking.openURL).mockRejectedValue(new Error('no browser'));
    await show({ evidence: { kind: 'link', url: LINK, host: 'example.com' } });
    await press('link', 'Open the link on example.com');
    expect(await screen.findByText('The link could not be opened.')).toBeTruthy();
  });

  it.each([
    ['is a script', { kind: 'link', url: 'javascript:alert(1)', host: 'x' }], ['is of a kind nobody knows', { kind: 'video' }], ['is missing', undefined], ['is unusable', { kind: 'unusable' }],
  ])('that %s is not offered, and the appeal is still listed', async (_what, given) => {
    await show({ evidence: given });
    expect(screen.getByText(/neither a photo nor a web link/)).toBeTruthy();
    expect([screen.queryAllByRole('link').length, screen.queryAllByRole('button', { name: /photo/ }).length]).toEqual([0, 0]);
  });
});

it('the others are one press away, and an empty queue says which', async () => {
  queue = (address) => (address.searchParams.get('state') === 'submitted' ? page([]) : page([appeal({ state: 'denied', resolutionNote: 'The log shows it.' })]));
  await render(<AdminAppealsScreen />);
  await screen.findByText('No appeals are submitted.');
  await press('button', 'All');
  await screen.findByText('Moderator note: The log shows it.');
  expect(calls.at(-1)).toBe('https://api.test/api/appeals?page=1&limit=30');
});

it.each([
  ['the server refuses', { status: 503, body: {} }],
  ['a part of the page is missing', page([appeal()], 2)],
  ['an older server does not say how many there are', { status: 200, body: { appeals: [appeal()], page: 1, limit: 30 } }],
])('when %s, it is an error with a way to try again, not an empty queue', async (_what, answer) => {
  let first = true;
  queue = () => { const now = first; first = false; return now ? answer : page([appeal()]); };
  await render(<AdminAppealsScreen />);
  await screen.findByTestId('appeals-error');
  expect(screen.queryByTestId('appeals-empty')).toBeNull();
  await press('button', 'Try again');
  await screen.findByTestId(`appeal-${A1}`);
});

it('nobody but an administrator sees or loads it', async () => {
  mockRole = 'user';
  queue = () => page([appeal()]);
  await render(<AdminAppealsScreen />);
  expect([calls, screen.queryAllByText('Appeals').length]).toEqual([[], 0]);
});
