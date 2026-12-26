/**
 * The appeals page of the administrators: every appeal with what it is about, what was given as evidence, in both forms, and
 * the answer to it.
 *
 * The page, the queue and the services are real. The network and the login are not. A web link is a page that the
 * person chose, so nothing may load it, and only a press opens it, in the browser.
 *
 * The decisions answer in the shapes of routes/appeals.ts. What is checked is what the administrator then reads, and
 * what the page still offers: an approval that gave nothing back, or that nobody was told of, must not look finished.
 */
import React from 'react';
import { Alert, Linking } from 'react-native';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react-native';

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
let queue: (address: URL) => Reply, evidence: () => Reply | Promise<Reply>, subject: () => Reply;
type Write = [method: string, address: string, body: unknown];
let writes: Write[] = [];
let decide: (write: Write) => Reply | Promise<Reply>, owed: (address: URL) => Reply;
const originalFetch = globalThis.fetch, base = process.env.EXPO_PUBLIC_API_BASE_URL;
const page = (appeals: object[], total = appeals.length): Reply => ({ status: 200, body: { appeals, total, page: 1, limit: 30 } });

beforeEach(() => {
  calls = [];
  mockRole = 'admin';
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  setDiscoveryViewerFromSession('admin-one');
  seedObservedOwnerSession('admin-one', 'initial');
  evidence = subject = decide = owed = () => { throw new Error('nobody asked for it'); };
  writes = [];
  globalThis.fetch = jest.fn(async (url: string, { method = 'GET', body: sent }: RequestInit = {}) => {
    const address = new URL(String(url));
    const answer = () => {
      if (method !== 'GET') { writes.push([method, String(url), sent === undefined ? undefined : JSON.parse(String(sent))]); return decide(writes.at(-1)!); }
      calls.push(String(url));
      return address.pathname.endsWith('/evidence') ? evidence() : address.pathname.endsWith('/photos') ? subject() : address.pathname.endsWith('/restorations/pending') ? owed(address) : queue(address);
    };
    const { status, body } = await answer();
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

// ── The answer to an appeal ──

const HERE = `https://api.test/api/appeals/${A1}`, A2 = '22222222-2222-4222-8222-222222222222';
const DECISIONS = ['Take under review', 'Approve', 'Deny', 'Try the restoration again', 'Restore the event', 'Close without restoring'];
const offered = () => DECISIONS.filter((name) => screen.queryByRole('button', { name }) !== null);
/** The state on the row, as the administrator reads it. */
const stateOf = (id = A1) => String(within(screen.getByTestId(`appeal-${id}`)).getByText(/ · .* · /).props.children.join('')).split(' · ').at(-1);
/** Whether each is on the page. An element itself is no value to compare: printing one ends the test run. */
const there = (...ids: string[]) => ids.map((id) => screen.queryByTestId(id) !== null);
const outcome = (id = A1) => screen.queryByTestId(`appeal-outcome-${id}`);
const reads = (id = A1) => (outcome(id) ? within(outcome(id)!).getAllByText(/./).map((line) => [line.props.children].flat().join('')) : []);
const stored = (state: string, over: object = {}): Reply => ({ status: 200, body: { id: A1, state, resolutionNote: null, updatedAt: '2026-12-25T10:00:00Z', ...over } });
const approved = (over: object = {}) => stored('approved', { notified: true, reversalAction: 'post_restored', restored: true, ...over });
const refusal = (status: number, error: string, message = 'No.'): Reply => ({ status, body: { error, message } });
const deferred = (reversalAction: string, restorationRequired: string, more: object = {}) =>
  approved({ reversalAction, restored: false, restorationRequired, restorationQueue: '/api/appeals/restorations/pending', ...more });
const RETRY = { method: 'POST', path: `/api/appeals/${A1}/restoration/retry` };
const crewFull = (more: object = {}) => deferred('restore_pending_crew_full', "The trip's crew is full (trips.max_members).",
  { restorationPending: { code: 'crew_full', retryable: true, message: 'x', appellantMessage: 'y', retry: RETRY }, ...more });
const inPrompt = (button: 'confirm' | 'cancel') => act(async () => { fireEvent.press(screen.getByTestId(`reason-${button}-btn`)); });
async function answer(name: 'Approve' | 'Deny', note = name === 'Deny' ? 'The log shows it.' : undefined) {
  await press('button', name);
  if (note !== undefined) await act(async () => { fireEvent.changeText(screen.getByTestId('reason-input'), note); });
  expect(within(screen.getByTestId('reason-confirm-btn')).getByText(`${name} the appeal`)).toBeTruthy();
  await inPrompt('confirm');
}
/** An appeal that is under review, answered. */
async function answered(reply: Reply, over: object = {}, name: 'Approve' | 'Deny' = 'Approve') {
  decide = () => reply;
  await show({ state: 'under_review', targetType: 'post', ...over });
  await answer(name);
}
const TOLD = 'The person was told.', NOT_TOLD = /^The person was not told/;

describe('a decision', () => {
  it('begins with a review, and only an appeal under review can be approved or denied', async () => {
    decide = () => stored('under_review');
    await show({});
    expect(offered()).toEqual(['Take under review']);
    await press('button', 'Take under review');
    expect(writes).toEqual([['PATCH', HERE, { state: 'under_review' }]]);
    expect([stateOf(), offered(), reads()]).toEqual(['Under review', ['Approve', 'Deny'], []]);
  });

  it('is asked for once more, beside a field that says who receives the note', async () => {
    decide = () => approved({ resolutionNote: 'You were right.' });
    await show({ state: 'under_review', targetType: 'post' });
    await press('button', 'Approve');
    expect(within(screen.getByTestId('reason-modal')).getByText(/It is sent to the person who appealed/)).toBeTruthy();
    const field = screen.getByPlaceholderText('Note to the person who appealed');
    expect([field.props.maxLength, writes]).toEqual([2000, []]);
    await inPrompt('cancel');
    expect([there('reason-modal'), writes, stateOf()]).toEqual([[false], [], 'Under review']);
    await answer('Approve', ' You were right. ');
    expect(writes).toEqual([['PATCH', HERE, { state: 'approved', resolutionNote: 'You were right.' }]]);
    expect([stateOf(), offered(), reads()]).toEqual(['Approved', [], ['Approved. The post is back.', TOLD]]);
    expect(screen.getByText('Moderator note: You were right.')).toBeTruthy();
  });

  it('can be a denial, and nobody is denied without a reason', async () => {
    decide = () => stored('denied', { notified: true });
    await show({ state: 'under_review', targetType: 'post' });
    await press('button', 'Deny');
    expect(within(screen.getByTestId('reason-modal')).getByText(/^The decision stays as it was\. This cannot be changed afterwards\. Say why\. Your note is sent to the person who appealed/)).toBeTruthy();
    await inPrompt('confirm');
    expect([writes, there('reason-modal'), stateOf()]).toEqual([[], [true], 'Under review']);
    await inPrompt('cancel');
    await answer('Deny', ' The log shows it. ');
    expect(writes).toEqual([['PATCH', HERE, { state: 'denied', resolutionNote: 'The log shows it.' }]]);
    expect([stateOf(), offered(), reads()]).toEqual(['Denied', [], ['Denied. The decision stays as it was.', TOLD]]);
  });

  it.each([
    ['review', 'The review is published again.'], ['trip_membership', 'They get their place on the trip back. If the crew is full, the place stays owed.'],
    ['account_warning', 'Nothing is taken back by itself. A warning has to be removed by hand.'], ['something_new', 'What was taken away is given back, where the app can do that.'],
  ])('says before an approval what it gives back (%s)', async (targetType, words) => {
    await show({ state: 'under_review', targetType });
    await press('button', 'Approve');
    const said = String(within(screen.getByTestId('reason-modal')).getByText(/This cannot be changed afterwards/).props.children);
    expect([said.startsWith(`${words} This cannot be changed afterwards.`), writes]).toEqual([true, []]);
  });

  it('says when a colleague has taken it, and not when the administrator did', async () => {
    const said = () => screen.queryByText('Another administrator has taken it.') !== null;
    await show({ state: 'under_review', moderatorId: 'admin-two' });
    expect([said(), offered()]).toEqual([true, ['Approve', 'Deny']]);
    await cleanup();
    await show({ state: 'under_review', moderatorId: 'admin-one' });
    expect(said()).toBe(false);
  });

  it('changes nothing on the page before the server has confirmed it', async () => {
    let confirm!: (reply: Reply) => void;
    decide = () => new Promise<Reply>((resolve) => { confirm = resolve; });
    await show({ state: 'under_review', targetType: 'post' });
    await answer('Approve');
    expect([stateOf(), offered(), reads(), there(`appeal-busy-${A1}`)]).toEqual(['Under review', [], [], [true]]);
    await act(async () => { confirm(approved()); });
    expect([stateOf(), there(`appeal-busy-${A1}`), writes.length]).toEqual(['Approved', [false], 1]);
  });

  it('that somebody else took first is not made, and the administrator reads why', async () => {
    await answered(refusal(409, 'invalid_state_transition', "Cannot transition from 'denied' to 'approved'. This appeal is in a terminal state"));
    expect(jest.mocked(Alert.alert).mock.calls).toEqual([['Decision declined', expect.stringMatching(/has moved on since you loaded it, so nothing was done/)]]);
    expect([stateOf(), reads()]).toEqual(['Under review', []]);
  });

  it('that a colleague made at the same moment is told in the words of the server: something may be back already', async () => {
    const words = 'Another administrator decided this appeal at the same moment. What your approval gives back may be back already. Look at it before you go on.';
    await answered(refusal(409, 'conflict', words));
    expect(jest.mocked(Alert.alert).mock.calls).toEqual([['Decision declined', words]]);
    expect([stateOf(), reads()]).toEqual(['Under review', []]);
  });

  it.each([
    ['the server fails', refusal(500, 'db_error')],
    ['the administrator is none any more', refusal(403, 'forbidden')],
    ['the answer is about another appeal', stored('approved', { id: A2, notified: true, reversalAction: 'post_restored', restored: true })],
    ['the appeal still stands where it was', approved({ state: 'under_review' })],
    ['the answer does not say whether the person was told', approved({ notified: undefined })],
    ['the answer does not say whether anything was restored', approved({ restored: undefined })],
  ])('is not called made when %s', async (_what, reply) => {
    await answered(reply);
    expect(screen.getByText(/^Unable to verify this decision/)).toBeTruthy();
    expect([there(`appeal-${A1}`), screen.queryAllByText(/^Approved\./).length]).toEqual([[false], 0]);
  });
});

it('a reversal that failed leaves the appeal under review, and says so', async () => {
  const why = 'The moderated action could not be reversed (post restore matched no row). The appeal remains under review.';
  await answered(refusal(422, 'reversal_failed', why));
  expect([stateOf(), offered()]).toEqual(['Under review', ['Approve', 'Deny']]);
  expect(reads()).toEqual([expect.stringMatching(/^Not approved: the decision could not be undone\. The appeal is still under review, and the person was not told/), `The server says: ${why}`]);
  expect(outcome()!.props.accessibilityRole).toBe('alert');
});

it.each([
  ['own_appeal', 'This is an appeal of your own. Another administrator has to decide it. Nothing was changed.'],
  ['own_booking', 'This is about a booking of your own. Another administrator has to decide it. Nothing was changed.'],
  ['own_buddy_profile', 'This is about your own Buddy profile or account. Another administrator has to decide it. Nothing was changed.'],
])('an administrator reads that an appeal is their own (%s), and is offered no decision about it', async (code, words) => {
  await answered(refusal(403, code, words));
  expect([stateOf(), offered(), reads()]).toEqual(['Under review', [], [words]]);
});

it.each([['Approve', approved({ notified: false }), 'Approved'], ['Deny', stored('denied', { notified: false }), 'Denied']] as const)(
  '%s: a person who was not told is not said to have been told', async (name, reply, state) => {
    await answered(reply, {}, name);
    expect([stateOf(), reads()]).toEqual([state, [expect.any(String), expect.stringMatching(NOT_TOLD)]]);
  });

describe('an approval that restored nothing', () => {
  it('because the trip is full says so, and can be tried again until it is done', async () => {
    await answered(crewFull(), { targetType: 'trip_membership' });
    const OWED = 'Approved, but the place on the trip has not been restored.', FULL = expect.stringMatching(/^The trip is full, and nobody is removed/);
    expect([stateOf(), offered(), reads()]).toEqual(['Approved', ['Try the restoration again'], [OWED, FULL, TOLD]]);
    writes = [];
    decide = () => { const { body } = crewFull({ notified: undefined }); return { status: 200, body }; };
    await press('button', 'Try the restoration again');
    expect([writes, offered(), reads()]).toEqual([[['POST', `${HERE}/restoration/retry`, undefined]], ['Try the restoration again'], [OWED, FULL]]);
    decide = () => refusal(422, 'reversal_failed', 'The restoration was not performed (the flag is off).');
    await press('button', 'Try the restoration again');
    expect([offered(), reads()]).toEqual([['Try the restoration again'],
      ['The new attempt failed: the place on the trip has still not been restored.', 'The server says: The restoration was not performed (the flag is off).']]);
    decide = () => approved({ reversalAction: 'trip_membership_restored' });
    await press('button', 'Try the restoration again');
    expect([stateOf(), offered(), reads()]).toEqual(['Approved', [], ['Approved. The person is back on the trip.', TOLD]]);
  });

  it.each([
    ['trip_membership', 'the place on the trip'], ['event_membership', 'the place at the event'], ['event', 'the event'], // an event: from a server that has no way to close one yet
  ])('and that nobody can try again here (%s) is left to a person', async (targetType, place) => {
    await answered(deferred('restore_requires_policy', 'Nothing restorable is recorded.', { notified: false }), { targetType });
    expect([stateOf(), offered(), reads()]).toEqual(['Approved', [], [`Approved, but ${place} has not been restored.`,
      'This page cannot restore it. Somebody has to see to it.', expect.stringMatching(NOT_TOLD), 'The server says: Nothing restorable is recorded.']]);
  });

  // `restored: false` without what is required: nothing was taken back, and nothing is owed.
  it.each([
    ['account_warning', 'account_warning_acknowledged', false, 'Approved. The warning itself was not taken back. That has to be done by hand.'],
    ['trip_membership', 'trip_membership_already_present', false, 'Approved. The person is on the trip, so there was nothing to restore.'],
    ['post', 'decision_not_in_force', false, 'Approved. The decision is not in force, so nothing more had to be undone.'],
    ['event', 'event_not_withheld', false, 'Approved. No decision of a moderator is holding the event back, so there was nothing to restore.'],
    ['event', 'event_visibility_restored_state_kept', true, 'Approved. The event is visible again. Its status was not changed.'],
    ['post', 'something_new', true, 'Approved. What this restored is not known here. Check it before you call it done.'],
    ['post', 'something_new', false, 'Approved. What this restored is not known here. Check it before you call it done.'],
  ])('or not everything (%s, %s, restored: %s) says so, and does not call it owed', async (targetType, reversalAction, restored, words) => {
    await answered(approved({ reversalAction, restored }), { targetType });
    expect([reads(), offered()]).toEqual([[words, TOLD], []]);
  });
});

const CLOSE = { method: 'POST', path: `/api/appeals/${A1}/restoration/close` };
const NOTHING_HERE = 'Nothing can be restored here. Look at the event, then record what you found to close this.';

describe('an event that is owed', () => {
  const FOUND = 'The organizer cancelled it.', CLOSED = 'Closed. Nothing was restored: the event is as it was. What you found is in the moderation log.';
  const closed = (over: object = {}): Reply => ({ status: 200, body: { id: A1, state: 'approved', restored: false, closed: true, notified: true, ...over } });
  /** The list of the server: the event stands on it until something is recorded. */
  let entry: object | null;
  const EVENT = { targetType: 'event', state: 'approved' };
  async function openOwed(over: object) {
    entry = { appealId: A1, targetType: 'event', reason: 'It is cancelled.', retry: null, close: null, laterDecision: null, ...over };
    owed = () => ({ status: 200, body: { pending: entry ? [entry] : [], page: 1, limit: 200, scanned: 1 } });
    queue = (address) => (address.searchParams.get('state') === 'approved' ? page([appeal(EVENT)]) : page([]));
    await render(<AdminAppealsScreen />);
    await press('button', 'Restoration owed');
    writes = [];
  }
  async function close(words: string) {
    await press('button', 'Close without restoring');
    await act(async () => { fireEvent.changeText(screen.getByTestId('reason-input'), words); });
    await inPrompt('confirm');
  }

  it('that nothing can restore is closed with what was found, is not called restored, and has left the list', async () => {
    await openOwed({ close: { ...CLOSE, because: 'Nothing on record put it there' }, reason: 'It is cancelled' });
    expect([offered(), reads()]).toEqual([['Close without restoring'], ['Approved, but the event has not been restored.', NOTHING_HERE, 'The server says: It is cancelled. Nothing on record put it there.']]);
    decide = () => { entry = null; return closed(); };
    await close(` ${FOUND} `);
    expect(writes).toEqual([['POST', `${HERE}/restoration/close`, { found: FOUND }]]);
    expect([stateOf(), offered(), reads(), outcome()!.props.accessibilityRole]).toEqual(['Approved', [], [CLOSED, TOLD], 'alert']);
    await press('button', 'Restoration owed');
    expect(there(`appeal-${A1}`, 'appeals-empty')).toEqual([false, true]);
  });

  it('is not closed without words, and the page says who reads them', async () => {
    await openOwed({ close: CLOSE });
    await press('button', 'Close without restoring');
    const modal = within(screen.getByTestId('reason-modal'));
    expect([modal.queryByText(/kept in the moderation log with your account and the time, and stays with the staff\./) !== null, modal.queryByText(/The event is not changed\./) !== null, modal.queryByText(/sent to the person/) !== null])
      .toEqual([true, true, false]);
    expect(screen.getByPlaceholderText('What you found').props.maxLength).toBe(2000);
    await inPrompt('confirm');
    expect([writes, there('reason-modal')]).toEqual([[], [true]]);
    await inPrompt('cancel');
    expect([writes, offered(), there('reason-modal')]).toEqual([[], ['Close without restoring'], [false]]);
  });

  it('with a decision from before the appeal is restored from the row, and only then said to be back', async () => {
    await openOwed({ retry: RETRY });
    expect([offered(), reads()]).toEqual([['Restore the event'], ['Approved, but the event has not been restored.',
      'You can restore it: the decision that the appeal is about can be taken back.', 'The server says: It is cancelled.']]);
    decide = () => refusal(422, 'reversal_failed', 'The event was not restored (x). It is still owed.');
    await press('button', 'Restore the event');
    expect([writes, offered(), reads()]).toEqual([[['POST', `${HERE}/restoration/retry`, undefined]], ['Restore the event'],
      ['The new attempt failed: the event has still not been restored.', 'The server says: The event was not restored (x). It is still owed.']]);
    decide = () => { entry = null; return approved({ reversalAction: 'event_restored' }); };
    await press('button', 'Restore the event');
    expect([offered(), reads()]).toEqual([[], ['Approved. The event is back as it was.', TOLD]]);
    await press('button', 'Restoration owed');
    expect(there(`appeal-${A1}`, 'appeals-empty')).toEqual([false, true]);
  });

  it.each([['admin_hide', 'hid'], ['admin_cancel', 'cancelled'], ['admin_remove', 'removed'], ['admin_new', 'decided about']])(
    'on which a moderator decided again (%s) is not offered to be restored, and the page says that this stands', async (action, words) => {
      await openOwed({ close: CLOSE, laterDecision: { action, at: '2026-12-25T10:00:00Z' } });
      expect([offered(), reads()[1]]).toEqual([['Close without restoring'],
        `A moderator ${words} the event on ${new Date('2026-12-25T10:00:00Z').toLocaleDateString()}, after this appeal was made. That decision stands.`]);
      expect(reads()[2]).toBe(NOTHING_HERE);
    });

  it('on which a moderator decided while the page was open is not restored: the page learns it from the answer', async () => {
    await openOwed({ retry: RETRY });
    decide = () => deferred('restore_requires_policy', 'It stands', { notified: undefined, restorationClose: { ...CLOSE, because: 'It was hidden again' }, laterDecision: { action: 'admin_hide', at: '2026-12-25T10:00:00Z' } });
    await press('button', 'Restore the event');
    expect([offered(), reads()]).toEqual([['Close without restoring'], ['Approved, but the event has not been restored.', expect.stringMatching(/^A moderator hid the event on /), NOTHING_HERE, 'The server says: It stands. It was hidden again.']]);
  });

  it('that a moderator decided about after the appeal is left as it is by the approval, and the page says so', async () => {
    await answered(deferred('restore_requires_policy', 'It stands', { restorationClose: CLOSE, laterDecision: { action: 'admin_cancel', at: '2026-12-25T10:00:00Z' } }), { targetType: 'event' });
    expect([offered(), reads()]).toEqual([['Close without restoring'], ['Approved, but the event has not been restored.', expect.stringMatching(/^A moderator cancelled the event on .*, after this appeal was made\. That decision stands\.$/),
      NOTHING_HERE, TOLD, 'The server says: It stands']]);
  });

  it('can be closed right after the approval that could restore nothing', async () => {
    await answered(deferred('restore_requires_policy', 'Its organizer cancelled it.', { restorationClose: CLOSE }), { targetType: 'event' });
    expect([offered(), reads()]).toEqual([['Close without restoring'], ['Approved, but the event has not been restored.', NOTHING_HERE, TOLD, 'The server says: Its organizer cancelled it.']]);
    decide = () => closed({ notified: false });
    await close(FOUND);
    expect([offered(), reads()]).toEqual([[], [CLOSED, expect.stringMatching(NOT_TOLD)]]);
  });

  it.each([
    ['somebody else cleared it first', refusal(409, 'conflict'), [true, false]], ['the record was not written', refusal(500, 'db_error'), [false, true]],
    ['the answer does not say that it is closed', closed({ closed: undefined }), [false, true]], ['the answer is about another appeal', closed({ id: A2 }), [false, true]],
  ])('is not called closed when %s', async (_what, reply, [stays, unclear]) => {
    await openOwed({ close: CLOSE });
    decide = () => reply;
    await close(FOUND);
    expect([there(`appeal-${A1}`, 'appeals-error'), screen.queryAllByText(/^Closed\./).length, jest.mocked(Alert.alert).mock.calls.length]).toEqual([[stays, unclear], 0, stays ? 1 : 0]);
  });
});

describe('what earlier approvals still owe', () => {
  const waiting = (appealId: string, over: object = {}) => ({ appealId, targetType: 'trip_membership', reason: 'trip_members row absent', retry: RETRY, close: null, laterDecision: null, ...over });
  const list = (pending: object[], { scanned = pending.length, page: at = 1 } = {}): Reply => ({ status: 200, body: { pending, page: at, limit: 200, scanned } });
  const place = (over: object = {}) => appeal({ state: 'approved', targetType: 'trip_membership', ...over });
  async function open(filter: string) {
    await render(<AdminAppealsScreen />);
    await press('button', filter);
  }

  it('stands on the approved ones, and a restoration that is not owed is not mentioned', async () => {
    queue = () => page([place(), place({ id: A2 })]);
    owed = () => list([waiting(A1)], { scanned: 2 });
    await open('Approved');
    expect([reads(), reads(A2), offered(), outcome()!.props.accessibilityRole]).toEqual([
      ['Approved, but the place on the trip has not been restored.', 'You can try the restoration again.', 'The server says: trip_members row absent'], [], ['Try the restoration again'], undefined]);
    decide = () => ({ status: 200, body: { id: A1, state: 'approved', restored: false, reversalAction: 'trip_membership_already_present' } });
    await press('button', 'Try the restoration again');
    expect([reads(), offered()]).toEqual([['Approved. The person is on the trip, so there was nothing to restore.'], []]);
  });

  it('can be an event, which is found again after a reload and leaves the row once it is not listed', async () => {
    queue = () => page([place({ targetType: 'event' }), place({ id: A2, targetType: 'event' })]);
    owed = () => list([waiting(A1, { targetType: 'event', reason: 'no restore of this event is recorded', retry: null, close: CLOSE })], { scanned: 2 });
    await open('Approved');
    expect([reads(), reads(A2), offered()]).toEqual([['Approved, but the event has not been restored.', NOTHING_HERE, 'The server says: no restore of this event is recorded'], [], ['Close without restoring']]);
    await press('button', 'Restoration owed');
    expect([there(`appeal-${A1}`, `appeal-${A2}`), reads()[0]]).toEqual([[true, false], 'Approved, but the event has not been restored.']);
    owed = () => list([], { scanned: 2 });
    await press('button', 'Approved');
    expect([there(`appeal-${A1}`), reads()]).toEqual([[true], []]);
  });

  it.each([
    ['is refused', 'trip_membership', 'place on the trip', refusal(500, 'db_error')], ['is not understood', 'trip_membership', 'place on the trip', { status: 200, body: { pending: [] } }],
    ['is refused', 'event', 'event', refusal(500, 'db_error')],
  ])(
    'is unknown, and not nothing, when the list %s (%s)', async (_what, targetType, what, reply) => {
      queue = () => page([place({ targetType })]);
      owed = () => reply;
      await open('Approved');
      expect(reads()).toEqual([expect.stringMatching(new RegExp(`^Whether the ${what} has been restored could not be read\\. It may still be owed\\.`))]);
      await press('button', 'Restoration owed');
      expect(there('appeals-error', 'appeals-empty')).toEqual([true, false]);
    });

  it('is said of a warning, which the list does not hold', async () => {
    queue = () => page([place({ targetType: 'account_warning' })]);
    await open('Approved');
    expect(reads()).toEqual(['The warning itself was not taken back. That has to be done by hand.']);
  });

  it('has a view of its own with everything that is owed, however far back', async () => {
    const id = (n: number) => `33333333-3333-4333-8333-${String(n).padStart(12, '0')}`;
    const all = Array.from({ length: 130 }, (_, n) => place({ id: id(n), targetType: n === 129 ? 'event_membership' : 'trip_membership' }));
    queue = (address) => {
      const at = Number(address.searchParams.get('page')), size = Number(address.searchParams.get('limit'));
      return address.searchParams.get('state') === 'approved' ? { status: 200, body: { appeals: all.slice((at - 1) * size, at * size), total: all.length, page: at, limit: size } } : page([]);
    };
    owed = (address) => (address.searchParams.get('page') === '1' ? list([waiting(id(3))], { scanned: 200 }) : list([waiting(id(129), { retry: null })], { scanned: 7, page: 2 }));
    await open('Restoration owed');
    expect(screen.getByText('2 appeals')).toBeTruthy();
    expect([reads(id(3))[0], reads(id(129)).slice(0, 2)]).toEqual(['Approved, but the place on the trip has not been restored.',
      ['Approved, but the place at the event has not been restored.', 'This page cannot restore it. Somebody has to see to it.']]);
    expect(screen.getAllByRole('button', { name: 'Try the restoration again' })).toHaveLength(1);
  });

  it('is an error, and not a shorter list, when an owed one is not found', async () => {
    queue = (address) => page(address.searchParams.get('state') === 'approved' ? [place()] : []);
    owed = () => list([waiting(A1), waiting(A2)]);
    await open('Restoration owed');
    expect(there('appeals-error', `appeal-${A1}`)).toEqual([true, false]);
  });

  it('says when nothing is owed, and of what', async () => {
    queue = () => page([]);
    owed = () => list([]);
    await open('Restoration owed');
    expect([screen.queryByText('No event, place on a trip or place at an event is owed.') !== null, screen.queryByText(/Other kinds are not listed here/) !== null]).toEqual([true, true]);
  });
});

describe('what an appeal is about', () => {
  const about = (over: object) => ({ state: 'ok', title: null, text: null, rating: null, status: null, photos: 0, ...over });

  it('a hidden review, with its stars, its words and its photos, which open only when they are asked for', async () => {
    subject = () => ({ status: 200, body: { photos: [{ state: 'ok', url: PHOTO }, { state: 'gone' }] } });
    await show({ targetType: 'review', about: about({ text: 'The boat was late.', rating: 2, status: 'hidden', photos: 2 }) });
    for (const words of ['“The boat was late.”', '2 of 5 stars', 'Now: hidden']) expect(screen.getByText(words)).toBeTruthy();
    expect([calls.length, pictures()]).toEqual([1, []]);
    await press('button', 'Show 2 photos of this review');
    expect([calls.at(-1), pictures()]).toEqual([`${HERE}/photos`, [['Photo 1 of 2 of this review', PHOTO, 'none']]]);
    expect(screen.getByText('This photo no longer exists.')).toBeTruthy();
  });

  it('a memory does not say beforehand how many it has, and one without any says so', async () => {
    subject = () => ({ status: 200, body: { photos: [] } });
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

// Owner, 2026-12-25: "Block own appeals". The server refuses every step; the page offers none.
describe('an appeal that is not for this administrator', () => {
  const said = () => screen.queryAllByText(/Another administrator has to/).map((line) => line.props.children);

  it.each([
    ['own_appeal', 'This is an appeal of your own. Another administrator has to decide it.'], ['own_booking', 'This is about a booking of your own. Another administrator has to decide it.'],
    ['own_buddy_profile', 'This is about your own Buddy profile. Another administrator has to decide it.'], ['something_new', 'Another administrator has to decide it.'],
  ])('is neither taken nor decided (%s), and the page says who has to', async (closed, words) => {
    await show({ closed });
    expect([offered(), said()]).toEqual([[], [words]]);
    await cleanup();
    await show({ closed, state: 'under_review', moderatorId: 'admin-two' });
    expect([offered(), said(), screen.queryAllByText('Another administrator has taken it.').length]).toEqual([[], [words], 0]);
  });

  it.each([['a restoration', { retry: RETRY, close: null }], ['a closing', { retry: null, close: CLOSE }]])('and what it still owes is left to a colleague too: %s', async (_what, way) => {
    queue = () => page([appeal({ state: 'approved', targetType: 'event', closed: 'own_appeal' })]);
    owed = () => ({ status: 200, body: { pending: [{ appealId: A1, reason: 'It is hidden.', laterDecision: null, ...way }], page: 1, limit: 200, scanned: 1 } });
    await render(<AdminAppealsScreen />);
    await press('button', 'Restoration owed');
    expect([offered(), reads(), said()]).toEqual([[], ['Approved, but the event has not been restored.', 'The server says: It is hidden.'], ['This is an appeal of your own. Another administrator has to see to it.']]);
  });

  it('is only listed once nothing is left to do', async () => {
    await show({ state: 'denied', closed: 'own_appeal' });
    expect([offered(), said()]).toEqual([[], []]);
  });
});

it('appeals about Rent a Buddy reviews are one press away', async () => {
  const push = jest.spyOn(router, 'push').mockImplementation(() => {});
  await show({});
  await press('link', 'Open Rent a Buddy appeals');
  expect(push.mock.calls).toEqual([['/(rent-a-buddy)/admin/service-cases']]);
  push.mockRestore();
});
