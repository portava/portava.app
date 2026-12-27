/**
 * The place sheet opens at its smallest size. Dragging its handle was the only way to the rest of it, so a person who
 * uses a screen reader or a switch could not read it, and no gesture closed it.
 */
import React from 'react';
import { Dimensions, StyleSheet } from 'react-native';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { LivePlaceSheet } from '../LivePlaceSheet.tsx';
import { point, type MapObject } from '../../../types/mapObjects.ts';

beforeAll(() => { jest.spyOn(Dimensions, 'get').mockReturnValue({ width: 375, height: 667, scale: 2, fontScale: 1 }); });
afterAll(() => { jest.restoreAllMocks(); });

jest.mock('../../../features/map/telemetry/mapTelemetry', () => ({
  ...jest.requireActual('../../../features/map/telemetry/mapTelemetry'),
  emitMapEvent: jest.fn(),
}));

const PLACE: MapObject = {
  id: 'place:p1',
  kind: 'place',
  geometry: point(16.05, 108.22),
  title: 'Cong Caphe',
  privacyClass: 'place_level',
  renderingPriority: 50,
  interaction: { actions: ['view'], opensSheet: true },
} as MapObject;

const onSnapChange = jest.fn(), onClose = jest.fn();
const open = (initialSnap?: 'peek' | 'half' | 'full') =>
  render(<LivePlaceSheet object={PLACE} onClose={onClose} onSnapChange={onSnapChange} initialSnap={initialSnap} />);
const handle = () => screen.getByTestId('live-place-handle');
const state = () => [handle().props.accessibilityLabel, handle().props.accessibilityState?.expanded];
const actions = () => (handle().props.accessibilityActions ?? []).map((a: { label: string }) => a.label);
const act = async (label: string) => {
  const { name } = handle().props.accessibilityActions.find((a: { label: string }) => a.label === label);
  await fireEvent(handle(), 'accessibilityAction', { nativeEvent: { actionName: name } });
};

beforeEach(() => { onSnapChange.mockClear(); onClose.mockClear(); });

test('the handle is a button that opens the sheet step by step and says how it stands', async () => {
  await open();
  expect(screen.getByRole('button', { name: 'Show more' })).toBeTruthy();
  expect(state()).toEqual(['Show more', false]);
  await fireEvent.press(handle());
  expect(state()).toEqual(['Show more', true]);
  await fireEvent.press(handle());
  expect(state()).toEqual(['Show less', true]);
  await fireEvent.press(handle());
  expect(onSnapChange.mock.calls.flat()).toEqual(['half', 'full', 'half']);
});

test('a screen reader can go both ways from the middle, and only where there is more or less', async () => {
  await open();
  expect(actions()).toEqual(['Show more']);
  await act('Show more');
  expect(actions()).toEqual(['Show more', 'Show less']);
  await act('Show less');
  expect(state()).toEqual(['Show more', false]);
  await act('Show more');
  await act('Show more');
  expect(actions()).toEqual(['Show less']);
  expect(onSnapChange.mock.calls.flat()).toEqual(['half', 'peek', 'half', 'full']);
});

test('the escape gesture closes the sheet at every size', async () => {
  for (const snap of ['peek', 'half', 'full'] as const) {
    onClose.mockClear();
    const view = await open(snap);
    await fireEvent(screen.getByTestId('live-place-sheet'), 'accessibilityEscape');
    expect(onClose).toHaveBeenCalledTimes(1);
    await view.unmount();
  }
});

test('the handle has room for a finger, and a drag on it still belongs to the sheet', async () => {
  await open();
  const { width, height } = StyleSheet.flatten(handle().props.style);
  expect(Number(width)).toBeGreaterThanOrEqual(44);
  expect(Number(height)).toBeGreaterThanOrEqual(44);
  const drag = screen.getByTestId('live-place-drag');
  expect(drag).toContainElement(handle());
  expect(drag.props.onMoveShouldSetResponder).toEqual(expect.any(Function));
});
