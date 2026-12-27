/** A picker that opens over a field puts the keyboard away, so that what was picked stays in sight when it closes. */
import React from 'react';
import { Keyboard, Platform } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { GlobalCalendarPicker } from '../GlobalCalendarPicker.tsx';
import { GlobalTimePicker } from '../GlobalTimePicker.tsx';
import { DatePickerField as WheelField } from '../../DateTimePickerField';
import { DatePickerField } from '../../DatePickerField';
import { useKeyboardAway } from '../../../hooks/useKeyboardAway.ts';

jest.mock('react-native-safe-area-context', () => ({ ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));

const nothing = () => {};
let away: jest.SpyInstance;
/** What stood on the screen when the keyboard was told to go: the iPhone notes the field when a sheet appears. */
let sheetThen: unknown;
beforeEach(() => { sheetThen = undefined; away = jest.spyOn(Keyboard, 'dismiss').mockImplementation(() => { sheetThen = screen.queryByText('My sheet'); }); });
afterEach(() => { away.mockRestore(); });

test.each([
  ['time', (visible: boolean) => <GlobalTimePicker title="My sheet" visible={visible} value={null} onChange={nothing} onClose={nothing} />],
  ['calendar', (visible: boolean) => <GlobalCalendarPicker title="My sheet" visible={visible} mode="single" value={null} onConfirm={nothing} onCancel={nothing} />],
] as const)('the %s sheet puts the keyboard away when it opens, and only then', async (_name, sheet) => {
  const page = await render(sheet(false));
  expect(away).not.toHaveBeenCalled();
  await page.rerender(sheet(true));
  expect(away).toHaveBeenCalledTimes(1);
  expect(sheetThen).toBeNull();
  expect(screen.getByText('My sheet')).toBeTruthy();
  await page.rerender(sheet(false));
  expect(screen.queryByText('My sheet')).toBeNull();
  expect(away).toHaveBeenCalledTimes(1);
});

test('with the keyboard up the sheet waits until it is gone, or until that takes too long', async () => {
  jest.useFakeTimers();
  const up = jest.spyOn(Keyboard, 'isVisible').mockReturnValue(true);
  let gone = nothing;
  const listen = jest.spyOn(Keyboard, 'addListener').mockImplementation(((event: string, then: () => void) => { if (event === 'keyboardDidHide') gone = then; return { remove: () => { gone = nothing; } }; }) as never);
  const sheet = (visible: boolean) => <GlobalTimePicker title="My sheet" visible={visible} value={null} onChange={nothing} onClose={nothing} />;
  const page = await render(sheet(false));
  await page.rerender(sheet(true));
  expect(away).toHaveBeenCalledTimes(1);
  expect(screen.queryByText('My sheet')).toBeNull();
  await act(async () => { gone(); });
  expect(screen.getByText('My sheet')).toBeTruthy();
  await page.rerender(sheet(false));
  await page.rerender(sheet(true));
  expect(screen.queryByText('My sheet')).toBeNull();
  await act(async () => { jest.advanceTimersByTime(700); });
  expect(screen.getByText('My sheet')).toBeTruthy();
  up.mockRestore(); listen.mockRestore(); jest.useRealTimers();
});

test('Android draws the sheet once, right away: a second time would open its clock twice', async () => {
  const system = Platform.OS;
  Platform.OS = 'android';
  const drawn: boolean[] = [];
  const Sheet = ({ open }: { open: boolean }) => { drawn.push(useKeyboardAway(open)); return null; };
  const page = await render(<Sheet open={false} />);
  await page.rerender(<Sheet open />);
  Platform.OS = system;
  expect(drawn).toEqual([false, true]);
  expect(away).toHaveBeenCalledTimes(1);
});

test('the fields that open a wheel put it away too', async () => {
  await render(<><WheelField label="Time" value={null} onChange={nothing} placeholder="Pick an hour" mode="time" /><DatePickerField label="Date" value="2026-12-27" onChange={nothing} /></>);
  await fireEvent.press(screen.getByLabelText('Time: Pick an hour'));
  expect(away).toHaveBeenCalledTimes(1);
  await fireEvent.press(screen.getByText(/Dec 27/));
  expect(away).toHaveBeenCalledTimes(2);
});
