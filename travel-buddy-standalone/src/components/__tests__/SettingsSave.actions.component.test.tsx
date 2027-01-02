import React from 'react';
import { fireEvent, render } from '@testing-library/react-native';
import { SaveBar, SaveButton } from '../settings/SettingsUI.tsx';

it.each([SaveButton, SaveBar])('announces the current save action and allows retry for %p', async Control => {
  const press = jest.fn();
  const view = await render(<Control state="saving" label="Save preferences" onPress={press} />);
  const saving = view.getByRole('button', { name: 'Save preferences' });
  expect(saving).toBeBusy();
  await fireEvent.press(saving);
  await view.rerender(<Control state="saved" onPress={press} />);
  await fireEvent.press(view.getByRole('button', { name: 'Saved' }));
  expect(press).not.toHaveBeenCalled();
  await view.rerender(<Control state="error" onPress={press} />);
  await fireEvent.press(view.getByRole('button', { name: 'Retry' }));
  expect(press).toHaveBeenCalledTimes(1);
});
