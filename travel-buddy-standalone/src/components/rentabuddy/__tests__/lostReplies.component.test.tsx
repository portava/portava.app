/** The booking panels when a request gets no answer: what was read stays, a change is never called done or failed, and nothing is sent again by itself. */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true },
  useFocusEffect: (effect: () => void | (() => void)) => require('react').useEffect(effect, [effect]),
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('../../selectors/GlobalCalendarPicker', () => ({
  ...jest.requireActual('../../selectors/GlobalCalendarPicker'),
  GlobalCalendarPicker: ({ visible, onConfirm }: any) => (visible ? require('react').createElement(require('react-native').Pressable, { testID: 'pick-date', onPress: () => onConfirm('2099-06-01') }) : null),
}));
jest.mock('../../../services/apiToken.ts', () => ({ ...jest.requireActual('../../../services/apiToken.ts'), freshToken: async () => 'synthetic-token' }));
jest.mock('../../../services/rentABuddy', () => ({
  ...jest.requireActual('../../../services/rentABuddy'),
  getBookingChangeRequests: jest.fn(), suggestChanges: jest.fn(), startBooking: jest.fn(), bookingServicePlans: jest.fn(), decideServicePlan: jest.fn(),
  getReviewRight: jest.fn(), readSegmentSettlement: jest.fn(), appealServiceReview: jest.fn(), sessionAgenda: jest.fn(), getBooking: jest.fn(),
}));

import * as service from '../../../services/rentABuddy.ts';
import { BookingLifecyclePanel } from '../BookingLifecyclePanel.tsx';
import { BookingRefundPanel } from '../BookingRefundPanel.tsx';
import { ServicePlanPanel } from '../ServicePlanPanel.tsx';
import { ServiceReceiptPanel } from '../ServiceReceiptPanel.tsx';
import { RentABuddyThreadHeader } from '../BookingThreadHeader.tsx';
import { SessionAgendaEditor } from '../../rentBuddy/SessionAgendaEditor.tsx';

const on = (name: string) => (service as unknown as Record<string, jest.Mock>)[name]!;
const ok = (data: unknown) => ({ ok: true, data });
const lost = { ok: false, error: 'network_error', transportFailed: true };
const unanswered = { ok: false, error: 'no_answer', transportFailed: true };
const settle = () => act(async () => { for (let i = 0; i < 5; i += 1) await new Promise((r) => setTimeout(r, 0)); });
const press = async (what: Parameters<typeof fireEvent.press>[0]) => { await fireEvent.press(what); await settle(); };
const alerts = () => (Alert.alert as unknown as jest.Mock).mock.calls;
const booking = (over: object = {}) => ({
  id: 'bk-1', buddyId: 'bp', travelerId: 't', packageId: null, tripId: null, bookingDate: '2099-06-01', startTime: '10:00', durationH: 2, groupSize: 1, city: 'Lisbon', category: 'city',
  notes: null, totalUsd: 60, status: 'scheduled', cancelledAt: null, confirmedAt: null, completedAt: null, createdAt: '', updatedAt: '', routePlan: [], telegraphThreadId: null, ...over,
}) as never;

beforeEach(() => {
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  for (const f of Object.values(service)) if (jest.isMockFunction(f)) (f as unknown as jest.Mock).mockReset().mockResolvedValue(lost);
});
afterEach(() => { jest.restoreAllMocks(); });

it('BookingLifecyclePanel: a start without an answer reads the booking again and is not sent again', async () => {
  on('getBookingChangeRequests').mockResolvedValue(ok({ bookingStatus: 'scheduled', changeRequests: [] }));
  on('startBooking').mockResolvedValue(unanswered);
  const changed = jest.fn();
  await render(<BookingLifecyclePanel booking={booking()} party="buddy" onChanged={changed} />); await settle();
  await press(screen.getByTestId('lifecycle-start'));
  await act(async () => { alerts().at(-1)![2].find((b: { text: string }) => b.text === 'Start session').onPress(); }); await settle();
  expect(alerts().at(-1)!.slice(0, 2).join(': ')).toMatch(/^No reply yet: .*may or may not/);
  expect(changed).toHaveBeenCalledTimes(1);
  expect(on('startBooking')).toHaveBeenCalledTimes(1);
});

