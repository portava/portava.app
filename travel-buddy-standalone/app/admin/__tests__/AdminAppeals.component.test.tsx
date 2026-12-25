/**
 * The appeals page of the administrators: every appeal with what it is about and what was given as evidence, in both
 * forms, the decision, and what upheld appeals still owe.
 *
 * The page, the queue and the services are real. The network and the login are not. A web link is a page that the
 * person chose, so nothing may load it, and only a press opens it, in the browser.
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
    await press('button', 'Hide photo');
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
    expect([screen.queryAllByRole('link', { name: /Open the link/ }).length, screen.queryAllByRole('button', { name: /photo/ }).length]).toEqual([0, 0]);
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

  it('a memory does not say beforehand how many it has, and one without any says so', async () => {
    others = () => ({ status: 200, body: { photos: [] } });
    await show({ targetType: 'memory', about: about({ title: 'Hoi An', photos: null }) });
    await press('button', 'Show photos of this memory');
    expect(screen.getByText('There is no photo to show.')).toBeTruthy();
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
  const answer = (state: string, more: object = {}): Reply => ({ status: 200, body: { id: A1, state, resolutionNote: null, updatedAt: '2026-12-25T10:00:00Z', ...more } });
  /** Opens the question for this decision, writes a note and confirms. */
  async function confirm(decision: 'Approve' | 'Deny', note?: string) {
    await press('button', `${decision}…`);
    if (note !== undefined) await act(async () => { fireEvent.changeText(screen.getByTestId('reason-input'), note); });
    await act(async () => { fireEvent.press(screen.getByTestId('reason-confirm-btn')); });
  }
  const alerts = () => jest.mocked(Alert.alert).mock.calls.map(([title, words]) => [title, words]);
  const state = () => screen.queryByText(/Bob · @bob/)?.props.children.at(-1);

  it('begins with taking it under review, and only then it can be approved or denied', async () => {
    others = () => answer('under_review');
    await show({});
    expect([button('Approve…'), button('Deny…')]).toEqual([false, false]);
    await press('button', 'Take under review');
    expect(sent).toEqual([['PATCH', `/api/appeals/${A1}`, { state: 'under_review' }]]);
    expect([button('Take under review'), button('Approve…'), button('Deny…'), state()]).toEqual([false, true, true, 'Under review']);
  });

  it('an approval says beforehand what it gives back, and sends the note', async () => {
    others = () => answer('approved', { notified: true, restored: true });
    await show(taken);
    await press('button', 'Approve…');
    expect(screen.getByText(/^The review is published again\. This cannot be changed afterwards/)).toBeTruthy();
    expect(sent).toEqual([]);
    await act(async () => { fireEvent.changeText(screen.getByTestId('reason-input'), ' You were right. '); });
    await act(async () => { fireEvent.press(screen.getByTestId('reason-confirm-btn')); });
    expect(sent).toEqual([['PATCH', `/api/appeals/${A1}`, { state: 'approved', resolutionNote: 'You were right.' }]]);
    expect([state(), button('Approve…'), alerts()]).toEqual(['Approved', false, []]);
  });

  it('nothing is denied without a reason, or after "Cancel"', async () => {
    others = () => answer('denied', { notified: true });
    await show(taken);
    await confirm('Deny');
    expect(sent).toEqual([]);
    await act(async () => { fireEvent.press(screen.getByTestId('reason-cancel-btn')); });
    expect([sent, state()]).toEqual([[], 'Under review']);
    await confirm('Deny', 'The log shows it.');
    expect([sent, state()]).toEqual([[['PATCH', `/api/appeals/${A1}`, { state: 'denied', resolutionNote: 'The log shows it.' }]], 'Denied']);
  });

  it('what is left to do after it is said: not restored, and nobody told', async () => {
    others = () => answer('approved', { notified: false, restored: false, restorationRequired: 'The crew is full.' });
    await show({ ...taken, targetType: 'trip_membership' });
    await confirm('Approve');
    expect(alerts()).toEqual([['Something is left to do', 'The appeal is approved, but what was taken away is not back yet. The crew is full.\n\nThe person could not be told. Write to them yourself.']]);
  });

  it.each([
    ['somebody was faster', 409, { error: 'conflict', message: 'Another administrator changed this appeal at the same moment. Nothing of yours was saved. Reload the list.' }, 'Another administrator changed this appeal at the same moment. Nothing of yours was saved. Reload the list.'],
    ['it is decided already', 409, { error: 'invalid_state_transition', message: "Cannot transition from 'denied' to 'approved'." }, 'Somebody has changed this appeal in the meantime. Reload the list.'],
    ['it is about a booking of their own', 403, { error: 'own_booking', message: 'This is about a booking of your own. Another administrator has to decide it. Nothing was changed.' }, 'This is about a booking of your own. Another administrator has to decide it. Nothing was changed.'],
    ['they are no administrator any more', 403, { error: 'forbidden', message: 'Admin role required' }, 'Your account may not decide appeals.'],
    ['it could not be given back', 422, { error: 'reversal_failed', message: 'The moderated action could not be reversed (the review is gone). The appeal remains under review.' }, 'The moderated action could not be reversed (the review is gone). The appeal remains under review.'],
  ])('when %s, the administrator reads why, and the appeal stays as it was', async (_what, status, body, words) => {
    others = () => ({ status, body });
    await show(taken);
    await confirm('Approve');
    expect([alerts(), state()]).toEqual([[['Decision declined', words]], 'Under review']);
  });

  it.each([
    ['the server fails', { status: 500, body: { error: 'db_error' } }], ['the receipt is for something else', answer('denied')],
  ])('when %s, it is not shown as decided, and the list has to be read again', async (_what, reply) => {
    others = () => reply;
    await show(taken);
    await confirm('Approve');
    expect(await screen.findByTestId('appeals-error')).toBeTruthy();
    expect(screen.queryByText(/Approved ·|· Approved/)).toBeNull();
  });

  it.each([
    ['of their own', { closed: 'own_appeal' }, /appeal of your own\. Another administrator/], ['that a newer server closes for another reason', { closed: 'something_new' }, /^Another administrator has to decide this appeal\./], ['about a booking of their own', { closed: 'own_booking' }, /booking of your own\. Another administrator/], ['about their own Buddy profile', { closed: 'own_buddy_profile' }, /own Buddy profile\. Another administrator/],
  ])('is not offered for an appeal %s', async (_what, over, words) => {
    await show({ ...taken, ...over });
    expect([screen.queryByText(words) !== null, button('Approve…'), button('Deny…')]).toEqual([true, false, false]);
  });

  it.each(['approved', 'denied'])('is not offered a second time for one that is %s', async (decided) => {
    await show({ ...taken, state: decided });
    expect([button('Take under review'), button('Approve…'), button('Deny…')]).toEqual([false, false, false]);
  });

  it('is not even begun for an appeal of their own', async () => {
    await show({ closed: 'own_appeal' });
    expect([button('Take under review'), screen.queryByText(/appeal of your own/) !== null]).toEqual([false, true]);
  });

  it('says when a colleague has taken it', async () => {
    await show({ ...taken, moderatorId: 'admin-two' });
    expect(screen.getByText('Another administrator has taken it.')).toBeTruthy();
  });
});

