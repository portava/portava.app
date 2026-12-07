import React from 'react';
import { Animated, Linking } from 'react-native';
import { useReducedMotionSetting } from '../../../wall/hooks/useReducedMotionSetting.ts';
import { act, render, fireEvent } from '@testing-library/react-native';
import { getTourPhoto } from '../../../../services/rentABuddy.ts';
import { TourRoute } from '../TourRoute.tsx';
import type { TourStop } from '../types.ts';

// NOTE: Isolate authenticated photo reads from the real Supabase session.
jest.mock('../../../../services/rentABuddy', () => ({ getTourPhoto: jest.fn() }));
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

it('loads the selected slot only and discards an old image response after advancing', async () => {
  let finish!: (value: Awaited<ReturnType<typeof getTourPhoto>>) => void;
  const old = new Promise<Awaited<ReturnType<typeof getTourPhoto>>>(resolve => { finish = resolve; });
  jest.mocked(getTourPhoto).mockReturnValueOnce(old)
    .mockResolvedValueOnce({ ok: true, data: { dataUri: 'data:image/jpeg;base64,dHdv' } });
  const screen = await render(<TourRoute stops={stops} totalStops={3} photoFor={index => ({ surface: 'preview', id: 'package', revision: 3, index })} />);
  expect(getTourPhoto).toHaveBeenCalledTimes(1);
  const [source, signal] = jest.mocked(getTourPhoto).mock.calls[0];
  expect(source).toEqual({ surface: 'preview', id: 'package', revision: 3, index: 0 });
  await fireEvent.press(screen.getByLabelText('Next landmark'));
  expect(signal.aborted).toBe(true);
  await act(async () => { finish({ ok: true, data: { dataUri: 'data:image/jpeg;base64,b25l' } }); });
  const selected = await screen.findByLabelText('Photo of River lookout');
  expect(selected.props.source.uri).toBe('data:image/jpeg;base64,dHdv');
  expect(screen.queryByLabelText('Photo of Old market')).toBeNull();
});
