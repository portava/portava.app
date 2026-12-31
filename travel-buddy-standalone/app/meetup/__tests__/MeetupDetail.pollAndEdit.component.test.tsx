/**
 * Meetup detail — the quiet poll and the edit form, when somebody else edits too.
 *
 * The poll used to take the RIGHTS from the server's answer and drop its text,
 * so an organizer could be given Edit on a form filled from an old copy, and
 * Save sent every field: the creator's last change was silently undone.
 *
 * It runs away from UTC: a meetup's hour is the one its people chose, and the
 * server answers it marked as UTC (src/lib/meetupTime.ts).
 *
 * @jest-environment ./src/jest.timeZoneEnv.js
 */
import React from 'react';
import { Alert, AppState, Platform } from 'react-native';
import { render, screen, act, fireEvent, waitFor, cleanup } from '@testing-library/react-native';

const mockOpenPicker = jest.fn();

// ── Safe-area ─────────────────────────────────────────────────────────────────
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }),
}));

// ── expo-router ───────────────────────────────────────────────────────────────
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn(), back: jest.fn() },
  useLocalSearchParams: () => ({ id: 'm1' }),
  useFocusEffect: (cb: () => (() => void) | void) => {
    const React = require('react');
    React.useEffect(() => {
      const cleanup = cb();
      return typeof cleanup === 'function' ? cleanup : undefined;
    }, []);
  },
}));

// ── Nav-bar collapse ──────────────────────────────────────────────────────────
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/hooks/useNavBarCollapse', () => ({
  useNavBarScrollHandler: () => () => {},
  NavBarFiller: () => null,
  NAV_BAR_FILLER_HEIGHT: 96,
}));

// ── Session ───────────────────────────────────────────────────────────────────
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/context/SessionContext', () => ({
  useSession: () => ({ userId: 'viewer-meetup-tb', isAuthed: true }),
}));

// ── PlanPickerController ──────────────────────────────────────────────────────
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/PlanPickerController', () => ({
  usePlanPicker: () => ({
    open: mockOpenPicker,
    isAdded: () => false,
  }),
}));

// ── RichText ─────────────────────────────────────────────────────────────────
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/RichText', () => ({
  RichText: ({ text }: any) => {
    const { Text } = require('react-native');
    return <Text>{text}</Text>;
  },
}));

// ── DateTimePickerField ───────────────────────────────────────────────────────
// NOTE: a press stands in for the native picker, which has no test renderer.
jest.mock('../../../src/components/DateTimePickerField', () => ({
  DatePickerField: ({ mode, onChange, onClear }: any) => {
    const { Text } = require('react-native');
    if (mode !== 'time') return <Text onPress={() => onChange(new Date(2031, 4, 12))}>pick 12 May</Text>;
    return <><Text onPress={() => onChange(new Date(2031, 0, 1, 19, 30))}>pick 19:30</Text><Text onPress={onClear}>clear time</Text></>;
  },
}));

// ── Calendar service ──────────────────────────────────────────────────────────
// NOTE: exhaustive for this screen — each case sets the zone and what the calendar answers.
jest.mock('../../../src/services/calendar', () => ({
  addMeetupToCalendar: jest.fn(), readMeetupZone: jest.fn(), phoneZone: () => 'America/Los_Angeles',
}));

// NOTE: exhaustive for this screen — each case sets what the server answers.
jest.mock('../../../src/services/meetups', () => ({
  getMeetup: jest.fn(), rsvpMeetup: jest.fn(), voteTimeOption: jest.fn(),
  confirmTime: jest.fn(), cancelMeetup: jest.fn(), updateMeetup: jest.fn(),
}));

// NOTE: the card calls onInvited, which is the screen's poll: a press runs one poll.
jest.mock('../../../src/components/meetups/MeetupInviteMoreCard.tsx', () => {
  const { Text } = require('react-native');
  return { MeetupInviteMoreCard: ({ onInvited }: any) => <Text onPress={() => { void onInvited(); }}>run poll</Text> };
});

import { cancelMeetup, confirmTime, getMeetup, rsvpMeetup, updateMeetup, voteTimeOption } from '../../../src/services/meetups';
import { addMeetupToCalendar, readMeetupZone } from '../../../src/services/calendar';
import { router } from 'expo-router';
import MeetupScreen from '../[id].tsx';

