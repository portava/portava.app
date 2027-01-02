/**
 * Create trip (app/trip/new.tsx): a second try after a lost answer is the same
 * tap. It carries the same key, so the server answers with the trip it made and
 * makes no second one. A changed form is another trip and gets another key.
 */
import React from 'react';
import { render, fireEvent, screen, act } from '@testing-library/react-native';
import NewTrip from '../../../app/trip/new.tsx';

// NOTE: intentionally exhaustive — expo-router pulls native navigation internals.
const mockReplace = jest.fn();
jest.mock('expo-router', () => ({
  useFocusEffect: (effect: () => void | (() => void)) => jest.requireActual<typeof import('react')>('react').useEffect(effect, [effect]),
  router: { replace: (...a: unknown[]) => mockReplace(...a), push: jest.fn() },
}));

// NOTE: intentionally exhaustive — react-native-safe-area-context has native internals.
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

// NOTE: intentionally exhaustive — SessionContext uses supabase internals.
jest.mock('../../context/SessionContext', () => ({
  useSession: () => ({ configured: true, isAuthed: true, userId: 'user-1' }),
}));

// NOTE: intentionally exhaustive — StampEarnedToast has async native deps.
jest.mock('../../components/stamps/StampEarnedToast', () => ({
  useStampToast: () => ({ checkForNewStamps: jest.fn() }),
}));

// NOTE: intentionally exhaustive — tripIntel imports apiToken/supabase which
// lazy-init SecureStore native modules that stay open after test teardown.
jest.mock('../../services/tripIntel', () => ({
  draftTripFromText: jest.fn(),
}));

// NOTE: intentionally exhaustive — trips imports supabase + apiToken native deps.
const mockCreateTrip = jest.fn();
jest.mock('../../services/trips', () => ({
  createTrip: (...a: unknown[]) => mockCreateTrip(...a),
}));

// NOTE: intentionally exhaustive — tripDestinations imports apiToken native deps.
const mockAddDestination = jest.fn();
jest.mock('../../services/tripDestinations', () => ({
  addDestination: (...a: unknown[]) => mockAddDestination(...a),
  reorderDestinations: jest.fn(),
}));

// NOTE: intentionally exhaustive — GlobalPlacePicker pulls expo-location native internals.
jest.mock('../../components/selectors/GlobalPlacePicker', () => {
  const ReactActual = jest.requireActual('react');
  const { View } = jest.requireActual('react-native');
  return { GlobalPlacePicker: () => ReactActual.createElement(View, null) };
});

// NOTE: intentionally exhaustive — GlobalCalendarPicker pulls calendar native modules.
jest.mock('../../components/selectors/GlobalCalendarPicker', () => ({
  GlobalCalendarPicker: () => null,
}));

// NOTE: intentionally exhaustive — KeyboardSafeScrollView wraps a native scroll view.
jest.mock('../../components/ui/KeyboardSafeView', () => {
  const { ScrollView } = jest.requireActual('react-native');
  return { KeyboardSafeScrollView: ScrollView };
});

// NOTE: intentionally exhaustive — ScreenHeader pulls navigation context.
jest.mock('../../components/ScreenHeader', () => ({
  ScreenHeader: () => null,
}));

// NOTE: intentionally exhaustive — DestinationListEditor pulls its own native deps.
jest.mock('../../components/trip/DestinationListEditor', () => ({
  DestinationListEditor: () => null,
}));


async function filled() {
  const draft = (require('../../services/tripIntel.ts') as any).draftTripFromText as jest.Mock;
  draft.mockResolvedValue({ draft: { title: 'Japan', destinations: [{ city: 'Tokyo', country: 'Japan' }, { city: 'Kyoto', country: 'Japan' }] } });
  await render(<NewTrip />);
  await act(async () => { await fireEvent.changeText(screen.getByTestId('nl-input'), 'Tokyo and Kyoto'); });
  await act(async () => { await fireEvent.press(screen.getByTestId('nl-submit')); });
}
const press = () => act(async () => { await fireEvent.press(screen.getByText('Create trip')); });
const keys = () => mockCreateTrip.mock.calls.map((call) => call[1]);

describe('Create trip: the key of the tap', () => {
  beforeEach(() => { jest.clearAllMocks(); mockAddDestination.mockResolvedValue({ id: 'd1' }); });

  it('trying again after a lost answer sends the same key', async () => {
    mockCreateTrip.mockRejectedValueOnce(new TypeError('Network request failed')).mockResolvedValueOnce({ id: 'trip-new' });
    await filled(); await press(); await press();
    expect(keys()).toHaveLength(2);
    expect(typeof keys()[0]).toBe('string');
    expect(keys()[1]).toBe(keys()[0]);
    expect(mockReplace).toHaveBeenCalledWith('/trip/trip-new');
  });

  it('a form that was changed is another trip', async () => {
    mockCreateTrip.mockRejectedValueOnce(new TypeError('Network request failed')).mockResolvedValueOnce({ id: 'trip-new' });
    await filled(); await press();
    await act(async () => { await fireEvent.changeText(screen.getByDisplayValue('Japan'), 'Japan in spring'); });
    await press();
    expect(keys()).toHaveLength(2);
    expect(keys()[1]).not.toBe(keys()[0]);
  });
});
