import React from 'react';
import { Animated, AppState } from 'react-native';
import { expectSeparateAction } from '../../__fixtures__/accessibilityGroup.ts';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react-native';
import { router } from 'expo-router';
import { NotificationToastProvider, showNotificationToast } from '../../components/NotificationToast.tsx';
import { invalidateDiscoveryCaches, setDiscoveryViewerFromSession } from '../../services/discoveryViewerScope.ts';
import { disposeObservedOwnerSession, emitObservedAuthEvent, observedOwnerSession, observedOwnerAccessToken, seedObservedOwnerSession } from '../../services/__tests__/observedOwnerSessionFixture.ts';

// NOTE: intentionally exhaustive — control the observed SDK only.
jest.mock('../../lib/supabase.ts', () => require('../../services/__tests__/observedAuthStub.ts'));
// NOTE: intentionally exhaustive — no SDK context bootstrap.
jest.mock('../../context/SessionContext.tsx', () => ({useSession: () => ({ userId: first })}));
// NOTE: intentionally exhaustive — no external subscriptions.
jest.mock('../../services/telegraphRealtimeService.ts', () => ({telegraphRealtime: { subscribe: () => () => {} }}));
jest.mock('../../services/apiToken.ts', () => ({
  ...jest.requireActual('../../services/apiToken.ts'), freshToken: () => mockToken(),
}));
// NOTE: intentionally exhaustive — no native push registration.
jest.mock('../../services/pushTokenService.ts', () => ({getDeviceTimezone: () => 'UTC'}));
// NOTE: intentionally exhaustive — navigation is observed, not performed. The route params are the tap's.
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn(), setParams: jest.fn(), back: jest.fn() },
  useFocusEffect: () => {},
  useLocalSearchParams: () => mockParams,
}));
// Expose the exact retained press handler after native unmount.
jest.mock('react-native', () => {
  const real = jest.requireActual('react-native');
  return new Proxy(real, { get: (target, key) => key === 'Pressable' ? target.View : Reflect.get(target, key) });
});
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({top: 0, bottom: 0, left: 0, right: 0}),
}));
// NOTE: intentionally exhaustive — omit navigation chrome and real avatars.
jest.mock('../useNavBarCollapse', () => ({useNavBarScrollHandler: () => () => {}, NavBarFiller: () => null}));
// NOTE: intentionally exhaustive — only the focus interval belongs to this screen.
jest.mock('../usePosts', () => ({FEED_FOCUS_TTL_MS: 1000}));
// NOTE: intentionally exhaustive — no profile lookups.
jest.mock('../../components/interaction/UserAvatarButton', () => ({UserAvatarButton: () => null}));
// NOTE: intentionally exhaustive — no profile lookups.
jest.mock('../../components/interaction/UserNameButton', () => ({UserNameButton: () => null}));
import ActivityCenter from '../../../app/notifications.tsx';

const first = '11111111-1111-4111-8111-111111111111';
const second = '22222222-2222-4222-8222-222222222222';
const F1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const F2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const original = global.fetch;
const base = process.env.EXPO_PUBLIC_API_BASE_URL;
let mockToken: () => Promise<string>;
let mockParams: Record<string, string | undefined> = {};
let reply: (url: string, init?: RequestInit) => unknown;
const calls: { url: string; body?: unknown }[] = [];
const wire = (value: unknown, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => value });
function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>(r => { resolve = r; });
  return { promise, resolve };
}
const featured = (id: string, featuredId = F1, postId = 'post1', extra: Record<string, unknown> = {}) => ({
  id, userId: first, category: 'admin' as const, priority: 'important' as const, eventType: 'featured.permission_request',
  title: 'Selected as Featured', body: 'Tap to grant permission.', createdAt: new Date().toISOString(),
  actionUrl: `/post/${postId}?featured_permission=1`, readAt: null, expiresAt: null, imageUrl: null,
  sourceType: 'portava_featured', sourceId: featuredId, actorId: null,
  metadata: { featuredId, postId, category: id === 'noteB' ? 'food' : 'travel' }, privacyLevel: 'standard', dismissedAt: null, ...extra,
});
const filler = (n: number, tag: string) => Array.from({ length: n }, (_, i) => ({ ...featured(`${tag}${i}`), eventType: 'admin.notice', actionUrl: null, metadata: {}, sourceId: null }));
const list = (notifications: unknown[], total = notifications.length, nextCursor: string | null = null) => wire({ notifications, total, nextCursor });
const posts = () => calls.filter(c => c.url.includes('-permission/'));

