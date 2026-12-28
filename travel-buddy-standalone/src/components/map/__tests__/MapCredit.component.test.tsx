/** The full map and Discover's map showed the work of OpenStreetMap and OpenFreeMap and named neither. */
import React from 'react';
import { Alert } from 'react-native';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { MapCredit } from '../MapCredit.tsx';
// NOTE: intentional stub — the attribution action delegates to the app browser.
jest.mock('../../../lib/inAppBrowser.ts', () => ({ openInAppBrowser: jest.fn().mockResolvedValue(true) }));
import { openInAppBrowser } from '../../../lib/inAppBrowser.ts';

it('names OpenStreetMap at once, and everybody else with a tap', async () => {
  const asked = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  await render(<MapCredit />);
  expect(screen.getByText('© OpenStreetMap')).toBeTruthy();
  await fireEvent.press(screen.getByLabelText('About this map'));
  expect(asked).toHaveBeenCalledWith('About this map', 'OpenFreeMap © OpenMapTiles Data from OpenStreetMap', expect.any(Array));
  expect(openInAppBrowser).not.toHaveBeenCalled();
  asked.mock.calls[0][2]?.find(button => button.text === 'Copyright page')?.onPress?.();
  expect(openInAppBrowser).toHaveBeenCalledWith('https://www.openstreetmap.org/copyright', {
    source: { title: 'Map credits', subtitle: 'OpenStreetMap' },
  });
  asked.mockRestore();
});
