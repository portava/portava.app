/** The large picture of a place fills its frame, which cuts off a browser's own ring: whoever comes to it with the keyboard sees one drawn over it. */
import React from 'react';
import { Platform } from 'react-native';
import { fireEvent, render, screen } from '@testing-library/react-native';

const PLACE_ID = '11111111-1111-4111-8111-111111111111';
jest.mock('../../../services/media/mediaOffline.ts', () => ({
  ...jest.requireActual('../../../services/media/mediaOffline.ts'),
  placeViewOffline: async () => ({
    ok: true,
    data: {
      placeId: '11111111-1111-4111-8111-111111111111', placeName: 'An Thuong 2', stateLabel: null, groups: [], areaName: 'Da Nang', consensus: null,
      currentPicture: { strength: 'low', updatedAt: null, ageMinutes: 12, perspectiveCount: 6, contributorCount: 4, sourceCount: 3, trend: 'steady' },
      heroMedia: [{ id: 'h1', mediaType: 'photo', thumbnailUrl: null, perspectiveKey: null, freshnessLabel: '12m ago', ageMinutes: 12, observationClass: 'observed', freshness: 'live', publishedAt: null, observedAt: null }],
    },
  }),
}));
import { MediaPlacesScreen } from '../screens/MediaPlacesScreen.tsx';

const picture = async () => {
  await render(<MediaPlacesScreen mode="grid" zones={[{ id: PLACE_ID, name: 'An Thuong 2', perspectiveCount: 6, state: null, freshness: 'recent' }] as never} onOpenMedia={() => {}} />);
  await fireEvent.press(screen.getByText('An Thuong 2'));
  return screen.findByLabelText('Perspective');
};
const focus = (matches: boolean) => ({ target: { matches: (what: string) => matches && what === ':focus-visible' } });

afterEach(() => { jest.restoreAllMocks(); });

it('shows the ring for the keyboard and takes it away afterwards, and none for a click', async () => {
  jest.replaceProperty(Platform, 'OS', 'web');
  const hero = await picture();
  await fireEvent(hero, 'focus', focus(false));
  expect(screen.queryByTestId('place-picture-ring')).toBeNull();
  await fireEvent(hero, 'focus', focus(true));
  expect(screen.getByTestId('place-picture-ring')).toBeTruthy();
  await fireEvent(hero, 'blur');
  expect(screen.queryByTestId('place-picture-ring')).toBeNull();
});
