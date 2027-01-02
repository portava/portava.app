/**
 * (rent-a-buddy)/active.tsx — the "Safe Return check-in" switch, and sharing the location.
 *
 * The switch promised a prompt at the end of the session and did not ask for one: it only
 * recorded an "I am OK", and it was off on every visit. Since 2026-12-25 it shows the choice
 * that is stored (the checkout asks for it first) and changes that. What the server does with
 * it is artifacts/api-server/src/test/db/rentBuddyCheckout.db.test.ts.
 *
 * Run: npx jest "app/\(rent-a-buddy\)/__tests__/activeSafeReturnCheckin"
 */
import React from 'react';
import { Alert } from 'react-native';
import { render, fireEvent, waitFor, act, within } from '@testing-library/react-native';

const mockPush = jest.fn();
// NOTE: intentional stub — expo-router is mocked so the screen can mount with a bookingId.
jest.mock('expo-router', () => ({
  router: { push: (...args: unknown[]) => mockPush(...args), back: jest.fn(), replace: jest.fn(), canGoBack: () => true },
  useLocalSearchParams: () => ({ bookingId: 'booking-1' }),
  useFocusEffect: (cb: () => unknown) => { require('react').useEffect(cb, []); },
  useRouter: () => ({ push: jest.fn() }),
}));

jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }),
}));

// NOTE: intentional stub — layout insets are not under test here.
jest.mock('../../../src/hooks/useBottomInset', () => ({
  useStickyBarInset:     () => ({ inset: 100, onBarLayout: () => {} }),
  usePlainBottomInset:   () => 100,
  PlainBottomFiller:     () => null,
  BOTTOM_BREATHING_ROOM: 24,
  useKeyboardVisible:    () => false,
  useBottomInset:        () => 100,
  useLayoverAwareBottomInset: () => 100,
}));

const mockSetCheckIn = jest.fn();
const mockCheckIn = jest.fn();
const mockPhrase = jest.fn();
const mockUnsafe = jest.fn();
const mockExit = jest.fn();
jest.mock('../../../src/services/rentABuddy', () => ({
  ...jest.requireActual('../../../src/services/rentABuddy'),
  getBooking: jest.fn(async () => ({
    ok: true,
    data: { booking: { id: 'booking-1', city: 'Lisbon', status: 'in_progress', buddyDisplayName: 'Ana', hours: 2, viewerIsTraveler: true, safeReturnCheckIn: false } },
  })),
  feelUnsafe: () => mockUnsafe(),
  endBookingEarly: () => mockExit(),
  setSafeReturnCheckIn: (...args: unknown[]) => mockSetCheckIn(...args),
  submitCheckIn: (...args: unknown[]) => mockCheckIn(...args),
  triggerEmergencyPhrase: () => mockPhrase(),
}));

const mockOwner = {isCurrent: jest.fn(() => true)};
const mockActive = jest.fn();
const mockShares = jest.fn();
const mockStart = jest.fn();
let mockLee = 'Lee';
jest.mock('../../../src/services/messagingOwnerRequest.ts', () => ({
  ...jest.requireActual('../../../src/services/messagingOwnerRequest.ts'),
  captureMessagingOwnerRequest: () => mockOwner,
}));
jest.mock('../../../src/services/safeReturn', () => ({
  ...jest.requireActual('../../../src/services/safeReturn'),
  getActiveSession: async () => mockActive() ?? {session:null},
  getSessionContacts: async () => [
    {id:'c', contactName:mockLee, contactUserId:'person', canReceiveLiveLocation:true, shareReceipts:true},
    {id:'b', contactName:'Unlinked', contactUserId:null, canReceiveLiveLocation:true},
  ],
  getSenderShares: async () => mockShares(),
  startLiveShare: (...args: unknown[]) => mockStart(...args),
}));

import ActiveSessionScreen from '../active';
import { getBooking } from '../../../src/services/rentABuddy';

