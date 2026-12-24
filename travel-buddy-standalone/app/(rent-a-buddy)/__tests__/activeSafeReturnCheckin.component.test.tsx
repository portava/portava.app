/**
 * (rent-a-buddy)/active.tsx — the Safe Return switch's check-in.
 *
 * THE DEFECT (found by another lane, fixed in lane tm-followups). The switch
 * sent `checkinType: 'safe_return_enabled'`, which is not a label of the
 * `rent_buddy_checkin_type` enum (0047 + 0113 — read from the migrations
 * below, not re-typed), so the insert was refused; and the call ended in
 * `.catch(() => {})`, so the traveller saw the switch ON over a check-in that
 * never landed.
 *
 * THE FIX. It sends `check_ok` with `response: 'ok'` — the enum's "I am OK"
 * value, which is what the switch's own comment says it records. It does NOT
 * send `start_safe_return`: the check-in route counts that as a DISTRESS
 * signal and opens a safety event against the other party, which a routine
 * opt-in must never do. A refused check-in turns the switch back OFF and says
 * so.
 *
 * Run: npx jest "app/\(rent-a-buddy\)/__tests__/activeSafeReturnCheckin"
 */
import React from 'react';
import { readFileSync } from 'fs';
import { join } from 'path';
import { Alert } from 'react-native';
import { render, fireEvent, waitFor, act } from '@testing-library/react-native';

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

const mockSafetyCheckin = jest.fn();
const mockUnsafe = jest.fn();
const mockExit = jest.fn();
jest.mock('../../../src/services/rentABuddy', () => ({
  ...jest.requireActual('../../../src/services/rentABuddy'),
  getBooking: jest.fn(async () => ({
    ok: true,
    data: { booking: { id: 'booking-1', city: 'Lisbon', status: 'in_progress', buddyDisplayName: 'Ana', hours: 2 } },
  })),
  feelUnsafe: () => mockUnsafe(),
  endBookingEarly: () => mockExit(),
  safetyCheckin: (...args: unknown[]) => mockSafetyCheckin(...args),
}));

const mockOwner = {isCurrent: jest.fn(() => true)};
const mockActive = jest.fn();
const mockShares = jest.fn();
const mockStart = jest.fn();
jest.mock('../../../src/services/messagingOwnerRequest.ts', () => ({
  ...jest.requireActual('../../../src/services/messagingOwnerRequest.ts'),
  captureMessagingOwnerRequest: () => mockOwner,
}));
jest.mock('../../../src/services/safeReturn', () => ({
  ...jest.requireActual('../../../src/services/safeReturn'),
  getActiveSession: async () => mockActive() ?? {session:null},
  getSessionContacts: async () => [
    {id:'c', contactName:'Lee', contactUserId:'person', canReceiveLiveLocation:true},
    {id:'b', contactName:'Unlinked', contactUserId:null, canReceiveLiveLocation:true},
  ],
  getSenderShares: async () => mockShares(),
  startLiveShare: (...args: unknown[]) => mockStart(...args),
}));

import ActiveSessionScreen from '../active';
import { getBooking } from '../../../src/services/rentABuddy';

/** The enum's labels, read from the migrations that define and extend it. */
function checkinTypeLabels(): string[] {
  const dir = join(__dirname, '../../../../artifacts/api-server/migrations');
  const base = readFileSync(join(dir, '0047_rent_buddy.sql'), 'utf8');
  const create = /CREATE TYPE rent_buddy_checkin_type AS ENUM \(([^)]*)\)/.exec(base);
  const labels = [...(create?.[1] ?? '').matchAll(/'([^']+)'/g)].map((m) => m[1]!);
  const added = readFileSync(join(dir, '0113_rent_buddy_lifecycle_fixes.sql'), 'utf8');
  for (const m of added.matchAll(/ALTER TYPE rent_buddy_checkin_type ADD VALUE IF NOT EXISTS '([^']+)'/g)) labels.push(m[1]!);
  return labels;
}

/** The host switch's current value (RN renders `value` on the host element). */
function screenSwitchValue(el: { props: Record<string, unknown> }): unknown {
  return el.props.value;
}

