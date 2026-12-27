/**
 * The native date and time fields on a phone: what the field says, what the wheel shows and what is handed on are the
 * same day and the same hour, in every zone and for every year.
 *
 * On the clock of a phone (phoneClock.ts), and with a wheel that goes by the real clock of a zone, as the native one
 * does. With Node's own clock all of this is right also when it is an hour or a day off on a phone.
 */
import React from 'react';
import { Platform } from 'react-native';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react-native';
import { phoneDate, turnWheel, wheelShows, type WheelProps } from '../../lib/__tests__/phoneClock.ts';

let mockWheel: WheelProps | null = null;
// NOTE: exhaustive; the real one draws the phone's own wheel. This one keeps what the field gave it.
jest.mock('@react-native-community/datetimepicker', () => ({ __esModule: true, default: (props: WheelProps) => { mockWheel = props; mockIPhoneWheel(props); return null; } }));

/**
 * The one wheel an iPhone keeps and uses again for the next field, as the library drives it: only what differs from the
 * field before is set, the date first and the limit after it, and "no limit" after a limit means 1970.
 */
const mockUsed: { shows: number; asked?: number; earliest?: number; limit: number } = { shows: 0, limit: -Infinity };
function mockIPhoneWheel({ value, minimumDate }: WheelProps & { minimumDate?: Date }) {
  const asked = value.getTime(), earliest = minimumDate?.getTime() ?? 0;
  if (asked !== mockUsed.asked) mockUsed.shows = Math.max(mockUsed.asked = asked, mockUsed.limit);
  if (earliest !== (mockUsed.earliest ?? 0)) { mockUsed.limit = mockUsed.earliest = earliest; mockUsed.shows = Math.max(mockUsed.shows, earliest); }
}

import { DatePickerField } from '../DatePickerField';
import { DatePickerField as DateTimeField } from '../DateTimePickerField';

const RealDate = Date, ownSystem = Platform.OS;
let zone = 'UTC';
const phoneIn = (name: string, now?: string) => { zone = name; globalThis.Date = phoneDate(name, now); };
afterEach(async () => { await cleanup(); globalThis.Date = RealDate; Platform.OS = ownSystem; mockWheel = null; });

const press = (text: string) => act(async () => { fireEvent.press(screen.getByText(text)); });
const shows = () => wheelShows(mockWheel!, zone);
const turn = (to: string) => act(async () => { turnWheel(mockWheel!, zone, to); });

