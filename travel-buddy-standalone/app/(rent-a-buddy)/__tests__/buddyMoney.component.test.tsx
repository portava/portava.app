/**
 * What a Buddy and a traveler see of their money when the app misbehaves around
 * it: two taps, a lost reply, a late page, another account on the same phone.
 * Amounts come from the server; the rule here is that no screen invents one,
 * repeats one, or keeps showing one to the next person.
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import { router } from 'expo-router';
import EarningsLedger from '../buddy-dashboard/earnings-ledger';
import Earnings from '../buddy-dashboard/earnings';
import BuddyHome from '../buddy-dashboard/index';
import { ServiceReceiptPanel } from '../../../src/components/rentabuddy/ServiceReceiptPanel';
import { noteDiscoveryViewer } from '../../../src/services/discoveryViewerScope';
import * as api from '../../../src/services/rentABuddy';

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn(), back: jest.fn() },
  useFocusEffect: (effect: () => void) => jest.requireActual('react').useEffect(effect, [effect]),
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('../../../src/services/rentABuddy', () => ({
  ...jest.requireActual('../../../src/services/rentABuddy'),
  getEarningsSummary: jest.fn(), getEarningsLedger: jest.fn(), getDashboardEarnings: jest.fn(), listMyBuddyBookings: jest.fn(),
  getBuddyDashboard: jest.fn(), getDashboardRequests: jest.fn(), getProfileChecklist: jest.fn(), getDashboardAvailability: jest.fn(),
  getReviewRight: jest.fn(), readSegmentSettlement: jest.fn(), reportSegmentCash: jest.fn(), appealServiceReview: jest.fn(), reportBooking: jest.fn(),
}));

const maya = 'af000000-0000-4000-8000-000000000005', ben = 'af000000-0000-4000-8000-000000000006';
const on = (name: keyof typeof api) => api[name] as unknown as jest.Mock;
const ok = (data: unknown) => ({ ok: true, data });
const lost = { ok: false, error: 'network_error' };
function later<T>() { let resolve!: (v: T) => void; const promise = new Promise<T>((r) => { resolve = r; }); return { promise, resolve }; }
/** Two taps before the screen can render the first. */
const twice = (b: Parameters<typeof fireEvent.press>[0]) => act(async () => { void fireEvent.press(b); void fireEvent.press(b); });
const become = (who: string) => act(async () => { noteDiscoveryViewer('u:' + who); });

const summary = (over: object = {}) => ok({
  isEstimated: true, warning: 'Some bookings were paid in app.', today: { bookingCount: 0, bookings: [] }, upcoming: { bookingCount: 0, bookings: [] },
  completed: { count: 1, totalUsd: 40, depositScheduled: 44, depositCollected: 36, cashBalanceDue: 0, cashBalanceConfirmed: 0, inAppAmountCollected: 36 },
  awaitingPayoutUsd: 36, tips: { total: 0, count: 0 }, estimatedPlatformFeeUsd: 4, estimatedBuddyEarningsUsd: 36,
  statusBreakdown: { completed: 1, disputed: 0, cancelled: 0 }, trustScore: null, trustLevel: null, profileViews: 0, searchAppearances: 0,
  repeatClientCount: 0, cityRanking: null, averageRating: null, reviewCount: 0, ...over,
});
const entry = (n: number, net: number, over: object = {}) => ({
  id: 'e' + n, bookingId: 'b' + n, pricingType: 'booking ' + n, totalBookingUsd: 40, depositAmount: 0, cashBalanceDue: 0, tipUsd: 0, platformFeePercent: 10,
  platformFeeAmount: 4, buddyNetEstimatedAmount: net, inAppAmountCollected: net, cashBalanceConfirmed: false, isEstimated: false,
  warning: 'Credited to you after refunds and disputes.', createdAt: '2026-08-01T00:00:00Z', ...over,
});
const page = (total: number, ...ledger: object[]) => ok({ ledger, total });
const end = () => act(async () => { const list = screen.getByTestId('earnings-ledger'); void fireEvent(list, 'endReached'); void fireEvent(list, 'endReached'); });

