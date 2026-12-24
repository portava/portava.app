/**
 * The row for a question to Compass and the floating tab bar.
 *
 * The bar floats over every tab. The room for it stood inside the list of answers, so the row below the list lay under
 * the bar: on an iPhone 13 Pro the upper half of the field and of "Send" was covered. The row has the room below itself
 * now. With the keyboard open the row must stand right on the keyboard, not that much above it.
 */
import React from 'react';
import { Keyboard, StyleSheet } from 'react-native';
import { act, render, screen } from '@testing-library/react-native';
import { FLOATING_TAB_BAR_HEIGHT } from '../../../src/components/navigation/floatingTabBarGeometry.ts';

let mockDesktop = false;
jest.mock('../../../src/hooks/useBreakpoint.ts', () => ({ ...jest.requireActual('../../../src/hooks/useBreakpoint.ts'), useIsDesktop: () => mockDesktop }));
jest.mock('react-native-safe-area-context', () => ({ ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 47, right: 0, bottom: 34, left: 0 }) }));
// NOTE: intentionally exhaustive — the page asks only whether Rent a Buddy is on.
jest.mock('../../../src/hooks/useRentABuddyFlag', () => ({ useRentABuddyFlag: () => ({ enabled: false, loading: false }) }));
// NOTE: intentionally exhaustive — expo-router needs a NavigationContainer.
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), setParams: jest.fn(), replace: jest.fn(), canGoBack: () => true }),
  useLocalSearchParams: () => ({}), useFocusEffect: () => undefined,
}));
// NOTE: intentional stubs — what else is drawn on the page is not under test.
jest.mock('../../../src/components/ui/AppHeader', () => ({ AppHeader: () => null }));
jest.mock('../../../src/components/layover/LayoverModeSheet', () => ({ LayoverModeSheet: () => null }));
jest.mock('../../../src/components/compass/CompassHome', () => ({ CompassHome: () => null }));
jest.mock('../../../src/components/compass/CompassLive', () => ({ CompassLive: () => null }));
// NOTE: intentional stubs — their real modules ask the server or the phone; the page takes nothing else from them.
jest.mock('../../../src/components/PlanPickerController', () => ({ usePlanPicker: () => ({ open: jest.fn() }) }));
jest.mock('../../../src/context/LocationContext', () => ({ useLocationContext: () => ({ resolvedLocation: { place: { city: null } } }) }));
jest.mock('../../../src/hooks/useAiWritingAssist.ts', () => ({ useAiWritingAssist: () => ({ proposals: [], loading: false }) }));
jest.mock('../../../src/context/FeatureFlagsContext.tsx', () => ({ useFeatureFlags: () => ({ isEnabled: () => false, loading: false }) }));
// NOTE: intentional stub, as above.
jest.mock('../../../src/platform/input-assistance/hooks/useInputAssistance.ts', () => ({ useInputAssistance: () => ({ suggestions: [], loading: false }) }));

import AiChat from '../ai.tsx';

const SCREEN = 844, KEYBOARD_TOP = 508;
/** FloatingTabBar in app/(tabs)/_layout.tsx: `bottom: insets.bottom + 12`. */
const BAR_TOP = 34 + 12 + FLOATING_TAB_BAR_HEIGHT;
const room = () => StyleSheet.flatten(screen.getByTestId('tab-bar-room').props.style).height as number;

/** What the library's wrapper gives the page below itself, for the keyboard. */
async function openKeyboard(): Promise<number> {
  const page = screen.getByTestId('tab-bar-room').parent!;
  await act(async () => { page.props.onLayout({ persist() {}, nativeEvent: { layout: { x: 0, y: 0, width: 390, height: SCREEN } } }); });
  const keyboard = { duration: 0, easing: 'keyboard', endCoordinates: { screenX: 0, screenY: KEYBOARD_TOP, width: 390, height: SCREEN - KEYBOARD_TOP }, startCoordinates: {}, isEventFromThisApp: true };
  await act(async () => { for (const event of ['keyboardWillShow', 'keyboardWillChangeFrame', 'keyboardDidShow']) (Keyboard as unknown as { _emitter: { emit(e: string, k: unknown): void } })._emitter.emit(event, keyboard); });
  return (StyleSheet.flatten(screen.getByTestId('tab-bar-room').parent!.props.style).paddingBottom as number) ?? 0;
}

beforeEach(() => { mockDesktop = false; });

it('stands above the tab bar', async () => {
  await render(<AiChat />);
  expect(room()).toBeGreaterThanOrEqual(BAR_TOP);
  // Nothing of the row comes after the room: the field and "Send" are above it.
  const below = screen.getByTestId('tab-bar-room').parent!.children.slice(screen.getByTestId('tab-bar-room').parent!.children.indexOf(screen.getByTestId('tab-bar-room')) + 1);
  expect(below).toEqual([]);
});

it('stands right on the keyboard, not the height of the tab bar above it', async () => {
  await render(<AiChat />);
  expect(await openKeyboard() + room()).toBe(SCREEN - KEYBOARD_TOP);
});

it('needs no room where the tabs are at the side', async () => {
  mockDesktop = true;
  await render(<AiChat />);
  expect(room()).toBe(0);
});
