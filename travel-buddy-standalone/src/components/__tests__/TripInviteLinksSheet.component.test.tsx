import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { router } from 'expo-router';
import { TripInviteLinksSheet } from '../TripInviteLinksSheet.tsx';
import { getInviteLinks } from '../../services/trips.ts';

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn() },
}));
// NOTE: intentionally exhaustive — the sheet reads and revokes links only.
jest.mock('../../services/trips.ts', () => ({ getInviteLinks: jest.fn(), revokeInviteLink: jest.fn() }));
// NOTE: intentionally exhaustive — no remote images in the joiner fixture.
jest.mock('../ui/Avatar.tsx', () => ({ Avatar: () => null }));

afterEach(() => { jest.useRealTimers(); jest.clearAllMocks(); });

it('calls a joiner who shows no name by their handle, and one the server names in no way "Someone"', async () => {
  jest.mocked(getInviteLinks).mockResolvedValue([{
    id: 'link', token: 'example', useCount: 2, maxUses: null, expiresAt: null,
    createdAt: '2026-01-01T00:00:00Z', revokedAt: null,
    isActive: true, isRevoked: false, isExpired: false, isExhausted: false,
    joiners: [{ id: 'one', name: null, handle: 'lab_ana', avatarUrl: null }, { id: 'two', name: null, handle: null, avatarUrl: null }],
  }] as unknown as Awaited<ReturnType<typeof getInviteLinks>>);
  await render(<TripInviteLinksSheet visible tripId="trip" onDismiss={jest.fn()} />);
  expect(await screen.findByText('@lab_ana')).toBeTruthy();
  expect(screen.getByText('Someone')).toBeTruthy();
});

it('dismisses the invite sheet before navigating to a joiner profile', async () => {
  jest.useFakeTimers();
  const dismiss = jest.fn();
  jest.mocked(getInviteLinks).mockResolvedValue([{
    id: 'link', token: 'example', useCount: 1, maxUses: null, expiresAt: null,
    createdAt: '2026-01-01T00:00:00Z', revokedAt: null,
    isActive: true, isRevoked: false, isExpired: false, isExhausted: false,
    joiners: [{ id: 'one', name: 'Mai', handle: 'mai', avatarUrl: null }],
  }]);
  await render(<TripInviteLinksSheet visible tripId="trip" onDismiss={dismiss} />);
  await fireEvent.press(await screen.findByText('Mai'));
  expect(dismiss).toHaveBeenCalledTimes(1);
  expect(router.push).not.toHaveBeenCalled();
  await act(async () => { jest.advanceTimersByTime(400); });
  expect(router.push).toHaveBeenCalledWith('/profile/mai');
});
