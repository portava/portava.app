/**
 * The admin screens when Portava does not answer, over the real admin requests. Rows that were read stay and are marked
 * as old; a list that was never read is a failure with a retry; a change without an answer is not called done or
 * failed, is sent once, and the list is read again.
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true },
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), replace: jest.fn() }),
  useLocalSearchParams: () => ({}),
  useFocusEffect: (effect: () => void | (() => void)) => require('react').useEffect(effect, [effect]),
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('../../../src/hooks/useRequireAdmin', () => ({ ...jest.requireActual('../../../src/hooks/useRequireAdmin'), useRequireAdmin: () => false }));
jest.mock('../../../src/services/apiToken.ts', () => ({ ...jest.requireActual('../../../src/services/apiToken.ts'), freshToken: async () => 'tok' }));
jest.mock('../../../src/context/SessionContext', () => ({
  ...jest.requireActual('../../../src/context/SessionContext'), useSession: () => ({ isAuthed: true, loading: false }),
}));
/** The two screens that read a table directly. */
const mockTable = jest.fn();
jest.mock('../../../src/lib/supabase', () => {
  const query: any = new Proxy({}, { get: (_t, name) => (name === 'then' ? (yes: any, no: any) => Promise.resolve(mockTable()).then(yes, no) : () => query) });
  return { ...jest.requireActual('../../../src/lib/supabase'), supabase: { from: () => query, auth: { getSession: async () => ({ data: { session: { access_token: 'tok' } } }) } } };
});

import Applications from '../admin/applications';
import Buddies from '../admin/buddies';
import Bookings from '../admin/bookings';
import Flags from '../admin/flags';
import Support from '../admin/support';
import Reviews from '../admin/reviews';
import Risk from '../admin/risk';
import Launch from '../admin/launch-controls';
import Marketplace from '../admin/marketplace';
import Analytics from '../admin/analytics';
import FeeRules from '../admin/fee-rules';
import PackageQueue from '../admin/package-queue';
import Rollout from '../admin/rollout';
import ServiceCases from '../admin/service-cases';
import SafetyAlerts from '../admin/safety-alerts';
import Hashtags from '../../admin/hashtags';
import PortavaPosts from '../../admin/portava-posts';

type Reply = { status: number; body: unknown } | 'lost';
let reply: (path: string, method: string) => Reply;
let sent: string[] = [];
const net = jest.fn();
const settle = () => act(async () => { for (let i = 0; i < 6; i += 1) await new Promise((r) => setTimeout(r, 0)); });
let held = false; // a change is open: do not wait for what its button returns
const press = async (what: Parameters<typeof fireEvent.press>[0]) => { if (held) await act(async () => { void fireEvent.press(what); await new Promise((r) => setTimeout(r, 0)); }); else await fireEvent.press(what); await settle(); };
const calls = () => (Alert.alert as unknown as jest.Mock).mock.calls;
/** Cancel asks before it drops what was typed. */
const stopWriting = async () => { await act(async () => { calls().at(-1)![2].find((b: { text: string }) => b.text === 'Stop').onPress(); }); await settle(); };
const alerts = () => calls().map((c) => c.slice(0, 2).join(': '));
const ok = (body: unknown): Reply => ({ status: 200, body });
const refresh = async () => {
  let pull: (() => void) | undefined;
  const walk = (node: any) => { if (!node?.props) return; pull ??= node.props.refreshControl?.props.onRefresh; (node.children ?? []).forEach(walk); };
  walk(screen.container);
  if (!pull) throw new Error('nothing to pull down');
  await act(async () => { pull!(); }); await settle();
};
const realFetch = global.fetch;
beforeEach(() => {
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  sent = []; held = false;
  net.mockReset().mockImplementation(async (url: string, init?: { method?: string }) => {
    const method = init?.method ?? 'GET';
    if (method !== 'GET') sent.push(`${method} ${url}`);
    const r = reply(url, method);
    if (r === 'lost') throw new TypeError('Network request failed');
    return { ok: r.status < 400, status: r.status, headers: { get: () => null }, json: async () => r.body };
  });
  global.fetch = net as never;
  mockTable.mockReset();
});
afterEach(() => { global.fetch = realFetch; jest.restoreAllMocks(); });

const at = '2026-01-01T00:00:00Z';
const application = { id: 'ap1', userId: 'user-ap1', status: 'pending', city: 'Lisbon', country: 'PT', categories: ['city'], languages: ['English'], motivation: null, displayName: 'Carlos', bio: null, hourlyRateUsd: 20, availability: [], zones: [], socialLinks: {}, policyAccepted: true, reviewNotes: null, reviewedAt: null, createdAt: at };
const buddy = { id: 'b1', userId: 'u1', displayName: 'Carlos', city: 'Lisbon', country: 'PT', status: 'active', adminStatus: 'normal', buddyLevel: 'standard', categories: ['city'], languages: [], averageRating: 5, reviewCount: 1, completedBookings: 3, riskHold: false, createdAt: at };
const booking = { id: 'bk-12345678', city: 'Lisbon', category: 'city', status: 'scheduled', bookingDate: '2099-06-01', totalUsd: 60, depositUsd: 10, cashBalanceUsd: 0, paymentMode: null, safetyStatus: 'normal', createdAt: at };
const flag = { id: 'f1', severity: 'high', category: 'spam', status: 'open', sourceType: 'message', bookingId: null, flaggedUserId: null, matchedTextExcerpt: 'pay me outside', adminNotes: null, resolvedAt: null, createdAt: at };
const report = { id: 's1', booking_id: 'bk-12345678', reporter_id: 'u', category: 'late', details: 'He was late', status: 'open', admin_notes: null, template_id: null, created_at: at };
const review = { id: 'r1', booking_id: 'bk-12345678', reviewer_id: 't', reviewee_id: 'b', role: 'traveler', rating: 5, body: 'Great guide', safety_score: 5, communication_score: 5, punctuality_score: 4, moderation_status: 'pending_moderation', is_public: false, created_at: at };
const risk = { id: 'p1', user_id: 'u1', display_name: 'Carlos', city: 'Lisbon', risk_review_status: 'watch', risk_review_note: null };
const control = { id: 'lc1', country_code: 'PT', city: 'Lisbon', category: null, enabled: true, waitlist_only: false, min_age: 18, nightlife_min_age: 21, require_id_verification: true, require_phone_verification: false, full_payment_required: false, min_deposit_pct: 30, notes: null, updated_at: at };
const analytics = { bookingsByCity: [{ city: 'Lisbon', count: 4 }], bookingsByCategory: [], bookingsByStatus: [], totalBookings: 4, totalRevenue: 100, openFlags: 0, activeBuddies: 1, pendingApplications: 0 };

