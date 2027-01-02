/**
 * Gem detail screen: a gem for "My circle" (or "Only me").
 *
 * The server refuses a card of it in a chat, and to the submitter's circle also a
 * public stamp or vote. It says so with canShare and canReact, and the page then does
 * not offer them. An older server does not say it, and the page is as it was.
 */
import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import GemDetailScreen from '../../../app/gems/[id].tsx';
import { getGem } from '../../services/hiddenGems.ts';

const mockParams = jest.fn();
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useRouter: () => ({ back: jest.fn(), push: jest.fn() }),
  useLocalSearchParams: () => mockParams(),
}));
jest.mock('react-native-safe-area-context', () => {
  const { View } = require('react-native');
  return {
    SafeAreaView: ({ children }: any) => <View>{children}</View>,
    useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  };
});
// NOTE: intentionally exhaustive — requireActual pulls native-module internals that are not safe under jest.
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('../../hooks/useNavBarCollapse', () => ({
  ...jest.requireActual('../../hooks/useNavBarCollapse'),
  NavBarFiller: () => null,
  useNavBarScrollHandler: () => () => {},
}));
jest.mock('../../context/SessionContext', () => ({
  ...jest.requireActual('../../context/SessionContext'),
  useSession: () => ({ isAuthed: true, loading: false }),
}));
// NOTE: intentionally exhaustive stubs — the actual modules import native code or make requests of their own.
jest.mock('../RouteBuilderSheet', () => ({ RouteBuilderSheet: () => null }));
// NOTE: intentionally exhaustive stub, for the same reason.
jest.mock('../discovery/TripWishlistPicker', () => ({ TripWishlistPicker: () => null }));
// NOTE: intentionally exhaustive stub, for the same reason.
jest.mock('../ReviewsSection', () => ({ ReviewsSection: () => null }));
// NOTE: intentionally exhaustive stub, for the same reason.
jest.mock('../discovery/GemMapPreview', () => ({ GemMapPreview: () => null }));
// NOTE: intentionally exhaustive stub — it stands for "the picker saved this gem".
jest.mock('../SaveButton', () => {
  const { Pressable } = require('react-native');
  return { SaveButton: ({ onSavedChange }: any) => <Pressable accessibilityRole="button" accessibilityLabel="Save" onPress={() => onSavedChange?.(true)} /> };
});
jest.mock('../../services/hiddenGems', () => ({
  ...jest.requireActual('../../services/hiddenGems'),
  getGem: jest.fn(),
}));

// NOTE: intentionally exhaustive stubs — each makes requests of its own; the name says whether it is on the screen.
jest.mock('../WorthItVoteRow', () => { const { Text } = require('react-native'); return { WorthItVoteRow: () => <Text>Votes</Text> }; });
// NOTE: intentionally exhaustive stub, for the same reason.
jest.mock('../stamps/StampButton', () => { const { Text } = require('react-native'); return { StampButton: () => <Text>Stamp</Text> }; });
// NOTE: intentionally exhaustive stub — it shows only whether the way to the shared list is offered.
jest.mock('../gems/GemTripPlanPicker', () => {
  const { Text } = require('react-native');
  return { GemTripPlanPicker: ({ visible, onOpenWishlist }: any) => (visible ? <Text>{onOpenWishlist ? 'Plan with wishlist' : 'Plan only'}</Text> : null) };
});

const gem = {
  id: 'gem-1', name: 'Quiet cove', category: 'nature', neighborhood: null, city: 'Da Nang', country: 'Vietnam',
  coordsPrecision: 'exact', lat: 16.06, lng: 108.21, sensitivityLevel: 'public', verificationLevel: 'community',
  vibeTags: [], saveCount: 5, description: null, priceRange: null, bestTimeToGo: null, layoverSafe: false,
  minimumLayoverMinutes: null, safetyNotes: null, localEtiquette: null,
};

async function offered(over: object): Promise<Record<string, boolean>> {
  (getGem as jest.Mock).mockResolvedValue({ gem: { ...gem, ...over }, savedByMe: false, guideProfile: null });
  mockParams.mockReturnValue({ id: 'gem-1' });
  await render(<GemDetailScreen />);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Check In' })).toBeTruthy());
  await fireEvent.press(screen.getByRole('button', { name: 'Add to Plan' }));
  const has = (name: string) => screen.queryByRole('button', { name }) !== null;
  return {
    share: has('Share'), votes: screen.queryByText('Votes') !== null, stamp: screen.queryByText('Stamp') !== null,
    wishlist: screen.queryByText('Plan with wishlist') !== null,
    own: has('Save') && has('Check In') && has('Add to Plan') && has('Add to Route') && has('Report'),
  };
}

jest.setTimeout(20000);

describe('Gem detail: what the page offers for a gem that is not public', () => {
  it('in the submitter\'s circle: nothing that other people see, and everything for oneself', async () => {
    expect(await offered({ canShare: false, canReact: false })).toEqual({ share: false, votes: false, stamp: false, wishlist: false, own: true });
  });

  it('its submitter: no share button', async () => {
    expect(await offered({ canShare: false, canReact: true })).toEqual({ share: false, votes: true, stamp: true, wishlist: true, own: true });
  });

  it.each([['a public gem', { canShare: true, canReact: true }], ['an answer of an older server', {}]])('%s: everything, as before', async (_name, over) => {
    expect(await offered(over)).toEqual({ share: true, votes: true, stamp: true, wishlist: true, own: true });
  });
});