beforeEach(() => {
  noteDiscoveryViewer('u:' + maya);
  for (const f of ['getEarningsSummary', 'getEarningsLedger', 'getDashboardEarnings', 'listMyBuddyBookings', 'getBuddyDashboard', 'getDashboardRequests', 'getProfileChecklist', 'getDashboardAvailability', 'getReviewRight', 'readSegmentSettlement', 'reportSegmentCash', 'appealServiceReview'] as const) on(f).mockReset();
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});
afterEach(() => { jest.restoreAllMocks(); });

describe('the Buddy ledger', () => {
  it('is reached from the earnings page', async () => {
    on('getDashboardEarnings').mockResolvedValue(ok({ totalUsd: 36, thisMonthUsd: 36, completedBookings: 1, breakdown: [] }));
    on('listMyBuddyBookings').mockResolvedValue(ok({ bookings: [] }));
    await render(<Earnings />);
    await fireEvent.press(await screen.findByText('All transactions'));
    expect(jest.mocked(router.push).mock.calls).toEqual([['/(rent-a-buddy)/buddy-dashboard/earnings-ledger']]);
  });

  it('opens the booking behind a line, there and on the earnings page', async () => {
    on('getEarningsSummary').mockResolvedValue(summary());
    on('getEarningsLedger').mockResolvedValue(page(1, entry(1, 36)));
    await render(<EarningsLedger />);
    await fireEvent.press(await screen.findByRole('button', { name: /booking 1/ }));
    on('getDashboardEarnings').mockResolvedValue(ok({ totalUsd: 36, thisMonthUsd: 36, completedBookings: 1, breakdown: [] }));
    on('listMyBuddyBookings').mockResolvedValue(ok({ bookings: [
      { id: 'b2', bookingDate: '2026-12-30', category: 'Food', durationH: 2, city: 'Tokyo', totalUsd: 40, status: 'scheduled', paymentMode: 'cash' },
    ] }));
    await render(<Earnings />);
    await fireEvent.press((await screen.findAllByRole('button', { name: /Food · 2h · Tokyo/ }))[0]!);
    expect(jest.mocked(router.push).mock.calls.slice(-2).map(([to]) => (to as unknown as { params: object }).params)).toEqual([{ id: 'b1' }, { id: 'b2' }]);
  });

  it('shows a credited amount, a shortfall and an estimate for what each is', async () => {
    on('getEarningsSummary').mockResolvedValue(summary({ awaitingPayoutUsd: -8 }));
    on('getEarningsLedger').mockResolvedValue(page(3, entry(1, 36), entry(2, -8), entry(3, 18, { isEstimated: true, warning: undefined })));
    await render(<EarningsLedger />);
    expect(await screen.findByText('+$36.00')).toBeTruthy();
    expect(screen.getByText('−$8.00')).toBeTruthy();
    expect(screen.getAllByText('Credited to you after refunds and disputes.')).toHaveLength(2);
    expect(screen.getAllByText('Estimated, not yet paid')).toHaveLength(1);
    expect(screen.getByText('Awaiting payout')).toBeTruthy();
    expect(screen.getByText('−$8.00 to settle')).toBeTruthy();
  });

  it('asks for the next page once, and keeps the first when the second is lost', async () => {
    on('getEarningsSummary').mockResolvedValue(summary());
    const second = later<unknown>();
    on('getEarningsLedger').mockResolvedValueOnce(page(2, entry(1, 36))).mockReturnValueOnce(second.promise);
    await render(<EarningsLedger />);
    await screen.findByText('booking 1');
    await end();
    expect(on('getEarningsLedger')).toHaveBeenCalledTimes(2);
    await act(async () => second.resolve(lost));
    expect(screen.getAllByText('booking 1')).toHaveLength(1);
    on('getEarningsLedger').mockResolvedValueOnce(page(2, entry(2, 18)));
    await end();
    expect(await screen.findByText('booking 2')).toBeTruthy();
  });

  it('a refresh wins over a page asked for before it', async () => {
    on('getEarningsSummary').mockResolvedValue(summary());
    const stale = later<unknown>();
    on('getEarningsLedger').mockResolvedValueOnce(page(2, entry(1, 36))).mockReturnValueOnce(stale.promise).mockResolvedValueOnce(page(1, entry(1, 21.6)));
    await render(<EarningsLedger />);
    await screen.findByText('+$36.00');
    await end();
    await act(async () => { screen.getByTestId('earnings-ledger').props.refreshControl.props.onRefresh(); });
    expect(await screen.findByText('+$21.60')).toBeTruthy();
    await act(async () => stale.resolve(page(2, entry(1, 36))));
    expect(screen.getAllByText('booking 1')).toHaveLength(1);
    expect(screen.queryByText('+$36.00')).toBeNull();
  });

  it('another account never sees the last one, even from a reply that was on its way', async () => {
    const slow = later<unknown>();
    on('getEarningsSummary').mockResolvedValue(summary());
    on('getEarningsLedger').mockResolvedValueOnce(page(1, entry(1, 36)));
    await render(<EarningsLedger />);
    await screen.findByText('+$36.00');
    on('getEarningsLedger').mockReturnValueOnce(slow.promise).mockResolvedValueOnce(page(1, entry(9, 5)));
    await act(async () => { screen.getByTestId('earnings-ledger').props.refreshControl.props.onRefresh(); });
    await become(ben);
    expect(await screen.findByText('+$5.00')).toBeTruthy();
    await act(async () => slow.resolve(page(1, entry(1, 36))));
    expect(screen.queryByText('+$36.00')).toBeNull();
  });
});

