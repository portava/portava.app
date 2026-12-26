/** A hidden gem on the map of "Now" opens. Its row and its zone did nothing there, on the gems lens they did. */
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { MediaWorldScreen } from '../screens/MediaWorldScreen.tsx';

const mockFetchMapProjection = jest.fn();
jest.mock('../services/mediaProjection.ts', () => ({ ...jest.requireActual('../services/mediaProjection.ts'), fetchPlaces: jest.fn(async () => ({ ok: false, data: null, errorKind: 'network' })) }));
jest.mock('../../../services/mapProjection.ts', () => ({ ...jest.requireActual('../../../services/mapProjection.ts'), fetchMapProjection: (...args: unknown[]) => mockFetchMapProjection(...args) }));

it('opens the gem that is pressed', async () => {
  mockFetchMapProjection.mockResolvedValue({ ok: true, data: { enabled: true, objects: [
    { id: 'gem:a', kind: 'hidden_gem', title: 'Gem a', privacyClass: 'approximate', renderingPriority: 1, geometry: { type: 'Point', coordinates: [108.2, 16.1] } },
  ] } });
  const open = jest.fn();
  await render(<MediaWorldScreen state={{ status: 'ready', data: { city: { id: 'c', name: 'Da Nang' } } } as never} mode="map" center={{ lat: 16, lng: 108 }} onOpenGem={open} />);
  await fireEvent.press(await screen.findByTestId('media-map-gem-row-a'));
  expect(open).toHaveBeenCalledWith('a');
});