async function mountAndFindSafeReturnSwitch() {
  const screen = await render(<ActiveSessionScreen />);
  await waitFor(() => expect(screen.getByText('Safe Return check-in')).toBeTruthy());
  // The Safe Return switch is the first Switch in the safety panel.
  const sw = screen.getAllByRole('switch')[0]!;
  return { screen, sw };
}

describe('active.tsx — Safe Return check-in', () => {
  beforeEach(() => {
    mockSafetyCheckin.mockReset();
    jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  });
  afterEach(() => jest.restoreAllMocks());

  it('the enum reader sees the fourteen labels (control)', () => {
    const labels = checkinTypeLabels();
    expect(labels).toContain('check_ok');
    expect(labels).toContain('start_safe_return');
    expect(labels).toHaveLength(14);
  });

  it('sends a check-in type the database accepts — the "I am OK" value, not a distress one', async () => {
    mockSafetyCheckin.mockResolvedValue({ ok: true, data: { ok: true } });
    const { sw } = await mountAndFindSafeReturnSwitch();
    await act(async () => { await fireEvent(sw, 'valueChange', true); });
    expect(mockSafetyCheckin).toHaveBeenCalledTimes(1);
    const [bookingId, payload] = mockSafetyCheckin.mock.calls[0]!;
    expect(bookingId).toBe('booking-1');
    expect(checkinTypeLabels()).toContain(payload.checkinType);
    expect(payload).toEqual({ checkinType: 'check_ok', response: 'ok' });
    expect(Alert.alert).not.toHaveBeenCalled();
    expect(screenSwitchValue(sw)).toBe(true);
  });

  it('a refused check-in turns the switch back off and says so', async () => {
    mockSafetyCheckin.mockResolvedValue({ ok: false, error: 'db_error' });
    const { screen } = await mountAndFindSafeReturnSwitch();
    await act(async () => { await fireEvent(screen.getAllByRole('switch')[0]!, 'valueChange', true); });
    await waitFor(() => expect(Alert.alert).toHaveBeenCalledTimes(1));
    expect(screenSwitchValue(screen.getAllByRole('switch')[0]!)).toBe(false);
  });

  it('a thrown request (network) is a failure too, not silence', async () => {
    mockSafetyCheckin.mockRejectedValue(new Error('Network request failed'));
    const { screen } = await mountAndFindSafeReturnSwitch();
    await act(async () => { await fireEvent(screen.getAllByRole('switch')[0]!, 'valueChange', true); });
    await waitFor(() => expect(Alert.alert).toHaveBeenCalledTimes(1));
    expect(screenSwitchValue(screen.getAllByRole('switch')[0]!)).toBe(false);
  });

  it('without an answer nobody is told that the check-in was not recorded', async () => {
    mockSafetyCheckin.mockResolvedValue({ ok: false, error: 'no_answer', transportFailed: true });
    const { screen } = await mountAndFindSafeReturnSwitch();
    await act(async () => { await fireEvent(screen.getAllByRole('switch')[0]!, 'valueChange', true); });
    expect(jest.mocked(Alert.alert).mock.calls[0]!.slice(0, 2)).toEqual(['No reply yet', expect.stringMatching(/may or may not have been recorded/)]);
  });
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
    const {screen} = await mountAndFindSafeReturnSwitch();
    await waitFor(() => expect(mockShares).toHaveBeenCalledTimes(1));
    await fireEvent.press(screen.getByLabelText('Choose trusted contact'));
    const contact = await screen.findByText('Lee');
    expect(screen.queryByText('Unlinked')).toBeNull();
    return contact;
  }

  it('binds the reviewed person and rereads shares after a lost reply without resending', async () => {
    await fireEvent.press(await openPicker());
    await waitFor(() => expect(mockShares).toHaveBeenCalledTimes(2));
    expect(mockStart).toHaveBeenCalledTimes(1);
    expect(mockStart).toHaveBeenCalledWith('session', {
      recipientContactId:'c', reviewedRecipientUserId:'person', durationMinutes:60,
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
    const {screen} = await mountAndFindSafeReturnSwitch();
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
    const {screen} = await mountAndFindSafeReturnSwitch();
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
    const {screen} = await mountAndFindSafeReturnSwitch();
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