const running = { id: 'booking-1', city: 'Lisbon', status: 'in_progress', hours: 2, viewerIsTraveler: true };
/** What the server says of the booking from now on. */
const stored = (over: object) => jest.mocked(getBooking).mockResolvedValue({ ok: true, data: { booking: { ...running, ...over } } } as never);
const alerts = () => jest.mocked(Alert.alert).mock.calls.map((c) => c.slice(0, 2).join(': '));

async function mountSession() {
  const screen = await render(<ActiveSessionScreen />);
  await waitFor(() => expect(screen.getByText('Safety panel')).toBeTruthy());
  return screen;
}
const theSwitch = (screen: Awaited<ReturnType<typeof mountSession>>) => screen.getByRole('switch', { name: 'Safe Return check-in' });
const turn = (screen: Awaited<ReturnType<typeof mountSession>>, on: boolean) => act(async () => { await fireEvent(theSwitch(screen), 'valueChange', on); });

describe('Safe Return check-in in the session', () => {
  beforeEach(() => {
    mockSetCheckIn.mockReset(); mockCheckIn.mockReset(); mockPhrase.mockReset();
    jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  });
  afterEach(() => { stored({ safeReturnCheckIn: false }); jest.mocked(Alert.alert).mockRestore?.(); });

  it.each([true, false])('shows what is stored (%s), and the words of the checkout', async (on) => {
    stored({ safeReturnCheckIn: on });
    const screen = await mountSession();
    expect(theSwitch(screen).props.value).toBe(on);
    expect(screen.getByText(/we send you a notification that asks if you are all right\. Only you get it/)).toBeTruthy();
  });

  it.each([true, false])('sends the change to %s, and records nothing else', async (on) => {
    stored({ safeReturnCheckIn: !on });
    mockSetCheckIn.mockResolvedValue({ ok: true, data: { ok: true, safeReturnCheckIn: on } });
    const screen = await mountSession();
    await turn(screen, on);
    expect(mockSetCheckIn.mock.calls).toEqual([['booking-1', on]]);
    expect(theSwitch(screen).props.value).toBe(on);
    expect(mockCheckIn).not.toHaveBeenCalled();
    expect(alerts()).toEqual([]);
  });

  it.each([true, false])('a refused change to %s is said, and the switch is back where it was', async (on) => {
    stored({ safeReturnCheckIn: !on });
    mockSetCheckIn.mockResolvedValue({ ok: false, error: 'not_found', httpStatus: 404 });
    const screen = await mountSession();
    await turn(screen, on);
    expect(theSwitch(screen).props.value).toBe(!on);
    expect(alerts()).toEqual([expect.stringMatching(on ? /^Safe Return check-in is not on: / : /^Safe Return check-in is still on: /)]);
  });

  it('without an answer nobody is told that it failed, and the page shows what the server has', async () => {
    stored({ safeReturnCheckIn: false });
    mockSetCheckIn.mockResolvedValue({ ok: false, error: 'no_answer', transportFailed: true });
    const screen = await mountSession();
    stored({ safeReturnCheckIn: true }); // it had arrived
    await turn(screen, true);
    expect(alerts()).toEqual([expect.stringMatching(/^No reply yet: Rumazi did not answer, .*may or may not have been saved/)]);
    await waitFor(() => expect(theSwitch(screen).props.value).toBe(true));
  });

  it.each([true, false])('after an error of the server nobody knows what is stored: it is read again, and that is shown (%s)', async (now) => {
    stored({ safeReturnCheckIn: false });
    mockSetCheckIn.mockResolvedValue({ ok: false, error: 'db_error', httpStatus: 500 });
    const screen = await mountSession();
    stored({ safeReturnCheckIn: now });
    await turn(screen, true);
    expect(alerts()).toEqual([expect.stringMatching(/^The change may not be saved: Something went wrong at Rumazi\./)]);
    expect(theSwitch(screen).props.value).toBe(now);
  });

  it.each([
    ['no answer', { ok: false, error: 'no_answer', transportFailed: true }],
    ['an error of the server', { ok: false, error: 'db_error', httpStatus: 500 }],
  ])('after %s, and while the page cannot be read either, no switch says the old thing: it can be looked up again', async (_what, answer) => {
    stored({ safeReturnCheckIn: false });
    mockSetCheckIn.mockResolvedValue(answer);
    const screen = await mountSession();
    jest.mocked(getBooking).mockResolvedValue({ ok: false, error: 'Network request failed', transportFailed: true } as never);
    await turn(screen, true);
    expect(screen.queryAllByRole('switch')).toHaveLength(0);
    expect(screen.getByText('We do not know whether it is on.')).toBeTruthy();
    stored({ safeReturnCheckIn: true }); // it had arrived
    await act(async () => { await fireEvent.press(screen.getByText('Look again')); });
    expect(theSwitch(screen).props.value).toBe(true);
  });

  it('a read of the page that began before a change does not bring the old choice back', async () => {
    stored({ safeReturnCheckIn: false });
    const screen = await mountSession();
    let late!: () => void;
    jest.mocked(getBooking).mockImplementationOnce(() => new Promise((done) => { late = () => done({ ok: true, data: { booking: { ...running, city: 'Porto', safeReturnCheckIn: false } } } as never); }));
    mockUnsafe.mockResolvedValue({ ok: true }); mockExit.mockResolvedValue({ ok: true });
    await fireEvent.press(screen.getByText('I feel unsafe')); // ends the session, and reads the page again
    await act(async () => { await jest.mocked(Alert.alert).mock.calls.at(-1)?.[2]?.find((button) => button.text === 'Notify safety team')?.onPress?.(); });
    await waitFor(() => expect(late).toBeDefined());
    mockSetCheckIn.mockResolvedValue({ ok: true, data: { ok: true, safeReturnCheckIn: true } });
    await turn(screen, true);
    await act(async () => { late(); });
    expect(screen.getAllByText('Porto').length).toBeGreaterThan(0); // the rest of that read counts
    expect(theSwitch(screen).props.value).toBe(true);
  });

  it('for a session that is over by now it says so, and the switch goes', async () => {
    stored({ safeReturnCheckIn: false });
    mockSetCheckIn.mockResolvedValue({ ok: false, error: 'invalid_transition', httpStatus: 409 });
    const screen = await mountSession();
    stored({ safeReturnCheckIn: false, safeReturnToCome: false });
    await turn(screen, true);
    expect(alerts()).toEqual(['This session is over: We do not ask you about it any more.']);
    expect(screen.queryAllByRole('switch')).toHaveLength(0);
  });

  it('after an early end the switch stays for as long as the question can come', async () => {
    stored({ status: 'completed', safeReturnCheckIn: true, safeReturnToCome: true });
    mockSetCheckIn.mockResolvedValue({ ok: true, data: { ok: true, safeReturnCheckIn: false } });
    const screen = await mountSession();
    await turn(screen, false);
    expect(mockSetCheckIn.mock.calls).toEqual([['booking-1', false]]);
    expect(theSwitch(screen).props.value).toBe(false);
  });

  it('a choice that could not be read is not shown as off', async () => {
    stored({});
    const screen = await mountSession();
    expect(screen.queryAllByRole('switch')).toHaveLength(0);
    expect(screen.getByText('We do not know whether it is on.')).toBeTruthy();
  });

  it.each([
    ['the Buddy', { viewerIsTraveler: false }],
    ['a session that is over', { status: 'completed', safeReturnCheckIn: true }],
    ['a session about which no question will come', { safeReturnCheckIn: true, safeReturnToCome: false }],
  ])('%s has no such switch', async (_who, over) => {
    stored(over);
    const screen = await mountSession();
    expect(screen.queryByText('Safe Return check-in')).toBeNull();
    expect(screen.queryByRole('switch')).toBeNull();
  });

  it.each([
    ['switched on', { ok: true, data: { ok: true, safeReturnCheckIn: true } }, true, /^Check-in recorded: Safe Return check-in is on/],
    ['not stored', { ok: false, error: 'db_error', httpStatus: 500 }, false, /^Check-in recorded: We could not make sure that Safe Return check-in is on/],
  ])('"Start Safe Return" after the emergency phrase records the call and is called on only when it is: %s', async (_what, answer, on, said) => {
    mockPhrase.mockResolvedValue({ ok: true, data: { prompt: 'Are you okay?', options: [{ id: 'safe_return', label: 'Start Safe Return' }] } });
    mockCheckIn.mockResolvedValue({ ok: true, data: {} });
    mockSetCheckIn.mockResolvedValue(answer);
    const screen = await mountSession();
    await fireEvent.press(screen.getByTestId('active-emergency-phrase'));
    await fireEvent.press(await screen.findByText('Start Safe Return'));
    await waitFor(() => expect(alerts()).toEqual([expect.stringMatching(said)]));
    expect(mockCheckIn.mock.calls).toEqual([['booking-1', 'start_safe_return', 'Lisbon']]);
    expect(theSwitch(screen).props.value).toBe(on);
  });
});

