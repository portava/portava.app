import React from 'react';
import { Animated, Linking } from 'react-native';
import { useReducedMotionSetting } from '../../../wall/hooks/useReducedMotionSetting';
import { render, fireEvent } from '@testing-library/react-native';
import { TourRoute } from '../TourRoute';
import type { TourStop } from '../types';

jest.mock('../../../wall/hooks/useReducedMotionSetting', () => ({ ...jest.requireActual('../../../wall/hooks/useReducedMotionSetting'), useReducedMotionSetting: jest.fn(() => true) }));
const stops: TourStop[] = [
  { landmark: 'Old market', kind: 'market', teaser: 'Coffee roaster', preview: true, details: 'Entrance 7', minutes: 20 },
  { landmark: 'River lookout', kind: 'viewpoint', teaser: 'Sunset over the river', preview: true, details: 'Gate 3', minutes: 30 },
];

it('navigates featured stops with reduced motion and opens only the selected landmark and city in Maps', async () => {
  const maps = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
  try {
    const screen = await render(<TourRoute stops={stops} totalStops={4} city="Sunrise" />);
    expect(screen.getByText('2 featured · 4 tour stops')).toBeTruthy();
    expect(screen.queryByText('Entrance 7')).toBeNull();
    await fireEvent.press(screen.getByLabelText('Next landmark'));
    expect(screen.getByText('Sunset over the river')).toBeTruthy();
    expect(maps).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByLabelText('View River lookout in maps'));
    expect(maps).toHaveBeenCalledWith('https://www.google.com/maps/search/?api=1&query=River%20lookout%2C%20Sunrise');
    await fireEvent.press(screen.getByLabelText('Landmark 1, Old market'));
    expect(screen.getByText('Old market')).toBeTruthy();
  } finally { maps.mockRestore(); }
});

it('shows guest notes and visit duration in the confirmed tour', async () => {
  const screen = await render(<TourRoute stops={stops} totalStops={2} booked />);
  expect(screen.getByText('Entrance 7')).toBeTruthy();
  expect(screen.getByText('20 min')).toBeTruthy();
});

it('moves the route marker to the selected stop only when motion is enabled', async () => {
  jest.mocked(useReducedMotionSetting).mockReturnValue(false);
  const timing = jest.spyOn(Animated, 'timing');
  try {
    const screen = await render(<TourRoute stops={stops} totalStops={2} />);
    expect(timing).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByLabelText('Next landmark'));
    expect(timing).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ toValue: 62, useNativeDriver: true }));
    await screen.unmount();
    timing.mockClear();
    jest.mocked(useReducedMotionSetting).mockReturnValue(true);
    const still = await render(<TourRoute stops={stops} totalStops={2} />);
    await fireEvent.press(still.getByLabelText('Next landmark'));
    expect(still.getByText('River lookout')).toBeTruthy();
    expect(timing).not.toHaveBeenCalled();
  } finally { timing.mockRestore(); jest.mocked(useReducedMotionSetting).mockReturnValue(true); }
});