describe('the Buddy earnings screen', () => {
  const earnings = (thisMonthUsd: number) => ok({ totalUsd: thisMonthUsd, thisMonthUsd, completedBookings: 1, pendingUsd: 0 });
  it('a booking list that could not be read is an error, not an empty one', async () => {
    on('getDashboardEarnings').mockResolvedValue(earnings(36));
    on('listMyBuddyBookings').mockResolvedValue(lost);
    await render(<Earnings />);
    expect(await screen.findByText("Couldn't load earnings")).toBeTruthy();
    expect(screen.queryByText('No pending earnings')).toBeNull();
  });

  it('a completed booking shows what the server says the Buddy keeps, never a rate this screen assumed', async () => {
    const booking = (id: string) => ({ id, status: 'completed', category: 'city', city: 'Lisbon', bookingDate: '2026-08-01', completedAt: new Date().toISOString(), durationH: 2, totalUsd: 40 });
    on('getDashboardEarnings').mockResolvedValue(ok({ totalUsd: 21.6, thisMonthUsd: 0, completedBookings: 2, breakdown: [], bookings: [{ bookingId: 'b1', netUsd: 21.6 }] }));
    on('listMyBuddyBookings').mockResolvedValue(ok({ bookings: [booking('b1'), booking('b2')] }));
    await render(<Earnings />);
    expect(await screen.findAllByText('$21.60')).toHaveLength(2); // the total, and the one booking it comes from
    expect(screen.getByText('−$18.40')).toBeTruthy();
    expect(screen.queryByText('$36.00')).toBeNull();
    expect(screen.getAllByText('Not available')).toHaveLength(2); // b2: the server gave no figure, so the screen gives none
  });

  it('reads the bookings of the person as a Buddy, all pages, and never those made as a traveller', async () => {
    const real = jest.requireActual('../../../src/services/rentABuddy') as typeof api, original = global.fetch, asked: string[] = [];
    const row = (id: string, status: string) => ({ id, status, booking_date: '2026-08-01', total_usd: 40, duration_h: 2, city: 'Lisbon', category: 'city', traveler_id: 'guest' });
    let fail = '';
    global.fetch = (async (url: string) => {
      asked.push(url.replace(/^.*\/api/, '/api'));
      const q = new URL(url, 'http://x').searchParams, status = q.get('status')!, n = Number(q.get('page'));
      if (`${status}${n}` === fail) return { ok: false, status: 500, headers: new Headers(), json: async () => ({ error: 'db_error' }) };
      const requests = status !== 'completed' ? [row('d1', status)] : n === 1 ? Array.from({ length: 50 }, (_, i) => row(`c${i}`, status)) : [row('c50', status)];
      return { ok: true, status: 200, headers: new Headers(), json: async () => ({ requests, total: 51, page: n, pageSize: 50 }) };
    }) as never;
    try {
      const got = await real.listMyBuddyBookings(['completed', 'disputed']);
      expect(got.ok && got.data.bookings.map((b) => b.status).sort()).toEqual([...Array(51).fill('completed'), 'disputed']);
      expect(asked).toHaveLength(3);
      for (const url of asked) expect(url).toMatch(/^\/api\/me\/buddy-requests\?/);
      fail = 'completed2'; // a part of the list would look like all of it
      expect((await real.listMyBuddyBookings(['completed', 'disputed'])).ok).toBe(false);
    } finally { global.fetch = original; }
  });

  it('"Flag for review" is about a disputed booking of the Buddy', async () => {
    on('getDashboardEarnings').mockResolvedValue(earnings(36));
    on('listMyBuddyBookings').mockResolvedValue(ok({ bookings: [{ id: 'mine', status: 'disputed', category: 'city', city: 'Lisbon', bookingDate: '2026-08-01', durationH: 2, totalUsd: 40 }] }));
    on('reportBooking').mockReset().mockResolvedValue(ok({}));
    await render(<Earnings />);
    await fireEvent.press(await screen.findByText('Flag for review'));
    const [, , buttons] = (Alert.alert as jest.Mock).mock.calls.at(-1)! as [string, string, Array<{ text: string; onPress?: () => void }>];
    await act(async () => { buttons.find((b) => b.text === 'Send')!.onPress!(); });
    expect(on('reportBooking')).toHaveBeenCalledWith('mine', expect.anything());
    expect(on('listMyBuddyBookings').mock.calls[0][0]).toEqual(expect.arrayContaining(['completed', 'disputed']));
  });

  it('the next account starts from nothing', async () => {
    on('getDashboardEarnings').mockResolvedValueOnce(earnings(36));
    on('listMyBuddyBookings').mockResolvedValue(ok({ bookings: [] }));
    await render(<Earnings />);
    expect((await screen.findAllByText('$36.00')).length).toBeGreaterThan(0);
    const next = later<unknown>();
    on('getDashboardEarnings').mockReturnValueOnce(next.promise);
    await become(ben);
    expect(screen.queryByText('$36.00')).toBeNull();
    await act(async () => next.resolve(earnings(5)));
    expect((await screen.findAllByText('$5.00')).length).toBeGreaterThan(0);
  });
});