const lists: Array<{ name: string; Screen: React.ComponentType; path: string; body: unknown; shows: string | RegExp; empty?: RegExp }> = [
  { name: 'applications', Screen: Applications, path: '/admin/applications?', body: { applications: [application], total: 1 }, shows: /Lisbon/, empty: /^No .*applications/ },
  { name: 'Buddies', Screen: Buddies, path: '/admin/buddies?', body: { buddies: [buddy], total: 1 }, shows: 'Carlos', empty: /^No Buddy/ },
  { name: 'bookings', Screen: Bookings, path: '/admin/bookings?', body: { bookings: [booking], total: 1 }, shows: /Lisbon/, empty: /^No bookings/ },
  { name: 'support reports', Screen: Support, path: '/admin/support/reports', body: { reports: [report] }, shows: 'He was late', empty: /^No / },
  { name: 'reviews', Screen: Reviews, path: '/admin/reviews', body: { reviews: [review], total: 1 }, shows: 'Great guide', empty: /^No / },
  { name: 'risk review', Screen: Risk, path: '/admin/risk-review', body: { profiles: [risk] }, shows: 'Carlos', empty: /^No / },
  { name: 'launch controls', Screen: Launch, path: '/admin/launch-controls', body: { controls: [control] }, shows: /Lisbon/, empty: /^No launch/ },
  { name: 'marketplace figures', Screen: Marketplace, path: '/admin/marketplace/analytics', body: { warning: 'Estimates only', byCity: {}, byCategory: {} }, shows: 'Estimates only' },
  { name: 'analytics', Screen: Analytics, path: '/admin/analytics', body: analytics, shows: 'Lisbon' },
];

/** The marketplace flag is read by its own route. */
const FLAG_ON = { flags: { rent_buddy_enabled: true } };
const answering = (path: string, reply_: () => Reply) => { reply = (url, method) => (method !== 'GET' ? 'lost' : url.includes(path) ? reply_() : ok(FLAG_ON)); };

describe.each(lists)('$name', ({ Screen, path, body, shows, empty }) => {
  it('keeps the rows after a refresh without an answer, and marks them as old', async () => {
    let now: Reply = ok(body);
    answering(path, () => now);
    await render(<Screen />); await waitFor(() => expect(screen.getAllByText(shows).length).toBeGreaterThan(0)); await settle();
    expect(screen.queryByTestId('stale-note')).toBeNull();
    now = 'lost';
    await refresh();
    expect(screen.getAllByText(shows).length).toBeGreaterThan(0);
    expect(screen.getByTestId('stale-note')).toBeTruthy();
    now = ok(body);
    await press(screen.getByText('Try again'));
    expect(screen.queryByTestId('stale-note')).toBeNull();
  });

  it('a list that was never read is a failure with a retry, not an empty one', async () => {
    let now: Reply = 'lost';
    answering(path, () => now);
    await render(<Screen />);
    await waitFor(() => expect(screen.getByText(/^(Try again|Retry)$/i)).toBeTruthy());
    if (empty) expect(screen.queryByText(empty)).toBeNull();
    now = ok(body);
    await press(screen.getByText(/^(Try again|Retry)$/i));
    await waitFor(() => expect(screen.getAllByText(shows).length).toBeGreaterThan(0));
  });
});

/** A screen, the row's read, how the change is made, and its text. */
const changes: Array<[string, React.ComponentType, string, unknown, RegExp, () => Promise<void>]> = [
  ['a decided application', Applications, '/admin/applications?', { applications: [application], total: 1 }, /PATCH .*applications\/ap1/, async () => { await press(screen.getAllByText('Review').at(-1)!); await press(screen.getByText('Confirm')); }],
  ['a confirmed flag', Flags, '/admin/safety/flags', { flags: [flag], total: 1 }, /POST .*flags\/f1\/confirm/, async () => { await press(screen.getByText('Confirm')); await press(screen.getAllByText(/Confirm/).at(-1)!); }],
  ['a support report', Support, '/admin/support/reports', { reports: [report] }, /(PATCH|POST) .*s1/, async () => { await press(screen.getByTestId('support-update-s1')); await press(screen.getByTestId('support-save')); }],
  ['an approved review', Reviews, '/admin/reviews', { reviews: [review], total: 1 }, /POST .*r1\/approve/, async () => { await press(screen.getByText('Approve')); const b = calls().at(-1)?.[2]?.find((x: { text: string }) => /approve/i.test(x.text)); if (b) await act(async () => { b.onPress(); }); await settle(); }],
  ['a risk status', Risk, '/admin/risk-review', { profiles: [risk] }, /POST .*u1\/risk-status/, async () => { await press(screen.getByTestId('risk-set-p1')); await press(screen.getByTestId('risk-status-limited')); await fireEvent.changeText(screen.getByTestId('risk-note'), 'Two reports'); await press(screen.getByTestId('risk-save')); }],
  ['a launch control', Launch, '/admin/launch-controls', { controls: [control] }, /PATCH .*lc1/, async () => { await fireEvent(screen.getByTestId('lc-lc1-enabled'), 'valueChange', false); await settle(); }],
];
it.each(changes)('%s without an answer: sent once, called neither done nor failed, and read again', async (_, Screen, path, body, request, change) => {
  let reads = 0;
  answering(path, () => { reads += 1; return ok(body); });
  await render(<Screen />); await waitFor(() => expect(reads).toBeGreaterThan(0)); await settle();
  const before = reads;
  await change();
  expect(sent.filter((s) => request.test(s))).toHaveLength(1);
  expect(sent).toHaveLength(1);
  expect(alerts().at(-1)).toMatch(/^No reply yet: .*may or may not/);
  expect(reads).toBe(before + 1);
});

