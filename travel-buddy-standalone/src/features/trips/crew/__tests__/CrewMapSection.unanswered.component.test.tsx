/** While the crew map asks again after a failure, the section says why the crew is not there, and that it is asking. */
import React from 'react';
import { StyleSheet } from 'react-native';
import { render, screen } from '@testing-library/react-native';
import { brand } from '../../../../theme/brand.ts';
import { CrewMapSection } from '../CrewMapSection.tsx';

let mockMap = { members: [], totalCount: 0, featureEnabled: true, loading: true, error: null as string | null, refresh: jest.fn() };
// NOTE: intentionally exhaustive. What the hook answers is the input here.
jest.mock('../../../../hooks/useTripCrewMap.ts', () => ({ useTripCrewMap: () => mockMap }));
// NOTE: intentionally exhaustive. Nobody is blocked.
jest.mock('../../../../context/BlockedIdsContext.tsx', () => ({
  useBlockedIds: () => ({ blockedIds: new Set(), blockerIds: new Set(), addBlock: jest.fn(), isLoading: false }),
}));
// NOTE: intentional stub. Reads the API.
jest.mock('../ArrivalBoard.tsx', () => ({ ArrivalBoard: () => null }));
// NOTE: intentional stub. Reads the API.
jest.mock('../CrewCallCard.tsx', () => ({ CrewCallCard: () => null }));
// NOTE: intentional stub. Reads the API.
jest.mock('../TripNearbyCard.tsx', () => ({ TripNearbyCard: () => null }));
// NOTE: intentional stub. Not under test.
jest.mock('../useCrewSharing.ts', () => ({ useCrewSharing: () => ({ prefs: null, own: [], loading: false, saving: false, stopping: false, warning: '', reload: jest.fn() }) }));
// NOTE: intentionally exhaustive. One viewer throughout.
jest.mock('../../../../hooks/usePrivateSurfaceKey.ts', () => ({ usePrivateSurfaceKey: () => 'alice', usePrivateFocusEffect: () => {} }));

it('keeps the reason on screen beside the spinner; a first load has only the spinner', async () => {
  const first = await render(<CrewMapSection tripId="t" />);
  expect(screen.getByLabelText('Loading crew')).toBeTruthy();
  expect(screen.queryByText(/Could not refresh/)).toBeNull();
  expect(screen.getByText('Crew members')).toBeTruthy();
  expect(screen.queryByText(/0 crew members/)).toBeNull(); // nobody was counted yet
  await first.unmount();
  mockMap = { ...mockMap, error: 'Could not refresh crew locations.' };
  await render(<CrewMapSection tripId="t" />);
  expect(screen.getByText('Could not refresh crew locations.')).toBeTruthy();
  expect(screen.getByLabelText('Loading crew')).toBeTruthy();
});

it('says that it could not check who has arrived, and only then', async () => {
  const mate = { userId: 'mate', name: 'Mate', handle: null, avatarUrl: null, statusLabel: 'not_shared', areaLabel: null, planCheckInStatus: null, safeReturnActive: false, liveShareActive: false, liveShareExpiresAt: null, ghostMode: false, updatedAt: null };
  const before = mockMap, known = { ...before, members: [mate], totalCount: 1, loading: false, error: null, arrivalsUnknown: false } as unknown as typeof mockMap;
  const text = /Could not check who has arrived/;
  mockMap = known;
  const first = await render(<CrewMapSection tripId="t" />);
  expect(screen.queryByText(text)).toBeNull();
  await first.unmount();
  mockMap = { ...known, arrivalsUnknown: true } as unknown as typeof mockMap;
  await render(<CrewMapSection tripId="t" />);
  expect(screen.getByText(text)).toBeTruthy();
  mockMap = before;
});

it('a place that is only last known does not look like somebody who arrived', async () => {
  const mate = { name: 'Mate', handle: null, avatarUrl: null, areaLabel: 'Baixa', planCheckInStatus: null, safeReturnActive: false, liveShareActive: false, liveShareExpiresAt: null, ghostMode: false, updatedAt: null };
  const before = mockMap;
  mockMap = { ...before, members: [{ ...mate, userId: 'a', statusLabel: 'arrived' }, { ...mate, userId: 'b', statusLabel: 'live_sharing_active', liveShareActive: true, freshnessClass: 'LAST_KNOWN', observedAt: '2026-09-13T10:00:00.000Z' }], totalCount: 2, loading: false } as unknown as typeof mockMap;
  await render(<CrewMapSection tripId="t" />);
  expect(screen.queryByTestId('crew-density-live')).toBeNull();
  // White is an arrival, and pale grey beside it was taken for one.
  expect(StyleSheet.flatten(screen.getByTestId('crew-density-last-known').props.style).backgroundColor).toBe(brand.secondary);
  mockMap = before;
});
