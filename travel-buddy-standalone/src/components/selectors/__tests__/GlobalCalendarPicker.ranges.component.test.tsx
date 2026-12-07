import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { GlobalCalendarPicker } from '../GlobalCalendarPicker.tsx';
import { toISODate } from '../../../lib/dateTime/formatters.ts';

jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

it('withholds the last day of a multi-year vacation and confirms the following day', async () => {
  const onConfirm = jest.fn();
  const props = { visible: true, mode: 'single' as const, value: '2099-02-18', onConfirm, onCancel: jest.fn() };
  const view = await render(<GlobalCalendarPicker {...props} />);
  // The host schedule can arrive after the picker has restored the selection.
  await view.rerender(<GlobalCalendarPicker {...props} disabledRanges={[{ startDate: '2095-05-01', endDate: '2099-02-18' }]} />);
  await fireEvent.press(screen.getByText('18'));
  await fireEvent.press(screen.getByText('Confirm'));
  expect(onConfirm).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByText('19'));
  await fireEvent.press(screen.getByText('Confirm'));
  expect(onConfirm).toHaveBeenCalledWith('2099-02-19');
});

it('honors a closed day when the traveler uses the Today shortcut', async () => {
  const day = toISODate(new Date());
  const onConfirm = jest.fn();
  await render(<GlobalCalendarPicker visible mode="single" disabledRanges={[{ startDate: day, endDate: day }]} onConfirm={onConfirm} onCancel={jest.fn()} />);
  await fireEvent.press(screen.getByText('Today'));
  await fireEvent.press(screen.getByText('Confirm'));
  expect(onConfirm).not.toHaveBeenCalled();
});
