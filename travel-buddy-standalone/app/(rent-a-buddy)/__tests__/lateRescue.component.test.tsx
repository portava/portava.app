import React from 'react';
import { Alert } from 'react-native';
import { act, render, screen, fireEvent } from '@testing-library/react-native';
import { router } from 'expo-router';
import { LateRescuePanel } from '../../../src/components/rentabuddy/LateRescuePanel';
import {
  getLateRescue,
  changeLateRescue,
  setCashRescueWait,
  verifyRescueMeetup,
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
  verifyRescueMeetup: jest.fn(),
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

const NO_ANSWER = { ok: false as const, error: 'network_error', transportFailed: true };
const MAYBE = /Portava did not answer, so the change may or may not have been made/;
const waiting = { ...report, arrivalBy: report.finish, meetup: { available: true, seconds: 3600, totalMinor: 4000 } };
const confirmed = (label: string) => jest.mocked(Alert.alert).mock.calls.at(-1)![2]!.find((button) => button.text === label)!.onPress!;

describe('what an action of the delay panel says, and that it locks nothing', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    jest.mocked(getLateRescue).mockReset().mockResolvedValue({ ok: true, data: waiting });
    jest.mocked(changeLateRescue).mockReset(); jest.mocked(setCashRescueWait).mockReset(); jest.mocked(verifyRescueMeetup).mockReset();
  });
  afterEach(() => { jest.mocked(Alert.alert).mockRestore(); jest.useRealTimers(); });
  const later = async (ms: number) => { await act(async () => { await jest.advanceTimersByTimeAsync(ms); }); };
  const disabled = (label: string) => screen.getByRole('button', { name: label }).props.accessibilityState?.disabled === true;
  async function open(over: Partial<BuddyBooking> = {}) {
    const reload = jest.fn(async () => {});
    await render(<LateRescuePanel booking={{ ...booking, ...over }} reload={reload} />);
    await later(0);
    return reload;
  }

  it.each([
    ['traveler closes', true, changeLateRescue, async () => { await fireEvent.press(screen.getByText('Close unstarted appointment')); await act(async () => { confirmed('Close appointment')(); }); }],
    ['traveler sets the return', true, changeLateRescue, async () => { await fireEvent.changeText(screen.getByLabelText('Minutes until required return'), '5'); await fireEvent.press(screen.getByText('Set earlier return')); }],
    ['traveler sets the arrival limit', true, setCashRescueWait, async () => { await fireEvent.changeText(screen.getByLabelText('Minutes you can wait'), '12'); await fireEvent.press(screen.getByText('Update arrival limit')); }],
    ['Buddy reports', false, changeLateRescue, async () => { await fireEvent.press(screen.getByText('Report updated arrival')); }],
    ['a device is prepared', true, verifyRescueMeetup, async () => { await fireEvent.press(screen.getByText('Prepare this device for meetup')); }],
    ['Buddy enters the code', false, verifyRescueMeetup, async () => { await fireEvent.press(screen.getByText('Agree and start service')); }],
  ])('without an answer the change may have been made, it is read again and not sent again: %s', async (_what, viewerIsTraveler, sends, press) => {
    let give!: (value: typeof NO_ANSWER) => void;
    jest.mocked(sends as typeof changeLateRescue).mockImplementation(() => new Promise((resolve) => { give = resolve; }));
    const reload = await open({ viewerIsTraveler });
    await press();
    expect(disabled('Refresh delay details')).toBe(true);
    const reads = jest.mocked(getLateRescue).mock.calls.length;
    jest.mocked(getLateRescue).mockResolvedValue(NO_ANSWER);
    await act(async () => { give(NO_ANSWER); });
    expect(screen.getByText(MAYBE)).toHaveTextContent(/Refresh the delay details/);
    expect(jest.mocked(getLateRescue).mock.calls.length).toBe(reads + 1);
    expect(disabled('Refresh delay details')).toBe(false);
    jest.mocked(getLateRescue).mockResolvedValue({ ok: true, data: waiting });
    await later(15_000);
    expect(screen.getByText(MAYBE)).toHaveTextContent(/were read after that/);
    expect(sends).toHaveBeenCalledTimes(1);
    expect(reload).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByText('Refresh delay details'));
    await later(0);
    expect(screen.queryByText(MAYBE)).toBeNull();
  });

  it('a double tap sends an action once', async () => {
    jest.mocked(changeLateRescue).mockImplementation(() => new Promise(() => {}));
    await open({ viewerIsTraveler: false });
    const button = screen.getByText('Report updated arrival');
    await act(async () => { fireEvent.press(button); fireEvent.press(button); }); // both before the screen is drawn again
    expect(changeLateRescue).toHaveBeenCalledTimes(1);
  });

  it('when the details show that it was done, the booking is read again, and a booking that does not answer locks nothing', async () => {
    jest.mocked(changeLateRescue).mockResolvedValue(NO_ANSWER);
    const reload = await open();
    reload.mockImplementation(() => new Promise(() => {}));
    jest.mocked(getLateRescue).mockResolvedValue({ ok: true, data: { ...waiting, outcome: 'closed' } });
    await fireEvent.press(screen.getByText('Close unstarted appointment'));
    await act(async () => { confirmed('Close appointment')(); });
    expect(screen.getByText(/This unstarted appointment was closed/)).toBeTruthy();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(disabled('Refresh delay details')).toBe(false);
  });

  it.each([
    ['the meetup is verified', { ...waiting, outcome: 'met' as const, meetup: { ...waiting.meetup, verifiedAt: new Date().toISOString() } }, false, async () => { await fireEvent.press(screen.getByText('Agree and start service')); }, verifyRescueMeetup],
    ['the appointment is closed', { ...waiting, outcome: 'closed' as const }, true, async () => { await fireEvent.press(screen.getByText('Close unstarted appointment')); await act(async () => { confirmed('Close appointment')(); }); }, changeLateRescue],
    ['only the revision has moved', { ...waiting, revision: waiting.revision + 1 }, false, async () => { await fireEvent.press(screen.getByText('Report updated arrival')); }, changeLateRescue],
  ])('the booking is read again once when a later answer shows that an unanswered action was done: %s', async (_what, after, viewerIsTraveler, press, sends) => {
    jest.mocked(sends as typeof changeLateRescue).mockResolvedValue(NO_ANSWER);
    const reload = await open({ viewerIsTraveler });
    jest.mocked(getLateRescue).mockResolvedValue(NO_ANSWER); // the first read after it gets no answer either
    await press();
    await later(0);
    expect(screen.getByText(MAYBE)).toBeTruthy();
    expect(reload).not.toHaveBeenCalled();
    jest.mocked(getLateRescue).mockResolvedValue({ ok: true, data: after });
    await later(15_000);
    expect(reload).toHaveBeenCalledTimes(1);
    await later(60_000);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('a success after an unanswered action reads the booking again once, also when that action alone would not', async () => {
    jest.mocked(setCashRescueWait).mockResolvedValueOnce(NO_ANSWER).mockResolvedValue({ ok: true, data: { ok: true } });
    const reload = await open();
    jest.mocked(getLateRescue).mockResolvedValue(NO_ANSWER);
    await fireEvent.changeText(screen.getByLabelText('Minutes you can wait'), '12');
    await fireEvent.press(screen.getByText('Update arrival limit'));
    await later(0);
    expect(reload).not.toHaveBeenCalled();
    jest.mocked(getLateRescue).mockResolvedValue({ ok: true, data: { ...waiting, revision: waiting.revision + 1 } });
    await fireEvent.press(screen.getByText('Update arrival limit'));
    await later(30_000);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('without a sign-in to check nothing was changed, and that is what it says', async () => {
    jest.mocked(changeLateRescue).mockResolvedValue({ ok: false, error: 'unauthenticated', transportFailed: true });
    await open({ viewerIsTraveler: false });
    await fireEvent.press(screen.getByText('Report updated arrival'));
    await later(0);
    expect(screen.getByText('Could not check your sign-in, so nothing was changed. Please try again.')).toBeTruthy();
    expect(screen.queryByText(MAYBE)).toBeNull();
  });

  it('a refused arrival limit stays on screen after the read that follows and after the next poll, until something new is asked', async () => {
    jest.mocked(setCashRescueWait).mockResolvedValue({ ok: false, error: 'rescue_changed', httpStatus: 409 });
    await open();
    await fireEvent.changeText(screen.getByLabelText('Minutes you can wait'), '12');
    await fireEvent.press(screen.getByText('Update arrival limit'));
    await later(0);
    expect(screen.getByText('The search changed. Review the current deadline.')).toBeTruthy();
    await later(15_000);
    expect(screen.getByText('The search changed. Review the current deadline.')).toBeTruthy();
    jest.mocked(setCashRescueWait).mockResolvedValue({ ok: true, data: { ok: true } });
    await fireEvent.press(screen.getByText('Update arrival limit'));
    await later(0);
    expect(screen.queryByText('The search changed. Review the current deadline.')).toBeNull();
  });
});