describe('the Buddy home screen', () => {
  const home = (totalEarningsUsd: number | null) => ok({ profile: { id: 'p', status: 'active', categories: [] }, upcomingBookings: 1, pendingRequests: 0, totalEarningsUsd, averageRating: null, reviewCount: 0 });
  beforeEach(() => { for (const f of ['getDashboardRequests', 'getProfileChecklist', 'getDashboardAvailability'] as const) on(f).mockResolvedValue(lost); });
  it.each([[21.6, '$21.60'], [-8, '−$8.00']])('shows %d as the other money screens do', async (usd, text) => {
    on('getBuddyDashboard').mockResolvedValue(home(usd));
    await render(<BuddyHome />);
    expect(await screen.findByText(text)).toBeTruthy();
  });
  it('says so when earnings could not be totalled, and still opens', async () => {
    on('getBuddyDashboard').mockResolvedValue(home(null));
    await render(<BuddyHome />);
    expect(await screen.findByText("Couldn't be totalled")).toBeTruthy();
    expect(screen.queryByText(/^−?\$/)).toBeNull();
  });
});

/** The amount stands beside its name, in a text of its own. */
const cardBalance = (amount: RegExp) => waitFor(() => { expect(within(screen.getByText('Current card balance').parent!).getByText(amount)).toBeTruthy(); });
describe('the service receipt', () => {
  const statement = (over: object = {}) => ok({ statement: { state: 'cash_reports_open', dueMinor: 2400, cardNetMinor: 0, currentCardNetMinor: 2640, cashNetMinor: 0, currency: 'USD', currentPaymentState: 'current', ...over }, transfers: [] });
  const cash = { amountMinor: 1200, currency: 'USD', direction: 'to_buddy', revision: 1 };
  beforeEach(() => { on('getReviewRight').mockResolvedValue(ok({ eligible: false, reviews: [] })); });
  const enter = async () => fireEvent.changeText(await screen.findByLabelText('Amount'), '12.00');

  it('two taps send one cash report', async () => {
    on('readSegmentSettlement').mockResolvedValue(statement());
    const reply = later<unknown>();
    on('reportSegmentCash').mockReturnValue(reply.promise);
    await render(<ServiceReceiptPanel bookingId="b1" />);
    await enter();
    await twice(screen.getByText('Save my cash report'));
    expect(on('reportSegmentCash').mock.calls).toEqual([['b1', 'b1', cash]]);
    await act(async () => reply.resolve(ok({})));
  });

  it('cash paid back is reported as paid back', async () => {
    on('readSegmentSettlement').mockResolvedValue(statement());
    on('reportSegmentCash').mockResolvedValue(ok({}));
    await render(<ServiceReceiptPanel bookingId="b1" />);
    await enter();
    expect(screen.getByRole('button', { name: 'Paid to the Buddy', selected: true })).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Paid back to the traveler' }));
    expect(screen.getByRole('button', { name: 'Paid back to the traveler', selected: true })).toBeTruthy();
    await fireEvent.press(screen.getByText('Save my cash report'));
    expect(on('reportSegmentCash').mock.calls).toEqual([['b1', 'b1', { ...cash, direction: 'to_traveler' }]]);
  });

  it('two taps file one appeal', async () => {
    on('readSegmentSettlement').mockResolvedValue(ok({ statement: null, transfers: [] }));
    on('getReviewRight').mockResolvedValue(ok({ eligible: false, reviews: [{ id: 'r1', authored: false, rating: 2, body: null, appeal_state: null }] }));
    const reply = later<unknown>();
    on('appealServiceReview').mockReturnValue(reply.promise);
    await render(<ServiceReceiptPanel bookingId="b1" />);
    await fireEvent.press(await screen.findByText('Appeal this review'));
    await fireEvent.changeText(screen.getByLabelText('Reason for appeal'), 'not this visit');
    await twice(screen.getByText('Submit appeal'));
    expect(on('appealServiceReview').mock.calls).toEqual([['r1', 'not this visit']]);
    await act(async () => reply.resolve(ok({})));
  });

  it('a lost reply is said, and the same report is sent again unchanged', async () => {
    on('readSegmentSettlement').mockResolvedValue(statement());
    on('reportSegmentCash').mockResolvedValue(lost);
    await render(<ServiceReceiptPanel bookingId="b1" />);
    await enter();
    for (let n = 0; n < 2; n++) await fireEvent.press(screen.getByText('Save my cash report'));
    expect(on('reportSegmentCash').mock.calls).toEqual([['b1', 'b1', cash], ['b1', 'b1', cash]]);
    expect(Alert.alert).toHaveBeenCalledTimes(2);
  });

  it('a later read replaces the amounts, and a failed one removes them', async () => {
    on('readSegmentSettlement').mockResolvedValueOnce(statement({ currentCardNetMinor: 4400, currentPaymentState: 'refund_pending' }))
      .mockResolvedValueOnce(statement({ state: 'decision_required', currentCardNetMinor: 0, currentPaymentState: 'returned_by_issuer' })).mockResolvedValueOnce(lost);
    await render(<ServiceReceiptPanel bookingId="b1" />);
    await cardBalance(/^USD.44\.00$/);
    expect(screen.getByText('Current payment status · refund pending')).toBeTruthy();
    await fireEvent.press(screen.getByText('Refresh settlement'));
    await cardBalance(/^USD.0\.00$/);
    expect(screen.getByText('Current payment status · returned by issuer')).toBeTruthy();
    await fireEvent.press(screen.getByText('Refresh settlement'));
    expect(await screen.findByText('Try again')).toBeTruthy();
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(screen.queryByText(/Current card balance/)).toBeNull();
  });

  it('another account on the same booking screen does not keep the receipt', async () => {
    on('readSegmentSettlement').mockResolvedValueOnce(statement()).mockResolvedValue({ ok: false, error: 'forbidden' });
    await render(<ServiceReceiptPanel bookingId="b1" />);
    await cardBalance(/^USD.26\.40$/);
    await become(ben);
    expect(screen.queryByText(/Current card balance/)).toBeNull();
  });
});