it('names the place where the two meet, and the city only when no place is known', async () => {
  stored({ meetingPlace: 'Rossio, by the fountain' });
  const screen = await mountSession();
  expect(screen.getByText('Rossio, by the fountain')).toBeTruthy();
  await screen.unmount();
  stored({});
  expect((await mountSession()).getByText('Lisbon')).toBeTruthy(); // only the place says it now
});

describe('Buddy live location', () => {
  beforeEach(() => {
    jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    mockOwner.isCurrent.mockReturnValue(true);
    mockActive.mockReturnValue({session:{id:'session', liveShareEnabled:true}});
    mockShares.mockReset().mockReturnValue({shares:[], next:null});
    mockStart.mockReset().mockResolvedValue({ok:false, error:'start_unconfirmed'});
  });
  afterEach(() => jest.restoreAllMocks());

  async function openPicker() {
    const screen = await mountSession();
    await waitFor(() => expect(mockShares).toHaveBeenCalledTimes(1));
    await fireEvent.press(screen.getByLabelText('Choose trusted contact'));
    const contact = await screen.findByText(mockLee);
    expect(screen.queryByText('Unlinked')).toBeNull();
    return contact;
  }

  it('a contact saved under their @handle has the letter of the handle in the circle, not "@" (291)', async () => {
    mockLee = '@lab_ana';
    try {
      const row = within((await openPicker()).parent!.parent!); // the name stands beside the circle, in a column of its own
      expect(row.getByText('L')).toBeTruthy();
      expect(row.queryByText('@')).toBeNull();
    } finally { mockLee = 'Lee'; }
  });

  it('binds the reviewed person and rereads shares after a lost reply without resending', async () => {
    await fireEvent.press(await openPicker());
    await waitFor(() => expect(mockShares).toHaveBeenCalledTimes(2));
    expect(mockStart).toHaveBeenCalledTimes(1);
    expect(mockStart).toHaveBeenCalledWith('session', {
      recipientContactId:'c', reviewedRecipientUserId:'person', durationMinutes:60, receipt:true,
    }, expect.objectContaining({owner:mockOwner}));
    expect(Alert.alert).toHaveBeenCalledWith('Sharing not confirmed', expect.stringContaining('may be active'));
  });

  it('a missing receipt asks for review without issuing a replacement', async () => {
    mockStart.mockResolvedValueOnce({ok:false, error:'share_changed'});
    await fireEvent.press(await openPicker());
    await waitFor(() => expect(mockShares).toHaveBeenCalledTimes(2));
    expect(mockStart).toHaveBeenCalledTimes(1);
    expect(Alert.alert).toHaveBeenCalledWith('Check your shares', expect.stringContaining('before starting a new share'));
  });

  it('a choice that started nothing is not told as possibly active', async () => {
    mockStart.mockResolvedValueOnce({ok:false, error:'not_started'});
    await fireEvent.press(await openPicker());
    await waitFor(() => expect(mockShares).toHaveBeenCalledTimes(2));
    const [title, text] = jest.mocked(Alert.alert).mock.calls.at(-1)!;
    expect(title).toBe('Sharing did not start');
    expect(text).not.toMatch(/may (already )?be active/);
  });

  it('without a Safe Return timer that shares, it says so and leads to the start of one', async () => {
    mockActive.mockReturnValue({session:{id:'session', liveShareEnabled:false}});
    const screen = await mountSession();
    await fireEvent.press(screen.getByLabelText('Choose trusted contact'));
    await waitFor(() => expect(Alert.alert).toHaveBeenCalledWith('Safe Return required', expect.stringContaining('“Share my approximate area”'), expect.any(Array)));
    expect(mockPush).not.toHaveBeenCalled();
    jest.mocked(Alert.alert).mock.calls.at(-1)![2]!.find((button) => button.text === 'Start Safe Return')!.onPress!();
    // `setup=1` opens the form at once. Without it the page has a start button only while the history is empty.
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/safety-history', params: { setup: '1' } });
  });

  it('drops a selection when the account changed while the picker was open', async () => {
    const contact = await openPicker();
    mockOwner.isCurrent.mockReturnValue(false);
    await fireEvent.press(contact);
    expect(mockStart).not.toHaveBeenCalled();
  });
});