/** Somebody else decided first. The sentences are those of the server. */
const decided = 'This one is rejected by now, so nothing was changed. Look at it again before you decide.';
const conflicts: Array<[string, React.ComponentType, string, unknown, unknown, RegExp, () => Promise<void>]> = [
  ['an application', Applications, '/admin/applications?', { applications: [application], total: 1 }, { applications: [], total: 0 }, /^Review notes/, async () => { await press(screen.getAllByText('Review').at(-1)!); await press(screen.getByText('Confirm')); }],
  ['a flag', Flags, '/admin/safety/flags', { flags: [flag], total: 1 }, { flags: [], total: 0 }, /^Admin notes/, async () => { await press(screen.getByText('Confirm')); await press(screen.getAllByText(/Confirm/).at(-1)!); }],
  ['a Buddy', Buddies, '/admin/buddies?', { buddies: [buddy], total: 1 }, { buddies: [], total: 0 }, /^Suspend$/, async () => { await press(screen.getAllByText('Carlos')[0]!); await press(screen.getByText('Suspend')); expect(alerts().at(-1)).toMatch(/^Suspend this Buddy\?: The page of Carlos is closed at once/); expect(sent).toHaveLength(0); await act(async () => { calls().at(-1)![2]!.find((x: { text: string }) => x.text === 'Suspend')!.onPress(); }); await settle(); }],
];
it.each(conflicts)('%s that somebody else decided first: the sentence of the server, and the list as it is now', async (_, Screen, path, body, after, notes, decide) => {
  let rows = body, reads = 0;
  reply = (url, method) => (method !== 'GET' ? { status: 409, body: { error: 'conflict', message: decided } } : url.includes(path) ? (reads += 1, ok(rows)) : ok(FLAG_ON));
  await render(<Screen />); await waitFor(() => expect(reads).toBeGreaterThan(0)); await settle();
  const before = reads;
  rows = after;
  await decide();
  expect(alerts().at(-1)).toBe(`There was a problem: ${decided}`);
  expect(sent).toHaveLength(1);
  expect(reads).toBe(before + 1);
  expect(screen.queryByPlaceholderText(notes) ?? screen.queryByText(notes)).toBeNull();
});
it('a confirmation whose effect on the trust score is missing keeps the form open, so that it can be sent again', async () => {
  const said = 'The report is confirmed, but its effect on the trust score could not be saved. Please confirm it again.';
  let answer: Reply = { status: 503, body: { error: 'degraded_unavailable', message: said, retryable: true, penalty: 'failed' } };
  reply = (url, method) => (method !== 'GET' ? answer : url.includes('/admin/safety/flags') ? ok({ flags: [flag], total: 1 }) : ok(FLAG_ON));
  await render(<Flags />); await settle();
  await press(screen.getByText('Confirm')); await press(screen.getAllByText(/Confirm/).at(-1)!);
  expect(alerts().at(-1)).toBe(`There was a problem: ${said}`);
  expect(screen.getByPlaceholderText('Admin notes (optional)')).toBeTruthy();
  answer = ok({ ok: true });
  await press(screen.getAllByText(/Confirm/).at(-1)!);
  expect(sent).toHaveLength(2);
  expect(screen.queryByPlaceholderText('Admin notes (optional)')).toBeNull();
});

/** A form that closes so that the list can be seen: how it is opened for a row, its text, and its button. */
const forms: Array<[string, React.ComponentType, string, unknown, (n: number) => Promise<void>, () => any, () => Promise<void>]> = [
  ['an application', Applications, '/admin/applications?', { applications: [application, { ...application, id: 'ap2', displayName: 'Ana' }], total: 2 },
    async (n) => { await press(screen.getAllByText('Review')[n + 1]! /* the first is the tab */); }, () => screen.getByPlaceholderText('Review notes (optional)'), async () => { await press(screen.getByText('Confirm')); }],
  ['a flag', Flags, '/admin/safety/flags', { flags: [flag, { ...flag, id: 'f2' }], total: 2 },
    async (n) => { await press(screen.getAllByText('Confirm')[n]!); }, () => screen.getByPlaceholderText('Admin notes (optional)'), async () => { await press(screen.getAllByText(/Confirm/).at(-1)!); }],
  ['a support report', Support, '/admin/support/reports', { reports: [report, { ...report, id: 's2' }] },
    async (n) => { await press(screen.getByTestId(`support-update-s${n + 1}`)); }, () => screen.getByTestId('support-notes'), async () => { await press(screen.getByTestId('support-save')); }],
  ['a risk status', Risk, '/admin/risk-review', { profiles: [risk, { ...risk, id: 'p2', user_id: 'u2' }] },
    async (n) => { await press(screen.getByTestId(`risk-set-p${n + 1}`)); }, () => screen.getByTestId('risk-note'), async () => { await press(screen.getByTestId('risk-save')); }],
];
it.each(forms)('%s: what was entered is still there after a change without an answer, and only for that one', async (_, Screen, path, body, open, field, save) => {
  answering(path, () => ok(body));
  await render(<Screen />); await settle();
  await open(0);
  await fireEvent.changeText(field(), 'Two witnesses');
  await save();
  expect(alerts().at(-1)).toMatch(/^No reply yet: .*What you entered is still there/);
  await open(0);
  expect(field().props.value).toBe('Two witnesses');
  await save();
  await open(1);
  expect(field().props.value).toBe('');
});