it('BookingLifecyclePanel: no second suggestion before the suggestions were read', async () => {
  on('getBookingChangeRequests').mockResolvedValueOnce(ok({ bookingStatus: 'scheduled', changeRequests: [] }));
  on('suggestChanges').mockResolvedValue(unanswered);
  await render(<BookingLifecyclePanel booking={booking()} party="traveler" onChanged={jest.fn()} />); await settle();
  const suggest = async () => { await press(screen.getByTestId('lifecycle-suggest')); };
  await suggest();
  await press(screen.getByTestId('suggest-date')); await press(screen.getByTestId('pick-date')); await press(screen.getByTestId('suggest-send'));
  expect(on('suggestChanges')).toHaveBeenCalledTimes(1);
  await suggest();
  expect(screen.queryByTestId('suggest-send')).toBeNull();
  on('getBookingChangeRequests').mockResolvedValue(ok({ bookingStatus: 'scheduled', changeRequests: [] }));
  await press(screen.getByText(/try again|retry/i));
  await suggest();
  expect(screen.getByTestId('suggest-send')).toBeTruthy();
});

const occurrence = {
  id: 'bk-1', role: 'date', buddyId: 'p', buddy: 'Ana', service: 'Walk', date: '2040-07-01', start: '2040-07-01T10:00:00Z', end: '2040-07-01T11:00:00Z', place: 'Station', price: 4000,
  status: 'requested', quote: 1, generation: 1, ready: true, failed: false, mine: false, servedFrom: null, servedUntil: null, agreedMinor: null, financeHold: false,
};
const plan = { id: 'series', token: 'x', kind: 'series', state: 'review', traveler: true, occurrences: [occurrence], outgoingMinor: null, outgoingAgreed: false, transferredAt: null, decision: null };
it('ServicePlanPanel: a choice without an answer reads the plan again and says so', async () => {
  on('bookingServicePlans').mockResolvedValue(ok([plan]));
  on('decideServicePlan').mockResolvedValue(unanswered);
  const reload = jest.fn();
  await render(<ServicePlanPanel booking={booking({ viewerIsTraveler: true, status: 'requested', timeZone: 'UTC' })} reload={reload} />); await settle();
  await press(screen.getByText('Confirm selected dates and total'));
  expect(screen.getByText(/Portava did not answer, so your choice may or may not have been saved. The plan above is the current one/)).toBeTruthy();
  expect(on('decideServicePlan')).toHaveBeenCalledTimes(1);
  expect(on('bookingServicePlans')).toHaveBeenCalledTimes(2);
  expect(reload).toHaveBeenCalledTimes(1);
});

it('ServicePlanPanel: the buttons do not wait for a booking page that never answers', async () => {
  on('bookingServicePlans').mockResolvedValue(ok([plan]));
  on('decideServicePlan').mockResolvedValue(ok({}));
  await render(<ServicePlanPanel booking={booking({ viewerIsTraveler: true, status: 'requested', timeZone: 'UTC' })} reload={() => new Promise<void>(() => {}) as never} />); await settle();
  await press(screen.getByText('Confirm selected dates and total'));
  await press(screen.getByText('Confirm selected dates and total'));
  expect(on('decideServicePlan')).toHaveBeenCalledTimes(2);
});

