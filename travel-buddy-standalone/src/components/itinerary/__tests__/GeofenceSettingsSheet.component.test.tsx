/** A meeting place that is stored stays when something else is changed: the sheet sent "0, 0" for it, and the server moved it there. */
import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 47, bottom: 34, left: 0, right: 0 }),
}));
jest.mock('../../../services/geofence.ts', () => ({ ...jest.requireActual('../../../services/geofence.ts'), setGeofence: jest.fn(async () => ({ ok: true })) }));
// NOTE: intentional exhaustive stub — the place search has its own suites; here it answers with one place.
jest.mock('../../selectors/GlobalPlacePicker.tsx', () => {
  const { Text } = jest.requireActual('react-native');
  return { GlobalPlacePicker: ({ onSelect }: { onSelect: (place: object) => void }) => (
    <Text onPress={() => onSelect({ displayName: 'Harbour gate', lat: 10.3, lng: 123.9, city: 'Cebu', neighborhood: null })}>pick the harbour</Text>
  ) };
});

import { setGeofence, type GeofenceData } from '../../../services/geofence.ts';
import { GeofenceSettingsSheet } from '../GeofenceSettingsSheet.tsx';

const stored: GeofenceData = {
  id: 'point', publicPreviewLevel: 'neighborhood', hostEnabled: true, locationName: 'Noodle bar', city: 'Cebu', checkInRequired: true, checkInRadiusM: 150,
  checkInWindowStart: '2030-05-10T09:00:00.000Z', checkInWindowEnd: null,
};
const open = (existing: GeofenceData | null) => render(<GeofenceSettingsSheet tripId="trip" isOwner featureEnabled existing={existing} onClose={() => {}} onSaved={() => {}} />);
const saved = async () => {
  await fireEvent.press(screen.getByText('Save'));
  await waitFor(() => expect(setGeofence).toHaveBeenCalledTimes(1));
  return jest.mocked(setGeofence).mock.calls[0]![1];
};
beforeEach(() => jest.mocked(setGeofence).mockClear());

it('sends no place when only the distance was changed, and keeps the check-in hours', async () => {
  await open(stored);
  expect(screen.getByText('Location pinned')).toBeTruthy();
  await fireEvent.press(screen.getByText('250 m'));
  const body = await saved();
  expect(body).toMatchObject({ checkInRadiusM: 250, locationName: 'Noodle bar', checkInWindowStart: stored.checkInWindowStart });
  expect(body).not.toHaveProperty('lat');
  expect(body).not.toHaveProperty('lng');
});

it('sends and shows the place that was found by its name', async () => {
  await open(null);
  await fireEvent.press(screen.getByText('Search for a place'));
  await fireEvent.press(screen.getByText('pick the harbour'));
  expect(screen.getByText('Location pinned')).toBeTruthy();
  expect(await saved()).toMatchObject({ lat: 10.3, lng: 123.9, locationName: 'Harbour gate', city: 'Cebu' });
});

it.each([['there is none yet', null], ['the stored one was lost', { ...stored, placeMissing: true }]])('asks for the place when %s', async (_when, existing) => {
  await open(existing);
  await fireEvent.press(screen.getByText('Save'));
  expect(screen.getByText('Choose the meeting place first.')).toBeTruthy();
  expect(setGeofence).not.toHaveBeenCalled();
});
