/**
 * Gem detail screen: checking in where the exact place is not shown.
 *
 * The server measures a visit against the exact place, so it refuses a check-in
 * by somebody who may not see that place. The screen says so before the visitor
 * is asked for their position, opens the check-in as soon as a save has revealed
 * the place, and shows the server's own words when a check-in is refused.
 *
 * The real useGemDetail and useGemCheckin run; only the service calls are faked.
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import GemDetailScreen from '../../../app/gems/[id].tsx';
import { getGem, verifyGemVisit } from '../../services/hiddenGems.ts';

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
// NOTE: intentionally exhaustive — the screen reads one function of it, and the real one asks the device.
jest.mock('../../services/location', () => ({ getCurrentGps: async () => ({ granted: true, lat: 16.06, lng: 108.21 }) }));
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
  verifyGemVisit: jest.fn(),
}));

const mockGetGem = getGem as jest.Mock;
const mockVerify = verifyGemVisit as jest.Mock;

const gem = {
  id: 'gem-1', name: 'Quiet cove', category: 'nature', neighborhood: null, city: 'Da Nang', country: 'Vietnam',
  coordsPrecision: 'exact', lat: 16.06, lng: 108.21, sensitivityLevel: 'public', verificationLevel: 'community',
  vibeTags: [], saveCount: 5, description: null, priceRange: null, bestTimeToGo: null, layoverSafe: false,
  minimumLayoverMinutes: null, safetyNotes: null, localEtiquette: null,
};
const answer = (over: object) => ({ gem: { ...gem, ...over }, savedByMe: false, guideProfile: null });
const hidden = (sensitivityLevel: string, coordsPrecision = 'approximate') => answer({ sensitivityLevel, coordsPrecision, lat: null, lng: null });

const button = (name: string) => screen.getByRole('button', { name });
async function open(first: object): Promise<void> {
  mockGetGem.mockResolvedValue(first);
  await render(<GemDetailScreen />);
  await waitFor(() => expect(button('Check In')).toBeTruthy());
}
/** The screen's button opens the sheet; the last one of that name is the sheet's own. */
async function checkIn(): Promise<void> {
  await fireEvent.press(button('Check In'));
  await act(async () => { fireEvent.press(screen.getAllByRole('button', { name: 'Check In' }).at(-1)!); });
}

jest.setTimeout(20000);
beforeEach(() => {
  jest.clearAllMocks();
  mockParams.mockReturnValue({ id: 'gem-1' });
});

describe('Gem detail: check-in without the exact place', () => {
  it.each([
    ['approximate', 'approximate', /exact place of this gem is not shown/],
    ['protected', 'hidden', /exact place of this gem is not shown/],
    ['reveal_after_save', 'approximate', /Save this gem to see its exact place/],
    ['reveal_after_acceptance', 'approximate', /only in a trip where the person who added this gem put it in the plan/],
  ])('%s: the button is off and the reason is on the screen', async (level, precision, reason) => {
    await open(hidden(level, precision));
    expect(button('Check In')).toBeDisabled();
    expect(screen.getByText(reason)).toBeTruthy();
    await fireEvent.press(button('Check In'));
    expect(screen.queryByText('Verify Your Visit')).toBeNull();
  });

  it('a gem with its exact place has the button and no reason', async () => {
    await open(answer({}));
    expect(button('Check In')).toBeEnabled();
    expect(screen.queryByText(/exact place/)).toBeNull();
  });

  it('saving a gem that is revealed by saving turns the button on, without the screen going blank', async () => {
    await open(hidden('reveal_after_save'));
    let answerNow!: (value: unknown) => void;
    mockGetGem.mockReturnValue(new Promise((resolve) => { answerNow = resolve; }));
    await fireEvent.press(button('Save'));
    expect(screen.getByRole('header', { name: 'Quiet cove' })).toBeTruthy();
    await act(async () => { answerNow(answer({ sensitivityLevel: 'reveal_after_save' })); });
    expect(button('Check In')).toBeEnabled();
  });

  it('keeps the gem on the screen when that second read fails', async () => {
    await open(hidden('reveal_after_save'));
    mockGetGem.mockRejectedValue(new Error('offline'));
    await act(async () => { fireEvent.press(button('Save')); });
    expect(screen.getByRole('header', { name: 'Quiet cove' })).toBeTruthy();
    expect(button('Check In')).toBeDisabled();
  });
});

describe('Gem detail: a refused check-in', () => {
  it('shows what the server said and lets the visitor try again', async () => {
    await open(answer({}));
    mockVerify.mockRejectedValueOnce(Object.assign(new Error('Gem is not active'), { status: 400, code: 'invalid_payload' }));
    await checkIn();
    expect(screen.getByRole('alert')).toHaveTextContent('Gem is not active');
    mockVerify.mockResolvedValueOnce({ withinRange: true, isSuspicious: false, distanceM: 3, verificationUpgraded: false });
    await act(async () => { fireEvent.press(screen.getAllByRole('button', { name: 'Check In' }).at(-1)!); });
    expect(screen.getByText('Visit Verified!')).toBeTruthy();
  });

  it.each([
    ['an outage', Object.assign(new Error('relation "x" does not exist'), { status: 500, code: 'db_error' })],
    ['no connection', new TypeError('Network request failed')],
  ])('%s: says that it did not work, without the technical text', async (_name, failure) => {
    await open(answer({}));
    mockVerify.mockRejectedValue(failure);
    await checkIn();
    expect(screen.getByRole('alert')).toHaveTextContent('We could not check you in right now. Please try again.');
  });
});

it('a report that was dropped is not in the form the next time', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  await open(answer({}));
  await fireEvent.press(button('Report'));
  await fireEvent.changeText(screen.getByLabelText('Additional notes (optional)'), 'This is my garden');
  await fireEvent.press(screen.getByLabelText('Close report'));
  expect(alert.mock.calls.map(([title]) => title)).toEqual(['Stop writing?']);
  await act(async () => { alert.mock.calls[0]![2]!.find((b) => b.text === 'Stop')!.onPress!(); });
  await fireEvent.press(button('Report'));
  expect(screen.getByLabelText('Additional notes (optional)').props.value).toBe('');
  alert.mockRestore();
});

it('a gem opened from a trip is read and checked in with that trip', async () => {
  mockParams.mockReturnValue({ id: 'gem-1', tripId: 'trip-7' });
  await open(answer({}));
  expect(mockGetGem).toHaveBeenCalledWith('gem-1', 'trip-7');
  mockVerify.mockResolvedValue({ withinRange: true, isSuspicious: false, distanceM: 3, verificationUpgraded: false });
  await checkIn();
  expect(mockVerify).toHaveBeenCalledWith('gem-1', 16.06, 108.21, 'trip-7');
});
