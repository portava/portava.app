/**
 * Taking a place out of Saved places: the real screen, collection sheet and services, against a server that keeps the
 * place lists and the collections apart. A bookmark of a map place (`node/123`) stands in the general place list, that of
 * a community place in a collection; both are removed with the same row of the sheet.
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { Button } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

jest.mock('react-native-safe-area-context', () => ({ ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('../../src/lib/supabase.ts', () => {
  const listeners = new Set();
  return { isSupabaseConfigured: true, supabase: { auth: { listeners, onAuthStateChange: (listener: unknown) => {
    listeners.add(listener); return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } };
  } } } };
});
jest.mock('../../src/services/apiToken.ts', () => ({ ...jest.requireActual('../../src/services/apiToken.ts'), freshToken: jest.fn() }));

import SavedPlacesScreen from '../saved-places.tsx';
import { useMapPlaceBookmark } from '../../src/hooks/useMapPlaceBookmark.ts';
import type { DiscoveryPlace } from '../../src/services/discovery.ts';
import { savedPlaceServer, signIn, signOut } from '../../src/services/__tests__/savedPlaceServerFixture.ts';

const ME = '10000000-0000-4000-a000-000000000001';
const NODE = 'node/123';
const UUID = 'aaaaaaaa-0000-4000-8000-000000000001';
const REMOVE = 'Remove from saved and all collections';
const NOODLES = { id: NODE, name: 'Noodles', category: 'food', type: 'cafe', address: null, lat: 10, lng: 120 } as DiscoveryPlace;

/** The bookmark of a card of the map place, which stays behind this screen. */
function Card() {
  const bookmark = useMapPlaceBookmark(NODE)!;
  return <Button title={bookmark.saved ? 'Card: saved' : 'Card: not saved'} onPress={() => { void bookmark.toggle(NOODLES); }} />;
}
const settle = () => act(async () => { for (let i = 0; i < 5; i += 1) await new Promise(resolve => setTimeout(resolve, 0)); });
const press = async (name: string) => { await act(async () => { void fireEvent.press(screen.getByRole('button', { name })); }); await settle(); };
const open = async () => { await render(<><SavedPlacesScreen /><Card /></>); await settle(); };
const rows = () => screen.queryAllByRole('button', { name: /^Open / }).map(row => row.props.accessibilityLabel.slice('Open '.length));
async function remove(name: string) { await press(`Organize ${name}`); await press(REMOVE); }

let server: ReturnType<typeof savedPlaceServer>;
const base = process.env.EXPO_PUBLIC_API_BASE_URL;
beforeEach(async () => {
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  server = savedPlaceServer();
  jest.spyOn(globalThis, 'fetch').mockImplementation(server.fetch as typeof fetch);
  await AsyncStorage.clear();
  signIn(ME);
});
afterEach(async () => {
  server.releaseAnswers(); await settle();
  await act(async () => { signOut(); });
  jest.restoreAllMocks(); jest.clearAllMocks();
  if (base === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = base;
});

it('lists a map place that was bookmarked on its card, and removing it there shows on the card', async () => {
  server.putInList(ME, 'way/7', 'Park');
  await open();
  await press('Card: not saved');
  await screen.unmount(); await open();
  expect([rows().sort(), !!screen.queryByText('Card: saved')]).toEqual([['Noodles', 'Park'], true]);
  await remove('Noodles');
  expect([rows(), !!screen.queryByText('Card: not saved')]).toEqual([['Park'], true]);
  expect(server.inList(ME)).toEqual(['way/7']);
  expect(screen.queryByRole('button', { name: REMOVE })).toBeNull();
});

it('takes a map place out of the collections as well, where it stands under its community uuid', async () => {
  server.putInList(ME, NODE, 'Noodles');
  server.putInCollection(ME, '99999999-0000-4000-8000-000000000123', 'Noodles');
  await open();
  await remove('Noodles');
  expect([rows(), server.inList(ME), server.inCollections(ME)]).toEqual([[], [], []]);
});

it('keeps a place that a trip holds, says so, and then has nothing more to remove', async () => {
  server.putInList(ME, NODE, 'Noodles');
  server.putInList(ME, NODE, 'Noodles', 'trip-1');
  await open();
  await remove('Noodles');
  expect([server.inList(ME), server.inList(ME, 'trip-1')]).toEqual([[], [NODE]]);
  expect(rows()).toEqual(['Noodles']);
  expect(screen.getByText('Saved to 1 trip')).toBeTruthy();
  await press('Organize Noodles');
  expect(screen.getByRole('button', { name: 'New collection' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: REMOVE })).toBeNull();
});

it('removes a map place without a connection, and tells the server at the next look', async () => {
  server.putInList(ME, NODE, 'Noodles');
  await open();
  server.offline = true;
  await remove('Noodles');
  expect([rows(), server.inList(ME)]).toEqual([[], [NODE]]);
  await screen.unmount(); await open();
  expect(rows()).toEqual([]);
  server.offline = /^DELETE/;
  await screen.unmount(); await open();
  expect([rows(), server.inList(ME)]).toEqual([[], [NODE]]);
  server.offline = false;
  await screen.unmount(); await open();
  expect([rows(), server.inList(ME)]).toEqual([[], []]);
});

it.each([['', {}], [' that the registry has under another id', { [UUID]: 'bbbbbbbb-0000-4000-8000-000000000002' }]])('takes a community place%s out of its collections and out of the list, under each form of its id', async (_which, registry) => {
  server.registry = registry;
  server.putInCollection(ME, UUID, 'Bakery');
  server.putInList(ME, `db/${UUID}`, 'Bakery'); server.putInList(ME, `place:${UUID}`, 'Bakery');
  await open();
  await remove('Bakery');
  expect([rows(), server.inCollections(ME), server.inList(ME)]).toEqual([[], [], []]);
  server.offline = true;
  await screen.unmount(); await open();
  expect(rows()).toEqual([]);
});

it('offers no removal that would leave the place where it is', async () => {
  server.putInCollection(ME, UUID, 'Bakery');
  server.putInCommunitySaves(ME, UUID, 'Bakery');
  await open();
  await press('Organize Bakery');
  expect(screen.getByRole('button', { name: 'New collection' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: REMOVE })).toBeNull();
});

it('says so and changes nothing when the collections do not answer', async () => {
  server.putInCollection(ME, UUID, 'Bakery');
  server.putInList(ME, `db/${UUID}`, 'Bakery');
  await open();
  await press('Organize Bakery');
  server.offline = true;
  await press(REMOVE);
  expect(screen.getByTestId('save-to-collection-error')).toHaveTextContent("Couldn't remove this saved item. Please try again.");
  server.offline = false;
  expect([server.inCollections(ME), server.inList(ME)]).toEqual([[UUID], [`db/${UUID}`]]);
  await press(REMOVE);
  expect([rows(), server.inCollections(ME), server.inList(ME)]).toEqual([[], [], []]);
});

it.each(['the general list', 'a collection'])('does not bring a place removed from %s back with an answer that was asked for before', async from => {
  if (from === 'a collection') server.putInCollection(ME, UUID, 'Noodles'); else server.putInList(ME, NODE, 'Noodles');
  await open();
  await press('Organize Noodles');
  server.holdAnswersTo(/^GET/);
  let list = screen.getByRole('button', { name: 'Open Noodles' });
  while (!list.props.refreshControl) list = list.parent!;
  await act(async () => { list.props.refreshControl.props.onRefresh(); }); await settle();
  await press(REMOVE);
  server.releaseAnswers(); await settle();
  expect([rows(), server.inList(ME), server.inCollections(ME)]).toEqual([[], [], []]);
});