it.each([
  [true, false, 'The session may still be open', /^Our safety team has your alert\. We could not make sure that it ended/],
  [false, true, 'The session has ended', /^Our safety team did not get your alert\. If you are in danger/],
  [true, true, 'The session has ended', /^Our safety team has your alert\. If you are in danger/],
  [false, false, 'The session may still be open', /^Our safety team did not get your alert\. We could not make sure that it ended/],
] as const)('reports the alert (%s) and the end of the session (%s) independently', async (alerted, ended, title, said) => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  try {
    mockUnsafe.mockResolvedValue({ok:alerted});
    mockExit.mockResolvedValue({ok:ended});
    const screen = await mountSession();
    await fireEvent.press(screen.getByText('I feel unsafe'));
    const notify = alert.mock.calls.at(-1)?.[2]?.find(button => button.text === 'Notify safety team');
    await act(async () => { await notify?.onPress?.(); });
    await waitFor(() => expect(alert).toHaveBeenLastCalledWith(title, expect.stringMatching(said), expect.any(Array)));
    expect(alert.mock.calls.map(call => call[0])).toEqual(['Are you feeling unsafe?', alerted ? 'Safety team notified' : 'Could not notify', title]);
  } finally { alert.mockRestore(); }
});

it('after an end the session is read again, so the page does not offer to end it once more', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  try {
    mockUnsafe.mockResolvedValue({ok:true});
    mockExit.mockResolvedValue({ok:true});
    const screen = await mountSession();
    const reads = jest.mocked(getBooking).mock.calls.length;
    jest.mocked(getBooking).mockResolvedValueOnce({ok: true, data: {booking: {id: 'booking-1', city: 'Lisbon', status: 'completed', hours: 2}}} as never);
    await fireEvent.press(screen.getByText('I feel unsafe'));
    expect(alert.mock.calls.at(-1)?.[1]).toContain('and end the session');
    await act(async () => { await alert.mock.calls.at(-1)?.[2]?.find(button => button.text === 'Notify safety team')?.onPress?.(); });
    await waitFor(() => expect(getBooking).toHaveBeenCalledTimes(reads + 1));
    await fireEvent.press(screen.getByText('I feel unsafe'));
    expect(alert.mock.calls.at(-1)?.[0]).toBe('Are you feeling unsafe?');
    expect(alert.mock.calls.at(-1)?.[1]).not.toContain('and end the session');
  } finally { alert.mockRestore(); }
});