beforeEach(() => {
  jest.clearAllMocks();
  mockToken = async () => observedOwnerAccessToken(first, 'one');
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  setDiscoveryViewerFromSession(first);
  seedObservedOwnerSession(first, 'one');
  calls.length = 0;
  mockParams = { featuredRequest: 'noteA' };
  reply = url => url.includes('unread') ? wire({ unreadCount: 1 }) : list([featured('noteA')]);
  global.fetch = jest.fn(async (url, init) => {
    calls.push({ url: String(url), body: init?.body ? JSON.parse(String(init.body)) : undefined });
    return reply(String(url), init);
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
async function change(kind: 'switch' | 'session') {
  await act(async () => {
    if (kind === 'session') return void invalidateDiscoveryCaches();
    mockToken = async () => observedOwnerAccessToken(second, 'new');
    setDiscoveryViewerFromSession(second);
    emitObservedAuthEvent('SIGNED_IN', observedOwnerSession(second, 'new'));
  });
}
function pressHandler(text: string): () => void {
  let node: ReturnType<typeof screen.getByText> | null = screen.getAllByText(text)[0]!;
  while (node && typeof node.props.onPress !== 'function') node = node.parent;
  if (!node) throw new Error('Missing button');
  return node.props.onPress;
}
const panel = () => within(screen.getByTestId('featured-entry-panel'));
const panelButtons = () => panel().queryAllByLabelText(/(Accept|Decline) Featured permission/);
const press = (label: string) => screen.getByTestId('featured-entry-panel') && panel().getByLabelText(label).props.onPress;

describe('toast and activity center entry', () => {
  it('dismisses the notification independently of opening the request', async () => {
    // Jest has no native animation driver. Complete the transitions on JS.
    const timing = Animated.timing;
    jest.spyOn(Animated, 'spring').mockImplementation((value, config) => {
      if (typeof config.toValue !== 'number') throw new Error('Expected a numeric toast position');
      return timing(value, { toValue: config.toValue, duration: 0, useNativeDriver: false });
    });
    jest.spyOn(Animated, 'timing').mockImplementation((value, config) =>
      timing(value, { ...config, duration: 0, useNativeDriver: false }));
    jest.useFakeTimers();
    try {
      await render(<NotificationToastProvider>{null}</NotificationToastProvider>);
      await act(async () => { showNotificationToast(featured('noteA') as never); });
      await act(async () => { jest.advanceTimersByTime(500); });
      const dismiss = screen.getByRole('button', { name: 'Dismiss notification: Selected as Featured' });
      expectSeparateAction(dismiss);
      expectSeparateAction(screen.getByRole('button', { name: /^(?!Dismiss).*Selected as Featured/ }));
      await fireEvent.press(dismiss);
      await act(async () => { jest.advanceTimersByTime(500); });
      expect(screen.queryByText('Selected as Featured')).toBeNull();
      expect(router.push).not.toHaveBeenCalled();
      expect(posts()).toHaveLength(0);
    } finally { jest.useRealTimers(); }
  });

  it('a Featured toast opens the decision entry by notice id and an ordinary toast still opens its post', async () => {
    await render(<NotificationToastProvider>{null}</NotificationToastProvider>);
    await act(async () => { showNotificationToast(featured('noteA') as never); });
    await act(async () => { screen.getByText('Selected as Featured'); pressHandler('Selected as Featured')(); });
    expect(router.push).toHaveBeenCalledWith('/notifications?featuredRequest=noteA');
    expect(posts()).toHaveLength(0);
    jest.mocked(router.push).mockClear();
    await act(async () => { showNotificationToast({ ...featured('plain'), eventType: 'comment', actionUrl: '/post/p7', title: 'A comment' } as never); });
    await act(async () => { pressHandler('A comment')(); });
    expect(router.push).toHaveBeenCalledWith('/post/p7');
  });

  it('finds the exact request beyond the first page without changing anything', async () => {
    reply = url => url.includes('unread') ? wire({ unreadCount: 1 })
      : url.includes('cursor=c1') ? list([featured('noteA')], 52, null)
      : list(filler(50, 'x'), 52, 'c1');
    await render(<ActivityCenter />);
    await screen.findByTestId('featured-entry-panel');
    expect(await panel().findByLabelText('Accept Featured permission')).toBeTruthy();
    expect(panelButtons()).toHaveLength(2);
    expect(calls.some(c => c.url.includes('category=admin') && c.url.includes('cursor=c1') && c.url.includes('limit=50'))).toBe(true);
    expect(posts()).toHaveLength(0);
  });

  it('acts on the exact Featured record when two categories share one post', async () => {
    mockParams = { featuredRequest: 'noteB' };
    reply = url => url.includes('unread') ? wire({ unreadCount: 2 })
      : url.includes('/accept-permission/') ? wire({ ok: true, featured: { id: F2, post_id: 'post1', status: 'live' } })
      : list([featured('noteA', F1), featured('noteB', F2)]);
    await render(<ActivityCenter />);
    await panel().findByLabelText('Accept Featured permission');
    await act(async () => { press('Accept Featured permission')(); });
    expect(posts().map(c => [c.url.replace('https://api.test', ''), c.body])).toEqual([
      ['/api/admin/featured/accept-permission/post1', { featuredId: F2 }],
    ]);
  });

  it.each([
    ['metadata names a different post', featured('noteA', F1, 'post1', { metadata: { featuredId: F1, postId: 'other' } })],
    ['the Featured id is missing', featured('noteA', F1, 'post1', { metadata: { postId: 'post1' } })],
    ['source and metadata disagree', featured('noteA', F1, 'post1', { sourceId: F2 })],
    ['another viewer owns it', featured('noteA', F1, 'post1', { userId: second })],
    ['it was dismissed', featured('noteA', F1, 'post1', { dismissedAt: new Date().toISOString() })],
    ['it expired', featured('noteA', F1, 'post1', { expiresAt: new Date(0).toISOString() })],
    ['the notice is not a Featured request', { ...featured('noteA'), eventType: 'comment' }],
    ['the notice is gone', null],
  ])('offers no action when %s, and gives a recovery path', async (_name, row) => {
    reply = url => url.includes('unread') ? wire({ unreadCount: 0 }) : list(row ? [row] : []);
    await render(<ActivityCenter />);
    expect(await screen.findByText('Open Admin updates')).toBeTruthy();
    expect(panelButtons()).toHaveLength(0);
    expect(screen.queryAllByLabelText(/(Accept|Decline) Featured permission/)).toHaveLength(0);
    expect(posts()).toHaveLength(0);
  });

  it('never guesses between two pending requests for a legacy post tap, and accepts one when unique', async () => {
    mockParams = { featuredPost: 'post1' };
    reply = url => url.includes('unread') ? wire({ unreadCount: 2 }) : list([featured('noteA', F1), featured('noteB', F2)]);
    await render(<ActivityCenter />);
    expect(await screen.findByText(/More than one Featured request/)).toBeTruthy();
    expect(panelButtons()).toHaveLength(0);
    await cleanup();
    reply = url => url.includes('unread') ? wire({ unreadCount: 1 }) : list([featured('noteA', F1)]);
    await render(<ActivityCenter />);
    expect(await panel().findAllByLabelText('Accept Featured permission')).toHaveLength(1);
  });

  it('recovers from a failed lookup with Try again, and Close leaves the entry', async () => {
    reply = url => url.includes('unread') ? wire({ unreadCount: 0 }) : wire({}, 500);
    await render(<ActivityCenter />);
    // The inbox itself failed too and has a button of its own under this one.
    await panel().findByText('Try again');
    reply = url => url.includes('unread') ? wire({ unreadCount: 1 }) : list([featured('noteA')]);
    await fireEvent.press(panel().getByText('Try again'));
    expect(await panel().findAllByLabelText('Accept Featured permission')).toHaveLength(1);
    await act(async () => { screen.getByLabelText('Close Featured request').props.onPress(); });
    expect(router.setParams).toHaveBeenCalledWith({ featuredRequest: undefined, featuredPost: undefined });
  });

  it('retires a lookup that finishes after the viewer changes', async () => {
    const late = deferred<unknown>();
    reply = url => url.includes('unread') ? wire({ unreadCount: 1 }) : late.promise;
    await render(<ActivityCenter />);
    await change('switch');
    reply = () => list([]);
    await act(async () => { late.resolve(list([featured('noteA')])); });
    expect(panelButtons()).toHaveLength(0);
    expect(screen.queryByText('Selected as Featured')).toBeNull();
  });
});

describe('explicit Accept and Decline', () => {
  async function open() {
    await render(<ActivityCenter />);
    await panel().findByLabelText('Accept Featured permission');
  }

  it('shows pending, ignores a repeated press, and succeeds only on the matching acknowledgement', async () => {
    const answer = deferred<unknown>();
    reply = url => url.includes('unread') ? wire({ unreadCount: 1 }) : url.includes('/accept-permission/') ? answer.promise : list([featured('noteA')]);
    await open();
    const accept = press('Accept Featured permission');
    await act(async () => { accept(); accept(); });
    expect(panel().getByText('Sending…')).toBeTruthy();
    expect(posts()).toHaveLength(1);
    expect(screen.queryByText('Accepted')).toBeNull();
    await act(async () => { answer.resolve(wire({ ok: true, featured: { id: F1, post_id: 'post1', status: 'live' } })); });
    expect(await screen.findByText('Accepted')).toBeTruthy();
    expect(posts()).toHaveLength(1);
  });

  it.each([
    ['another record', { ok: true, featured: { id: F2, post_id: 'post1', status: 'live' } }],
    ['another post', { ok: true, featured: { id: F1, post_id: 'other', status: 'live' } }],
    ['still pending', { ok: true, featured: { id: F1, post_id: 'post1', status: 'pending_permission' } }],
    ['missing status', { ok: true, featured: { id: F1, post_id: 'post1' } }],
    ['declined', { ok: true, featured: { id: F1, post_id: 'post1', status: 'declined' } }],
    ['revoked', { ok: true, featured: { id: F1, post_id: 'post1', status: 'revoked' } }],
    ['no record', { ok: true }],
    ['not ok', { ok: false }],
  ])('does not report success when the acknowledgement names %s', async (_name, ack) => {
    reply = url => url.includes('unread') ? wire({ unreadCount: 1 }) : url.includes('/accept-permission/') ? wire(ack) : list([featured('noteA')]);
    await open();
    await act(async () => { press('Accept Featured permission')(); });
    expect(await screen.findByText(/Change not confirmed/)).toBeTruthy();
    expect(screen.queryByText('Accepted')).toBeNull();
    expect(posts()).toHaveLength(1); // a refresh re-reads; it never replays
  });

  it('declines the exact record and shows Declined', async () => {
    reply = url => url.includes('unread') ? wire({ unreadCount: 1 }) : url.includes('/decline-permission/') ? wire({ ok: true }) : list([featured('noteA')]);
    await open();
    await act(async () => { press('Decline Featured permission')(); });
    expect(await screen.findByText('Declined')).toBeTruthy();
    expect(posts().map(c => c.body)).toEqual([{ featuredId: F1 }]);
  });

  it.each([['server error', () => wire({}, 500)], ['lost response', () => { throw new Error('network'); }]])(
    'a %s is unconfirmed, is not replayed, and lets the person press again on purpose', async (_name, fail) => {
      reply = url => url.includes('unread') ? wire({ unreadCount: 1 }) : url.includes('-permission/') ? fail() : list([featured('noteA')]);
      jest.spyOn(require('react-native').Alert, 'alert').mockImplementation(() => {});
      await open();
      await act(async () => { press('Decline Featured permission')(); });
      expect(await screen.findByText(/Change not confirmed/)).toBeTruthy();
      expect(screen.queryByText('Declined')).toBeNull();
      expect(posts()).toHaveLength(1);
      await act(async () => { press('Decline Featured permission')(); });
      expect(posts()).toHaveLength(2);
    });

  it('reports a request that is no longer pending without claiming success', async () => {
    reply = url => url.includes('unread') ? wire({ unreadCount: 1 }) : url.includes('-permission/') ? wire({}, 404) : list([featured('noteA')]);
    await open();
    await act(async () => { press('Accept Featured permission')(); });
    expect(await screen.findByText(/no longer pending/)).toBeTruthy();
    expect(screen.queryByText('Accepted')).toBeNull();
  });

  it.each(['switch', 'session'] as const)('a %s change during submission retires the result and the retained handler', async kind => {
    const answer = deferred<unknown>();
    reply = url => url.includes('unread') ? wire({ unreadCount: 1 }) : url.includes('-permission/') ? answer.promise : list([featured('noteA')]);
    await open();
    const accept = press('Accept Featured permission');
    const decline = press('Decline Featured permission');
    await act(async () => { accept(); });
    reply = () => list([]);
    await change(kind);
    await act(async () => { answer.resolve(wire({ ok: true, featured: { id: F1, post_id: 'post1', status: 'live' } })); });
    expect(screen.queryByText('Accepted')).toBeNull();
    await act(async () => { decline(); });
    expect(posts()).toHaveLength(1);
  });

  it('a retained handler from a retired lookup cannot act', async () => {
    reply = url => url.includes('unread') ? wire({ unreadCount: 1 }) : list([featured('noteA')]);
    await open();
    const accept = press('Accept Featured permission');
    reply = () => list([]);
    await change('session');
    await act(async () => { accept(); });
    expect(posts()).toHaveLength(0);
  });
});
