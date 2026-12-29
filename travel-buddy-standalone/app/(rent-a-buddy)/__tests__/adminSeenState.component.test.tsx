/**
 * What an administrator decides is about what stood on the screen. Every decision says what that was, so that the server
 * can refuse one about an old state, and the screen shows what the server says then.
 *
 * The pages are the real ones. Played are the server's answers.
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import Applications from '../admin/applications';
import Buddies from '../admin/buddies';
import LaunchControls from '../admin/launch-controls';
import Packages from '../admin/package-queue';
import Reviews from '../admin/reviews';
import Risk from '../admin/risk';
import Rollout from '../admin/rollout';
import Support from '../admin/support';

// NOTE: intentional stub — navigation is not under test.
jest.mock('expo-router', () => ({ router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true }, useLocalSearchParams: () => ({}) }));
jest.mock('react-native-safe-area-context', () => ({ ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
// NOTE: intentional stub — the role redirect is covered by useRequireAdmin's own tests.
jest.mock('../../../src/hooks/useRequireAdmin', () => ({ useRequireAdmin: () => false }));
// NOTE: intentional stub — the switch has its own tests.
jest.mock('../../../src/hooks/useRentABuddyFlag', () => ({ useRentABuddyFlag: () => ({ enabled: true, loading: false }) }));
jest.mock('../../../src/services/apiToken.ts', () => ({ ...jest.requireActual('../../../src/services/apiToken.ts'), freshToken: async () => 'synthetic-token' }));
/** The package queue reads its table directly. */
const mockTable = jest.fn();
jest.mock('../../../src/lib/supabase', () => {
  const query: any = new Proxy({}, { get: (_t, name) => (name === 'then' ? (yes: any, no: any) => Promise.resolve(mockTable()).then(yes, no) : () => query) });
  return { ...jest.requireActual('../../../src/lib/supabase'), supabase: { from: () => query, auth: { getSession: async () => ({ data: { session: { access_token: 'tok' } } }) } } };
});

