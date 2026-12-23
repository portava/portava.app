import React from 'react';
import { Alert } from 'react-native';
import { act, render, screen, fireEvent } from '@testing-library/react-native';
import { router } from 'expo-router';
import { LateRescuePanel } from '../../../src/components/rentabuddy/LateRescuePanel';
import {
  getLateRescue,
  changeLateRescue,
  setCashRescueWait,
  type BuddyBooking,
  type LateRescue,
} from '../../../src/services/rentABuddy';
import { _resetDiscoveryViewerScopeForTests, setDiscoveryViewerFromSession } from '../../../src/services/discoveryViewerScope';
jest.mock('expo-router', () => ({ ...jest.requireActual('expo-router'), router: { push: jest.fn() } }));
jest.mock('../../../src/services/rentABuddy', () => ({
  ...jest.requireActual('../../../src/services/rentABuddy'),
  getLateRescue: jest.fn(),
  changeLateRescue: jest.fn(),
  setCashRescueWait: jest.fn(),
}));
const booking = {
  id: 'original',
  viewerIsTraveler: true,
  status: 'scheduled',
  startsAt: new Date(Date.now() - 60000).toISOString(),
  durationH: 2,
  totalUsd: 80,
  category: 'city',
  groupSize: 2,
  timeZone: 'UTC',
} as BuddyBooking;
const start = Math.floor(Date.now() / 1000) + 600;
const report: LateRescue = {
  outcome: 'waiting',
  revision: 2,
  generation: 1,
  eta: null,
  finish: new Date((start + 6600) * 1000).toISOString(),
  cutoff: new Date((start + 300) * 1000).toISOString(),
  options: [
    {
      buddyId: 'next',
      name: 'Maria',
      scoreBp: 8200,
      totalMinor: 4000,
      start,
      reviewBy: start - 120,
      end: start + 3600,
      termsDigest: 'digest',
      meetingPlace: 'Station',
      timeZone: 'UTC',
    },
  ],
};
beforeEach(() => jest.clearAllMocks());
it('shows the changed duration and amount before checkout and keeps the assignment while comparing', async () => {
  jest.mocked(getLateRescue).mockResolvedValue({ ok: true, data: report });
  await render(<LateRescuePanel booking={booking} reload={jest.fn()} />);
  await fireEvent.press(await screen.findByText('Compare revised offers'));
  expect(screen.getByText('Arrival time unknown')).toBeTruthy();
  const offer = await screen.findByText(/Maria.*60 min.*USD 40.00.*original USD 80.00/);
  expect(changeLateRescue).not.toHaveBeenCalled();
  await fireEvent.press(offer);
  expect(router.push).toHaveBeenCalledWith(
    expect.objectContaining({
      params: expect.objectContaining({
        rescueId: 'original',
        rescueRevision: '2',
        exactDuration: '3600',
        exactDigest: 'digest',
      }),
    }),
  );
});
it('shows release or refund status after offline closure', async () => {
  jest.mocked(getLateRescue).mockResolvedValue({
    ok: true,
    data: { ...report, outcome: 'closed', financeState: 'released', options: [] },
  });
  await render(<LateRescuePanel booking={{ ...booking, status: 'cancelled' }} reload={jest.fn()} />);
  expect(await screen.findByText(/unpaid obligation was cleared/)).toBeTruthy();
  expect(screen.queryByText('Compare revised offers')).toBeNull();
});

it.each([['pending', false], ['captured', false], ['unknown', false], ['a word of a later version', false], ['ended', true], ['none', true], [undefined, true]])(
  'the payment is %s: the obligation is called cleared only when nothing can be taken any more', async (cancelledPayment, cleared) => {
    jest.mocked(getLateRescue).mockResolvedValue({ ok: true, data: { ...report, outcome: 'closed', financeState: 'released', options: [] } });
    await render(<LateRescuePanel booking={{ ...booking, status: 'cancelled', cancelledPayment } as BuddyBooking} reload={jest.fn()} />);
    expect(await screen.findByText(/closed|ended|no longer/i)).toBeTruthy();
    expect(!!screen.queryByText(/unpaid obligation was cleared/)).toBe(cleared);
  });

it('shows how much service fits at the reported ETA', async () => {
  const eta = start + 120;
  jest
    .mocked(getLateRescue)
    .mockResolvedValue({
      ok: true,
      data: {
        ...report,
        eta: new Date(eta * 1000).toISOString(),
        finish: new Date((eta + 1800) * 1000).toISOString(),
      },
    });
  await render(<LateRescuePanel booking={booking} reload={jest.fn()} />);
  expect(
    await screen.findByText(/At the reported arrival, 30 minutes remain.*120-minute service.*no longer fits/),
  ).toBeTruthy();
});

