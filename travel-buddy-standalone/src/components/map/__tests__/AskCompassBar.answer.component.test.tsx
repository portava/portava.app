/** What the question bar hands to the map, and what it says when the answer did not come or is not whole. */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { AskCompassBar } from '../AskCompassBar.tsx';
import { fetchCompassRecommendations } from '../../../services/compass.ts';

// NOTE: only the request behind the bar is replaced.
jest.mock('../../../services/compass.ts', () => ({ fetchCompassRecommendations: jest.fn() }));
const server = fetchCompassRecommendations as jest.Mock;
const onResults = jest.fn();
const frame = { x: 0, y: 0, width: 390, height: 844 }, insets = { top: 44, bottom: 34, left: 0, right: 0 };

beforeEach(() => { onResults.mockClear(); server.mockReset(); });
async function ask(chip: string, answer: object, where: { city: string; cityUnknown?: boolean } = { city: 'Lisbon' }) {
  server.mockResolvedValue(answer);
  await render(<SafeAreaProvider initialMetrics={{ frame, insets }}><AskCompassBar {...where} onResults={onResults} onClear={jest.fn()} /></SafeAreaProvider>);
  await fireEvent.press(screen.getByText(chip));
  await act(async () => {});
}
const ramen = { id: 'place:1', type: 'place', category: 'food', title: 'Ramen Lab', reason: 'Food', city: 'Lisbon', data: { id: '1', lat: 38.7, lng: -9.1 } };

it('hands over the results and what the server understood', async () => {
  const question = { kinds: ['place'], neverOnMap: [], city: 'Lisbon', cityNamed: false, unknownPlace: null, onlyUnknownWords: false, mayChooseCity: true, everyWord: false, withoutPlace: 1, heldBack: null };
  await ask('Somewhere to eat', { ok: true, data: { surface: 'map', recommendations: [ramen], question } });
  expect(server).toHaveBeenCalledWith(expect.objectContaining({ q: 'Somewhere to eat', surface: 'map', city: 'Lisbon' }));
  expect(onResults).toHaveBeenCalledWith([expect.objectContaining({ lat: 38.7, lng: -9.1 })], 'Somewhere to eat', question);
});

it('says when the map shows a place whose city is not known', async () => {
  const nothing = { ok: true, data: { surface: 'map', recommendations: [] } };
  await ask('Bars tonight', nothing, { city: '', cityUnknown: true });
  expect(server.mock.calls.at(-1)[0]).toMatchObject({ city: undefined, cityUnknown: true });
});

it('a server that does not say what it understood is no problem', async () => {
  await ask('Bars tonight', { ok: true, data: { surface: 'map', recommendations: [ramen] } });
  expect(onResults).toHaveBeenCalledWith([expect.anything()], 'Bars tonight', null);
});

it('says so when part of it could not be read', async () => {
  await ask('Bars tonight', { ok: true, data: { surface: 'map', recommendations: [ramen], unreadSources: ['events'] } });
  expect(onResults).toHaveBeenCalled();
  expect(screen.getByText(/couldn’t be loaded just now, so this map may be incomplete/)).toBeTruthy();
});

it.each([['http_503', /Compass can’t answer right now/], ['network_error', /Check your connection/]])('%s: nothing changes on the map, and the reason is the right one', async (error, said) => {
  await ask('Bars tonight', { ok: false, error });
  expect(onResults).not.toHaveBeenCalled();
  expect(screen.getByText(said)).toBeTruthy();
});

it('suggests only what the map can answer', async () => {
  await ask('Sights to see', { ok: true, data: { surface: 'map', recommendations: [] } });
  await fireEvent.changeText(screen.getByPlaceholderText('Ask Compass…'), '');
  for (const never of [/Buddy/, /friends/, /Trips/]) expect(screen.queryByText(never)).toBeNull();
});
