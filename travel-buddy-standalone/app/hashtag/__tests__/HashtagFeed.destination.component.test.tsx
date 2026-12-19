jest.mock('../../../src/lib/supabase.ts', () => {
  const listeners = new Set();
  return { isSupabaseConfigured: true, supabase: { auth: { listeners, onAuthStateChange: (listener: unknown) => {
    listeners.add(listener); return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } };
  } } } };
});
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { seedObservedOwnerSession, disposeObservedOwnerSession } from '../../../src/services/__tests__/observedOwnerSessionFixture.ts';
import { invalidateDiscoveryCaches, setDiscoveryViewerFromSession } from '../../../src/services/discoveryViewerScope.ts';
import { freshToken } from '../../../src/services/apiToken.ts';
import HashtagFeedScreen from '../[slug].tsx';
import { router } from 'expo-router';
import { RichText } from '../../../src/components/RichText.tsx';
import { mentionNavigationRoute } from '../../../src/components/richTextSegments.ts';

const id = 'dddddddd-1111-4444-8888-000000000001';
const path = `/api/hashtags/foodwalk/by-id/${id}`;
const meta = { slug: 'foodwalk', id, name: 'Food Walk', isFollowing: false, usageCount: 3 };
let mockParams: { slug: string; savedHashtagId?: string | string[] };
let mockCity: string | null;

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useLocalSearchParams: () => mockParams,
  router: { ...jest.requireActual('expo-router').router, push: jest.fn() },
}));
jest.mock('../../../src/context/LocationContext.tsx', () => ({
  ...jest.requireActual('../../../src/context/LocationContext.tsx'),
  useLocationContext: () => ({ locationState: { place: { city: mockCity } } }),
}));
jest.mock('../../../src/context/SessionContext.tsx', () => ({
  ...jest.requireActual('../../../src/context/SessionContext.tsx'),
  useSession: () => ({ userId: 'viewer', isAuthed: true }),
}));
jest.mock('../../../src/services/apiToken.ts', () => ({
  ...jest.requireActual('../../../src/services/apiToken.ts'),
  freshToken: jest.fn(),
}));
jest.mock('../../../src/services/collections.ts', () => ({
  ...jest.requireActual('../../../src/services/collections.ts'),
  checkSaved: jest.fn(async () => ({ saved: false, collectionIds: [], ok: true })),
}));
// NOTE: intentionally exhaustive — the native safe area provider is absent in this renderer.
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

const reply = (body: unknown, status = 200) => ({
  ok: status === 200 || status === 201, status, json: async () => body,
}) as Response;
const page = (names: string[], cursor: string | null = null) => reply({
  tab: 'trips', scope: 'global', nextCursor: cursor, hasMore: !!cursor,
  items: names.map(name => ({ type: 'trip', id: name, name })),
});
const empty = () => reply({ tab: 'recent', scope: 'global', items: [], hasMore: false, nextCursor: null });
function deferred() {
  let release!: (result: Response) => void;
  const promise = new Promise<Response>(resolve => { release = resolve; });
  return { promise, release };
}
const transport = jest.fn();
const original = global.fetch;
const calls = () => transport.mock.calls.map(([url, init]) =>
  [init?.method ?? 'GET', String(url).slice(String(url).indexOf('/api/'))]);
beforeEach(() => {
  global.fetch = transport;
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  transport.mockReset();
  mockParams = { slug: meta.slug, savedHashtagId: id };
  mockCity = null;
  setDiscoveryViewerFromSession('viewer');
  const session = seedObservedOwnerSession('viewer', 'a');
  jest.mocked(freshToken).mockReset().mockResolvedValue(session.access_token);
});
afterEach(() => {
  global.fetch = original;
  disposeObservedOwnerSession();
  const warnings = [...jest.mocked(console.warn).mock.calls];
  jest.restoreAllMocks();
  // A withdrawal may log only the status and a redacted length, never the tag or saved ID.
  for (const [label, payload] of warnings) {
    expect(label).toBe('[service-error]');
    expect(JSON.parse(payload)).toEqual({
      operation: 'hashtag.request', status: 404,
      ...(JSON.parse(payload).raw ? { raw: '[text, 17 chars]' } : {}),
    });
  }
});

it('keeps metadata, feed, follow and unfollow on the same identity with acknowledged follow state', async () => {
  const pending = deferred();
  transport.mockResolvedValueOnce(reply(meta)).mockResolvedValueOnce(empty())
    .mockReturnValueOnce(pending.promise).mockResolvedValueOnce(reply({ ok: true, following: false }));
  await render(<HashtagFeedScreen />);
  await screen.findByText('No recent content yet');
  await fireEvent.press(screen.getByRole('button', { name: 'Follow' }));
  expect(screen.getByRole('button', { name: 'Follow' }).props.accessibilityState.busy).toBe(true);
  await act(async () => pending.release(reply({ ok: true, following: true })));
  await fireEvent.press(await screen.findByRole('button', { name: 'Following' }));
  await screen.findByRole('button', { name: 'Follow' });
  expect(calls()).toEqual([
    ['GET', path], ['GET', path + '/feed?tab=recent&scope=global&limit=20'],
    ['POST', path + '/follow'], ['DELETE', path + '/follow'],
  ]);
});