describe.each(['ios', 'android'] as const)('on %s', (system) => {
  beforeEach(() => { Platform.OS = system; });
  /** The person turns the wheel there; on an iPhone "Done" takes it. */
  const choose = async (day: string) => { await turn(day); if (system === 'ios') await press('Done'); };

  describe('a day', () => {
    const stored = jest.fn();
    beforeEach(() => { stored.mockReset(); });
    function Day({ first }: { first: string }) {
      const [day, setDay] = React.useState(first);
      return <DatePickerField label="Date of birth" value={day} onChange={(d) => { setDay(d); stored(d); }} placeholder="Choose a day" />;
    }

    it.each([
      ['America/New_York', '1955-03-20', 'Sun, Mar 20, 1955', '1955-03-21', 'Mon, Mar 21, 1955'],
      ['Europe/Paris', '1960-07-14', 'Thu, Jul 14, 1960', '1960-07-15', 'Fri, Jul 15, 1960'],
      ['Asia/Singapore', '1975-08-09', 'Sat, Aug 9, 1975', '1975-08-10', 'Sun, Aug 10, 1975'],
      ['Europe/Istanbul', '1990-01-15', 'Mon, Jan 15, 1990', '1990-01-16', 'Tue, Jan 16, 1990'],
      ['Pacific/Apia', '1990-07-14', 'Sat, Jul 14, 1990', '1990-07-15', 'Sun, Jul 15, 1990'],
      ['Asia/Ho_Chi_Minh', '1955-03-20', 'Sun, Mar 20, 1955', '1955-03-21', 'Mon, Mar 21, 1955'],
    ])('in %s a birth date of %s is shown, kept and changed as that day', async (place, born, words, next, nextWords) => {
      phoneIn(place);
      await render(<Day first={born} />);
      await press(words);
      expect(shows().slice(0, 10)).toBe(born);
      await choose(born); // taken as it stands
      expect(stored).toHaveBeenLastCalledWith(born);
      await press(words);
      await choose(next);
      expect(stored).toHaveBeenLastCalledWith(next);
      expect(screen.getByText(nextWords)).toBeTruthy();
    });

    it.each([
      ['Asia/Ho_Chi_Minh', '2026-06-10T17:30:00Z', '2026-06-11'],
      ['America/New_York', '2026-06-11T01:00:00Z', '2026-06-10'],
    ])('without a day yet, the wheel in %s starts on the person\'s own today', async (place, now, today) => {
      phoneIn(place, now);
      await render(<Day first="" />);
      await press('Choose a day');
      expect(shows().slice(0, 10)).toBe(today);
      await choose('2008-12-24');
      expect(stored).toHaveBeenLastCalledWith('2008-12-24');
    });
  });

  describe('an hour without a day', () => {
    const chosen = jest.fn();
    beforeEach(() => { chosen.mockReset(); });
    /** As the forms do it: the hour goes in on some day of an old year, and is read from what comes out. */
    function Hour({ first, on }: { first: string; on?: string }) {
      const [time, setTime] = React.useState(first);
      return (
        <DateTimeField
          mode="time" label="Time"
          value={time ? new Date(`${on}T${time}:00`) : null}
          onChange={(d) => { const read = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; setTime(read); chosen(read); }}
          placeholder="Choose an hour"
        />
      );
    }

    it.each([
      ['Asia/Ho_Chi_Minh', '1970-01-01'], ['Europe/London', '1970-01-01'], ['Asia/Singapore', '1970-01-01'],
      ['Europe/Istanbul', '2000-01-01'], ['Asia/Colombo', '2000-01-01'], ['America/New_York', '1970-01-01'],
    ])('in %s, on %s, is shown, kept and changed as that hour', async (place, on) => {
      phoneIn(place);
      await render(<Hour first="10:00" on={on} />);
      await press('10:00 AM');
      expect(shows().slice(11)).toBe('10:00');
      // An iPhone uses the wheel of a date field again, and sets this before it takes that field's "not before today" away.
      expect(mockWheel!.value.getTime()).toBeGreaterThan(Date.now());
      await turn('10:00');
      expect(chosen).toHaveBeenLastCalledWith('10:00');
      if (system === 'android') await press('10:00 AM'); // its dialog closes with every answer
      await turn('19:30');
      expect(chosen).toHaveBeenLastCalledWith('19:30');
      expect(screen.getByText('07:30 PM')).toBeTruthy();
      expect(screen.getByLabelText('Time: 07:30 PM')).toBeTruthy();
    });

    it('starts on the hour it is now for the person', async () => {
      phoneIn('Asia/Ho_Chi_Minh', '2026-06-10T17:30:00Z');
      await render(<Hour first="" />);
      await press('Choose an hour');
      expect(shows().slice(11)).toBe('00:30');
    });

    it('can be one that the clocks skip today: it is for another day', async () => {
      phoneIn('Europe/London', '2026-03-29T09:00:00Z');
      await render(<Hour first="" on="2000-01-01" />);
      await press('Choose an hour');
      await turn('01:30');
      expect(chosen).toHaveBeenLastCalledWith('01:30');
      expect(screen.getByText('01:30 AM')).toBeTruthy();
    });
  });

  it('a day of the date and time field is still the one on the phone\'s own clock', async () => {
    phoneIn('Asia/Ho_Chi_Minh', '2026-06-10T17:30:00Z');
    const onChange = jest.fn(), today = new Date();
    await render(<DateTimeField label="Date" value={null} onChange={onChange} minimumDate={today} placeholder="Pick a date" />);
    await press('Pick a date');
    expect([shows().slice(0, 10), mockWheel!.timeZoneName]).toEqual(['2026-06-11', undefined]);
    await turn('2026-06-12');
    expect(onChange.mock.lastCall![0].getDate()).toBe(12);
  });
});

