/**
 * Trip crew. Blocking a member removes their card, and with it the button that
 * opened the menu. Screen reader focus moves to the nearest remaining card, or
 * to the crew list title when no other menu is left.
 */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { Platform } from 'react-native';
import { moveAccessibilityFocusTo } from '../../../../platform/input-assistance/components/a11yFocus.ts';
import { CrewMapSection } from '../CrewMapSection.tsx';

// NOTE: replace only the native focus bridge.
jest.mock('../../../../platform/input-assistance/components/a11yFocus.ts', () => ({
  ...jest.requireActual('../../../../platform/input-assistance/components/a11yFocus.ts'),
  moveAccessibilityFocusTo: jest.fn(() => true),
}));
// NOTE: intentionally exhaustive. No account writes.
jest.mock('../../../../services/blocks.ts', () => ({ blockUser: jest.fn(async () => ({ ok: true })) }));
// NOTE: intentionally exhaustive. The card hides itself after a confirmed block.
jest.mock('../../../../context/BlockedIdsContext.tsx', () => ({
  useBlockedIds: () => ({ blockedIds: new Set(), blockerIds: new Set(), addBlock: jest.fn(), isLoading: false }),
}));
const mockMember = (userId: string, name: string) => ({ userId, name, handle: userId, avatarUrl: null, statusLabel: 'not_shared',
  areaLabel: null, planCheckInStatus: null, safeReturnActive: false, liveShareActive: false, liveShareExpiresAt: null,
  ghostMode: false, updatedAt: '2026-12-16T12:00:00Z' });
const mockCrew = [mockMember('a', 'Ana'), mockMember('b', 'Ben')];
let mockError: string | null = null;
// NOTE: intentionally exhaustive. A loaded crew of two.
jest.mock('../../../../hooks/useTripCrewMap.ts', () => ({ useTripCrewMap: () => ({
  members: mockCrew, totalCount: 2, featureEnabled: true, loading: false, error: mockError, refresh: jest.fn(),
}) }));
// NOTE: intentional stub. Not under test.
jest.mock('../../../../components/ui/Avatar.tsx', () => ({ Avatar: () => null }));
// NOTE: intentional stub. Reads the API.
jest.mock('../ArrivalBoard.tsx', () => ({ ArrivalBoard: () => null }));
// NOTE: intentional stub. Reads the API.
jest.mock('../CrewCallCard.tsx', () => ({ CrewCallCard: () => null }));
// NOTE: intentional stub. Reads the API.
jest.mock('../TripNearbyCard.tsx', () => ({ TripNearbyCard: () => null }));
// NOTE: intentional stub. Stays closed.
jest.mock('../LiveShareSheet.tsx', () => ({ LiveShareSheet: () => null }));

const focus = moveAccessibilityFocusTo as jest.Mock;
const native = Platform.OS;
beforeEach(() => { Platform.OS = 'android'; });
afterEach(() => { Platform.OS = native; jest.useRealTimers(); });

async function block(name: string) {
  focus.mockClear();
  await fireEvent.press(screen.getByRole('button', { name: `More options for ${name}` }));
  await fireEvent.press(screen.getByRole('button', { name: 'Block' }));
  jest.useFakeTimers();
  await fireEvent.press(screen.getByRole('button', { name: 'Block' }));
  await act(async () => { jest.advanceTimersByTime(2000); });
  jest.useRealTimers();
}

it('moves to the remaining card, then the list title', async () => {
  await render(<CrewMapSection tripId="t" />);
  await block('Ben');
  expect(focus).toHaveBeenCalledTimes(1);
  expect(focus.mock.lastCall![0].props.accessibilityLabel).toBe('More options for Ana');
  await block('Ana');
  expect(focus).toHaveBeenCalledTimes(1);
  expect(focus.mock.lastCall![0].props.testID).toBe('crew-list-title');
});

it('a crew kept through a failed refresh stays listed, under the line that says so', async () => {
  mockError = 'Could not refresh crew locations. Showing the last answer.';
  try {
    await render(<CrewMapSection tripId="t" />);
    expect(screen.getByText(mockError)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'More options for Ana' })).toBeTruthy();
  } finally { mockError = null; }
});