/** The next change stays open until the returned function ends it: without an answer, or with the one that is given. */
const hold = (answer: Reply = 'lost') => {
  let lose!: () => void;
  held = true;
  const usual = net.getMockImplementation()!;
  net.mockImplementation((url: string, init?: { method?: string }) => {
    if ((init?.method ?? 'GET') === 'GET') return usual(url, init);
    sent.push(`${init!.method} ${url}`); net.mockImplementation(usual);
    return new Promise((yes, no) => {
      lose = () => (answer === 'lost' ? no(new TypeError('Network request failed'))
        : yes({ ok: answer.status < 400, status: answer.status, headers: { get: () => null }, json: async () => answer.body }));
    });
  });
  return async () => { held = false; await act(async () => { lose(); }); await settle(); };
};
const lastBody = () => net.mock.calls.filter(([, init]) => init?.method && init.method !== 'GET').map(([url, init]) => `${url} ${init.body}`).at(-1)!;
it.each(forms)('%s: a second one that is filled in while the first is on its way stays apart from it', async (_, Screen, path, body, open, field, save) => {
  answering(path, () => ok(body));
  await render(<Screen />); await settle();
  await open(0);
  await fireEvent.changeText(field(), 'About the first');
  const lose = hold();
  await save();
  if (screen.queryByText('Cancel')) await press(screen.getByText('Cancel')); // two of the forms close by themselves
  await open(1);
  await fireEvent.changeText(field(), 'About the second');
  await lose();
  expect(alerts().at(-1)).toMatch(/^No reply yet: .*What you entered is still there/);
  // The form of the second is still open, with its own text.
  expect(field().props.value).toBe('About the second');
  await press(screen.getByText('Cancel')); await stopWriting();
  await open(1);
  expect(field().props.value).toBe('');
  await press(screen.getByText('Cancel'));
  await open(0);
  expect(field().props.value).toBe('About the first');
  await save();
  expect(sent).toHaveLength(2);
  expect(sent[1]).toBe(sent[0]);
  expect(lastBody()).toContain('About the first');
  expect(lastBody()).not.toContain('About the second');
});

/** From now on every change gets this answer. */
const answerChanges = (answer: Reply) => { const usual = reply; reply = (url, method) => (method === 'GET' ? usual(url, method) : answer); };
describe.each([['saved', ok({ ok: true })], ['refused', { status: 409, body: { error: 'conflict' } }]] as Array<[string, Reply]>)('a newer change of the same one that is %s', (_, answer) => {
  it.each(forms)('%s: the older text without an answer does not come back', async (__, Screen, path, body, open, field, save) => {
    answering(path, () => ok(body));
    await render(<Screen />); await settle();
    await open(0);
    await fireEvent.changeText(field(), 'Older, no answer');
    const lose = hold();
    await save();
    if (screen.queryByText('Cancel')) await press(screen.getByText('Cancel'));
    await open(0);
    await fireEvent.changeText(field(), 'Newer, answered');
    await lose();
    expect(field().props.value).toBe('Newer, answered');
    answerChanges(answer);
    await save();
    expect(sent).toHaveLength(2);
    expect(lastBody()).toContain('Newer, answered');
    if (screen.queryByText('Cancel')) await press(screen.getByText('Cancel')); // a refusal leaves two of the forms open
    await open(0);
    expect(field().props.value).toBe(''); // what the list of the server holds
  });
});

it('a flag that was escalated: the older text of a confirm without an answer does not come back over it', async () => {
  answering('/admin/safety/flags', () => ok({ flags: [flag], total: 1 }));
  await render(<Flags />); await settle();
  const notes = () => screen.getByPlaceholderText('Admin notes (optional)');
  await press(screen.getByText('Confirm'));
  await fireEvent.changeText(notes(), 'Older, no answer');
  await press(screen.getAllByText(/Confirm/).at(-1)!);
  answerChanges(ok({ ok: true }));
  await press(screen.getByText('Escalate'));
  await press(screen.getAllByText(/Escalate/).at(-1)!);
  expect(sent).toEqual([expect.stringMatching(/f1\/confirm$/), expect.stringMatching(/f1\/escalate$/)]);
  await press(screen.getByText('Confirm'));
  expect(notes().props.value).toBe('');
});

it('an application that was rejected: the older text of an approval without an answer does not come back over it', async () => {
  answering('/admin/applications?', () => ok({ applications: [application], total: 1 }));
  await render(<Applications />); await settle();
  const notes = () => screen.getByPlaceholderText('Review notes (optional)');
  await press(screen.getAllByText('Approve').at(-1)!);
  await fireEvent.changeText(notes(), 'Older, no answer');
  await press(screen.getByText('Confirm'));
  answerChanges(ok({ ok: true }));
  await press(screen.getAllByText('Reject').at(-1)!);
  await press(screen.getByText('Confirm'));
  expect(sent).toHaveLength(2);
  await press(screen.getAllByText('Approve').at(-1)!);
  expect(notes().props.value).toBe('');
});

it('a verification that was saved leaves the unanswered risk status of the same person as it was entered', async () => {
  answering('/admin/risk-review', () => ok({ profiles: [risk] }));
  await render(<Risk />); await settle();
  await press(screen.getByTestId('risk-set-p1'));
  await fireEvent.changeText(screen.getByTestId('risk-note'), 'Two reports');
  await press(screen.getByTestId('risk-save'));
  answerChanges(ok({ ok: true }));
  await press(screen.getByTestId('risk-verify-p1')); await press(screen.getByTestId('verify-id-yes'));
  await fireEvent.changeText(screen.getByTestId('risk-note'), 'Saw the passport');
  await press(screen.getByTestId('risk-save'));
  expect(alerts().at(-1)).toMatch(/^Verification recorded/);
  await press(screen.getByTestId('risk-set-p1'));
  expect(screen.getByTestId('risk-note').props.value).toBe('Two reports');
});

it('a risk status and a verification: the choices of the one person are never sent for the other', async () => {
  const other = { ...risk, id: 'p2', user_id: 'u2' };
  answering('/admin/risk-review', () => ok({ profiles: [risk, other] }));
  await render(<Risk />); await settle();
  await press(screen.getByTestId('risk-set-p1'));
  await press(screen.getByTestId('risk-status-limited'));
  await fireEvent.changeText(screen.getByTestId('risk-note'), 'About the first');
  const lose = hold();
  await press(screen.getByTestId('risk-save'));
  await press(screen.getByTestId('risk-set-p2')); await press(screen.getByTestId('risk-status-suspended'));
  await press(screen.getByText('Cancel'));
  await lose();
  await press(screen.getByTestId('risk-set-p1'));
  await press(screen.getByTestId('risk-save'));
  expect(sent).toHaveLength(2);
  expect(lastBody()).toMatch(/u1\/risk-status .*"status":"limited"/);
  // The same for what was checked.
  await press(screen.getByTestId('risk-verify-p1')); await press(screen.getByTestId('verify-id-yes'));
  await fireEvent.changeText(screen.getByTestId('risk-note'), 'Saw the passport');
  const loseCheck = hold();
  await press(screen.getByTestId('risk-save'));
  await press(screen.getByTestId('risk-verify-p2')); await press(screen.getByTestId('verify-id-no')); await press(screen.getByTestId('verify-age-no'));
  await press(screen.getByText('Cancel'));
  await loseCheck();
  await press(screen.getByTestId('risk-verify-p1'));
  await press(screen.getByTestId('risk-save'));
  expect(sent).toHaveLength(4);
  expect(lastBody()).toContain('"idVerified":true');
  expect(lastBody()).not.toContain('ageVerified');
});