it('does not follow a different ID or slug, or send an ambiguous ID as an ordinary lookup', async () => {
  transport.mockResolvedValueOnce(reply({ ...meta, id: 'other' })).mockResolvedValueOnce(reply({ ...meta, slug: 'other' }));
  const view = await render(<HashtagFeedScreen />);
  await screen.findByText('This hashtag is unavailable');
  mockParams = { slug: 'renamed', savedHashtagId: id };
  await view.rerender(<HashtagFeedScreen />);
  await screen.findByText('This hashtag is unavailable');
  mockParams = { slug: 'foodwalk', savedHashtagId: [id, id] };
  await view.rerender(<HashtagFeedScreen />);
  await screen.findByText('This hashtag is unavailable');
  expect(calls()).toEqual([['GET', path], ['GET', path.replace('foodwalk', 'renamed')]]);
});

it('ignores the previous tab, merges overlapping pages once and hides a tag withdrawn after open', async () => {
  const late = deferred(), next = deferred();
  transport.mockResolvedValueOnce(reply(meta)).mockReturnValueOnce(late.promise)
    .mockResolvedValueOnce(page(['Hanoi'], 'one')).mockReturnValueOnce(next.promise)
    .mockResolvedValueOnce(reply({ message: 'Hashtag not found' }, 404));
  await render(<HashtagFeedScreen />);
  await fireEvent.press(await screen.findByRole('tab', { name: 'Trips' }));
  await screen.findByText('Hanoi');
  await act(async () => late.release(empty()));
  await fireEvent(screen.getByText('Hanoi'), 'endReached');
  await fireEvent(screen.getByText('Hanoi'), 'endReached');
  expect(calls()).toHaveLength(4);
  await act(async () => next.release(page(['Hanoi', 'Hue'])));
  expect(screen.getAllByText('Hanoi')).toHaveLength(1);
  expect(screen.getByText('Hue')).toBeTruthy();
  await fireEvent.press(screen.getByRole('tab', { name: 'People' }));
  await screen.findByText('This hashtag is unavailable');
  expect(screen.queryByText('#foodwalk')).toBeNull();
  expect(screen.queryByText('Hanoi')).toBeNull();
  expect(console.warn).toHaveBeenCalledTimes(1);
});

it('never silently loads global items under Current City when there is no city', async () => {
  transport.mockResolvedValueOnce(reply(meta)).mockResolvedValueOnce(empty());
  await render(<HashtagFeedScreen />);
  await screen.findByText('No recent content yet');
  await fireEvent.press(screen.getByRole('button', { name: 'Current City' }));
  expect(screen.getByText('Choose a city or switch to Global.')).toBeTruthy();
  expect(calls()).toHaveLength(2);
});

it('discards the old account response and refreshes after a privacy change', async () => {
  const old = deferred();
  transport.mockReturnValueOnce(old.promise).mockResolvedValue(reply({}, 404));
  await render(<HashtagFeedScreen />);
  await waitFor(() => expect(transport).toHaveBeenCalledTimes(1));
  await act(async () => {
    setDiscoveryViewerFromSession('second');
    jest.mocked(freshToken).mockResolvedValue(seedObservedOwnerSession('second', 'b').access_token);
  });
  await screen.findByText('This hashtag is unavailable');
  await act(async () => old.release(reply(meta)));
  expect(screen.queryByText('#foodwalk')).toBeNull();
  const count = calls().length;
  await act(async () => invalidateDiscoveryCaches());
  await waitFor(() => expect(calls().length).toBeGreaterThan(count));
  expect(calls().every(([, url]) => url === path)).toBe(true);
});

it('rejects a report from a retired screen and binds a fresh report to its saved ID', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  transport.mockResolvedValueOnce(reply(meta)).mockResolvedValueOnce(empty())
    .mockResolvedValueOnce(reply(meta)).mockResolvedValueOnce(empty()).mockResolvedValueOnce(reply({ ok: true }, 201));
  const view = await render(<HashtagFeedScreen />);
  const open = async () => {
    await screen.findByText('No recent content yet');
    await fireEvent.press(screen.getByLabelText('Report hashtag'));
    return alert.mock.calls.at(-1)![2]![0]!.onPress!;
  };
  const old = await open();
  await view.unmount();
  await act(async () => { old(); });
  expect(calls()).toHaveLength(2);
  await render(<HashtagFeedScreen />);
  const current = await open();
  await act(async () => { current(); });
  expect(calls().at(-1)).toEqual(['POST', path + '/report']);
});

