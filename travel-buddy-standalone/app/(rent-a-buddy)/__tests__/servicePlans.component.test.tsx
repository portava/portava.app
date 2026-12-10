import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react-native';
import { ServicePlanPanel } from '../../../src/components/rentabuddy/ServicePlanPanel';
import {
  bookingServicePlans,
  decideServicePlan,
  type ServiceOccurrence,
  type ServicePlan,
  type BuddyBooking,
} from '../../../src/services/rentABuddy';
jest.mock('../../../src/services/rentABuddy', () => ({
  ...jest.requireActual('../../../src/services/rentABuddy'),
  bookingServicePlans: jest.fn(),
  decideServicePlan: jest.fn(),
}));
const booking = { id: 'first', viewerIsTraveler: true, status: 'requested', timeZone: 'UTC' } as BuddyBooking;
function member(id: string, day: number, changes: Partial<ServiceOccurrence> = {}): ServiceOccurrence {
  const date = '2040-07-0' + day;
  return {
    id,
    role: 'date',
    buddyId: 'p' + id,
    buddy: 'Buddy ' + id,
    service: 'Walk',
    date,
    start: date + 'T10:00:00Z',
    end: date + 'T11:00:00Z',
    place: 'Station',
    price: 4000,
    status: 'requested',
    quote: 1,
    generation: 1,
    ready: true,
    failed: false,
    mine: false,
    servedFrom: null,
    servedUntil: null,
    agreedMinor: null,
    financeHold: false,
    ...changes,
  };
}
const plan: ServicePlan = {
  id: 'series',
  token: 'fixture',
  kind: 'series',
  state: 'review',
  traveler: true,
  occurrences: [
    member('first', 1),
    member('failed', 2, { failed: true, ready: false, reason: 'schedule_or_inventory_changed' }),
    member('booked', 3, { ready: false, status: 'scheduled' }),
  ],
  outgoingMinor: null,
  outgoingAgreed: false,
  transferredAt: null,
  decision: null,
};
beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(decideServicePlan).mockResolvedValue({ ok: true, data: {} });
});
it('recomputes the partial price and sends only the dates the traveler kept', async () => {
  jest.mocked(bookingServicePlans).mockResolvedValue({ ok: true, data: [plan] });
  await render(<ServicePlanPanel booking={booking} reload={jest.fn()} />);
  expect(await screen.findByText(/selected known total USD 80.00/)).toBeTruthy();
  expect(screen.getByText(/Schedule or eligibility changed/)).toBeTruthy();
  await fireEvent.press(screen.getByText('Remove 2040-07-01'));
  expect(screen.getByText(/selected known total USD 40.00/)).toBeTruthy();
  await fireEvent.press(screen.getByText('Confirm selected dates and total'));
  expect(decideServicePlan).toHaveBeenCalledWith(plan, 'confirm', ['booked'], 4000);
});
it('requires the incoming Buddy to accept the remaining service explicitly', async () => {
  const handoff: ServicePlan = {
    ...plan,
    id: 'transfer',
    kind: 'handoff',
    traveler: false,
    outgoingMinor: 2000,
    occurrences: [
      member('out', 1, { role: 'outgoing' }),
      member('in', 1, { role: 'incoming', ready: false, mine: true }),
    ],
  };
  jest.mocked(bookingServicePlans).mockResolvedValue({ ok: true, data: [handoff] });
  await render(<ServicePlanPanel booking={{ ...booking, viewerIsTraveler: false }} reload={jest.fn()} />);
  await fireEvent.press(await screen.findByText('Accept remaining service and price'));
  expect(decideServicePlan).toHaveBeenCalledWith(handoff, 'acceptRemainder');
  expect(screen.queryByText('Approve handoff terms')).toBeNull();
});

it('requires separate consent to omit an essential role from the reviewed total', async () => {
  const team: ServicePlan = {
    ...plan, kind: 'team', occurrences: [
      member('guide',1,{origin:'guide',teamRole:'Guide',essential:true,roleAccepted:true}),
      member('interpreter',1,{origin:'interpreter',teamRole:'Interpreter',essential:true,failed:true,ready:false}),
    ],
  };
  jest.mocked(bookingServicePlans).mockResolvedValue({ok:true,data:[team]});
  await render(<ServicePlanPanel booking={booking} reload={jest.fn()}/>);
  const confirm=await screen.findByText('Confirm selected dates and total');
  await fireEvent.press(confirm);
  expect(decideServicePlan).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByText('Agree to omit these requirements at USD 40.00'));
  await fireEvent.press(confirm);
  expect(decideServicePlan).toHaveBeenCalledWith(team,'confirm',['guide'],4000,true);
});

it('expands local calendar dates through a clock change and a leap day', () => {
  const {recurringDates}=require('../../../src/lib/rentBuddyRecurrence');
  expect(recurringDates('2026-03-01','week',3,1)).toEqual(['2026-03-01','2026-03-08','2026-03-15']);
  expect(recurringDates('2028-02-28','day',3,1)).toEqual(['2028-02-28','2028-02-29','2028-03-01']);
  expect(recurringDates('2026-02-29','week',3,1)).toEqual([]);
});
