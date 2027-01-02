/**
 * The appeals page of the administrators: what an appeal is about, what a decision will do, and who may not take it. What
 * comes of a decision, the evidence and what is still owed are in AdminAppeals.component.test.tsx.
 *
 * The page, the queue and the services are real. The network and the login are not.
 */
import React from 'react';
import { Alert, Linking } from 'react-native';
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
import { router } from 'expo-router';
import { setDiscoveryViewerFromSession } from '../../../src/services/discoveryViewerScope.ts';
import { seedObservedOwnerSession, disposeObservedOwnerSession } from '../../../src/services/__tests__/observedOwnerSessionFixture.ts';
import AdminAppealsScreen from '../appeals';

const A1 = '11111111-1111-4111-8111-111111111111', LINK = 'https://example.com/album?id=1', PHOTO = 'https://storage.test/1.jpg?token=t';
const appeal = (over: object = {}) => ({
  id: A1, appellantId: 'u-1', appellant: { handle: 'bob', displayName: 'Bob', avatarUrl: null }, targetType: 'account_warning', targetId: 'w-1',
  reason: 'It was not me.', evidence: { kind: 'none' }, state: 'submitted', about: { state: 'unsupported' }, closed: null, moderatorId: null, resolutionNote: null, createdAt: '2026-12-24T10:00:00Z', updatedAt: '2026-12-24T10:00:00Z', ...over,
});
type Reply = { status: number; body: unknown };
let calls: string[] = [];
let queue: (address: URL) => Reply, evidence: () => Reply | Promise<Reply>;
let others: (path: string, method: string, body: unknown) => Reply | Promise<Reply>, sent: unknown[];
const originalFetch = globalThis.fetch, base = process.env.EXPO_PUBLIC_API_BASE_URL;
const page = (appeals: object[], total = appeals.length): Reply => ({ status: 200, body: { appeals, total, page: 1, limit: 30 } });

beforeEach(() => {
  calls = [];
  mockRole = 'admin';
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  setDiscoveryViewerFromSession('admin-one');
  seedObservedOwnerSession('admin-one', 'initial');
  evidence = () => { throw new Error('nobody asked for it'); };
  sent = [];
  others = (path) => { throw new Error(`nobody asked for ${path}`); };
  globalThis.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    calls.push(String(url));
    const address = new URL(String(url)), method = init?.method ?? 'GET', given = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (method !== 'GET') sent.push([method, address.pathname, given]);
    const { status, body } = await (String(url).endsWith('/evidence') ? evidence() : address.pathname === '/api/appeals' ? queue(address) : others(address.pathname, method, given));
    return { ok: status < 300, status, json: async () => body };
  }) as unknown as typeof fetch;
  jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});
