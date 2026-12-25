import React from 'react';
import { Platform } from 'react-native';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { DatePickerField } from '../DatePickerField';

const mockWheel = jest.fn();
jest.mock('@react-native-community/datetimepicker', () => (props: { value: Date }) => { mockWheel(props.value); return null; });

it('opens the wheel of the phone at noon of the stored day, which is that day also where the clocks of its year were others', async () => {
  const os = Platform.OS;
  Object.assign(Platform, { OS: 'android' });
  try {
    await render(<DatePickerField value="1975-05-12" onChange={() => {}} />);
    await fireEvent.press(screen.getByText('Mon, May 12, 1975'));
    expect(mockWheel).toHaveBeenLastCalledWith(new Date('1975-05-12T12:00:00.000Z'));
  } finally { Object.assign(Platform, { OS: os }); }
});