it('a support report: the status of the second is never the status of the first', async () => {
  answering('/admin/support/reports', () => ok({ reports: [report, { ...report, id: 's2' }] }));
  await render(<Support />); await settle();
  await press(screen.getByTestId('support-update-s1')); await press(screen.getByTestId('support-status-resolved'));
  const lose = hold();
  await press(screen.getByTestId('support-save'));
  await press(screen.getByTestId('support-update-s2')); await press(screen.getByTestId('support-status-closed'));
  await press(screen.getByText('Cancel'));
  await lose();
  await press(screen.getByTestId('support-update-s1'));
  await press(screen.getByTestId('support-save'));
  expect(sent).toHaveLength(2);
  expect(lastBody()).toMatch(/s1 .*"status":"resolved"/);
});

it('an application: the approved categories of the second are never those of the first', async () => {
  const rows = [{ ...application, categories: ['city', 'food'] }, { ...application, id: 'ap2', displayName: 'Ana', categories: ['nightlife'] }];
  answering('/admin/applications?', () => ok({ applications: rows, total: 2 }));
  await render(<Applications />); await settle();
  const inside = (node: any): any[] => (!node?.props ? [node] : [node, ...(node.children ?? []).flatMap(inside)]);
  /** The details of a row open with the button after its "Reject". They stay open under the form. */
  const approve = async (n: number) => {
    const all = inside(screen.container).filter((node) => node?.props?.onClick), reject = all.filter((b) => inside(b).includes('Reject'))[n];
    await press(all[all.indexOf(reject) + 1]);
    await press(screen.getAllByText('Approve').at(-1)!);
  };
  await approve(0);
  await press(screen.getByText('Food'));
  const lose = hold();
  await press(screen.getByText('Confirm'));
  await press(screen.getByText('Cancel')); await press(screen.getByText('Close'));
  await press(screen.getAllByText('Approve')[1]!); // straight from the row of the second
  await press(screen.getByText('Cancel'));
  await lose();
  await approve(0);
  await press(screen.getByText('Confirm'));
  expect(sent).toHaveLength(2);
  expect(lastBody()).toMatch(/ap1.*\["city"\]/);
});

it('a new launch control that is filled in while the first is on its way stays apart from it', async () => {
  answering('/admin/launch-controls', () => ok({ controls: [control] }));
  await render(<Launch />); await settle();
  await press(screen.getByTestId('lc-new'));
  await fireEvent.changeText(screen.getByTestId('lc-city'), 'Porto');
  await fireEvent(screen.getByTestId('lc-new-enabled'), 'valueChange', false);
  const lose = hold();
  await press(screen.getByTestId('lc-create'));
  await press(screen.getByTestId('lc-new'));
  await fireEvent.changeText(screen.getByTestId('lc-city'), 'Faro');
  await lose();
  expect(screen.getByTestId('lc-city').props.value).toBe('Faro');
  await press(screen.getByText('Cancel')); await stopWriting();
  await press(screen.getByTestId('lc-new'));
  expect([screen.getByTestId('lc-city').props.value, screen.getByTestId('lc-new-enabled').props.value]).toEqual(['Porto', false]);
  await press(screen.getByText('Cancel')); await stopWriting(); // it was never sent, so it is asked about
  await press(screen.getByTestId('lc-new'));
  expect(screen.getByTestId('lc-city').props.value).toBe('');
});

it.each([[false, 'Porto'], [true, '']])('a new launch control without an answer: in the list %s, so the form opens with "%s"', async (stored, city) => {
  let rows = [control];
  answering('/admin/launch-controls', () => ok({ controls: rows }));
  await render(<Launch />); await settle();
  await press(screen.getByTestId('lc-new'));
  await fireEvent.changeText(screen.getByTestId('lc-city'), 'Porto');
  if (stored) rows = [control, { ...control, id: 'lc2', country_code: null as never, city: 'Porto' }];
  await press(screen.getByTestId('lc-create'));
  expect(sent).toHaveLength(1);
  await press(screen.getByTestId('lc-new'));
  expect(screen.getByTestId('lc-city').props.value).toBe(city);
});

it('a Buddy level is shown as changed only when it was saved', async () => {
  answering('/admin/buddies?', () => ok({ buddies: [buddy], total: 1 }));
  await render(<Buddies />); await waitFor(() => expect(screen.getByText('Carlos')).toBeTruthy());
  await press(screen.getByText('Carlos'));
  await press(screen.getAllByText('Elite').at(-1)!);
  expect(sent).toEqual([expect.stringMatching(/PATCH .*b1\/level/)]);
  expect(alerts()).toEqual([expect.stringMatching(/^No reply yet/)]);
  // The sheet showed the old level, and nobody knows whether it still holds: it closes, and the list is read again.
  expect(screen.queryByText('Level')).toBeNull();
  expect(net.mock.calls.filter(([url]) => String(url).includes('/admin/buddies?'))).toHaveLength(2);
});

it('a change that was saved belongs to that Buddy alone, also when another one was opened meanwhile', async () => {
  answering('/admin/buddies?', () => ok({ buddies: [{ ...buddy, categories: ['city', 'food'] }, { ...buddy, id: 'b2', displayName: 'Ana', categories: ['city', 'nightlife'] }], total: 2 }));
  await render(<Buddies />); await waitFor(() => expect(screen.getByText('Carlos')).toBeTruthy());
  await press(screen.getByText('Carlos'));
  const save = hold(ok({ ok: true }));
  await press(screen.getByLabelText('Remove food'));
  await press(screen.getByText('Close'));
  await press(screen.getByText('Ana'));
  await save();
  expect(alerts()).toEqual([]);
  expect(screen.getByLabelText('Remove nightlife')).toBeTruthy(); // the sheet that is open is Ana's
  await press(screen.getByText('Close'));
  expect(['City', 'City, Food', 'City, Nightlife'].map((line) => screen.queryAllByText(line).length)).toEqual([1, 0, 1]);
  await press(screen.getByText('Carlos'));
  expect(screen.queryByLabelText('Remove food')).toBeNull();
});