describe('on an iPhone "Done" takes what the wheel shows, also when nobody turned it', () => {
  const onChange = jest.fn();
  beforeEach(() => { Platform.OS = 'ios'; onChange.mockReset(); });
  const taken = () => { const d = onChange.mock.lastCall![0] as Date; return [d.getFullYear(), d.getMonth() + 1, d.getDate(), d.getHours(), d.getMinutes()]; };

  it('the hour it was when the wheel opened', async () => {
    phoneIn('Asia/Ho_Chi_Minh', '2026-06-10T17:30:00Z');
    await render(<DateTimeField label="Time" mode="time" value={null} onChange={onChange} placeholder="Pick a time" />);
    phoneIn('Asia/Ho_Chi_Minh', '2026-06-10T18:41:00Z');
    await press('Pick a time');
    expect(shows().slice(11)).toBe('01:41');
    phoneIn('Asia/Ho_Chi_Minh', '2026-06-10T18:42:00Z'); // the wheel stands still meanwhile
    await press('Done');
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(taken().slice(3)).toEqual([1, 41]);
    expect(screen.queryByText('Done')).toBeNull();
  });

  it('today, or the first day that is allowed', async () => {
    phoneIn('Asia/Ho_Chi_Minh', '2026-06-10T17:30:00Z');
    const view = await render(<DateTimeField label="Date" value={null} onChange={onChange} placeholder="Pick a date" />);
    await press('Pick a date'); await press('Done');
    expect(taken().slice(0, 3)).toEqual([2026, 6, 11]);
    await view.rerender(<DateTimeField label="Date" value={null} onChange={onChange} minimumDate={new Date(2026, 6, 1)} placeholder="Pick a date" />);
    await press('Pick a date'); await press('Done');
    expect(taken().slice(0, 3)).toEqual([2026, 7, 1]);
  });

  it('nothing new when there is a value, and nothing when the field closes the wheel again', async () => {
    const view = await render(<DateTimeField label="Time" mode="time" value={new Date(2000, 0, 1, 9, 15)} onChange={onChange} placeholder="Pick a time" />);
    await press('09:15 AM'); await press('Done');
    await view.rerender(<DateTimeField label="Time" mode="time" value={null} onChange={onChange} placeholder="Pick a time" />);
    await press('Pick a time'); await press('Pick a time');
    expect(screen.queryByText('Done')).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe('a screen reader hears what a field is for, before a choice and after it', () => {
  const nothing = () => {};
  it.each([
    ['a day', <DatePickerField key="d" label="Expiry date" value="" onChange={nothing} placeholder="Select a day" />, <DatePickerField key="d" label="Expiry date" value="2031-05-02" onChange={nothing} />, 'Expiry date: Select a day', 'Expiry date: Fri, May 2, 2031'],
    ['a date', <DateTimeField key="d" label="Slot 2 date" value={null} onChange={nothing} onClear={nothing} />, <DateTimeField key="d" label="Slot 2 date" value={new Date(2031, 4, 2)} onChange={nothing} onClear={nothing} />, 'Slot 2 date: Pick a date', 'Slot 2 date: Fri, May 2, 2031'],
    ['an hour', <DateTimeField key="d" label="Start time" mode="time" value={null} onChange={nothing} onClear={nothing} placeholder="Pick a time" />, <DateTimeField key="d" label="Start time" mode="time" value={new Date(2000, 0, 1, 9, 15)} onChange={nothing} onClear={nothing} />, 'Start time: Pick a time', 'Start time: 09:15 AM'],
  ])('%s', async (_what, empty, chosen, before, after) => {
    const view = await render(empty);
    expect(screen.getByRole('button', { name: before })).toBeTruthy();
    expect(screen.queryByLabelText(/^Clear /)).toBeNull();
    await view.rerender(chosen);
    expect(screen.getByRole('button', { name: after })).toBeTruthy();
    expect(screen.getByRole('button', { name: `Clear ${after.split(':')[0]}` })).toBeTruthy(); // and not one "Clear" after another
  });

  it('a name that already is the whole invitation is said once', async () => {
    await render(<DatePickerField label="From date" value="" onChange={nothing} placeholder="From date" />);
    expect(screen.getByLabelText('From date')).toBeTruthy();
  });
});

describe('an iPhone uses the wheel of one field again for the next', () => {
  beforeEach(() => { Platform.OS = 'ios'; Object.assign(mockUsed, { shows: 0, asked: undefined, earliest: undefined, limit: -Infinity }); });
  const today = new Date(2026, 5, 11), nothing = () => {};

  it('a birth date stands there as itself after a day that could not be before today', async () => {
    const first = await render(<DateTimeField label="Date" value={null} onChange={nothing} minimumDate={today} placeholder="Pick a date" />);
    await press('Pick a date'); await press('Done');
    await first.unmount();
    await render(<DatePickerField label="Date of birth" value="1955-03-20" onChange={nothing} />);
    await press('Sun, Mar 20, 1955');
    expect(new Date(mockUsed.shows).toISOString().slice(0, 10)).toBe('1955-03-20');
  });

  it('the earliest day still holds: a wheel turned before it goes back to it, each time', async () => {
    const chosen = jest.fn();
    function Day() {
      const [day, setDay] = React.useState<Date | null>(null);
      return <DateTimeField label="Date" value={day} onChange={(d) => { setDay(d); chosen(d); }} minimumDate={today} placeholder="Pick a date" />;
    }
    await render(<Day />);
    await press('Pick a date');
    for (const early of ['2026-06-10', '1999-12-31']) {
      const before = mockWheel!.value.getTime();
      await turn(early);
      expect(chosen).toHaveBeenLastCalledWith(today);
      expect(mockWheel!.value.getTime()).not.toBe(before); // only a new date moves the wheel
      expect(shows().slice(0, 10)).toBe('2026-06-11');
    }
    await turn('2026-06-12');
    expect((chosen.mock.lastCall![0] as Date).getDate()).toBe(12);
    await turn('2026-06-11'); // the earliest day itself may be chosen
    expect((chosen.mock.lastCall![0] as Date).getDate()).toBe(11);
  });

  it('Android opens a new dialog each time, and that one gets the earliest day', async () => {
    Platform.OS = 'android';
    await render(<DateTimeField label="Date" value={null} onChange={nothing} minimumDate={today} placeholder="Pick a date" />);
    await press('Pick a date');
    expect((mockWheel as WheelProps & { minimumDate?: Date }).minimumDate).toBe(today);
  });
});
