/**
 * Compass Brief (src/components/TripPage.tsx) and the plan item sheet: a hidden
 * gem opened inside a trip carries the trip's id. A "Trip Members Only" gem
 * shows its exact place only on the trip it was put on, so without the id the
 * reveal could not be reached.
 *
 * Run with: npx jest src/components/__tests__/TripPage.gemOpensWithTrip.component.test.tsx
 */
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react-native';

const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: (...args: unknown[]) => mockPush(...args) },
}));

const mockBrief = jest.fn();
jest.mock('../../services/compass.ts', () => ({
  ...jest.requireActual('../../services/compass.ts'),
  fetchCompassTripBrief: (...args: unknown[]) => mockBrief(...args),
}));
// NOTE: stubs, native date and place pickers belong to the edit form only.
jest.mock('../DateTimePickerField', () => ({ DatePickerField: () => null }));
jest.mock('../selectors/GlobalPlacePicker.tsx', () => ({ GlobalPlacePicker: () => null }));

import { CompassTripBrief } from '../TripPage.tsx';
import { PlanItemSheet } from '../itinerary/PlanItemSheet.tsx';

const recommendation = (id: string, type: string) => ({
  id, type, title: `Title of ${type}`, reason: 'Because', city: 'Lisbon', country: 'Portugal',
});

const planItem = (sourceType: string, sourceId: string | null) => ({
  id: 'item-1', tripId: 'trip-1', creatorId: 'user-2', title: 'A stop', category: 'activity', status: 'tentative',
  sourceType, sourceId, dayDate: null, startsAt: null, endsAt: null, locationName: null, notes: null, sortOrder: 1,
  visibility: 'members', lat: null, lng: null, locationIsPrivate: true, warnings: [],
  createdAt: '2026-07-01T00:00:00Z', updatedAt: '2026-07-01T00:00:00Z',
});

const sheet = (item: unknown, onClose = () => {}) => (
  <PlanItemSheet item={item as never} tripId="trip-1" currentUserId="user-1" isOwner={false}
    onClose={onClose} onUpdated={() => {}} onRemoved={() => {}} />
);

describe('a hidden gem opened inside a trip', () => {
  beforeEach(() => { mockPush.mockClear(); });

  it('from the Compass Brief of a trip it carries the trip', async () => {
    mockBrief.mockResolvedValue({ ok: true, data: { recommendations: [recommendation('gem:g-1', 'hidden_gem')] } });
    await render(<CompassTripBrief tripId="trip-1" city="Lisbon" />);
    fireEvent.press(await screen.findByText('View'));
    expect(mockPush).toHaveBeenCalledWith('/gems/g-1?tripId=trip-1');
  });

  it('from the brief of a city without a trip it opens alone', async () => {
    mockBrief.mockResolvedValue({ ok: true, data: { recommendations: [recommendation('gem:g-1', 'hidden_gem')] } });
    await render(<CompassTripBrief city="Lisbon" />);
    fireEvent.press(await screen.findByText('View'));
    expect(mockPush).toHaveBeenCalledWith('/gems/g-1');
  });

  // The second source is the submitter's own entry beside one that another member already has in the plan.
  it.each(['hidden_gem', 'hidden_gem_by_submitter'])('from a plan item (%s) it carries the trip, and closes the sheet first', async (source) => {
    const onClose = jest.fn();
    await render(sheet(planItem(source, 'g-1'), onClose));
    expect(screen.getByText('From Hidden Gem')).toBeTruthy();
    fireEvent.press(screen.getByText('Open this hidden gem'));
    expect(screen.queryByText(/Source ID/)).toBeNull();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(mockPush).not.toHaveBeenCalled(); // the page waits until the sheet is gone
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/gems/g-1?tripId=trip-1'));
  });

  it('a plan item that is no gem offers none', async () => {
    await render(sheet(planItem('place', 'p-1')));
    expect(screen.queryByText('Open this hidden gem')).toBeNull();
  });
});