type Reply = { status: number; body: unknown };
const ok = (body: unknown = { ok: true }): Reply => ({ status: 200, body });
const no = (error: string, message: string): Reply => ({ status: 409, body: { error, message } });
let sent: [string, any][], reads: number, lists: () => unknown, answers: Reply[];
const settle = () => act(async () => { for (let i = 0; i < 12; i += 1) await Promise.resolve(); });
const press = async (element: any) => { await act(async () => { fireEvent.press(element); }); await settle(); };
const pressText = (words: string | RegExp, which = 0) => press(screen.getAllByText(words).at(which)!);
const alerts = () => (Alert.alert as jest.Mock).mock.calls;
const choose = async (words: string) => { await act(async () => { alerts().at(-1)![2].find((b: { text: string }) => b.text === words).onPress(); }); await settle(); };
const open = async (Screen: React.ComponentType, list: () => unknown, ...replies: Reply[]) => { lists = list; answers = replies; await render(<Screen />); await act(async () => { await new Promise((r) => setTimeout(r, 320)); }); await settle(); };
const realFetch = global.fetch;
beforeEach(() => {
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  sent = []; reads = 0;
  global.fetch = jest.fn(async (url: string, init?: { method?: string; body?: string }) => {
    const change = !!init?.method && init.method !== 'GET';
    if (change) sent.push([url.replace(/^.*\/(admin|rollout)\//, ''), JSON.parse(init!.body ?? '{}')]); else reads += 1;
    const r = change ? answers.shift() ?? ok() : ok(lists());
    return { ok: r.status < 400, status: r.status, headers: { get: () => null }, json: async () => r.body };
  }) as never;
});
afterEach(() => { global.fetch = realFetch; jest.restoreAllMocks(); });

const at = '2026-01-01T00:00:00.123456+00:00';
const buddy = { id: 'b1', userId: 'u1', displayName: 'Carlos', city: 'Lisbon', country: 'PT', status: 'active', adminStatus: 'active', buddyLevel: 'standard', categories: ['city'], languages: [], averageRating: 5, reviewCount: 1, completedBookings: 3, riskHold: false, createdAt: at };
const review = { id: 'r1', booking_id: 'bk-12345678', reviewer_id: 't', reviewee_id: 'b', role: 'traveler', rating: 5, body: 'Great guide', safety_score: 5, communication_score: 5, punctuality_score: 4, moderation_status: 'pending_moderation', is_public: false, created_at: at };
const report = { id: 's1', booking_id: 'bk-12345678', reporter_id: 'u', category: 'late', details: 'He was late', status: 'open', admin_notes: 'Called him.', template_id: null, created_at: at, updated_at: at };
const risk = { id: 'p1', user_id: 'u1', display_name: 'Carlos', city: 'Lisbon', risk_review_status: 'suspended', risk_review_note: null };

describe('city rollout', () => {
  const city = { id: 'c1', city: 'Lisbon', country: 'PT', status: 'beta_testing' };
  it('Advance says from which status, and a city that moved meanwhile is shown as it is now', async () => {
    let status = 'internal_testing';
    await open(Rollout, () => ({ cities: [{ ...city, status }] }), no('conflict', 'This city is paused, so nothing was changed.'));
    await pressText(/Lisbon/);
    status = 'paused';
    await pressText('Advance');
    expect(sent).toEqual([['cities/c1/advance-status', { fromStatus: 'internal_testing' }]]);
    expect(alerts().at(-1)![1]).toMatch(/is paused/);
    expect(screen.getByText('Paused')).toBeTruthy();
  });
  it('Resume leaves the status to the server, and asks for a reason where the checklist is not passed', async () => {
    await open(Rollout, () => ({ cities: [{ ...city, status: 'paused' }] }), no('qa_not_passed', 'The QA checklist of this city is not passed.'));
    await pressText(/Lisbon/); await pressText('Resume');
    expect(sent).toEqual([['cities/c1/resume', {}]]);
    await choose('Override with reason');
    await act(async () => { fireEvent.changeText(screen.getByPlaceholderText('Enter override justification…'), 'Checked by hand'); });
    await pressText('Confirm Override');
    expect(sent.at(-1)).toEqual(['cities/c1/resume', { overrideReason: 'Checked by hand' }]);
    expect(screen.queryByPlaceholderText('Enter override justification…')).toBeNull();
  });
  it('Resume asks where to when that is not recorded', async () => {
    await open(Rollout, () => ({ cities: [{ ...city, status: 'paused' }] }), no('resume_status_needed', 'Choose the status it goes back to.'), no('qa_not_passed', 'The QA checklist of this city is not passed.'));
    await pressText(/Lisbon/); await pressText('Resume');
    await pressText('Live ✓');
    expect(sent.at(-1)).toEqual(['cities/c1/resume', { resumeStatus: 'public_mvp', chosen: true }]);
    await choose('Override with reason');
    await act(async () => { fireEvent.changeText(screen.getByPlaceholderText('Enter override justification…'), 'Checked by hand'); });
    await pressText('Confirm Override');
    expect(sent.at(-1)).toEqual(['cities/c1/resume', { resumeStatus: 'public_mvp', chosen: true, overrideReason: 'Checked by hand' }]);
    expect(screen.queryByText('Which status does the city go back to?')).toBeNull();
  });
});

describe('Buddies', () => {
  it('Reactivate says that it lifts the hold, sends what was seen, and passes on what still keeps the person out', async () => {
    await open(Buddies, () => ({ buddies: [{ ...buddy, riskHold: true }], total: 1 }), ok({ ok: true, message: 'The page is active again, but this person is still closed for Rent a Buddy.' }));
    await pressText('Carlos'); await pressText('Reactivate');
    expect(sent).toEqual([]);
    expect(alerts().at(-1)![1]).toMatch(/hold/);
    await choose('Reactivate');
    expect(sent).toEqual([['buddies/b1/reactivate', { riskHold: true }]]);
    expect(alerts().at(-1)![1]).toMatch(/still closed/);
  });
  it('without a hold it is one press, and a hold that came meanwhile is shown', async () => {
    let riskHold = false;
    await open(Buddies, () => ({ buddies: [{ ...buddy, status: 'suspended', riskHold }], total: 1 }), no('conflict', 'This page is on hold after a report, so nothing was changed.'));
    await pressText('Carlos'); riskHold = true; await pressText('Reactivate');
    expect(sent).toEqual([['buddies/b1/reactivate', { riskHold: false }]]);
    expect(alerts().at(-1)![1]).toMatch(/on hold/);
    expect(screen.getByText('RISK HOLD')).toBeTruthy();
  });
});

it('the risk screen passes on that the page is still on hold', async () => {
  await open(Risk, () => ({ profiles: [risk] }), ok({ ok: true, message: 'Saved. The Buddy page is still on hold after a report.' }));
  await press(screen.getByTestId('risk-set-p1'));
  await press(screen.getByTestId('risk-status-normal'));
  await act(async () => { fireEvent.changeText(screen.getByTestId('risk-note'), 'Talked to them'); });
  await press(screen.getByTestId('risk-save'));
  expect(sent).toEqual([['users/u1/risk-status', { status: 'normal', note: 'Talked to them' }]]);
  expect(alerts().at(-1)!.join(' ')).toMatch(/still on hold/);
});

it.each([['Approve', 'approve', undefined], ['Reject', 'reject', 'Spam or fake']])('a review: %s says in which state it was seen, and one that was decided meanwhile leaves the list', async (button, action, reason) => {
  let reviews: unknown[] = [review];
  await open(Reviews, () => ({ reviews, total: reviews.length }), no('conflict', 'This review is rejected by now, so nothing was changed.'));
  reviews = [];
  await pressText(button);
  if (reason) await choose(reason);
  expect(sent).toEqual([[`reviews/r1/${action}`, { ...(reason && { reason }), seenStatus: 'pending_moderation' }]]);
  expect(alerts().at(-1)![1]).toMatch(/by now/);
  expect(screen.queryByText('Great guide')).toBeNull();
});

it('a package that was decided meanwhile leaves the queue', async () => {
  let packages: unknown[] = [{ id: 'pk1', title: 'Old town', category: 'city', city: 'Lisbon', price_usd: 20, max_group: 4, duration_h: 2, created_at: at, buddy_id: 'b1', admin_review_status: 'pending' }];
  mockTable.mockImplementation(() => ({ data: packages, error: null }));
  await open(Packages, () => ({}), no('conflict', 'This package is disabled by now, so nothing was changed.'));
  packages = [];
  await pressText('Approve');
  expect(alerts().at(-1)![1]).toMatch(/disabled by now/);
  expect(screen.queryByText('Old town')).toBeNull();
});

it('a support report: the update says which version was seen, and after a refusal the report is shown as it is now', async () => {
  let reports = [report];
  await open(Support, () => ({ reports }), no('conflict', 'This report was changed meanwhile and is in review now.'));
  await press(screen.getByTestId('support-update-s1'));
  await act(async () => { fireEvent.changeText(screen.getByTestId('support-notes'), 'Called him. Refund sent.'); });
  reports = [{ ...report, status: 'in_review', admin_notes: 'Called him. Spoke to both.', updated_at: 'later' }];
  await press(screen.getByTestId('support-save'));
  expect(sent).toEqual([['support/reports/s1', { status: 'open', adminNotes: 'Called him. Refund sent.', seenUpdatedAt: at }]]);
  expect(alerts().at(-1)![1]).toMatch(/changed meanwhile/);
  await press(screen.getByTestId('support-update-s1'));
  expect(screen.getByTestId('support-notes').props.value).toBe('Called him. Spoke to both.');
  await press(screen.getByTestId('support-save'));
  expect(sent.at(-1)![1]).toEqual({ status: 'in_review', adminNotes: 'Called him. Spoke to both.', seenUpdatedAt: 'later' });
});

const application = { id: 'ap1', userId: 'u', status: 'approved', city: 'Lisbon', country: null, categories: ['city'], languages: [], motivation: null, displayName: null, bio: null, hourlyRateUsd: null, availability: [], zones: [], socialLinks: {}, policyAccepted: true, reviewNotes: null, reviewedAt: null, createdAt: at, updatedAt: at };
it.each([['the row', false], ['the open application', true]])('an application, decided from %s: the decision says in which status and from when it was seen', async (_from, inside) => {
  let status = 'pending', updatedAt = at;
  await open(Applications, () => ({ applications: [{ ...application, status, updatedAt }], total: 1 }), no('conflict', 'This application is rejected by now, so nothing was changed.'), ok({ ok: true, message: 'This Buddy paused their own page, so it stays closed.' }));
  const approve = async () => { if (inside) await press(screen.getByLabelText('View application')); await pressText('Approve', inside ? -1 : 0); await press(screen.getByLabelText('Confirm')); };
  status = 'rejected'; updatedAt = 'later';
  await approve();
  expect(sent).toEqual([['applications/ap1', { status: 'approved', reviewNotes: null, ...(inside && { approvedCategories: ['city'] }), seenStatus: 'pending', seenUpdatedAt: at }]]);
  expect(alerts().at(-1)![1]).toMatch(/by now/);
  await approve();
  expect(sent.at(-1)![1]).toMatchObject({ seenStatus: 'rejected', seenUpdatedAt: 'later' });
  expect(alerts().at(-1)![1]).toMatch(/stays closed/);
});

it('an application with every category unticked is not approved, and the form stays', async () => {
  await open(Applications, () => ({ applications: [{ ...application, status: 'pending' }], total: 1 }));
  await press(screen.getByLabelText('View application')); await pressText('Approve', -1);
  await pressText('city', -1); await press(screen.getByLabelText('Confirm'));
  expect(sent).toEqual([]);
  expect(alerts().at(-1)![1]).toMatch(/at least one category/);
  await pressText('city', -1); await press(screen.getByLabelText('Confirm'));
  expect(sent.map(([, body]) => body.approvedCategories)).toEqual([['city']]);
});

it('an approval from the list that got no answer does not open the next form with nothing ticked', async () => {
  await open(Applications, () => ({ applications: [{ ...application, status: 'pending' }], total: 1 }), { status: 504, body: {} });
  await pressText('Approve'); await press(screen.getByLabelText('Confirm'));
  await press(screen.getByLabelText('View application')); await pressText('Approve', -1); await press(screen.getByLabelText('Confirm'));
  expect(sent.map(([, body]) => body.approvedCategories)).toEqual([undefined, ['city']]);
});

it('a launch control that opens nothing is saved, and the administrator is told so', async () => {
  const control = { id: 'lc1', country_code: null, city: 'Lisbon', category: null, enabled: false, waitlist_only: false, min_age: 18, nightlife_min_age: 21, require_id_verification: true, require_phone_verification: true, full_payment_required: false, min_deposit_pct: 0, notes: null, updated_at: at };
  await open(LaunchControls, () => ({ controls: [control] }), ok({ ok: true, message: 'This control opens nothing.' }), { status: 201, body: { ok: true, control, message: 'The new one opens nothing.' } });
  await act(async () => { fireEvent(screen.getByTestId('lc-lc1-enabled'), 'valueChange', true); }); await settle();
  expect(alerts().at(-1)).toEqual(['Saved', 'This control opens nothing.']);
  await press(screen.getByTestId('lc-new'));
  await act(async () => { fireEvent.changeText(screen.getByTestId('lc-city'), 'Porto'); });
  await pressText('Create');
  expect(sent.at(-1)![1]).toMatchObject({ city: 'Porto', enabled: true });
  expect(alerts().at(-1)).toEqual(['Saved', 'The new one opens nothing.']);
});

it('an application has no button for a limit that limits nothing', async () => {
  await open(Applications, () => ({ applications: [application], total: 1 }));
  await press(screen.getByLabelText('View application'));
  expect([!!screen.queryByText('Suspend'), !!screen.queryByText('Limit')]).toEqual([true, false]);
});