it('retries a temporary metadata and then feed failure on the exact saved tag without exposing failed data', async () => {
  const failed = () => reply({}, 503);
  transport.mockResolvedValueOnce(failed()).mockResolvedValueOnce(reply(meta))
    .mockResolvedValueOnce(failed()).mockResolvedValueOnce(empty());
  await render(<HashtagFeedScreen />);
  await screen.findByText('Could not load this hashtag');
  expect(screen.queryByText('It may have been removed or blocked.')).toBeNull();
  expect(screen.queryByText('Follow')).toBeNull();
  expect(calls()).toEqual([['GET', path]]);
  await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
  await screen.findByText('#foodwalk');
  await fireEvent.press(await screen.findByRole('button', { name: 'Try again' }));
  await screen.findByText('No recent content yet');
  const feed = path + '/feed?tab=recent&scope=global&limit=20';
  expect(calls()).toEqual([['GET', path], ['GET', path], ['GET', feed], ['GET', feed]]);
  const messages = jest.mocked(console.warn).mock.calls;
  expect(messages.map(([label, payload]) => [label, JSON.parse(payload)])).toEqual([
    ['[service-error]', { operation: 'hashtag.request', status: 503 }],
    ['[service-error]', { operation: 'hashtag.request', status: 503 }],
  ]);
  jest.mocked(console.warn).mockClear();
});

it('retires the retry and all actions if the saved tag is withdrawn before retry', async () => {
  transport.mockResolvedValueOnce(reply({}, 503)).mockResolvedValueOnce(reply({}, 404));
  await render(<HashtagFeedScreen />);
  await screen.findByText('Could not load this hashtag');
  const warnings = jest.mocked(console.warn);
  expect(warnings.mock.calls.map(([label, payload]) => [label, JSON.parse(payload)])).toEqual([
    ['[service-error]', { operation: 'hashtag.request', status: 503 }],
  ]);
  warnings.mockClear();
  await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
  await screen.findByText('This hashtag is unavailable');
  expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  expect(screen.queryByText('Follow')).toBeNull();
  expect(calls()).toEqual([['GET', path], ['GET', path]]);
  expect(console.warn).toHaveBeenCalledTimes(1);
});

describe('stored event mentions', () => {
  const event = {
    id: 'e1e1e1e1-0000-4000-a000-000000000001', type: 'event' as const, matchToken: 'Harbor 1', startChar: 0, endChar: 9,
  };
  const route = '/event/' + event.id;
  beforeEach(() => { jest.mocked(router.push).mockClear(); });

  it('opens the Events owner on a short press and from the preview', async () => {
    await render(<RichText content="@Harbor 1" tags={[event]} />);
    await fireEvent.press(screen.getByText('@Harbor 1'));
    expect(router.push).toHaveBeenCalledWith(route);
    expect(mentionNavigationRoute(event)).toBe(route);
    await fireEvent(screen.getByText('@Harbor 1'), 'longPress');
    await fireEvent.press(await screen.findByRole('button', { name: 'View event' }));
    expect(screen.queryByText('View event')).toBeNull();
    await waitFor(() => expect(jest.mocked(router.push).mock.calls).toEqual([[route], [route]]));
  });

  it('withdraws the open preview when the event becomes private', async () => {
    const view = await render(<RichText content="@Harbor 1" tags={[event]} />);
    await fireEvent(screen.getByText('@Harbor 1'), 'longPress');
    expect(await screen.findByRole('button', { name: 'View event' })).toBeTruthy();
    await view.rerender(<RichText content="@Harbor 1" tags={[{ ...event, isPrivate: true }]} />);
    expect(screen.queryByRole('button', { name: 'View event' })).toBeNull();
    expect(router.push).not.toHaveBeenCalled();
  });

  it('does not navigate blocked, deleted or private mentions or a disabled short press', async () => {
    const view = await render(<RichText content="@Harbor 1" tags={[event]} disableNavigation />);
    await fireEvent.press(screen.getByText('@Harbor 1'));
    for (const flag of ['isBlocked', 'isDeleted', 'isPrivate'] as const) {
      await view.rerender(<RichText content="@Harbor 1" tags={[{ ...event, [flag]: true }]} />);
      await fireEvent.press(screen.getByText('@Harbor 1'));
      await fireEvent(screen.getByText('@Harbor 1'), 'longPress');
      expect(screen.queryByText('View event')).toBeNull();
    }
    expect(router.push).not.toHaveBeenCalled();
  });
});

it('uses the Discovery place owner after a short press or a long press and drops a stale preview', async () => {
  jest.mocked(router.push).mockClear();
  const place = { type: 'place' as const, id: '33333333-3333-4333-8333-000000000002', matchToken: 'Community 2', startChar: 0, endChar: 12 };
  const route = '/place/' + place.id + '?mention=1';
  const view = await render(<RichText content="@Community 2" tags={[place]} />);
  await fireEvent.press(screen.getByText('@Community 2'));
  expect(router.push).toHaveBeenCalledWith(route);
  await fireEvent(screen.getByText('@Community 2'), 'longPress');
  await fireEvent.press(await screen.findByRole('button', { name: 'View place' }));
  await waitFor(() => expect(jest.mocked(router.push).mock.calls).toEqual([[route], [route]]));
  await fireEvent(screen.getByText('@Community 2'), 'longPress');
  await view.rerender(<RichText content="@Community 2" tags={[]} />);
  await view.rerender(<RichText content="@Community 2" tags={[place]} />);
  expect(screen.queryByText('View place')).toBeNull();
  expect(mentionNavigationRoute({ ...place, id: 'not/a/place' })).toBeNull();
});