afterEach(async () => {
  await cleanup();
  disposeObservedOwnerSession();
  setDiscoveryViewerFromSession(null);
  jest.mocked(Linking.openURL).mockRestore();
  jest.mocked(Alert.alert).mockRestore();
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

describe('what an appeal is about', () => {
  const about = (over: object) => ({ state: 'ok', title: null, text: null, rating: null, status: null, photos: 0, ...over });

  it('a hidden review, with its stars, its words and its photos, which open only when they are asked for', async () => {
    others = () => ({ status: 200, body: { photos: [{ state: 'ok', url: PHOTO }, { state: 'gone' }] } });
    await show({ targetType: 'review', about: about({ text: 'The boat was late.', rating: 2, status: 'hidden', photos: 2 }) });
    for (const words of ['“The boat was late.”', '2 of 5 stars', 'Now: hidden']) expect(screen.getByText(words)).toBeTruthy();
    expect([calls.length, pictures()]).toEqual([1, []]);
    await press('button', 'Show 2 photos of this review');
    expect([calls.at(-1), pictures()]).toEqual([`https://api.test/api/appeals/${A1}/photos`, [['Photo 1 of 2 of this review', PHOTO, 'none']]]);
    expect(screen.getByText('This photo no longer exists.')).toBeTruthy();
  });

  it.each([
    ['given back', { reversalAction: 'post_restored', restored: true }, 'Approved. The post is back.', false],
    ['still owed', { reversalAction: 'restore_requires_policy', restored: false, restorationRequired: 'Nothing restorable is recorded.' }, 'This page cannot restore it. Somebody has to see to it.', true],
  ])('and how it stands, until it is %s', async (_, came, words, stands) => {
    others = () => ({ status: 200, body: { id: A1, state: 'approved', resolutionNote: null, notified: true, ...came } });
    await show({ targetType: 'post', state: 'under_review', about: about({ text: 'First light.', status: 'hidden' }) });
    expect(screen.getByText('Now: hidden')).toBeTruthy();
    await press('button', 'Approve');
    await act(async () => { fireEvent.press(screen.getByTestId('reason-confirm-btn')); });
    expect(screen.getByText(words)).toBeTruthy();
    expect([screen.queryByText('Now: hidden') !== null, screen.queryByText('“First light.”') !== null]).toEqual([stands, true]);
  });

  it('a memory does not say beforehand how many it has, and one without any says so', async () => {
    others = () => ({ status: 200, body: { photos: [] } });
    await show({ targetType: 'memory', about: about({ title: 'Hoi An', photos: null }) });
    await press('button', 'Show photos and videos of this memory');
    expect(screen.getByText('There is no photo or video to show.')).toBeTruthy();
  });

  it('a story that was taken down opens with its video and what stands beside it', async () => {
    others = () => ({ status: 200, body: { photos: [{ state: 'hidden', words: null }], videos: [{ state: 'ok', url: 'https://storage.test/story.mp4?token=t', words: 'by the river' }], more: true } });
    await show({ targetType: 'story', about: about({ status: 'removed', photos: null }) });
    expect([screen.queryByText('It has no words.') !== null, screen.queryByText('Now: removed') !== null]).toEqual([true, true]);
    await press('button', 'Show photos and videos of this story');
    expect(calls.at(-1)).toBe(`https://api.test/api/appeals/${A1}/photos`);
    for (const words of ['This photo is not shown to others, so it stays closed here too.', '“by the river”', 'There are more. Only 2 are shown here.']) expect(screen.getByText(words)).toBeTruthy();
    expect(screen.queryAllByRole('button', { name: 'Play video of this story' }).length).toBe(1);
  });

  it.each([
    ['story', 'story_restored', 'Approved. The story is back as it was. If its time is over, nobody else sees it.'],
    ['shared_moment', 'shared_moment_restored', 'Approved. The shared moment is back for its members.'],
  ])('a %s that is given back is said to be back', async (targetType, reversalAction, words) => {
    others = () => ({ status: 200, body: { id: A1, state: 'approved', resolutionNote: null, notified: true, reversalAction, restored: true } });
    await show({ targetType, state: 'under_review', about: about({ status: 'removed', photos: null }) });
    await press('button', 'Approve');
    await act(async () => { fireEvent.press(screen.getByTestId('reason-confirm-btn')); });
    expect(screen.getByText(words)).toBeTruthy();
  });

  it.each([
    ['not_theirs', /belongs to somebody else/], ['not_found', /no longer exists/], ['unavailable', /could not be read right now/], ['closed', /booking of your own/], ['a word nobody knows', /could not be read right now/],
  ])('%s says so, and offers no photo', async (state, words) => {
    await show({ about: { state } });
    expect(screen.getByText(words)).toBeTruthy();
    expect(screen.queryAllByRole('button', { name: /photo/ }).length).toBe(0);
  });
});

describe('the decision', () => {
  /** Whether it is there. Never the element itself: a comparison that fails with one ends the test run without a word. */
  const button = (name: string) => screen.queryByRole('button', { name }) !== null;
  const taken = { state: 'under_review', targetType: 'review', moderatorId: 'admin-one' };

  it.each([
    ['review', /^The review is published again\. This cannot be changed afterwards\. A note is optional\./],
    ['account_warning', /^Nothing else happens by itself\. A warning has to be taken back by hand\./],
    ['something_new', /^What was taken away is given back, where the app can do that\./],
  ])('an approval says beforehand what it gives back (%s)', async (targetType, words) => {
    await show({ ...taken, targetType });
    await press('button', 'Approve');
    expect([screen.queryByText(words) !== null, sent]).toEqual([true, []]);
  });

  it('a denial asks for the reason, which the person reads', async () => {
    await show(taken);
    await press('button', 'Deny');
    expect([screen.queryByText(/^The decision stays as it was\. This cannot be changed afterwards\. Say why\. It is sent to the person/) !== null, sent]).toEqual([true, []]);
  });

  it.each([
    ['of their own', { closed: 'own_appeal' }, /appeal of your own\. Another administrator/],
    ['that a newer server closes for another reason', { closed: 'something_new' }, /^Another administrator has to decide this appeal\./],
    ['about a booking of their own', { closed: 'own_booking' }, /booking of your own\. Another administrator/],
    ['about their own Buddy profile', { closed: 'own_buddy_profile' }, /own Buddy profile\. Another administrator/],
  ])('is not offered for an appeal %s', async (_what, over, words) => {
    await show({ ...taken, ...over });
    expect([screen.queryByText(words) !== null, button('Approve'), button('Deny')]).toEqual([true, false, false]);
  });

  it('is not even begun for an appeal of their own', async () => {
    await show({ closed: 'own_appeal' });
    expect([button('Take under review'), screen.queryByText(/appeal of your own/) !== null]).toEqual([false, true]);
  });

  it('says when a colleague has taken it', async () => {
    await show({ ...taken, moderatorId: 'admin-two' });
    expect(screen.getByText('Another administrator has taken it.')).toBeTruthy();
  });

  it.each([
    ['a colleague', null, ['Restore the event', 'Close without restoring'], false], ['nobody of the staff but others', 'own_appeal', [], true],
  ])('what is still owed is cleared by %s', async (_who, closed, offered, says) => {
    const row = { state: 'approved', targetType: 'event', closed };
    queue = () => page([appeal(row)]);
    others = () => ({ status: 200, body: { page: 1, limit: 200, scanned: 1, pending: [{ appealId: A1, reason: 'It was hidden.', retry: { method: 'POST', path: '/x' }, close: { because: 'Nothing on record explains it' }, laterDecision: null }] } });
    await render(<AdminAppealsScreen />);
    await screen.findByTestId('appeals-empty').catch(() => null);
    await press('button', 'Restoration owed');
    expect(await screen.findByText('Approved, but the event has not been restored.')).toBeTruthy();
    expect(['Restore the event', 'Close without restoring'].filter(button)).toEqual(offered);
    expect(screen.queryByText(/appeal of your own/) !== null).toBe(says);
  });
});

it('appeals about Rent a Buddy reviews are one press away', async () => {
  const push = jest.spyOn(router, 'push').mockImplementation(() => {});
  await show({});
  await press('link', 'Open Rent a Buddy appeals');
  expect(push.mock.calls).toEqual([['/(rent-a-buddy)/admin/service-cases']]);
  push.mockRestore();
});
