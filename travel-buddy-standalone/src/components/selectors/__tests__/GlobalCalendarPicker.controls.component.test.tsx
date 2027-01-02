import React from 'react';
import { fireEvent, render } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { GlobalCalendarPicker } from '../GlobalCalendarPicker.tsx';
import { toISODate } from '../../../lib/dateTime/formatters.ts';

function wrapper({ children }: React.PropsWithChildren) {
  return <SafeAreaProvider initialMetrics={{
    frame: { x: 0, y: 0, width: 390, height: 844 },
    insets: { top: 0, left: 0, right: 0, bottom: 0 },
  }}>{children}</SafeAreaProvider>;
}

it('names month navigation, full dates and dismissal across a year boundary', async () => {
  const close = jest.fn();
  const screen = await render(<GlobalCalendarPicker visible mode="single" allowPast value="2030-12-31"
    onCancel={close} onConfirm={jest.fn()} />, { wrapper });
  const button = (name: string) => screen.getByRole('button', { name });
  expect(button('Dec 31, 2030').props.accessibilityState.selected).toBe(true);
  await fireEvent.press(button('Next month'));
  expect(button('Jan 1, 2031')).toBeTruthy();
  await fireEvent.press(button('Previous month'));
  expect(button('Dec 31, 2030')).toBeTruthy();
  await fireEvent.press(button('Close calendar'));
  expect(close).toHaveBeenCalledTimes(1);
});

it('does not let Today bypass a blocked date', async () => {
  const confirm = jest.fn();
  const screen = await render(<GlobalCalendarPicker visible mode="single" disabledDates={[toISODate(new Date())]}
    onCancel={jest.fn()} onConfirm={confirm} />, { wrapper });
  await fireEvent.press(screen.getByText('Today'));
  await fireEvent.press(screen.getByText('Confirm'));
  expect(confirm).not.toHaveBeenCalled();
});

it('rechecks both endpoints when availability changes while the calendar is open', async () => {
  const confirm = jest.fn();
  const picker = (disabledDates: string[]) => <GlobalCalendarPicker visible mode="range" allowPast
    value={{ start: '2030-12-01', end: '2030-12-03' }} disabledDates={disabledDates}
    onCancel={jest.fn()} onConfirm={confirm} />;
  const screen = await render(picker([]), { wrapper });
  await screen.rerender(picker(['2030-12-03']));
  await fireEvent.press(screen.getByText('Confirm'));
  expect(confirm).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByText('Clear'));
  expect(confirm).toHaveBeenCalledWith({ start: null, end: null });
});