describe('fee rules', () => {
  const rule = { id: 'fr', buddy_level: 'standard', platform_fee_basis_points: 1000, traveler_service_fee_usd: 0, traveler_service_fee_pct: 0 };
  it('can be read again after a failure, and a save without an answer reads what is saved now', async () => {
    reply = () => 'lost';
    mockTable.mockReturnValueOnce({ data: null, error: new Error('Network request failed') }).mockReturnValue({ data: [rule], error: null });
    await render(<FeeRules />); await settle();
    await press(screen.getByText(/^(Try again|Retry)$/i));
    await press(screen.getByText('Save fee rules'));
    expect(sent).toEqual([expect.stringMatching(/PATCH .*fee-rules/)]);
    expect(alerts()).toEqual([expect.stringMatching(/^No reply yet: .*show what is saved now/)]);
    expect(mockTable).toHaveBeenCalledTimes(3);
  });
  it('keeps the typed rate after a save without an answer, and says whether it is saved', async () => {
    reply = () => 'lost';
    mockTable.mockReturnValue({ data: [rule], error: null });
    await render(<FeeRules />); await settle();
    await fireEvent.changeText(screen.getByDisplayValue('10'), '12.5');
    await press(screen.getByText('Save fee rules'));
    expect(alerts()).toEqual([expect.stringMatching(/^No reply yet: .*your changes are not saved yet/)]);
    expect(screen.getByDisplayValue('12.5')).toBeTruthy();
    mockTable.mockReturnValue({ data: [{ ...rule, platform_fee_basis_points: 1250 }], error: null });
    await press(screen.getByText('Save fee rules'));
    expect(net.mock.calls.filter(([, init]) => init?.method === 'PATCH').map(([, init]) => JSON.parse(init.body).updates[0].platformFeeBasisPoints)).toEqual([1250, 1250]);
    expect(alerts().at(-1)).toMatch(/show what is saved now/);
  });
  // "Traveler pays $100.00" left out the percentage that the level stores and that this page saves back without showing it.
  it.each([[5, true], [0, false]])('gives no price for the traveler, and shows the stored traveler fee of %s percent', async (pct, named) => {
    mockTable.mockReturnValue({ data: [{ ...rule, traveler_service_fee_pct: pct }], error: null });
    await render(<FeeRules />); await settle();
    const words = String([screen.getByText(/Example \$100 booking/).props.children].flat().join('')).replace(/\s+/g, ' ');
    expect(words).toContain('Buddy earns $90.00 · Platform $10.00.');
    expect(words).not.toMatch(/Traveler pays/);
    expect(words.includes('This level also stores a traveler fee of 5%.')).toBe(named);
  });
  it.each([['12.5', '1.25'], ['12,5', '1,25']])('a rate of %s and a traveler fee of %s, typed key by key, are saved as amounts', async (percent, fee) => {
    reply = () => 'lost';
    mockTable.mockReturnValue({ data: [rule], error: null });
    await render(<FeeRules />); await settle();
    for (const [stored, typed] of [['10', percent], ['0', fee]] as const) {
      let shown: string = stored;
      await fireEvent.changeText(screen.getByDisplayValue(shown), (shown = typed[0]!));
      for (const key of typed.slice(1)) await fireEvent.changeText(screen.getByDisplayValue(shown), (shown += key));
    }
    await press(screen.getByText('Save fee rules'));
    expect(net.mock.calls.filter(([, init]) => init?.method === 'PATCH').map(([, init]) => JSON.parse(init.body).updates[0])).toEqual([
      expect.objectContaining({ platformFeeBasisPoints: 1250, travelerServiceFeeUsd: 1.25 }),
    ]);
  });
});

it('package queue: packages stay after a failed refresh, and a decision without an answer reads the queue again', async () => {
  const pkg = { id: 'pk1', title: 'Night market', category: 'food', city: 'Lisbon', price_usd: 60, max_group: 4, duration_h: 2, admin_review_status: 'pending', created_at: at, buddy_id: 'b1' };
  reply = () => 'lost';
  mockTable.mockReturnValueOnce({ data: [pkg], error: null }).mockReturnValue({ data: null, error: new Error('Network request failed') });
  await render(<PackageQueue />); await settle();
  await press(screen.getByText('Approve'));
  expect(sent).toEqual([expect.stringMatching(/POST .*pk1\/approve/)]);
  expect(alerts()).toEqual([expect.stringMatching(/^No reply yet/)]);
  expect(screen.getByText('Night market')).toBeTruthy();
  expect(screen.getByTestId('stale-note')).toBeTruthy();
});