it('BookingRefundPanel: payments that were read stay after a failed read, and nothing can be refunded from them', async () => {
  const payment = {
    paymentId: '00000000-0000-4000-8000-000000000001', state: 'succeeded', paidAt: '2026-08-11T12:00:00.000Z', startedAt: '2026-08-10T12:00:00.000Z', method: { kind: 'card', brand: 'visa' }, currency: 'USD', amountMinor: 4400,
    refundedMinor: 0, refundNotReportedMinor: 0, paidOutsideMinor: 0, refundUnderWay: false, underWayMinor: 0, failedRefunds: [], remainingMinor: 4400, inPayout: false,
  };
  const reply = (status: number, body: unknown) => ({ ok: status < 400, status, headers: { get: () => null }, json: async () => body });
  let reads: () => unknown = () => reply(200, { payments: [payment], choiceRequired: false, ownBooking: false });
  const realFetch = global.fetch;
  // A refusal of the refund makes the panel read the payments again.
  global.fetch = (async (_url: string, init?: { method?: string }) => (init?.method === 'POST' ? reply(409, { error: 'refund_exceeds_payment', message: 'Too much.' }) : reads())) as never;
  try {
    await render(<BookingRefundPanel bookingId="b1" />); await settle();
    await press(screen.getByTestId(`payment-${payment.paymentId}`));
    await fireEvent.changeText(screen.getByLabelText('Amount to refund'), '10');
    await press(screen.getByTestId('refund-payment'));
    reads = () => { throw new TypeError('Network request failed'); };
    await act(async () => { alerts().at(-1)![2].find((b: { text: string }) => b.text === 'Refund').onPress(); }); await settle();
    expect(screen.getByText('$44.00 · Visa card')).toBeTruthy();
    expect(screen.getByText(/Below is what was read before, and nothing can be refunded from it. Tap to try again/)).toBeTruthy();
    expect(screen.queryByTestId('refund-payment')).toBeNull();
    reads = () => reply(403, { error: 'forbidden' }); // no longer an administrator: then nothing of it stays
    await press(screen.getByText(/Tap to try again/));
    expect(screen.getByText(/You may not see the payments of this booking/)).toBeTruthy();
    expect(screen.queryByText('$44.00 · Visa card')).toBeNull();
  } finally { global.fetch = realFetch; }
});

it('ServiceReceiptPanel: an appeal without an answer reads the receipts again and keeps them', async () => {
  const receipt = { id: 'r1', rating: 2, body: 'Late', authored: false, appeal_state: null };
  on('getReviewRight').mockResolvedValueOnce(ok({ reviews: [receipt] }));
  on('appealServiceReview').mockResolvedValue(unanswered);
  await render(<ServiceReceiptPanel bookingId="bk-1" />); await settle();
  await press(screen.getByText('Appeal this review'));
  await fireEvent.changeText(screen.getByLabelText('Reason for appeal'), 'Not true');
  await press(screen.getByText('Submit appeal'));
  expect(alerts()[0]!.slice(0, 2).join(': ')).toMatch(/^No reply yet/);
  expect(on('getReviewRight')).toHaveBeenCalledTimes(2);
  expect(on('appealServiceReview')).toHaveBeenCalledTimes(1);
  expect(screen.getByText('Late')).toBeTruthy();
});

it('SessionAgendaEditor: a proposal without an answer shows the current agenda and keeps the draft', async () => {
  const base = { revision: 2, generation: 1, stops: [{ name: 'Station' }], canApprove: true, proposals: [] };
  on('sessionAgenda').mockResolvedValueOnce(ok(base)).mockResolvedValueOnce(unanswered).mockResolvedValueOnce(ok({ ...base, revision: 3, stops: [{ name: 'Garden' }] }));
  await render(<SessionAgendaEditor id="bk-1" />);
  await press(screen.getByText('View session agenda'));
  await press(screen.getByText('Edit agenda'));
  await fireEvent.changeText(screen.getByLabelText('Stop 1'), 'Museum');
  await press(screen.getByText('Propose agenda'));
  expect(on('sessionAgenda').mock.calls.map(([, c]) => c.action)).toEqual(['read', 'propose', 'read']);
  expect(screen.getByText('Accepted agenda · revision 3')).toBeTruthy();
  expect(screen.getByText(/may or may not have been made. This is the current agenda/)).toBeTruthy();
  expect(screen.getByLabelText('Stop 1').props.value).toBe('Museum');
});

it('the booking line above a chat can be read again', async () => {
  await render(<RentABuddyThreadHeader bookingId="bk-1" />); await settle();
  on('getBooking').mockResolvedValue(ok({ booking: booking() }));
  await press(screen.getByText('This booking could not be loaded. Try again'));
  expect(screen.queryByText(/could not be loaded/)).toBeNull();
  expect(screen.getAllByText(/Scheduled/i).length).toBeGreaterThan(0);
});
