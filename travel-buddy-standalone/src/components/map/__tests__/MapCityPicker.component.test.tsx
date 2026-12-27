/** The real picker: a popular city that is tapped reaches the map with a position, and the picker closes first. */
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { setDiscoveryViewerFromSession } from '../../../services/discoveryViewerScope.ts';
import { MapCityPicker, viewOf } from '../MapCityPicker.tsx';

it('hands over the tapped city with its position', async () => {
  setDiscoveryViewerFromSession(null); // it takes no choice before it is known whose it is
  const told: string[] = [];
  const onPick = jest.fn(() => { told.push('pick'); });
  const metrics = { frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, left: 0, right: 0, bottom: 34 } };
  const picker = (visible: boolean) => <SafeAreaProvider initialMetrics={metrics}><MapCityPicker visible={visible} onClose={() => { told.push('close'); }} onPick={onPick} /></SafeAreaProvider>;
  await render(picker(true));
  expect(screen.getByText('Go to a city')).toBeTruthy();
  await act(async () => { fireEvent.press(screen.getAllByText(/^Bangkok/)[0]!); });
  await waitFor(() => expect(onPick).toHaveBeenCalledWith(expect.objectContaining({ name: 'Bangkok' }), expect.objectContaining({ center: [expect.any(Number), expect.any(Number)], zoom: 11 })));
  expect(onPick).toHaveBeenCalledTimes(1);
  expect(told).toEqual(['close', 'pick']);
  await screen.rerender(picker(false));
  await screen.rerender(picker(true));
  await act(async () => { fireEvent.press(screen.getByLabelText('Close place picker')); });
  expect(told).toEqual(['close', 'pick', 'close']);
  expect(onPick).toHaveBeenCalledTimes(1);
});

it('shows a country from further away, and nothing for a choice without a usable position', () => {
  expect(viewOf({ type: 'country', lat: 18, lng: 105 })).toEqual({ center: [105, 18], zoom: 4, duration: 700 });
  expect(viewOf({ type: 'city', lat: null, lng: 105 })).toBeNull();
  expect(viewOf({ type: 'city', lat: NaN, lng: 105 })).toBeNull();
});