describe('rollout', () => {
  const city = { id: 'c1', city: 'Lisbon', country: 'PT', status: 'private_beta', enabled: true };
  it('a city is not advanced a second time before its status was read', async () => {
    let cities: Reply = ok({ cities: [city] });
    reply = (url, method) => (method !== 'GET' ? 'lost' : url.includes('/rollout/cities') ? cities : ok({}));
    await render(<Rollout />); await settle();
    await press(screen.getByText(/Lisbon/));
    cities = 'lost';
    const advance = () => screen.getByText('Advance');
    await press(advance());
    if ((calls().at(-1)?.[2] ?? []).length) { await act(async () => { calls().at(-1)![2].at(-1).onPress(); }); await settle(); }
    expect(alerts().at(-1)).toMatch(/^No reply yet: .*may or may not have moved/);
    expect(sent).toHaveLength(1);
    await press(advance());
    expect(sent).toHaveLength(1);
    cities = ok({ cities: [{ ...city, status: 'public_mvp' }] });
    await press(screen.getByText('Try again'));
    expect(screen.queryByTestId('stale-note')).toBeNull();
  });

  it('the reason of an override without an answer is still there for the next try', async () => {
    const refused: Reply = { status: 409, body: { error: 'qa_not_passed', message: 'QA checklist must be fully passed.' } };
    let answers = refused as Reply;
    reply = (url, method) => (method !== 'GET' ? answers : url.includes('/rollout/cities') ? ok({ cities: [city] }) : ok({}));
    await render(<Rollout />); await settle();
    await press(screen.getByText(/Lisbon/));
    const override = async () => {
      await press(screen.getByText('Advance'));
      await act(async () => { calls().at(-1)![2].find((b: { text: string }) => b.text === 'Override with reason').onPress(); }); await settle();
    };
    await override();
    await fireEvent.changeText(screen.getByPlaceholderText('Enter override justification…'), 'Checked by hand');
    answers = 'lost';
    await press(screen.getByText('Confirm override'));
    expect(alerts().at(-1)).toMatch(/^No reply yet/);
    answers = refused;
    await override();
    expect(screen.getByDisplayValue('Checked by hand')).toBeTruthy();
  });

  it('the reason for one city is never the reason for another', async () => {
    const refused: Reply = { status: 409, body: { error: 'qa_not_passed', message: 'QA checklist must be fully passed.' } };
    let answers = refused as Reply;
    reply = (url, method) => (method !== 'GET' ? answers : url.includes('/rollout/cities') ? ok({ cities: [city, { ...city, id: 'c2', city: 'Porto' }] }) : ok({}));
    await render(<Rollout />); await settle();
    const reason = () => screen.getByPlaceholderText('Enter override justification…');
    const override = async (name: string) => {
      if (!screen.queryByText('Advance')) await press(screen.getByText(`${name}, PT`));
      await press(screen.getByText('Advance'));
      await act(async () => { calls().at(-1)![2].find((b: { text: string }) => b.text === 'Override with reason').onPress(); }); await settle();
      expect(screen.getByText(`${name} goes on without a passed QA checklist.`)).toBeTruthy(); // which city it is about
      await press(screen.getByText(`${name}, PT`)); // closes the row again
    };
    await override('Lisbon');
    await fireEvent.changeText(reason(), 'Lisbon was checked');
    const lose = hold();
    await press(screen.getByText('Confirm override'));
    await fireEvent.changeText(reason(), 'Something else');
    await press(screen.getByText('Cancel'));
    await lose();
    await override('Porto');
    expect(reason().props.value).toBe('');
    await fireEvent.changeText(reason(), 'Porto was checked');
    // The dialog of Porto is still open when Lisbon is tried again.
    await override('Lisbon');
    expect(reason().props.value).toBe('Lisbon was checked');
    await press(screen.getByText('Confirm override'));
    expect(lastBody()).toMatch(/c1\/advance-status .*Lisbon was checked/);
  });

  it('a reason whose press was dropped, because another city was on its way, stays', async () => {
    reply = (url, method) => (method !== 'GET' ? { status: 409, body: { error: 'qa_not_passed', message: 'QA checklist must be fully passed.' } } : url.includes('/rollout/cities') ? ok({ cities: [city] }) : ok({}));
    await render(<Rollout />); await settle();
    await press(screen.getByText(/Lisbon/));
    await press(screen.getByText('Advance'));
    await act(async () => { calls().at(-1)![2].find((b: { text: string }) => b.text === 'Override with reason').onPress(); }); await settle();
    await fireEvent.changeText(screen.getByPlaceholderText('Enter override justification…'), 'Checked by hand');
    const lose = hold();
    await press(screen.getByText('Advance'));
    await press(screen.getByText('Confirm override'));
    expect(sent).toHaveLength(2);
    expect(screen.getByDisplayValue('Checked by hand')).toBeTruthy();
    await lose(); // left open, its time limit would run out in the middle of another test file
  });

  it.each([['Controls', "Couldn't load the global controls"], ['Beta', "Couldn't load the beta access list"], ['QA', "Couldn't load the QA checklists"], ['Audit', "Couldn't load the audit log"]])('the %s tab says that it could not be read', async (tab, title) => {
    reply = () => 'lost';
    await render(<Rollout />); await settle();
    expect(screen.getByText("Couldn't load the cities")).toBeTruthy();
    await press(screen.getByText(new RegExp(tab, 'i')));
    expect(screen.getByText(title)).toBeTruthy();
    expect(screen.getByText(/^(Try again|Retry)$/i)).toBeTruthy();
  });

  it('a request that stays open ends, and a change is said to be unknown', async () => {
    reply = (url) => (url.includes('/rollout/cities') ? ok({ cities: [city] }) : ok({}));
    await render(<Rollout />); await settle();
    await press(screen.getByText(/Lisbon/));
    jest.useFakeTimers();
    try {
      net.mockImplementation(() => new Promise(() => {}));
      const pass = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
      await fireEvent.press(screen.getByText('Advance')); await fireEvent.press(screen.getByText('Advance'));
      await pass(29_000);
      expect(alerts()).toEqual([]);
      await pass(1_000); await pass(15_000);
      expect(net.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
      expect(alerts().at(-1)).toMatch(/^No reply yet/);
    } finally { jest.useRealTimers(); }
  });
});

it('service cases: after a settlement without an answer nothing is decided before the list was read again', async () => {
  const served = { began_at: '2040-08-01T10:00:00Z', ended_at: '2040-08-01T13:00:00Z', currency: 'USD', agreed_minor: 5000 };
  let cases: Reply = ok([{ id: 'one', reviewed_total_minor: 5000, rab_served_segments: served }]);
  reply = (url, method) => (method !== 'GET' ? 'lost' : url.includes('segment-settlements') && !url.includes('/one') && !url.includes('readers') ? cases : url.includes('review-appeals') ? ok([]) : ok({ payments: [], ledger: [], otherAdministrator: true }));
  await render(<ServiceCases />); await settle();
  await press(screen.getByText('Settlement'));
  await press(screen.getByText('Read payment evidence'));
  await fireEvent.changeText(screen.getByLabelText('Finance decision reference'), 'ref');
  cases = 'lost';
  await press(screen.getByText('Review settlement decision'));
  await act(async () => { calls().at(-1)![2].find((b: { text: string }) => b.text === 'Apply decision').onPress(); }); await settle();
  expect(alerts().at(-1)).toMatch(/^No reply yet: .*refund may be under way/);
  expect(sent).toHaveLength(1);
  expect(screen.getByText('Booking one')).toBeTruthy();
  expect(screen.getByTestId('stale-note')).toBeTruthy();
  expect(screen.getByText('Review settlement decision')).toBeDisabled();
});

describe('the shared admin lists', () => {
  const pressLast = (node: any): any[] => (!node?.props ? [] : [...(node.props.onClick ? [node] : []), ...(node.children ?? []).flatMap(pressLast)]);
  const row = { id: 'e1', booking_id: 'bk-12345678', event_type: 'feel_unsafe', event_status: 'open', metadata: {}, held_long: false, created_at: at, reporter: null, other_person: null, booking: null, history: [] };
  const post = { id: 'p1', content: 'Hello Lisbon', caption: 'Hello Lisbon', postStatus: 'published', status: 'published', createdAt: at, tags: [], media: [], mediaUrls: [], likeCount: 0, commentCount: 0 };

  it('a safety alert that may have been taken is not called unsaved, and the list is read again', async () => {
    reply = (path, method) => (method !== 'GET' ? 'lost' : path.includes('/admin/safety/events') ? ok({ events: [row], total: 1, next: null }) : ok(FLAG_ON));
    await render(<SafetyAlerts />); await settle();
    const reads = () => net.mock.calls.filter((c) => String(c[0]).includes('/admin/safety/events') && (c[1]?.method ?? 'GET') === 'GET').length;
    const before = reads();
    await press(screen.getByTestId('alert-take-e1'));
    expect(alerts()).toEqual([expect.stringMatching(/^No reply yet/)]);
    expect(sent).toHaveLength(1);
    expect(reads()).toBe(before + 1);
  });

  it('a hashtag that may have been hidden shows what the server holds', async () => {
    let hidden = false;
    reply = (_path, method) => { if (method !== 'GET') { hidden = true; return 'lost'; } return ok({ hashtags: [{ id: 'h1', slug: 'lisbon', usageCount: 3, isBlocked: false, hideTrending: hidden }] }); };
    await render(<Hashtags />); await settle();
    expect(screen.queryByText(/hidden from trending/i)).toBeNull();
    await press(pressLast(screen.container).at(-2));
    expect(sent).toEqual([expect.stringMatching(/hashtags\/lisbon\/hide-trending$/)]);
    expect(alerts()).toEqual([expect.stringMatching(/^No reply yet/)]);
    expect(screen.getByText(/hidden from trending/i)).toBeTruthy();
  });

  it('a post that may have been taken down is looked up', async () => {
    let gone = false;
    reply = (_path, method) => { if (method !== 'GET') { gone = true; return 'lost'; } return ok({ posts: gone ? [] : [post], total: gone ? 0 : 1, page: 1, limit: 30 }); };
    await render(<PortavaPosts />); await settle();
    await press(screen.getByText('Unpublish'));
    await act(async () => { await calls().at(-1)![2].find((b: { text: string }) => b.text === 'Unpublish').onPress(); }); await settle();
    expect(alerts().at(-1)).toMatch(/^No reply yet/);
    expect(sent).toHaveLength(1);
    expect(screen.queryByText('Unpublish')).toBeNull();
  });
});

it.each(forms)('%s: Cancel does not drop an entry that got no answer without a question', async (_, Screen, path, body, open, field, save) => {
  answering(path, () => ok(body));
  await render(<Screen />); await settle();
  await open(0);
  await fireEvent.changeText(field(), 'Two witnesses');
  await save();
  await open(0);
  const before = calls().length;
  await press(screen.getByText('Cancel'));
  expect(alerts().slice(before)).toEqual([expect.stringMatching(/^Stop writing\?/)]);
  expect(field().props.value).toBe('Two witnesses');
  await stopWriting();
  await open(0);
  expect(field().props.value).toBe('');
  await press(screen.getByText('Cancel'));
  expect(calls()).toHaveLength(before + 1);
});

it('a support report: neither the status that got no answer nor notes of before are mistaken', async () => {
  answering('/admin/support/reports', () => ok({ reports: [{ ...report, admin_notes: 'Called him' }] }));
  await render(<Support />); await settle();
  await press(screen.getByTestId('support-update-s1'));
  await press(screen.getByText('Cancel')); // the notes that are stored are nothing typed
  expect(calls()).toHaveLength(0);
  await press(screen.getByTestId('support-update-s1')); await press(screen.getByTestId('support-status-resolved'));
  await press(screen.getByTestId('support-save'));
  await press(screen.getByTestId('support-update-s1'));
  await press(screen.getByText('Cancel'));
  expect(alerts().at(-1)).toMatch(/^Discard your changes\?/);
});

it('an application: the approved categories that got no answer are not dropped without a question', async () => {
  answering('/admin/applications?', () => ok({ applications: [{ ...application, categories: ['city', 'food'] }], total: 1 }));
  await render(<Applications />); await settle();
  await press(screen.getByLabelText('View application'));
  await press(screen.getAllByText('Approve').at(-1)!); await press(screen.getByText('Food')); await press(screen.getByText('Confirm'));
  if (!screen.queryByText('Application detail')) await press(screen.getByLabelText('View application'));
  await press(screen.getAllByText('Approve').at(-1)!);
  await press(screen.getByText('Cancel'));
  expect(alerts().at(-1)).toMatch(/^Discard your changes\?/);
});

it('a new launch control that got no answer is not dropped without a question', async () => {
  answering('/admin/launch-controls', () => ok({ controls: [control] }));
  await render(<Launch />); await settle();
  await press(screen.getByTestId('lc-new'));
  await fireEvent.changeText(screen.getByTestId('lc-city'), 'Porto');
  await press(screen.getByTestId('lc-create'));
  await press(screen.getByTestId('lc-new'));
  await press(screen.getByText('Cancel'));
  expect(alerts().at(-1)).toMatch(/^Stop writing\?/);
  expect(screen.getByTestId('lc-city').props.value).toBe('Porto');
});
