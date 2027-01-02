/**
 * A plan whose saved decision is empty. It names the Buddies of the plan, so it is emptied when one of them deletes the
 * account. The history still holds what was chosen, so the traveller can choose another date after a failed one.
 */
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { ServicePlanPanel } from '../ServicePlanPanel.tsx';
import { bookingServicePlans, createServicePlan, decideServicePlan, listMyBookings, type BuddyBooking, type ServiceOccurrence, type ServicePlan } from '../../../services/rentABuddy.ts';

jest.mock('../../../services/rentABuddy.ts', () => ({
  ...jest.requireActual('../../../services/rentABuddy.ts'), bookingServicePlans: jest.fn(), decideServicePlan: jest.fn(), createServicePlan: jest.fn(), listMyBookings: jest.fn(),
}));

const booking = { id: 'booked', viewerIsTraveler: true, status: 'scheduled', timeZone: 'UTC' } as BuddyBooking;
const date = (id: string, day: number, changes: Partial<ServiceOccurrence>): ServiceOccurrence => ({
  id, role: 'date', buddyId: 'p' + id, buddy: 'Buddy ' + id, service: 'Walk', date: '2040-07-0' + day, start: `2040-07-0${day}T10:00:00Z`, end: `2040-07-0${day}T11:00:00Z`,
  place: 'Station', price: 4000, status: 'scheduled', quote: 1, generation: 1, ready: false, failed: false, mine: false, servedFrom: null, servedUntil: null, agreedMinor: null, financeHold: false, ...changes,
});
const accepted = { id: 'series', token: 'x', kind: 'series', state: 'applied', traveler: true, outgoingMinor: null, outgoingAgreed: false, transferredAt: null } as const;
/** Two dates were agreed on, the second one failed, and there is an offer in its place. */
const plan = (changes: Partial<ServicePlan>): ServicePlan => ({
  ...accepted, decision: null, history: null, ...changes,
  occurrences: [date('booked', 1, {}), date('failed', 2, { status: 'cancelled_by_buddy', failed: true }), date('offer', 3, { status: 'requested', ready: true, replaces: 'failed' })],
});
const chose = (selected: string[], totalMinor: number, day: number) => ({ selected, totalMinor, pendingSettlement: [], recordedAt: `2040-06-0${day}T10:00:00Z` });
const show = async (shown: ServicePlan) => {
  jest.mocked(bookingServicePlans).mockResolvedValue({ ok: true, data: [shown] });
  await render(<ServicePlanPanel booking={booking} reload={jest.fn()} />);
  await screen.findByText(/Multi-day service/);
};

beforeEach(() => { jest.mocked(decideServicePlan).mockReset().mockResolvedValue({ ok: true, data: {} }); });

it.each([
  ['the newest agreement of the history when it is empty', { history: [chose(['booked'], 4000, 1), chose(['booked', 'failed'], 8000, 2)] }],
  ['the decision while it is there', { decision: { selected: ['booked', 'failed'], totalMinor: 8000, currency: 'USD' }, history: [chose(['booked'], 4000, 1), chose(['booked', 'failed'], 9900, 2)] }],
])('another date can be chosen after a failed one, from %s', async (_from, changes) => {
  const shown = plan(changes);
  await show(shown);
  expect(screen.getByText(/Accepted plan · USD 80\.00 · reference/)).toBeTruthy();
  expect(screen.getAllByText(/Earlier agreement/)).toHaveLength(1);
  await fireEvent.press(screen.getByText('Include 2040-07-03'));
  await fireEvent.press(screen.getByText('Confirm selected dates and total'));
  expect(decideServicePlan).toHaveBeenCalledWith(shown, 'confirm', ['booked', 'offer'], 8000);
});

it.each([
  ['nothing was agreed on yet', { history: [] }],
  ['the failed date was no part of the newest agreement', { history: [chose(['booked', 'failed'], 8000, 1), chose(['booked'], 4000, 2)] }],
])('there is nothing to choose again when %s', async (_why, changes) => {
  await show(plan(changes));
  expect(screen.queryByText('Confirm selected dates and total')).toBeNull();
  expect(screen.queryAllByText(/Accepted plan/)).toHaveLength(changes.history.length > 0 ? 1 : 0);
});

it.each([['12.50'], ['12,50']])('a handover keeps what the outgoing Buddy gets, typed as %s, to the cent', async (typed) => {
  const soon = new Date(Date.now() + 3600000).toISOString();
  const running = { ...booking, status: 'in_progress', buddyId: 'out', travelerId: 't', tripId: null, city: 'Hanoi', groupSize: 1, category: 'city', startsAt: new Date(Date.now() - 3600000).toISOString(), durationH: 5, totalUsd: 60 };
  const incoming = { ...running, id: 'next', buddyId: 'in', status: 'requested', buddyAccepted: false, quoteVersion: 1, bookingDate: soon.slice(0, 10), startTime: null, startsAt: soon, durationH: 1 };
  jest.mocked(bookingServicePlans).mockResolvedValue({ ok: true, data: [] });
  jest.mocked(listMyBookings).mockResolvedValue({ ok: true, data: { bookings: [incoming] } } as never);
  jest.mocked(createServicePlan).mockReset().mockResolvedValue({ ok: true, data: {} } as never);
  await render(<ServicePlanPanel booking={running as unknown as BuddyBooking} reload={jest.fn()} />);
  await fireEvent.press(await screen.findByText('Arrange a Buddy handoff'));
  await fireEvent.press(await screen.findByText(/^Select ·/));
  await fireEvent.changeText(screen.getByLabelText('Amount for outgoing service in USD'), typed);
  await fireEvent.press(screen.getByText('Prepare plan for review'));
  expect(jest.mocked(createServicePlan).mock.calls).toEqual([['handoff', 'booked', ['next'], 1250, undefined]]);
});