describe('what upheld appeals still owe', () => {
  const owed = (over: object = {}) => ({ appealId: A1, appellantId: 'u-1', appellant: { handle: 'bob', displayName: 'Bob' }, targetType: 'trip_membership', targetId: 't-1', about: { state: 'ok', title: 'Vietnam', text: null, rating: null, status: 'planning', photos: 0 },
    approvedAt: '2026-12-20T10:00:00Z', reason: 'The crew was full.', retry: { method: 'POST', path: '/x' }, moderatorId: null, resolutionNote: null, requiredCommand: null, blockedOn: null, ...over });
  let list: object[], retried: Reply;
  beforeEach(() => {
    queue = () => page([]);
    list = [owed()];
    others = (_path, method) => (method === 'POST' ? retried : { status: 200, body: { pending: list, page: 1, limit: 200, scanned: list.length + 3 } });
  });
  const open = async () => { await render(<AdminAppealsScreen />); await screen.findByTestId('appeals-empty'); await press('button', 'Still to restore'); };

  it('is a list of its own, and one that is restored goes from it', async () => {
    retried = { status: 200, body: { id: A1, state: 'approved', restored: true, notified: true } };
    await open();
    for (const words of ['1 still to restore', 'Vietnam', /Bob · @bob · approved on/, 'The crew was full.']) expect(await screen.findByText(words)).toBeTruthy();
    await press('button', 'Try to restore again');
    expect(sent).toEqual([['POST', `/api/appeals/${A1}/restoration/retry`, undefined]]);
    expect(await screen.findByText('Nothing is left to restore.')).toBeTruthy();
  });

  it('one that still cannot be restored stays, with the reason', async () => {
    retried = { status: 200, body: { id: A1, state: 'approved', restored: false, restorationRequired: 'The crew is still full.' } };
    await open();
    await press('button', 'Try to restore again');
    expect(jest.mocked(Alert.alert).mock.calls.map((c) => c[1])).toEqual(['Still not restored. The crew is still full.']);
    expect(screen.getByTestId(`owed-${A1}`)).toBeTruthy();
  });

  it('one that nothing here can restore says so', async () => {
    list = [owed({ targetType: 'event_membership', retry: null })];
    await open();
    expect(await screen.findByText(/has to be settled with the person/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Try to restore again' })).toBeNull();
  });

  it('one of their own is left to a colleague', async () => {
    list = [owed({ closed: 'own_appeal' })];
    await open();
    expect(await screen.findByText(/appeal of your own\. Another administrator/)).toBeTruthy();
    expect(screen.queryAllByRole('button', { name: 'Try to restore again' }).length).toBe(0);
  });

  it('a list that cannot be read is no empty list', async () => {
    others = () => ({ status: 500, body: {} });
    await open();
    expect(await screen.findByTestId('appeals-error')).toBeTruthy();
    expect(screen.queryByText('Nothing is left to restore.')).toBeNull();
  });
});

it('appeals about Rent a Buddy reviews are one press away', async () => {
  const push = jest.spyOn(router, 'push').mockImplementation(() => {});
  await show({});
  await press('link', 'Open Rent a Buddy appeals');
  expect(push.mock.calls).toEqual([['/(rent-a-buddy)/admin/service-cases']]);
  push.mockRestore();
});