it('lets the traveler shorten the firm return and stamps the reviewed case revision', async () => {
  jest.mocked(getLateRescue).mockResolvedValue({ ok: true, data: report });
  jest.mocked(changeLateRescue).mockResolvedValue({ ok: true, data: { ok: true } });
  await render(<LateRescuePanel booking={booking} reload={jest.fn()} />);
  await fireEvent.changeText(await screen.findByLabelText('Minutes until required return'), '5');
  const before = Date.now();
  await fireEvent.press(screen.getByText('Set earlier return'));
  const call = jest.mocked(changeLateRescue).mock.calls[0]!;
  expect(call.slice(0, 4)).toEqual(['original', 'shorten', 1, 2]);
  expect(Date.parse(call[4]!)).toBeGreaterThanOrEqual(before + 300000);
  expect(Date.parse(call[4]!)).toBeLessThanOrEqual(Date.now() + 300000);
});

it('reviews responding Buddies before service and binds the cash selection and wait to this revision',async()=>{
  jest.mocked(getLateRescue).mockResolvedValue({ok:true,data:{...report,arrivalBy:report.finish}});
  jest.mocked(setCashRescueWait).mockResolvedValue({ok:true,data:{ok:true}});
  await render(<LateRescuePanel booking={{...booking,startsAt:new Date(start*1000).toISOString(),paymentMode:'deposit_plus_cash',depositUsd:0}} reload={jest.fn()}/>);
  await fireEvent.changeText(await screen.findByLabelText('Minutes you can wait'),'12');
  await fireEvent.press(screen.getByText('Update arrival limit'));
  expect(setCashRescueWait).toHaveBeenCalledWith('original',1,2,12);
  await fireEvent.press(await screen.findByText('Show responding Buddies'));
  await fireEvent.press(await screen.findByText(/Maria.*USD 40.00/));
  expect(router.push).toHaveBeenCalledWith(expect.objectContaining({params:expect.objectContaining({
    rescueCash:'1',exactPriceMinor:'4000',exactDigest:'digest',rescueRevision:'2',
  })}));
});

it('keeps a reported pilot delay through a reread and sends an election only on confirmation', async () => {
  const dialog = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  try {
    const pilot = {...booking, quoteVersion:1, startsAt:new Date(Date.now()+600000).toISOString()};
    jest.mocked(getLateRescue).mockResolvedValue({ok:true,data:{outcome:'unreported',revision:0,generation:1,options:[],
      pilot:true,delayEta:new Date(Date.now()+1200000).toISOString()}});
    jest.mocked(changeLateRescue).mockResolvedValue({ok:true,data:{ok:true}});
    const panel=await render(<LateRescuePanel booking={pilot} reload={jest.fn()} />);
    await fireEvent.press(await screen.findByText('Replace delayed Buddy'));
    expect(changeLateRescue).not.toHaveBeenCalled();
    await panel.unmount();
    await render(<LateRescuePanel booking={pilot} reload={jest.fn()} />);
    await fireEvent.press(await screen.findByText('Replace delayed Buddy'));
    const confirm=dialog.mock.calls.at(-1)?.[2]?.find(button=>button.text==='Find a replacement');
    expect(confirm).toBeDefined();
    await act(async()=>{confirm!.onPress?.();});
    expect(changeLateRescue).toHaveBeenCalledWith(pilot.id,'elect',1,0,null);
    expect(changeLateRescue).toHaveBeenCalledTimes(1);
  } finally { dialog.mockRestore(); }
});

it('a poll that gets no answer keeps the delay details, and a refusal takes them away', async () => {
  jest.useFakeTimers();
  try {
    const read = jest.mocked(getLateRescue).mockResolvedValueOnce({ ok: true, data: report });
    await render(<LateRescuePanel booking={booking} reload={jest.fn()} />);
    await act(async () => {});
    expect(screen.getByText('Compare revised offers')).toBeTruthy();
    read.mockResolvedValueOnce({ ok: false, error: 'degraded_unavailable', httpStatus: 503 });
    await act(async () => { await jest.advanceTimersByTimeAsync(15_000); });
    expect(screen.getByText('Compare revised offers')).toBeTruthy();
    expect(screen.getByText('Could not refresh the delay details. Showing the last answer.')).toBeTruthy();
    read.mockResolvedValueOnce({ ok: false, error: 'forbidden', httpStatus: 403 });
    await act(async () => { await jest.advanceTimersByTimeAsync(15_000); });
    expect(screen.queryByText('Compare revised offers')).toBeNull();
    expect(screen.getByText('Delay details could not be loaded.')).toBeTruthy();
  } finally { jest.useRealTimers(); }
});
it('shows nothing of the booking after signing out, although the next read gets no answer', async () => {
  setDiscoveryViewerFromSession('traveler');
  try {
    jest.mocked(getLateRescue).mockResolvedValueOnce({ ok: true, data: report }).mockImplementation(() => new Promise(() => {}));
    await render(<LateRescuePanel booking={booking} reload={jest.fn()} />);
    expect(await screen.findByText('Arrival time unknown')).toBeTruthy();
    await act(async () => { setDiscoveryViewerFromSession(null); });
    expect(screen.queryByText('Arrival time unknown')).toBeNull();
  } finally { _resetDiscoveryViewerScopeForTests(); }
});
