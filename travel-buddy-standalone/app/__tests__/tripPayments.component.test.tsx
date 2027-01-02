/** The screen a notice about a Trail payment opens. The trip itself may not open any more, so nothing here reads it. */
import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react-native';

const mockRouter = { back: jest.fn(), replace: jest.fn(), canGoBack: jest.fn() };
let mockParams: Record<string, unknown> = { tripId: 'trip-1' }, mockAuthed = true;
jest.mock('expo-router', () => ({ ...jest.requireActual('expo-router'), router: { back: () => mockRouter.back(), replace: (to: string) => mockRouter.replace(to), canGoBack: () => mockRouter.canGoBack() }, useLocalSearchParams: () => mockParams }));
jest.mock('../../src/context/SessionContext', () => ({ ...jest.requireActual('../../src/context/SessionContext'), useSession: () => ({ isAuthed: mockAuthed }) }));
jest.mock('../../src/hooks/useBottomInset', () => ({ ...jest.requireActual('../../src/hooks/useBottomInset'), usePlainBottomInset: () => 0 }));
jest.mock('../../src/components/ui/AppHeader', () => {
  const { Pressable, Text } = jest.requireActual('react-native');
  return { AppHeader: ({ title, onBack }: { title: string; onBack: () => void }) => <Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={onBack}><Text>{title}</Text></Pressable> };
});
jest.mock('../../src/features/trips/planning/TrailFarePayments', () => {
  const { Text } = jest.requireActual('react-native');
  return { TripFareFollowup: ({ tripId, open }: { tripId: string; open?: boolean }) => <Text>{`payments of ${tripId}, open ${open}`}</Text> };
});
import TripPaymentsScreen from '../trip-payments/[tripId]';

beforeEach(() => { jest.clearAllMocks(); mockParams = { tripId: 'trip-1' }; mockAuthed = true; });

it('shows the viewer\'s payments of that trip at once', async () => {
  await render(<TripPaymentsScreen/>);
  expect(screen.getByText('payments of trip-1, open true')).toBeTruthy();
  expect(screen.getByText('Ending a trip, or leaving it, does not cancel or refund a payment.')).toBeTruthy();
});

it('reads nothing for nobody', async () => {
  mockAuthed = false;
  await render(<TripPaymentsScreen/>);
  expect(screen.queryByText(/^payments of/)).toBeNull();
  expect(screen.getByText('Sign in to see your payments.')).toBeTruthy();
});

it.each([[true, 'back'], [false, 'replace']] as const)('goes back, or to the trips when a notice opened the app (history %s)', async (history, how) => {
  mockRouter.canGoBack.mockReturnValue(history);
  await render(<TripPaymentsScreen/>);
  await fireEvent.press(screen.getByRole('button', { name: 'Back' }));
  expect(mockRouter[how]).toHaveBeenCalledTimes(1);
  if (how === 'replace') expect(mockRouter.replace).toHaveBeenCalledWith('/(tabs)/trips');
});
