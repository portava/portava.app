/**
 * The place sheet opens at its smallest size. Dragging its handle was the only way to the rest of it, so a person who
 * uses a screen reader or a switch could not read it, and no gesture closed it.
 */
import React from 'react';
import { Dimensions, StyleSheet } from 'react-native';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { LivePlaceSheet } from '../LivePlaceSheet.tsx'; import { MAP_SHEET_WIDTH, mapSheet } from '../MapSheetParts.tsx';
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

test('in a wide window it is a column in the middle, as wide as the other sheets of the map, and its photo no wider', async () => {
  await open('half');
  expect(StyleSheet.flatten(screen.getByTestId('live-place-sheet').props.style)).toMatchObject({ width: '100%', maxWidth: MAP_SHEET_WIDTH, alignSelf: 'center' });
  expect(MAP_SHEET_WIDTH).toBe(StyleSheet.flatten(mapSheet.page).maxWidth);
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

test('a thing given as an area says so beside its distance, at every size, and one at its place does not', async () => {
  const at = (privacyClass: MapObject['privacyClass'], snap: 'peek' | 'half', kind: MapObject['kind'] = 'hidden_gem') =>
    render(<LivePlaceSheet object={{ ...PLACE, kind, privacyClass, distanceKm: 1.9 }} onClose={onClose} initialSnap={snap} />);
  for (const snap of ['peek', 'half'] as const) {
    let view = await at('approximate', snap);
    expect(screen.getByText(/Approximate area/)).toBeTruthy();
    await view.unmount();
    view = await at('place_level', snap);
    expect(screen.getByText(/1\.9 km away/)).toBeTruthy();
    expect(screen.queryByText(/Approximate area/)).toBeNull();
    await view.unmount();
    view = await at('aggregate_only', snap, 'activity_zone'); // an area by its nature
    expect(screen.queryByText(/Approximate area/)).toBeNull();
    await view.unmount();
  }
});

test('what is seen there is announced as the live state, and its age and certainty stay words of their own', async () => {
  const seen: MapObject = { ...PLACE, freshness: 'live', observedAt: new Date(Date.now() - 180_000).toISOString(), confidence: 'strong', activity: 'busy', sourceClass: 'verified_firsthand', truthClass: 'observed' } as MapObject;
  await render(<LivePlaceSheet object={seen} onClose={onClose} initialSnap="half" />);
  const headline = screen.getByLabelText(/^Live state: Busy/);
  expect(headline.props.children).toMatch(/^Busy/);
  // A name on a box around them would be read in place of what is in it on Android.
  expect(screen.queryByLabelText('Live state')).toBeNull();
  expect(screen.getByText(/^Updated/)).toBeTruthy();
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
