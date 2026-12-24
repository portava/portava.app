/** The full map and Discover's map showed the work of OpenStreetMap and OpenFreeMap and named neither. */
import React from 'react';
import { Alert } from 'react-native';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { MapCredit } from '../MapCredit.tsx';

it('names OpenStreetMap at once, and everybody else with a tap', async () => {
  const asked = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  await render(<MapCredit />);
  expect(screen.getByText('© OpenStreetMap')).toBeTruthy();
  await fireEvent.press(screen.getByLabelText('About this map'));
  expect(asked).toHaveBeenCalledWith('About this map', 'OpenFreeMap © OpenMapTiles Data from OpenStreetMap', expect.any(Array));
  asked.mockRestore();
});
