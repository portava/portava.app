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
  DatePickerField: ({ mode, onChange }: any) => {
    const { Text } = require('react-native');
    return mode === 'time' ? <Text onPress={() => onChange(new Date(2031, 0, 1, 19, 30))}>pick 19:30</Text> : null;
  },
}));

// ── Calendar service ──────────────────────────────────────────────────────────
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/services/calendar', () => ({
  addMeetupToCalendar: jest.fn().mockResolvedValue({ ok: false }),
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

import { getMeetup, rsvpMeetup, updateMeetup, voteTimeOption } from '../../../src/services/meetups';
import MeetupScreen from '../[id].tsx';

const mockGet = getMeetup as jest.Mock;
const mockRsvp = rsvpMeetup as jest.Mock;
const mockVote = voteTimeOption as jest.Mock;
const mockUpdate = updateMeetup as jest.Mock;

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
  for (const mock of [mockGet, mockRsvp, mockVote, mockUpdate]) mock.mockReset();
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
    expect(screen.getByText('CANCELLED')).toBeTruthy();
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
    expect(alert).toHaveBeenCalledWith('Error', 'We could not load this meetup right now');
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
  const clock = (h: number, m: number) => new Date(2031, 4, 10, h, m).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  it('is shown so in the banner and the details', async () => {
    await open({ status: 'confirmed', startsAt: '2031-05-10T19:30:00+00:00', timeBlock: null });
    expect(screen.getAllByText(`${day(10)} · ${clock(19, 30)}`)).toHaveLength(2);
  });

  it('a day without an hour is that day', async () => {
    await open({ timeOptions: [option('o1', 0)] });
    expect(screen.getByText(`${day(1)} · Morning (8–12)`)).toBeTruthy();
    expect(screen.getByText(day(1))).toBeTruthy();
  });

  it('stays after Save, whose answer is the stored row', async () => {
    await open();
    await press(screen.getByText('Edit'));
    await press(screen.getByText('pick 19:30'));
    mockUpdate.mockImplementation(async (_id, patch) => ({ ok: true, data: { ...meetup(), ...patch, startsAt: `${patch.startsAt}+00:00` } }));
    await press(screen.getByLabelText('Save'));
    expect(screen.getByText(`${day(1)} · ${clock(19, 30)}`)).toBeTruthy();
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
