/**
 * Gem detail screen while the server gives no answer: there is a way back from the first moment, and the wait ends in
 * the page's own error with another try. The real hook and the real services run; only `fetch` is faked.
 */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { router } from 'expo-router';
import GemDetailScreen from '../../../app/gems/[id].tsx';
import { noteDiscoveryViewer, viewerKeyForToken } from '../../services/discoveryViewerScope.ts';

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { back: jest.fn(), push: jest.fn(), replace: jest.fn(), canGoBack: () => true },
  useLocalSearchParams: () => ({ id: 'gem-1' }),
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 47, bottom: 34, left: 0, right: 0 }),
}));
jest.mock('../../services/apiToken.ts', () => ({ ...jest.requireActual('../../services/apiToken.ts'), freshToken: async () => 'account-a' }));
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
// NOTE: intentionally exhaustive stub, for the same reason.
jest.mock('../SaveButton', () => ({ SaveButton: () => null }));

const realFetch = globalThis.fetch;
const ask = jest.fn();
beforeEach(() => {
  jest.useFakeTimers();
  noteDiscoveryViewer(viewerKeyForToken('account-a'));
  ask.mockReset().mockImplementation(() => new Promise(() => {})); // no answer, and deaf to its signal
  globalThis.fetch = ask;
});
afterEach(() => { jest.useRealTimers(); globalThis.fetch = realFetch; });

const wait = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });

it('can be left while it waits', async () => {
  await render(<GemDetailScreen />);
  await wait(5_000);
  await fireEvent.press(screen.getByRole('button', { name: 'Go Back' }));
  expect(router.back).toHaveBeenCalledTimes(1);
});

it('stops waiting, says so, and tries again', async () => {
  await render(<GemDetailScreen />);
  await wait(16_000);
  expect(screen.getByRole('alert')).toHaveTextContent('We could not load this place right now.');
  expect(ask.mock.calls[0][1].signal.aborted).toBe(true);

  ask.mockResolvedValue({ ok: true, status: 200, json: async () => ({ gem: { id: 'gem-1', name: 'Quiet cove', category: 'nature', city: 'Da Nang' }, savedByMe: false }) });
  await fireEvent.press(screen.getByRole('button', { name: 'Try Again' }));
  await wait(0);
  expect(screen.getByRole('header', { name: 'Quiet cove' })).toBeTruthy();
});

it('offers a way back instead of retrying a confirmed unavailable gem', async () => {
  ask.mockResolvedValue({ ok: false, status: 404, json: async () => ({ error: 'not_found' }) });
  await render(<GemDetailScreen />);
  await wait(0);
  expect(screen.getByRole('alert')).toHaveTextContent('This gem is unavailable. It may be private or have been removed.');
  expect(screen.queryByRole('button', { name: 'Try Again' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Go Back' })).toBeTruthy();
});
