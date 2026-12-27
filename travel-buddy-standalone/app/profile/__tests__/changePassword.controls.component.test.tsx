import React from 'react';
import { fireEvent, render } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { changePassword } from '../../../src/services/auth.ts';
import ChangePassword from '../change-password.tsx';

// NOTE: intentionally exhaustive — no live account service in UI tests.
jest.mock('../../../src/services/auth', () => ({ changePassword: jest.fn() }));
// NOTE: intentionally exhaustive — no navigation container in this fixture.
jest.mock('expo-router', () => ({ router: { canGoBack: () => true, back: jest.fn() } }));

it('names both visibility buttons, preserves independent masking and announces mismatches', async () => {
  const screen = await render(
    <SafeAreaProvider initialMetrics={{
      frame: { x: 0, y: 0, width: 390, height: 844 },
      insets: { top: 0, left: 0, right: 0, bottom: 0 },
    }}>
      <ChangePassword />
    </SafeAreaProvider>,
  );
  const button = (name: string) => screen.getByRole('button', { name });
  const first = () => screen.getByLabelText('New password');
  const second = () => screen.getByLabelText('Confirm new password');
  expect(first().props.secureTextEntry).toBe(true);
  await fireEvent.press(button('Show new password'));
  expect(first().props.secureTextEntry).toBe(false);
  expect(second().props.secureTextEntry).toBe(true);
  await fireEvent.press(button('Hide new password'));
  await fireEvent.press(button('Show password confirmation'));
  expect(first().props.secureTextEntry).toBe(true);
  expect(second().props.secureTextEntry).toBe(false);
  await fireEvent.press(button('Hide password confirmation'));
  await fireEvent.changeText(first(), 'sample draft');
  await fireEvent.changeText(second(), 'another draft');
  expect(screen.getByRole('alert').props.accessibilityLiveRegion).toBe('polite');
  await fireEvent.press(button('Save password'));
  expect(changePassword).not.toHaveBeenCalled();
  await fireEvent.changeText(second(), 'sample draft');
  expect(screen.queryByRole('alert')).toBeNull();
  expect(button('Save password').props.accessibilityState.disabled).toBe(false);
  await fireEvent.press(button('Back'));
  expect(router.back).toHaveBeenCalledTimes(1);
});
