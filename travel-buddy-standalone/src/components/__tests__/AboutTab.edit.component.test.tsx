/** The button under one's own "About" opens the page where it is written. It did nothing. */
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { router } from 'expo-router';

jest.mock('expo-router', () => ({ ...jest.requireActual('expo-router'), router: { push: jest.fn() } }));
// NOTE: intentional exhaustive stub — translation is not under test.
jest.mock('../TranslatedContent.tsx', () => ({ TranslatedContent: ({ children }: { children: React.ReactNode }) => children }));

import { AboutTab } from '../AboutTab.tsx';

beforeEach(() => jest.clearAllMocks());

it.each([
  ['Add profile details', {}],
  ['Edit in Passport Settings', { bio: 'Slow trains' }],
])('"%s" opens the profile editor', async (label, more) => {
  await render(<AboutTab isOwner profile={{ id: 'me', ...more } as never} />);
  await fireEvent.press(screen.getByRole('button', { name: label }));
  expect(router.push).toHaveBeenCalledWith('/profile/edit');
});

it('is not offered on the page of somebody else', async () => {
  await render(<AboutTab isOwner={false} profile={{ id: 'you', bio: 'Slow trains' } as never} />);
  expect(screen.queryByRole('button')).toBeNull();
});