const mockGet = getMeetup as jest.Mock;
const mockRsvp = rsvpMeetup as jest.Mock;
const mockVote = voteTimeOption as jest.Mock;
const mockConfirm = confirmTime as jest.Mock;
const mockCancel = cancelMeetup as jest.Mock;
const mockUpdate = updateMeetup as jest.Mock;
const mockAddToCalendar = addMeetupToCalendar as jest.Mock;
const mockZone = readMeetupZone as jest.Mock;

const option = (id: string, yes: number) => ({
  id, proposedDate: '2031-05-01', proposedTime: null, timeBlock: 'morning', label: null, confirmed: false,
  votes: { yes, maybe: 0, no: 0, myVote: yes ? 'yes' : null },
});
const meetup = (over: Record<string, unknown> = {}) => ({
  id: 'm1', creatorId: 'creator', title: 'Coffee', status: 'active', locationName: 'Old Cafe', description: 'Bring cash',
  startsAt: null, approximateDate: '2031-05-01', timeBlock: 'morning', isCreator: false, canManage: true, canCancel: true, myRsvp: null,
  counts: { going: 0, maybe: 0, declined: 0, pending: 1 }, totalGoing: 0, timeOptions: [], goingAttendees: [],
  ageLimitEnabled: false, minAge: null, maxAge: null, ageLimitLabel: null, tripId: 't1', circleOwnerId: null,
  ...over,
});
const answer = (over: Record<string, unknown> = {}) => ({ ok: true, data: meetup(over) });
function deferred<T>() {
  let resolve!: (v: T) => void;
  return { promise: new Promise<T>((r) => { resolve = r; }), resolve };
}

async function open(over: Record<string, unknown> = {}) {
  mockGet.mockResolvedValue(answer(over));
  await render(<MeetupScreen />);
  await waitFor(() => expect(screen.getByText('run poll')).toBeTruthy());
}
const press = async (el: any) => { await act(async () => { fireEvent.press(el); }); };
const poll = () => press(screen.getByText('run poll'));
const type = async (placeholder: string, text: string) => {
  await act(async () => { fireEvent.changeText(screen.getByPlaceholderText(placeholder), text); });
};

const realState = Object.getOwnPropertyDescriptor(AppState, 'currentState');
let alert: jest.SpyInstance;
beforeEach(() => {
  Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true, writable: true });
  alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  mockUpdate.mockResolvedValue({ ok: true, data: null });
});
afterEach(() => {
  cleanup();
  for (const mock of [mockGet, mockRsvp, mockVote, mockConfirm, mockCancel, mockUpdate, mockAddToCalendar, mockZone]) mock.mockReset();
  alert.mockRestore();
  if (realState) Object.defineProperty(AppState, 'currentState', realState);
});

describe('the poll takes the whole meetup', () => {
  it('new text, place, time and age limit appear with the right to edit them', async () => {
    await open({ canManage: false, canCancel: false });
    expect(screen.queryByText('Edit')).toBeNull();
    mockGet.mockResolvedValue(answer({
      title: 'Dinner', locationName: 'New Cafe', timeBlock: 'evening', ageLimitEnabled: true, minAge: 21, ageLimitLabel: 'Ages 21+',
    }));
    await poll();
    expect(screen.getByText('Edit')).toBeTruthy();
    expect(screen.getAllByText('Dinner').length).toBeGreaterThan(0);
    expect(screen.getByText('New Cafe')).toBeTruthy();
    expect(screen.getByText(/Evening/)).toBeTruthy();
    expect(screen.getByText('Age Requirement')).toBeTruthy();
    await press(screen.getByText('Edit'));
    expect(screen.getByPlaceholderText('Where?').props.value).toBe('New Cafe');
  });

  it('a meetup somebody else cancelled loses its Cancel button', async () => {
    await open();
    expect(screen.getByText('Cancel')).toBeTruthy();
    mockGet.mockResolvedValue(answer({ status: 'cancelled' }));
    await poll();
    expect(screen.getByText('Cancelled')).toBeTruthy();
    expect(screen.queryByText('Cancel')).toBeNull();
  });
});

