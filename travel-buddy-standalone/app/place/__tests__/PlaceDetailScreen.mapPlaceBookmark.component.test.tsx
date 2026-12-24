/**
 * The page of a place that only the map data knows (`node/123`), opened from the map: its Save goes through the real
 * services to the general place list, because collections take nothing but a uuid. It shares its state with the cards.
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { Text } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

let mockParams: Record<string, string> = {};
jest.mock('expo-router', () => ({ ...jest.requireActual('expo-router'), useLocalSearchParams: () => mockParams }));
jest.mock('../../../src/lib/supabase.ts', () => {
  const listeners = new Set();
  return { isSupabaseConfigured: true, supabase: { auth: { listeners, onAuthStateChange: (listener: unknown) => {
    listeners.add(listener); return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } };
  } } } };
});
jest.mock('../../../src/services/apiToken.ts', () => ({ ...jest.requireActual('../../../src/services/apiToken.ts'), freshToken: jest.fn() }));
jest.mock('../../../src/services/places.ts', () => ({ ...jest.requireActual('../../../src/services/places.ts'),
  getCanonicalPlace: async () => null, getPlaceLiving: async () => null }));
jest.mock('../../../src/services/discovery.ts', () => ({ ...jest.requireActual('../../../src/services/discovery.ts'), getPlaceLiveStatus: async () => null }));
// NOTE: intentional stub — flags stay at their default, off.
jest.mock('../../../src/context/FeatureFlagsContext.tsx', () => ({ useFeatureFlags: () => ({ isEnabled: () => false, isLivePlacesEnabled: () => false }) }));
jest.mock('../../../src/context/SessionContext.tsx', () => ({ ...jest.requireActual('../../../src/context/SessionContext.tsx'), useSession: () => ({ isAuthed: true, userId: 'me' }) }));
// NOTE: intentional stub — safe-area native module.
jest.mock('react-native-safe-area-context', () => ({ SafeAreaView: ({ children }: { children: React.ReactNode }) => children, useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
// NOTE: intentional stub — native measurements.
jest.mock('../../../src/hooks/useBottomInset.ts', () => ({ PlainBottomFiller: () => null, useBottomInset: () => 0, useLayoverAwareBottomInset: () => 0 }));
const Null = () => null;
// NOTE: not under test.
jest.mock('../../../src/components/place/PlaceCard.tsx', () => ({ PlaceCard: Null }));
// NOTE: not under test.
jest.mock('../../../src/components/place/PlaceInfoSection.tsx', () => ({ PlaceInfoSection: Null }));
// NOTE: not under test.
jest.mock('../../../src/components/PlaceReportSheet.tsx', () => ({ PlaceReportSheet: Null }));
// NOTE: not under test.
jest.mock('../../../src/components/map/MapEntityActionRow.tsx', () => ({ MapEntityActionRow: Null }));
// NOTE: not under test.
jest.mock('../../../src/components/discovery/TripWishlistPicker.tsx', () => ({ TripWishlistPicker: Null }));
// NOTE: not under test.
jest.mock('../../../src/components/ReviewsSection.tsx', () => ({ ReviewsSection: Null }));
// NOTE: not under test.
jest.mock('../../../src/components/WorthItVoteRow.tsx', () => ({ WorthItVoteRow: Null }));
// NOTE: not under test.
jest.mock('../../../src/components/place/living/LivingDestinationPage.tsx', () => ({ LivingDestinationPage: Null }));
// NOTE: only the colour is used here.
jest.mock('../../../src/components/discovery/PlaceCard.tsx', () => ({ categoryColor: () => '#888888' }));

import PlaceDetailScreen from '../[id].tsx';
import { useMapPlaceBookmark } from '../../../src/hooks/useMapPlaceBookmark.ts';
import type { DiscoveryPlace } from '../../../src/services/discovery.ts';
import { savedPlaceServer, signIn, signOut } from '../../../src/services/__tests__/savedPlaceServerFixture.ts';

const ME = '10000000-0000-4000-a000-000000000001';
const UUID = 'aaaaaaaa-0000-4000-8000-000000000001';
const show = (id: string) => {
  const place: DiscoveryPlace = { id, name: 'Noodles', category: 'food', type: null, description: null, distanceKm: null, lat: 10, lng: 120, tags: [],
    address: null, website: null, phone: null, openingHours: null, rating: null, isOpenNow: null };
  mockParams = { id, placeJson: JSON.stringify(place) };
};
/** What a card of the same place shows behind the page. */
function Card() {
  return <Text>{useMapPlaceBookmark('node/123')?.saved ? 'Card: saved' : 'Card: not saved'}</Text>;
}
const settle = () => act(async () => { for (let i = 0; i < 5; i += 1) await new Promise(resolve => setTimeout(resolve, 0)); });
const press = async (name: string) => { await act(async () => { void fireEvent.press(screen.getByRole('button', { name })); }); await settle(); };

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
  await act(async () => { signOut(); });
  jest.restoreAllMocks(); jest.clearAllMocks();
  if (base === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = base;
});

it('saves a map place to the general list, where its cards see it, and takes it back', async () => {
  show('node/123');
  await render(<><PlaceDetailScreen /><Card /></>); await settle();
  await press('Save place');
  expect(server.inList(ME)).toEqual(['node/123']);
  expect(screen.getByRole('button', { name: 'Remove place from saved' })).toBeTruthy();
  expect(screen.getByText('Card: saved')).toBeTruthy();
  server.offline = true;
  await press('Remove place from saved');
  expect(screen.getByRole('button', { name: 'Save place' })).toBeTruthy();
  expect(screen.getByText('Waiting to sync')).toBeTruthy();
  expect(screen.getByText('Card: not saved')).toBeTruthy();
});

it('saves a community place to collections, under its uuid', async () => {
  show(`db/${UUID}`);
  await render(<PlaceDetailScreen />); await settle();
  await press('Save place');
  expect([server.inCollections(ME), server.inList(ME)]).toEqual([[UUID], []]);
  await screen.unmount();
  await render(<PlaceDetailScreen />); await settle();
  await press('Remove place from saved');
  expect(server.inCollections(ME)).toEqual([]);
});
