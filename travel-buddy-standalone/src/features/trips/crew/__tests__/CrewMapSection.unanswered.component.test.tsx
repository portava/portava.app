/** While the crew map asks again after a failure, the section says why the crew is not there, and that it is asking. */
import React from 'react';
import { render, screen } from '@testing-library/react-native';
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
  await first.unmount();
  mockMap = { ...mockMap, error: 'Could not refresh crew locations.' };
  await render(<CrewMapSection tripId="t" />);
  expect(screen.getByText('Could not refresh crew locations.')).toBeTruthy();
  expect(screen.getByLabelText('Loading crew')).toBeTruthy();
});