describe('a poll that started before a local change finished is dropped', () => {
  it('RSVP', async () => {
    await open();
    const late = deferred<unknown>();
    mockGet.mockReturnValueOnce(late.promise);
    await poll();
    mockRsvp.mockResolvedValue({ ok: true, data: { status: 'going', meetupId: 'm1', counts: { going: 1, maybe: 0, declined: 0, pending: 0 } } });
    await press(screen.getByLabelText('Going'));
    await act(async () => { late.resolve(answer({ title: 'Older copy' })); });
    expect(screen.getByLabelText('Going').props.accessibilityState).toMatchObject({ selected: true });
    expect(screen.queryByText('Older copy')).toBeNull();
  });

  it('vote', async () => {
    await open({ timeOptions: [option('o1', 0), option('o2', 0)] });
    const late = deferred<unknown>();
    mockGet.mockReturnValueOnce(late.promise);
    await poll();
    mockVote.mockResolvedValue({ ok: true, data: { optionId: 'o1', votes: option('o1', 1).votes } });
    await press(screen.getAllByLabelText(/^Vote yes/)[0]);
    await act(async () => { late.resolve(answer({ timeOptions: [option('o1', 0), option('o2', 0)] })); });
    expect(screen.getAllByLabelText(/^Vote yes/)[0].props.accessibilityState).toMatchObject({ selected: true });
  });

  it('save', async () => {
    await open();
    await press(screen.getByText('Edit'));
    await type('Meetup title', 'Brunch');
    const saving = deferred<unknown>();
    mockUpdate.mockReturnValue(saving.promise);
    await press(screen.getByLabelText('Save'));
    const late = deferred<unknown>();
    mockGet.mockReturnValueOnce(late.promise);
    await poll();
    await act(async () => { saving.resolve({ ok: true, data: null }); });
    await act(async () => { late.resolve(answer()); });
    expect(screen.getAllByText('Brunch').length).toBeGreaterThan(0);
    expect(screen.queryByText('Coffee')).toBeNull();
  });
});

