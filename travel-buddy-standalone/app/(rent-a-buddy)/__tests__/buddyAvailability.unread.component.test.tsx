/**
 * The Buddy's own calendar. Saving sends eight weeks and all settings, so a page that could not
 * read them must not offer an empty form: "Save availability" would switch every day off and
 * remove the vacation.
 */
import React from 'react';
import { Alert } from 'react-native';
import { fireEvent, render, screen } from '@testing-library/react-native';

jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('../../../src/services/rentABuddy', () => ({
  ...jest.requireActual('../../../src/services/rentABuddy'),
  getDashboardAvailability: jest.fn(),
  setDashboardAvailability: jest.fn(),
  setAvailabilitySettings: jest.fn(),
}));
import { getDashboardAvailability, setAvailabilitySettings, setDashboardAvailability } from '../../../src/services/rentABuddy';
import BuddyAvailabilityScreen from '../buddy-dashboard/availability';

const read = jest.mocked(getDashboardAvailability);
const settings = { availableNow: true, minNoticeHours: 4, bufferMinutes: 60, maxBookingsPerDay: 2, blockedFrom: '2027-02-01', blockedTo: '2027-02-08' };

beforeEach(() => {
  read.mockReset();
  jest.mocked(setDashboardAvailability).mockReset().mockResolvedValue({ ok: true, data: { ok: true } } as never);
  jest.mocked(setAvailabilitySettings).mockReset().mockResolvedValue({ ok: true, data: { ok: true } } as never);
});

it('offers no form and no Save for a calendar that could not be read; read again, it saves what is stored', async () => {
  read.mockResolvedValueOnce({ ok: false, error: 'db_error' } as never).mockResolvedValueOnce({ ok: true, data: { availability: [], settings } } as never);
  await render(<BuddyAvailabilityScreen />);
  expect(await screen.findByText("Couldn't load your availability")).toBeTruthy();
  expect(screen.getByText('Availability')).toBeTruthy(); // the head with the way back stays
  expect(screen.queryByText('Save availability')).toBeNull();
  expect(screen.queryByText('Weekly schedule')).toBeNull();

  await fireEvent.press(screen.getByText('Try again'));
  expect(await screen.findByText('Weekly schedule')).toBeTruthy();
  expect(read).toHaveBeenCalledTimes(2);
  expect(setAvailabilitySettings).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByText('Save availability'));
  expect(jest.mocked(setAvailabilitySettings).mock.calls).toEqual([[{ ...settings, availableNow: undefined }]]); // "Available right now" was not changed, so it is not sent
});

/** A server that keeps the switch: `lost` stores it and loses the reply, `refused` stores nothing. */
async function openWith(availableNow: boolean) {
  const server = { on: availableNow, asked: [] as (boolean | undefined)[], next: 'answers' as 'answers' | 'lost' | 'refused' };
  read.mockResolvedValue({ ok: true, data: { availability: [], settings: { ...settings, availableNow } } } as never);
  jest.mocked(setAvailabilitySettings).mockImplementation((async (sent: { availableNow?: boolean }) => {
    server.asked.push(sent.availableNow);
    const now = server.next; server.next = 'answers';
    if (now !== 'refused' && sent.availableNow !== undefined) server.on = sent.availableNow;
    return now === 'answers' ? { ok: true, data: { ok: true } } : { ok: false, error: now === 'lost' ? 'no_answer' : 'db_error' };
  }) as never);
  await render(<BuddyAvailabilityScreen />);
  const now = await screen.findByLabelText('Available Right Now');
  return { server, save: async (on: boolean) => { await fireEvent(now, 'valueChange', on); await fireEvent.press(screen.getByText('Save availability')); } };
}

it.each([true, false])('"Available right now" is sent when it was changed, here from %s, and only then', async (availableNow) => {
  const { server, save } = await openWith(availableNow);
  await save(availableNow);
  await save(!availableNow);
  await save(!availableNow); // saved a moment ago: not sent again
  await save(availableNow);
  expect(server.asked).toEqual([undefined, !availableNow, undefined, availableNow]);
  expect(server.on).toBe(availableNow);
});

it('a chosen time that ended while the page was open: the switch shows it, the person is told, and it can be turned on again', async () => {
  const said = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const { server, save } = await openWith(true);
  const answers = jest.mocked(setAvailabilitySettings);
  answers.mockImplementationOnce((async (sent: { availableNow?: boolean }) => { server.asked.push(sent.availableNow); server.on = false; return { ok: true, data: { ok: true, availableNow: false } }; }) as never);
  await save(true);
  expect(screen.getByLabelText('Available Right Now').props.value).toBe(false);
  expect(said.mock.calls.at(-1)!.slice(0, 2)).toEqual(['Saved', expect.stringMatching(/is over, so travelers no longer see you/)]);
  await save(true);
  expect(server.asked).toEqual([undefined, true]);
  expect(server.on).toBe(true);
  expect(said.mock.calls.at(-1)!.slice(0, 2)).toEqual(['Saved', 'Your availability has been updated.']);
  said.mockRestore();
});

it.each([
  ['the weekly days were not saved', 'answers', 'db_error'],
  ['the reply was lost', 'lost', null],
  ['it was refused', 'refused', null],
] as const)('changed back after %s, the switch is stored as it is shown', async (_, next, days) => {
  const { server, save } = await openWith(false);
  if (days) jest.mocked(setDashboardAvailability).mockResolvedValueOnce({ ok: false, error: days } as never);
  server.next = next;
  await save(true);
  await save(false);
  expect(server.asked).toEqual([true, false]);
  expect(server.on).toBe(false);
});

it.each([
  ['payout_setup_required', /can't book you yet, because your payouts aren't set up.*weekly times were saved.*the switch is off again, so save once more/s, false],
  ['payout_status_unavailable', /couldn't check whether your payouts are set up.*weekly times were saved.*save again/s, true],
] as const)('switched on without payouts (%s): the person hears why and what was saved, and names no page that is not there', async (error, words, still) => {
  const said = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const { server, save } = await openWith(false), answers = jest.mocked(setAvailabilitySettings), usual = answers.getMockImplementation()!;
  answers.mockImplementation((async (sent: { availableNow?: boolean }) => (sent.availableNow ? (server.asked.push(true), { ok: false, error, httpStatus: 403 }) : usual(sent as never))) as never);
  await save(true);
  const [title, text] = said.mock.calls.at(-1)!;
  expect(title).toBe('Not switched on');
  expect(text).toMatch(words);
  expect(text).not.toMatch(/_|tap|open the/i);
  expect(screen.getByLabelText('Available Right Now').props.value).toBe(still);
  if (!still) { // the page can be saved now
    await fireEvent.press(screen.getByText('Save availability'));
    expect(server.asked).toEqual([true, false]);
    expect(said.mock.calls.at(-1)!.slice(0, 2)).toEqual(['Saved', 'Your availability has been updated.']);
  }
  expect(server.on).toBe(false);
  said.mockRestore();
});

it.each([
  ['unauthenticated', 'Could not check your sign-in, so nothing was changed. Please try again.'],
  ['feature_disabled', "Rent a Buddy isn't available yet. We'll open bookings once it's ready."],
  ['db_error', 'Please try again.'],
])('says why the calendar could not be read: %s', async (error, words) => {
  read.mockResolvedValueOnce({ ok: false, error } as never);
  await render(<BuddyAvailabilityScreen />);
  expect(await screen.findByText("Couldn't load your availability")).toBeTruthy();
  expect(screen.getByText(words)).toBeTruthy();
});
