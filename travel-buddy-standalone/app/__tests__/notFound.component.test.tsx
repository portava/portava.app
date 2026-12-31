import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';

const mockReplace = jest.fn();
// NOTE: only what this page uses; the real module needs a navigator around it.
jest.mock('expo-router', () => ({ router: { replace: (to: string) => mockReplace(to) }, Stack: { Screen: () => null } }));

import NotFoundScreen from '../+not-found.tsx';

it('a link that names no page says so, and leads to the start page', async () => {
  await render(<NotFoundScreen />);
  expect(screen.getByRole('header', { name: 'Page not found' })).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Go to the start page' }));
  expect(mockReplace).toHaveBeenCalledWith('/');
});