describe('Save sends only what the person changed', () => {
  it("a corrected title leaves the creator's new place and time alone, even when the form was older", async () => {
    await open();
    await press(screen.getByText('Edit'));
    await type('Meetup title', 'Coffee!');
    mockGet.mockResolvedValue(answer({ locationName: 'New Cafe', timeBlock: 'evening' }));
    await press(screen.getByLabelText('Save'));
    expect(mockUpdate.mock.calls).toEqual([['m1', { title: 'Coffee!' }]]);
    expect(alert).not.toHaveBeenCalled();
    expect(screen.getByText('New Cafe')).toBeTruthy();
  });

  it('nothing changed: the form closes and nothing is sent', async () => {
    await open();
    await press(screen.getByText('Edit'));
    await press(screen.getByLabelText('Save'));
    expect(screen.getByText('Edit')).toBeTruthy();
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('date, exact time and time of day go together', async () => {
    await open();
    await press(screen.getByText('Edit'));
    await press(screen.getByText('pick 19:30'));
    await press(screen.getByLabelText('Save'));
    expect(mockUpdate.mock.calls).toEqual([['m1', { approximateDate: '2031-05-01', timeBlock: null, startsAt: '2031-05-01T19:30:00' }]]);
  });
});

describe('the same field was changed by somebody else meanwhile', () => {
  async function saveOverAnotherChange() {
    await open();
    await press(screen.getByText('Edit'));
    await type('Where?', 'My Bar');
    mockGet.mockResolvedValue(answer({ locationName: 'New Cafe' }));
    await press(screen.getByLabelText('Save'));
  }
  const button = (call: number, text: string) => alert.mock.calls[call][2].find((b: any) => b.text === text);

  it('nothing is written; the person is told what it says now and keeps their text', async () => {
    await saveOverAnotherChange();
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(alert).toHaveBeenCalledTimes(1);
    expect(alert.mock.calls[0][1]).toContain('Place: New Cafe');
    expect(button(0, 'Keep editing')).toBeTruthy();
    expect(screen.getByPlaceholderText('Where?').props.value).toBe('My Bar');
  });

  it('"Save mine" writes it, and asks again only if it moved once more', async () => {
    await saveOverAnotherChange();
    mockGet.mockResolvedValue(answer({ locationName: 'Third Place' }));
    await act(async () => { button(0, 'Save mine').onPress(); });
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(alert.mock.calls[1][1]).toContain('Place: Third Place');
    await act(async () => { button(1, 'Save mine').onPress(); });
    expect(mockUpdate.mock.calls).toEqual([['m1', { locationName: 'My Bar' }]]);
    expect(screen.getByText('My Bar')).toBeTruthy();
  });

  it('the meetup cannot be read: nothing is written and the form stays', async () => {
    await open();
    await press(screen.getByText('Edit'));
    await type('Where?', 'My Bar');
    mockGet.mockResolvedValue({ ok: false, data: null, message: 'We could not load this meetup right now' });
    await press(screen.getByLabelText('Save'));
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(alert).toHaveBeenCalledWith('There was a problem', 'We could not load this meetup right now');
    expect(screen.getByPlaceholderText('Where?').props.value).toBe('My Bar');
  });

  it('after the question, putting the first text back is a change and is sent, without asking again', async () => {
    await saveOverAnotherChange();
    await type('Where?', 'Old Cafe');
    await press(screen.getByLabelText('Save'));
    expect(mockUpdate.mock.calls).toEqual([['m1', { locationName: 'Old Cafe' }]]);
    expect(alert).toHaveBeenCalledTimes(1);
  });

  it('after the question, taking over what the meetup says now sends nothing', async () => {
    await saveOverAnotherChange();
    await type('Where?', 'New Cafe');
    await press(screen.getByLabelText('Save'));
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(screen.getByText('Edit')).toBeTruthy();
  });

  // Alert.alert does nothing on web, so the question must be the browser's own.
  it.each([[true, [['m1', { locationName: 'My Bar' }]]], [false, []]])('on web the browser asks: answer %s', async (yes, sent) => {
    const os = jest.replaceProperty(Platform, 'OS', 'web');
    const realConfirm = window.confirm;
    const confirm = jest.fn((_text?: string) => false).mockReturnValueOnce(yes);
    window.confirm = confirm;
    try {
      await saveOverAnotherChange();
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(confirm.mock.calls[0][0]).toContain('Place: New Cafe');
      expect(mockUpdate.mock.calls).toEqual(sent);
      expect(screen.queryByPlaceholderText('Where?')?.props.value).toBe(yes ? undefined : 'My Bar');
    } finally { window.confirm = realConfirm; os.restore(); }
  });
});

describe('the hour is the one the people chose, wherever the phone is', () => {
  const day = (d: number) => new Date(2031, 4, d).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
  const clock = (h: number, m: number) => new Date(2031, 4, 10, h, m).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

  // The ticket prints the day and the hour large and apart, and says them in one line.
  it('is shown so on the ticket', async () => {
    await open({ status: 'confirmed', startsAt: '2031-05-10T19:30:00+00:00', timeBlock: null });
    expect(screen.getByLabelText(`${day(10)} · ${clock(19, 30)}`)).toBeTruthy();
    expect(screen.getByText('10')).toBeTruthy();
    expect(screen.getByText(/^0?7:30/)).toBeTruthy();
  });

  it('a day without an hour is that day', async () => {
    await open({ timeOptions: [option('o1', 0)] });
    expect(screen.getByLabelText(`${day(1)} · Morning (8 to 12)`)).toBeTruthy();
    expect(screen.getByText(day(1))).toBeTruthy();
  });

  it('stays after Save, whose answer is the stored row', async () => {
    await open();
    await press(screen.getByText('Edit'));
    await press(screen.getByText('pick 19:30'));
    mockUpdate.mockImplementation(async (_id, patch) => ({ ok: true, data: { ...meetup(), ...patch, startsAt: `${patch.startsAt}+00:00` } }));
    await press(screen.getByLabelText('Save'));
    expect(screen.getByLabelText(`${day(1)} · ${clock(19, 30)}`)).toBeTruthy();
    await press(screen.getByText('Edit'));
    await press(screen.getByLabelText('Save'));
    expect(mockUpdate).toHaveBeenCalledTimes(1);
  });

  it('the conflict question names it', async () => {
    await open();
    await press(screen.getByText('Edit'));
    await press(screen.getByText('pick 19:30'));
    mockGet.mockResolvedValue(answer({ startsAt: '2031-05-12T18:00:00+00:00', timeBlock: null }));
    await press(screen.getByLabelText('Save'));
    expect(alert.mock.calls[0][1]).toContain(`Time: ${day(12)} · ${clock(18, 0)}`);
  });

  it('is what the trip plan picker opens on', async () => {
    await open({ status: 'confirmed', startsAt: '2031-05-10T19:30:00+00:00' });
    await press(screen.getByText('Add to Trip Plan'));
    const { confirmedTime } = mockOpenPicker.mock.calls[0][0];
    expect(new Date(confirmedTime).getTime()).toBe(new Date(2031, 4, 10, 19, 30).getTime());
  });
});

describe('an exact time needs a date', () => {
  const evening = { approximateDate: null, timeBlock: 'evening' };
  const needed = /saved together with its date/;

  it('Save sends nothing, asks for the date and keeps the form; clearing the time brings the time of day back', async () => {
    await open(evening);
    await press(screen.getByText('Edit'));
    expect(screen.queryByText(needed)).toBeNull();
    await press(screen.getByText('pick 19:30'));
    expect(screen.getByText(needed)).toBeTruthy();
    await press(screen.getByLabelText('Save'));
    expect(alert).toHaveBeenCalledWith('Choose a date', expect.stringMatching(needed));
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Save')).toBeTruthy();
    await press(screen.getByText('clear time'));
    expect(screen.getByRole('button', { name: 'Evening' }).props.accessibilityState).toMatchObject({ selected: true });
    await press(screen.getByLabelText('Save'));
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Evening (17 to 22) · date TBD')).toBeTruthy();
  });

  it('with the date chosen as well it is saved', async () => {
    await open(evening);
    await press(screen.getByText('Edit'));
    await press(screen.getByText('pick 19:30'));
    await press(screen.getByText('pick 12 May'));
    await press(screen.getByLabelText('Save'));
    expect(mockUpdate.mock.calls).toEqual([['m1', { approximateDate: '2031-05-12', timeBlock: null, startsAt: '2031-05-12T19:30:00' }]]);
  });

  it('on web the browser says it, because Alert is empty there', async () => {
    const os = jest.replaceProperty(Platform, 'OS', 'web');
    const real = window.alert;
    window.alert = jest.fn();
    try {
      await open(evening);
      await press(screen.getByText('Edit'));
      await press(screen.getByText('pick 19:30'));
      await press(screen.getByLabelText('Save'));
      expect(window.alert).toHaveBeenCalledWith(expect.stringMatching(needed));
      expect(mockUpdate).not.toHaveBeenCalled();
    } finally { window.alert = real; os.restore(); }
  });
});

// 14 March 2027, 02:30 does not exist in Los Angeles, where this phone is.
describe("an hour this phone's clocks skip", () => {
  const held = { status: 'confirmed', startsAt: '2027-03-14T02:30:00+00:00', timeBlock: null };

  it('is shown, and stays when only the day is changed', async () => {
    await open(held);
    expect(screen.getByLabelText(/14.*\b0?2:30/)).toBeTruthy();
    expect(screen.getByText(/^0?2:30/)).toBeTruthy();
    await press(screen.getByText('Edit'));
    await press(screen.getByText('pick 12 May'));
    await press(screen.getByLabelText('Save'));
    expect(mockUpdate.mock.calls).toEqual([['m1', { approximateDate: '2031-05-12', timeBlock: null, startsAt: '2031-05-12T02:30:00' }]]);
  });
});

describe('Add to Calendar', () => {
  const held = { status: 'confirmed', startsAt: '2031-05-10T19:00:00+00:00' };
  const add = () => press(screen.getByText('Add to Calendar'));

  it("uses the meetup's zone when it is known, and names it", async () => {
    mockZone.mockResolvedValue('Asia/Ho_Chi_Minh');
    mockAddToCalendar.mockResolvedValue({ ok: true, eventId: 'e' });
    await open(held);
    await add();
    expect(mockZone.mock.calls[0][0]).toMatchObject({ tripId: 't1', startsAt: held.startsAt });
    expect(mockAddToCalendar.mock.calls).toEqual([[expect.objectContaining({ id: 'm1' }), 'Asia/Ho_Chi_Minh', expect.any(Function)]]);
    expect(alert).not.toHaveBeenCalled();
    expect(screen.getByText('Added to your calendar (Ho Chi Minh time)')).toBeTruthy();
  });

  it("when it is not known, says before adding that this phone's zone is used", async () => {
    mockZone.mockResolvedValue(null);
    mockAddToCalendar.mockResolvedValue({ ok: true, eventId: 'e' });
    await open(held);
    await add();
    expect(mockAddToCalendar).not.toHaveBeenCalled();
    expect(alert.mock.calls[0][1]).toContain("this phone's current one (America/Los_Angeles)");
    // Cancelled: nothing was added, and it can be asked again.
    await add();
    expect(alert).toHaveBeenCalledTimes(2);
    await act(async () => { alert.mock.calls[1][2].find((b: any) => b.text === 'Add anyway').onPress(); });
    expect(mockAddToCalendar.mock.calls).toEqual([[expect.objectContaining({ id: 'm1' }), null, expect.any(Function)]]);
    expect(screen.getByText('Added')).toBeTruthy();
  });

  describe('when the meetup changes before the entry is written', () => {
    const ZONE = 'Asia/Ho_Chi_Minh';
    const later = { ...held, startsAt: '2031-05-10T20:00:00+00:00' };
    const pollFinds = async (over: Record<string, unknown>) => { mockGet.mockResolvedValue(answer(over)); await poll(); };
    const addAnyway = () => act(async () => { alert.mock.calls.at(-1)![2].find((b: any) => b.text === 'Add anyway').onPress(); });
    /** The real service's contract: what `current` answers is what gets written. */
    let written: any[];
    beforeEach(() => {
      written = [];
      mockAddToCalendar.mockImplementation(async (_m, _zone, current) => {
        const now = await current();
        if (!now) return { ok: false, reason: 'changed' };
        written.push(now.startsAt);
        return { ok: true, eventId: 'e' };
      });
    });

    it('while its zone is read: the zone is read again and the new hour is added', async () => {
      const zone = deferred<string | null>();
      mockZone.mockReturnValueOnce(zone.promise).mockResolvedValue(ZONE);
      await open(held);
      await add();
      await pollFinds(later);
      await act(async () => { zone.resolve(ZONE); });
      expect(mockZone.mock.calls.map(([m]) => m.startsAt)).toEqual([held.startsAt, later.startsAt]);
      expect(mockAddToCalendar.mock.calls.map(([m]) => m.startsAt)).toEqual([later.startsAt]);
      expect(written).toEqual([later.startsAt]);
    });

    it('while the question is open: it is asked again with the new time, and that is added', async () => {
      mockZone.mockResolvedValue(null);
      await open(held);
      await add();
      expect(alert.mock.calls[0][1]).not.toContain('is now on');
      await pollFinds(later);
      await addAnyway();
      expect(written).toEqual([]);
      expect(alert).toHaveBeenCalledTimes(2);
      expect(alert.mock.calls[1][1]).toMatch(/is now on .*10 · 0?8:00/);
      await addAnyway();
      expect(written).toEqual([later.startsAt]);
      expect(screen.getByText('Added')).toBeTruthy();
    });

    describe('while the phone asks for permission, when the app is inactive and its polls rest', () => {
      /** Opens the meetup, taps Add, and leaves the phone's question open; `allow` answers it. */
      async function untilPermission() {
        const listen = AppState.addEventListener as jest.Mock; // react-native's own jest mock
        listen.mockClear();
        mockZone.mockResolvedValue(ZONE);
        const permission = deferred<void>();
        const service = mockAddToCalendar.getMockImplementation()!;
        mockAddToCalendar.mockImplementationOnce(async (...args) => { await permission.promise; return service(...args); });
        await open(held);
        await add();
        await act(async () => { for (const [, tell] of listen.mock.calls) tell('inactive'); });
        mockGet.mockClear();
        await poll();
        expect(mockGet).not.toHaveBeenCalled(); // CONTROL: the poll does not run now
        // The screen draws again only after the entry was written, as it can on a phone.
        return () => act(async () => { permission.resolve(); await new Promise((r) => setTimeout(r, 0)); });
      }

      it('moved: the old hour is not written, the new one is', async () => {
        const allow = await untilPermission();
        mockGet.mockResolvedValue(answer(later));
        await allow();
        expect(written).toEqual([later.startsAt]);
        expect(screen.getAllByText(/0?8:00/).length).toBeGreaterThan(0);
        expect(alert).not.toHaveBeenCalled();
      });

      it('cancelled: nothing is written, and the person is told', async () => {
        const allow = await untilPermission();
        mockGet.mockResolvedValue(answer({ ...held, status: 'cancelled' }));
        await allow();
        expect(written).toEqual([]);
        expect(alert.mock.calls).toEqual([['Not added to your calendar', 'This meetup was cancelled.']]);
        expect(screen.getByText('Cancelled')).toBeTruthy();
      });

      it('unchanged: it is written without another word', async () => {
        const allow = await untilPermission();
        await allow();
        expect(mockGet).toHaveBeenCalledTimes(1);
        expect(written).toEqual([held.startsAt]);
        expect(alert).not.toHaveBeenCalled();
      });

      it('it cannot be read: the hour on the screen is written, and the person is told that it was not checked', async () => {
        const allow = await untilPermission();
        mockGet.mockResolvedValue({ ok: false, data: null, message: 'Network error' });
        await allow();
        expect(written).toEqual([held.startsAt]);
        expect(alert.mock.calls).toEqual([['Added, but not checked', expect.stringMatching(/couldn't check.*10 · 0?7:00/)]]);
      });

      it('an answer older than an RSVP that finished meanwhile is read again, not shown', async () => {
        const allow = await untilPermission();
        const first = deferred<unknown>();
        mockGet.mockReturnValueOnce(first.promise).mockResolvedValue(answer({ ...later, myRsvp: 'going' }));
        await allow();
        mockRsvp.mockResolvedValue({ ok: true, data: { status: 'going', meetupId: 'm1', counts: { going: 1, maybe: 0, declined: 0, pending: 0 } } });
        await press(screen.getByLabelText('Going'));
        await act(async () => { first.resolve(answer(held)); });
        expect(screen.getByLabelText('Going').props.accessibilityState).toMatchObject({ selected: true });
        expect(written).toEqual([later.startsAt]);
      });

      it('the screen was left: nothing is written or asked', async () => {
        const allow = await untilPermission();
        await cleanup();
        await allow();
        expect(written).toEqual([]);
        expect(alert).not.toHaveBeenCalled();
      });
    });

    it.each([
      ['cancelled', { ...held, status: 'cancelled' }, 'This meetup was cancelled.'],
      ['without an hour', { ...held, startsAt: null }, 'This meetup no longer has a confirmed time.'],
    ])('%s: nothing is added, and the person is told', async (_name, over, says) => {
      mockZone.mockResolvedValue(null);
      await open(held);
      await add();
      await pollFinds(over);
      await addAnyway();
      expect(mockAddToCalendar).not.toHaveBeenCalled();
      expect(alert).toHaveBeenLastCalledWith('Not added to your calendar', says);
    });

    it('another title or the same hour written differently is no reason to ask again', async () => {
      mockZone.mockResolvedValue(null);
      await open(held);
      await add();
      await pollFinds({ ...held, title: 'Dinner', startsAt: '2031-05-10T19:00:00Z' });
      await addAnyway();
      expect(alert).toHaveBeenCalledTimes(1);
      expect(written).toEqual(['2031-05-10T19:00:00Z']);
    });

    describe('when a read before the entry never gets an answer', () => {
      afterEach(() => jest.useRealTimers());
      const wait = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });

      it('the meetup: after a few seconds the entry is written once with the "not checked" notice, and a late answer changes nothing', async () => {
        mockZone.mockResolvedValue(ZONE);
        await open(held);
        const late = deferred<unknown>();
        mockGet.mockClear().mockReturnValue(late.promise);
        jest.useFakeTimers();
        await add();
        await wait(1_000);
        expect(written).toEqual([]); // CONTROL: it does wait for an answer
        await wait(9_000);
        expect(written).toEqual([held.startsAt]);
        expect(alert.mock.calls).toEqual([['Added, but not checked', expect.stringMatching(/couldn't check.*10 · 0?7:00/)]]);
        expect(screen.getByText('Added')).toBeTruthy();
        await act(async () => { late.resolve(answer({ ...later, title: 'Moved' })); });
        await wait(60_000);
        expect(screen.queryByText(/0?8:00/)).toBeNull();
        expect(screen.queryByText('Moved')).toBeNull();
        expect(mockGet).toHaveBeenCalledTimes(1);
        expect(written).toEqual([held.startsAt]);
        expect(alert).toHaveBeenCalledTimes(1);
      });

      it('its zone: the person is asked as for a zone that is not known, and a late zone changes nothing', async () => {
        const zone = deferred<string | null>();
        mockZone.mockReturnValue(zone.promise);
        await open(held);
        jest.useFakeTimers();
        await add();
        await wait(10_000);
        expect(alert.mock.calls.map(([title]) => title)).toEqual(['Time zone not known']);
        await act(async () => { zone.resolve(ZONE); });
        expect(mockAddToCalendar).not.toHaveBeenCalled();
        expect(screen.getByText('Add to Calendar')).toBeTruthy(); // not busy: it can be asked again
      });
    });

    it('the screen was left: no question over another screen, and nothing is added', async () => {
      const zone = deferred<string | null>();
      mockZone.mockReturnValueOnce(zone.promise);
      await open(held);
      await add();
      await cleanup();
      await act(async () => { zone.resolve(null); });
      expect(alert).not.toHaveBeenCalled();
      expect(mockAddToCalendar).not.toHaveBeenCalled();
    });
  });
});

// Alert.alert is an empty function in react-native-web: what is asked and told there must be the browser's own.
describe('on web', () => {
  let os: { restore: () => void };
  const real = { alert: window.alert, confirm: window.confirm };
  const says = jest.fn();
  const asks = jest.fn();
  beforeEach(() => {
    os = jest.replaceProperty(Platform, 'OS', 'web');
    says.mockReset();
    asks.mockReset();
    Object.assign(window, { alert: says, confirm: asks });
  });
  afterEach(() => { Object.assign(window, real); os.restore(); expect(alert).not.toHaveBeenCalled(); });

  const poll2 = { timeOptions: [option('o1', 0), option('o2', 0)] };
  const refused = { ok: false, data: null, message: 'Not today' };

  it('a refused vote and a refused RSVP are told', async () => {
    await open(poll2);
    mockVote.mockResolvedValue(refused);
    await press(screen.getAllByLabelText(/^Vote yes/)[0]);
    mockRsvp.mockResolvedValue(refused);
    await press(screen.getByLabelText('Going'));
    expect(says.mock.calls).toEqual([['There was a problem\nNot today'], ['Cannot join\nNot today']]);
  });

  it('an age refusal is told, and its next step is taken on OK only', async () => {
    await open();
    mockRsvp.mockResolvedValue({ ...refused, reason: 'not_verified_adult' });
    await press(screen.getByLabelText('Going'));
    expect(says.mock.calls).toEqual([[expect.stringMatching(/^Age requirement\n/)]]);
    mockRsvp.mockResolvedValue({ ...refused, reason: 'dob_missing' });
    asks.mockReturnValueOnce(false).mockReturnValueOnce(true);
    await press(screen.getByLabelText('Going'));
    expect(asks.mock.calls[0][0]).toMatch(/OK: Go to profile\nCancel: Not now$/);
    expect(router.push).not.toHaveBeenCalled();
    await press(screen.getByLabelText('Going'));
    expect((router.push as jest.Mock).mock.calls).toEqual([['/profile/edit']]);
  });

  it.each([true, false])('Confirm time asks, and does it only on OK: %s', async (yes) => {
    await open({ timeOptions: [option('o1', 0)] });
    asks.mockReturnValue(yes);
    mockConfirm.mockResolvedValue({ ok: true, data: null });
    await press(screen.getByText('Confirm time'));
    expect(asks.mock.calls).toEqual([[expect.stringMatching(/^Confirm time\?\n.*notify all attendees\.\n\nOK: Confirm\nCancel: Cancel$/)]]);
    expect(mockConfirm.mock.calls).toEqual(yes ? [['m1', 'o1']] : []);
    expect(says.mock.calls).toEqual(yes ? [['Confirmed!\nThe meetup time has been set.']] : []);
  });

  it.each([true, false])('Cancel meetup asks, says which button does what, and does it only on OK: %s', async (yes) => {
    await open();
    asks.mockReturnValue(yes);
    mockCancel.mockResolvedValue(refused);
    await press(screen.getByText('Cancel'));
    expect(asks.mock.calls).toEqual([[expect.stringMatching(/OK: Cancel meetup\nCancel: Keep$/)]]);
    expect(mockCancel.mock.calls).toEqual(yes ? [['m1']] : []);
    expect(says.mock.calls).toEqual(yes ? [['There was a problem\nNot today']] : []);
  });

  it('an unreadable meetup and a refused save are told', async () => {
    await open();
    await press(screen.getByText('Edit'));
    await type('Where?', 'My Bar');
    mockGet.mockResolvedValue(refused);
    await press(screen.getByLabelText('Save'));
    mockGet.mockResolvedValue(answer());
    mockUpdate.mockResolvedValue(refused);
    await press(screen.getByLabelText('Save'));
    expect(says.mock.calls).toEqual([['There was a problem\nNot today'], ['There was a problem\nNot today']]);
  });
});
