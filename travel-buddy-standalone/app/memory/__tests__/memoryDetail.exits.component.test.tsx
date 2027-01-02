/**
 * Every state of /memory/:id has a way out, with and without history. A Memory
 * opened from a shared link is the only screen in the stack, where a plain
 * router.back() does nothing.
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react-native';
import MemoryDetailScreen from '../[id].tsx';
import { router } from 'expo-router';
import { clearPostAuthRedirect, getPostAuthRedirect } from '../../../src/lib/postAuthRedirect.ts';
import { setDiscoveryViewerFromSession } from '../../../src/services/discoveryViewerScope.ts';
import { seedObservedOwnerSession, disposeObservedOwnerSession, observedOwnerAccessToken } from '../../../src/services/__tests__/observedOwnerSessionFixture.ts';

let mockStack: string[] = [];
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: {
    push: jest.fn(),
    canGoBack: () => mockStack.length > 1,
    back: jest.fn(() => { if (mockStack.length > 1) mockStack.pop(); }),
    replace: jest.fn((href: string) => { mockStack.splice(-1, 1, href); }),
  },
  useFocusEffect: (cb: () => void) => jest.requireActual('react').useEffect(cb, [cb]),
  useLocalSearchParams: () => ({ id: '33333333-3333-4333-8333-333333333333' }),
}));
// NOTE: intentionally exhaustive — exercise the real observer against a controlled SDK.
jest.mock('../../../src/lib/supabase.ts', () => jest.requireActual('../../../src/services/__tests__/observedAuthStub.ts'));
// NOTE: intentionally exhaustive — current UI viewer is controlled independently of the SDK.
jest.mock('../../../src/context/SessionContext', () => ({ useSession: () => ({ userId: mockUser }) }));
jest.mock('../../../src/services/apiToken.ts', () => ({
  ...jest.requireActual('../../../src/services/apiToken.ts'), freshToken: jest.fn(async () => mockToken),
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
// NOTE: intentionally exhaustive — isolate detail from native pickers and the optional panels.
jest.mock('../../../src/hooks/useMediaPicker.ts', () => ({ useMediaPicker: () => ({ pickMedia: jest.fn() }) }));
// NOTE: intentionally exhaustive — actions have separate suites.
jest.mock('../../../src/features/memories/actions/MemoryActionBar.tsx', () => ({ MemoryActionBar: () => null, isAutoAction: () => false }));
// NOTE: intentionally exhaustive — social controls have separate suites.
jest.mock('../../../src/features/memories/social/MemorySocialBar.tsx', () => ({ MemorySocialBar: () => null }));
// NOTE: intentionally exhaustive — no shared experience lookup in this test.
jest.mock('../../../src/features/memories/RememberTogetherPanel.tsx', () => ({ RememberTogetherPanel: () => null }));
// NOTE: intentionally exhaustive — the owner controls have their own test.
jest.mock('../../../src/features/memories/MemoryResurfacingControl.tsx', () => ({ MemoryResurfacingControl: () => null }));
// NOTE: intentionally exhaustive — telemetry has its own test.
jest.mock('../../../src/features/passport/useMemoryViewedTelemetry.ts', () => ({ useMemoryViewedTelemetry: jest.fn() }));

const me = '11111111-1111-4111-8111-111111111111';
const id = '33333333-3333-4333-8333-333333333333';
const HERE = `/memory/${id}`;
let mockUser = me;
let mockToken = '';
const base = process.env.EXPO_PUBLIC_API_BASE_URL;
const original = global.fetch;
const loaded = () => ({ ok: true, status: 200, json: async () => ({ memory: {
  id, ownerId: me, title: 'Night market', visibility: 'public', state: 'published',
  createdAt: '2026-10-16T10:00:00Z', items: [], tags: [],
} }) });
const failed = (status: number) => ({ ok: false, status, json: async () => ({ message: 'Private server detail' }) });
let read: () => unknown;
let remove: () => unknown;

const STACKS = {
  'with history': { before: ['/wall', '/passport', HERE], after: ['/wall', '/passport'] },
  'on an empty stack': { before: [HERE], after: ['/(tabs)'] },
};
type Opened = keyof typeof STACKS;
const opened = Object.keys(STACKS) as Opened[];

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  mockUser = me;
  setDiscoveryViewerFromSession(me);
  seedObservedOwnerSession(me, 'one');
  mockToken = observedOwnerAccessToken(me, 'one');
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  read = loaded;
  remove = () => ({ ok: true, status: 204, json: async () => ({}) });
  global.fetch = jest.fn(async (url: string, init?: { method?: string }) => {
    if (init?.method === 'DELETE') return remove();
    return url.endsWith(`/api/memories/${id}`) ? read() : failed(404);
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

async function confirmDelete() {
  await fireEvent.press(await screen.findByTestId('memory-owner-menu'));
  const press = (title: string) => (Alert.alert as jest.Mock).mock.calls.filter((c) => c[0] === title).at(-1)![2]
    .find((btn: { text: string }) => btn.text === 'Delete').onPress();
  await act(async () => { press('Memory options'); });
  await act(async () => { void press('Delete memory?'); });
}

it.each([[null, '@lab_ana'], ['Ana Reyes', 'Ana Reyes']])('the owner whose shown name is %s is "%s"', async (name, shown) => {
  mockStack = [HERE];
  const answer = await loaded().json();
  read = () => ({ ok: true, status: 200, json: async () => ({ memory: { ...answer.memory, owner: { id: me, handle: 'lab_ana', name, avatarUrl: null } } }) });
  await render(<MemoryDetailScreen />);
  expect(await screen.findByText(shown)).toBeTruthy();
  expect(screen.queryByText('lab_ana')).toBeNull();
});

describe.each(opened)('opened %s', (how) => {
  const { before, after } = STACKS[how];
  beforeEach(() => { mockStack = [...before]; });

  it('the header Back leaves a loaded Memory once', async () => {
    await render(<MemoryDetailScreen />);
    await screen.findAllByText('Night market');
    await fireEvent.press(screen.getByRole('button', { name: 'Back' }));
    expect(mockStack).toEqual(after);
  });

  it('a pending read can be left', async () => {
    read = () => new Promise(() => {});
    await render(<MemoryDetailScreen />);
    await fireEvent.press(screen.getByRole('button', { name: 'Go back' }));
    expect(mockStack).toEqual(after);
  });

  it('a signed-out visitor can leave', async () => {
    mockUser = '';
    await render(<MemoryDetailScreen />);
    await screen.findByText('Sign in to view this Memory.');
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Go back' }));
    expect(mockStack).toEqual(after);
  });

  it('a signed-out visitor can sign in, and comes back to this Memory', async () => {
    mockUser = '';
    await render(<MemoryDetailScreen />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Sign in' }));
    expect(jest.mocked(router.replace).mock.calls).toEqual([['/(auth)/sign-in']]);
    expect(getPostAuthRedirect()).toBe(HERE);
    clearPostAuthRedirect();
  });

  it.each([['missing or withdrawn', 404], ['temporarily unreadable', 503]])('a %s Memory can be left', async (_name, status) => {
    read = () => failed(status);
    await render(<MemoryDetailScreen />);
    await screen.findByRole('button', { name: 'Retry' });
    expect(screen.queryByText('Private server detail')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Go back' }));
    expect(mockStack).toEqual(after);
  });

  it('Retry opens the Memory without navigating', async () => {
    read = () => failed(503);
    await render(<MemoryDetailScreen />);
    read = loaded;
    await fireEvent.press(await screen.findByRole('button', { name: 'Retry' }));
    await screen.findAllByText('Night market');
    expect(mockStack).toEqual(before);
  });

  it('a deletion exits once, and only after it is acknowledged', async () => {
    let acknowledge!: (value: unknown) => void;
    remove = () => new Promise((resolve) => { acknowledge = resolve; });
    await render(<MemoryDetailScreen />);
    await confirmDelete();
    expect(mockStack).toEqual(before);
    await act(async () => { acknowledge({ ok: true, status: 204, json: async () => ({}) }); });
    expect(mockStack).toEqual(after);
  });

  it('a refused deletion stays and says so', async () => {
    remove = () => failed(500);
    await render(<MemoryDetailScreen />);
    await confirmDelete();
    expect(Alert.alert).toHaveBeenCalledWith('Could not delete', expect.any(String));
    expect(screen.getAllByText('Night market').length).toBeGreaterThan(0);
    expect(mockStack).toEqual(before);
  });
});

it('a deletion acknowledged after the person already left does not go back again', async () => {
  mockStack = ['/wall', '/passport', HERE];
  let acknowledge!: (value: unknown) => void;
  remove = () => new Promise((resolve) => { acknowledge = resolve; });
  const view = await render(<MemoryDetailScreen />);
  await confirmDelete();
  await act(async () => { router.back(); });
  await view.unmount();
  await act(async () => { acknowledge({ ok: true, status: 204, json: async () => ({}) }); });
  expect(mockStack).toEqual(['/wall', '/passport']);
  expect(Alert.alert).not.toHaveBeenCalledWith('Could not delete', expect.any(String));
});
