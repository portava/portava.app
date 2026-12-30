import React from 'react';
import { AccessibilityInfo, DeviceEventEmitter, Keyboard, Linking, Platform, Share, Text, View, useWindowDimensions, type KeyboardEvent } from 'react-native';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react-native';
import { router, usePathname } from 'expo-router';
import * as Clipboard from 'expo-clipboard';
import { useSession } from '../../../context/SessionContext.tsx';
import { useCallActions, useCallState } from '../../../context/CallContext.tsx';
import { _resetDiscoveryViewerScopeForTests, invalidateDiscoveryCaches, setDiscoveryViewerFromSession } from '../../../services/discoveryViewerScope.ts';
import { browserSessionStore, type BrowserOpenOptions } from '../../../lib/browserSessionStore.ts';
import { closeCovers, COVER_GONE_MS } from '../../../lib/covers.ts';
import { destinations, shareToThread } from '../../../lib/browserActions.ts';
import { askAboutText } from '../../../lib/browserCompass.ts';
import { BrowserHost } from '../BrowserHost.tsx';
import type { BrowserFrameProps } from '../BrowserFrame.tsx';
import type { BrowserNavigation, BrowserPageHandle, BrowserPageProps } from '../BrowserPage.types.ts';

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'), usePathname: jest.fn(),
}));
// NOTE: session and call hooks are controlled boundaries; importing their real
// providers would start authentication/media engines unrelated to this host.
jest.mock('../../../context/SessionContext.tsx', () => ({ useSession: jest.fn() }));
// NOTE: the real call provider's native media engine is outside this test.
jest.mock('../../../context/CallContext.tsx', () => ({ useCallState: jest.fn(), useCallActions: jest.fn() }));
// NOTE: keep outgoing chat and trip actions local to the browser component test.
jest.mock('../../../lib/browserActions.ts', () => ({ destinations: jest.fn(), shareToThread: jest.fn(), saveStop: jest.fn() }));
// NOTE: inspect exactly what is sent without making a Compass request.
jest.mock('../../../lib/browserCompass.ts', () => ({ askAboutText: jest.fn() }));
// NOTE: this suite fixes physical screen insets; the real BrowserFrame is used.
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 24, right: 0, bottom: 20, left: 0 }) }));
// NOTE: useWindowDimensions is a single default-export native measurement hook.
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({ __esModule: true, default: jest.fn() }));
// NOTE: represent the iOS native window boundary as a View so its accessibility
// and visibility props can be asserted without creating an actual OS window.
jest.mock('react-native-screens', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    FullWindowOverlay: (props: React.PropsWithChildren<Record<string, unknown>>) =>
      React.createElement(View, { ...props, testID: 'browser-native-window' }),
  };
});

const mockPageHandle: BrowserPageHandle & { loadUrl(url: string): void } = {
  goBack: jest.fn(), goForward: jest.fn(), reload: jest.fn(), stopLoading: jest.fn(), loadUrl: jest.fn(),
};
let mockPageProps: BrowserPageProps | null = null;
let mockInstance = 0;
const mockPageMounted = jest.fn();
const mockPageRemoved = jest.fn();
let mockFrameProps: BrowserFrameProps | null = null;
// Capture a callback to replay already-queued native presses, while rendering
// the complete real frame and preserving its children and lifecycle.
jest.mock('../BrowserFrame.tsx', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  const actual = jest.requireActual<typeof import('../BrowserFrame.tsx')>('../BrowserFrame.tsx');
  return {
    ...actual,
    BrowserFrame: (props: BrowserFrameProps) => {
      mockFrameProps = props;
      return React.createElement(actual.BrowserFrame, props);
    },
  };
});
// NOTE: only the native website renderer is substituted. Its editable local
// state and lifecycle expose accidental remounts while the real frame changes.
jest.mock('../BrowserPage', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  const { TextInput, View } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    BrowserPage: React.forwardRef<BrowserPageHandle, BrowserPageProps>(function TestBrowserPage(props, ref) {
      mockPageProps = props;
      const [form, setForm] = React.useState('');
      React.useImperativeHandle(ref, () => mockPageHandle, []);
      React.useEffect(() => {
        const instance = ++mockInstance;
        mockPageMounted(instance);
        return () => { mockPageRemoved(instance); };
      }, []);
      return React.createElement(View, { testID: 'test-browser-page' },
        React.createElement(TextInput, { testID: 'test-website-form', value: form, onChangeText: setForm }));
    }),
  };
});

const INITIAL_URL = 'https://guide.example/start';
const CURRENT_URL = 'https://restaurant.example/booking?day=2';
const frameCallbacks: Array<Parameters<typeof requestAnimationFrame>[0]> = [];
const releases: Array<() => void> = [];
const setMinimized = jest.fn();

function surface() {
  return <View><Text testID="originating-route">Da Nang trip</Text><BrowserHost /></View>;
}

async function openHost(url = INITIAL_URL, options: BrowserOpenOptions = {}) {
  expect(browserSessionStore.open(url, { source: { title: 'Da Nang trip', subtitle: 'Dinner plans' }, ...options })).toBe(true);
  return render(surface());
}

function page(): BrowserPageProps {
  if (!mockPageProps) throw new Error('The native browser page has not mounted.');
  return mockPageProps;
}

async function currentPage(changes: Partial<BrowserNavigation> = {}) {
  await act(() => {
    page().onNavigation({ url: CURRENT_URL, title: 'River dinner', canGoBack: true, canGoForward: false, loading: false, ...changes });
    page().onLoadEnd();
  });
}

function deferredShare() {
  let resolve!: (result: Awaited<ReturnType<typeof Share.share>>) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<Awaited<ReturnType<typeof Share.share>>>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

async function finishPaint() {
  await act(async () => {
    while (frameCallbacks.length) frameCallbacks.shift()!(0);
    await Promise.resolve();
  });
}

async function androidBack() {
  // Fire the native Modal's onRequestClose through its rendered child. RNTL
  // finds the actual ancestor handler without inspecting composite internals.
  await fireEvent(screen.getByTestId('rumazi-browser-overlay'), 'requestClose');
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers();
  browserSessionStore.close();
  _resetDiscoveryViewerScopeForTests();
  setDiscoveryViewerFromSession('viewer-a');
  mockPageProps = null;
  mockFrameProps = null;
  mockInstance = 0;
  frameCallbacks.length = 0;
  jest.replaceProperty(Platform, 'OS', 'ios');
  jest.mocked(usePathname).mockReturnValue('/trip/da-nang');
  jest.mocked(useWindowDimensions).mockReturnValue({ width: 390, height: 844, scale: 3, fontScale: 1 });
  jest.mocked(useSession).mockReturnValue({ userId: 'viewer-a', sessionRevision: 1 } as ReturnType<typeof useSession>);
  jest.mocked(useCallState).mockReturnValue({ phase: 'idle', minimized: false } as ReturnType<typeof useCallState>);
  const callActions: Pick<ReturnType<typeof useCallActions>, 'setMinimized'> = { setMinimized };
  jest.mocked(useCallActions).mockReturnValue(callActions as ReturnType<typeof useCallActions>);
  jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(true);
  jest.spyOn(Keyboard, 'dismiss').mockImplementation(() => {});
  jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
  jest.spyOn(Share, 'share').mockResolvedValue({ action: 'sharedAction' });
  jest.spyOn(Clipboard, 'setStringAsync').mockResolvedValue(true);
  jest.spyOn(router, 'push').mockImplementation(() => {});
  jest.spyOn(router, 'back').mockImplementation(() => {});
  jest.spyOn(globalThis, 'requestAnimationFrame').mockImplementation(callback => {
    frameCallbacks.push(callback);
    return frameCallbacks.length;
  });
});

afterEach(async () => {
  await cleanup();
  browserSessionStore.close();
  jest.runOnlyPendingTimers();
  for (const release of releases.splice(0)) release();
  frameCallbacks.length = 0;
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it('closes the browser without popping or replacing the originating route', async () => {
  const beforeNavigate = jest.fn();
  await openHost(INITIAL_URL, { beforeNavigate });
  await fireEvent.press(screen.getByTestId('browser-close'));
  expect(browserSessionStore.getSnapshot()).toBeNull();
  expect(screen.queryByTestId('test-browser-page')).toBeNull();
  expect(screen.getByTestId('originating-route')).toBeTruthy();
  expect(mockPageRemoved).toHaveBeenCalledTimes(1);
  expect(beforeNavigate).not.toHaveBeenCalled();
  expect(router.back).not.toHaveBeenCalled();
  expect(router.push).not.toHaveBeenCalled();
});

it('keeps the edited native page and initial source through expansion, menus and navigation updates', async () => {
  await openHost();
  await fireEvent.changeText(screen.getByTestId('test-website-form'), 'Window table, please');
  await fireEvent.press(screen.getByTestId('browser-expansion-handle'));
  expect(screen.getByTestId('browser-expansion-handle').props.accessibilityState.expanded).toBe(true);
  await fireEvent.press(screen.getByTestId('browser-overflow'));
  expect(screen.getByTestId('browser-menu')).toBeTruthy();
  expect(screen.getByTestId('test-website-form', { includeHiddenElements: true }).props.value).toBe('Window table, please');
  await fireEvent.press(screen.getByRole('button', { name: 'Close options' }));
  await currentPage();
  expect(screen.getByTestId('browser-domain').props.accessibilityLabel).toContain('restaurant.example');
  expect(page().url).toBe(INITIAL_URL);
  expect(mockPageMounted).toHaveBeenCalledTimes(1);
  expect(mockPageRemoved).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByTestId('browser-overflow'));
  expect(screen.getByTestId('browser-full-url').props.children).toBe(CURRENT_URL);
  await fireEvent.press(screen.getByRole('button', { name: 'Copy link' }));
  expect(Clipboard.setStringAsync).toHaveBeenCalledWith(CURRENT_URL);
  await fireEvent.press(screen.getByTestId('browser-overflow'));
  await fireEvent.press(screen.getByRole('button', { name: 'Open in browser' }));
  expect(Linking.openURL).toHaveBeenCalledWith(CURRENT_URL);
  expect(screen.getByTestId('test-website-form').props.value).toBe('Window table, please');
});

it.each(['ios', 'android'] as const)('keeps the edited page and source mounted while the keyboard opens and closes on %s', async os => {
  jest.replaceProperty(Platform, 'OS', os);
  await openHost();
  const session = browserSessionStore.getSnapshot();
  await fireEvent.changeText(screen.getByTestId('test-website-form'), 'Keep my reservation note');
  expect(screen.getByTestId('browser-expansion-handle').props.accessibilityState.expanded).toBe(false);

  const keyboard: KeyboardEvent = {
    duration: 0, easing: 'keyboard',
    endCoordinates: { screenX: 0, screenY: 510, width: 390, height: 334 },
  };
  await act(() => { DeviceEventEmitter.emit(os === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow', keyboard); });
  expect(screen.getByTestId('browser-expansion-handle').props.accessibilityState.expanded).toBe(true);
  expect(screen.getByTestId('test-website-form').props.value).toBe('Keep my reservation note');

  await act(() => {
    DeviceEventEmitter.emit(os === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide', {
      ...keyboard, endCoordinates: { screenX: 0, screenY: 844, width: 390, height: 0 },
    });
  });
  expect(screen.getByTestId('test-website-form').props.value).toBe('Keep my reservation note');
  expect(screen.getByTestId('originating-route', { includeHiddenElements: true })).toBeTruthy();
  expect(browserSessionStore.getSnapshot()).toBe(session);
  expect(page().url).toBe(INITIAL_URL);
  expect(mockPageMounted).toHaveBeenCalledTimes(1);
  expect(mockPageRemoved).not.toHaveBeenCalled();
  expect(router.back).not.toHaveBeenCalled();
  expect(router.push).not.toHaveBeenCalled();
});

it.each(['ios', 'android'] as const)('shares the current page once on %s while keeping the website mounted until sharing completes', async os => {
  jest.replaceProperty(Platform, 'OS', os);
  const pending = deferredShare();
  jest.mocked(Share.share).mockReturnValue(pending.promise);
  await openHost();
  await currentPage();
  await fireEvent.changeText(screen.getByTestId('test-website-form'), 'Keep this request');
  // Two already-queued press callbacks must still start only one share action.
  const share = mockFrameProps!.onShare;
  await act(() => { share(); share(); });
  const hidden = screen.getByTestId('rumazi-browser-overlay', { includeHiddenElements: true });
  expect(hidden.props.pointerEvents).toBe('none');
  expect(hidden.props.accessibilityElementsHidden).toBe(true);
  expect(Share.share).not.toHaveBeenCalled();
  await finishPaint();
  expect(Share.share).toHaveBeenCalledTimes(1);
  expect(Share.share).toHaveBeenCalledWith(
    os === 'android' ? { message: `River dinner\n${CURRENT_URL}` } : { message: 'River dinner', url: CURRENT_URL },
    expect.objectContaining({ dialogTitle: 'Share page' }),
  );
  expect(screen.getByTestId('rumazi-browser-overlay', { includeHiddenElements: true }).props.pointerEvents).toBe('none');
  expect(screen.getByTestId('test-website-form', { includeHiddenElements: true }).props.value).toBe('Keep this request');
  await act(async () => { pending.resolve({ action: 'sharedAction' }); await pending.promise; });
  expect(screen.getByTestId('rumazi-browser-overlay').props.pointerEvents).toBe('auto');
  expect(screen.getByTestId('test-website-form').props.value).toBe('Keep this request');
  expect(mockPageMounted).toHaveBeenCalledTimes(1);
  expect(mockPageRemoved).not.toHaveBeenCalled();
  expect(page().url).toBe(INITIAL_URL);
});

it('restores the same page with useful feedback when the native share sheet fails', async () => {
  jest.mocked(Share.share).mockRejectedValueOnce(new Error('Share controller unavailable'));
  await openHost();
  await fireEvent.press(screen.getByTestId('browser-share'));
  await finishPaint();
  expect(screen.getByText('Could not share this page. You can copy its link instead.')).toBeTruthy();
  expect(screen.getByTestId('rumazi-browser-overlay').props.pointerEvents).toBe('auto');
  expect(mockPageMounted).toHaveBeenCalledTimes(1);
});

it('does not restore a browser that an urgent surface closed while sharing was pending', async () => {
  const pending = deferredShare();
  jest.mocked(Share.share).mockReturnValue(pending.promise);
  await openHost();
  await fireEvent.press(screen.getByTestId('browser-share'));
  await finishPaint();
  await act(() => { releases.push(browserSessionStore.acquireBlock()); });
  expect(browserSessionStore.getSnapshot()).toBeNull();
  expect(screen.queryByTestId('rumazi-browser-overlay', { includeHiddenElements: true })).toBeNull();
  await act(async () => { pending.resolve({ action: 'dismissedAction' }); await pending.promise; });
  expect(screen.queryByTestId('rumazi-browser-overlay', { includeHiddenElements: true })).toBeNull();
  expect(mockPageMounted).toHaveBeenCalledTimes(1);
  expect(mockPageRemoved).toHaveBeenCalledTimes(1);
});

it('does not let an old share completion close or restore over a newer browser session', async () => {
  const pending = deferredShare();
  jest.mocked(Share.share).mockReturnValue(pending.promise);
  await openHost();
  await fireEvent.press(screen.getByTestId('browser-share'));
  await finishPaint();
  await act(() => {
    browserSessionStore.close();
    browserSessionStore.open('https://new.example/page', { source: { title: 'New trip' } });
  });
  const current = browserSessionStore.getSnapshot();
  expect(page().url).toBe('https://new.example/page');
  await act(async () => { pending.resolve({ action: 'sharedAction' }); await pending.promise; });
  expect(browserSessionStore.getSnapshot()).toBe(current);
  expect(page().url).toBe('https://new.example/page');
  expect(screen.getByTestId('rumazi-browser-overlay').props.pointerEvents).toBe('auto');
  expect(mockPageMounted).toHaveBeenCalledTimes(2);
});

it('uses Android back for menu, handoff, website history, then closing the browser', async () => {
  jest.replaceProperty(Platform, 'OS', 'android');
  await openHost();
  await currentPage();
  await act(() => { expect(page().onRequest('tel:+12125550100', true)).toBe(false); });
  expect(screen.getByText('Continue in another app?')).toBeTruthy();
  await fireEvent.press(screen.getByTestId('browser-overflow'));
  await androidBack();
  expect(screen.queryByTestId('browser-menu')).toBeNull();
  expect(screen.getByText('Continue in another app?')).toBeTruthy();
  expect(mockPageHandle.goBack).not.toHaveBeenCalled();
  await androidBack();
  expect(screen.queryByTestId('browser-recovery')).toBeNull();
  expect(mockPageHandle.goBack).not.toHaveBeenCalled();
  await androidBack();
  expect(mockPageHandle.goBack).toHaveBeenCalledTimes(1);
  expect(browserSessionStore.getSnapshot()).not.toBeNull();
  await currentPage({ canGoBack: false });
  await androidBack();
  expect(browserSessionStore.getSnapshot()).toBeNull();
  expect(Linking.openURL).not.toHaveBeenCalled();
  expect(router.back).not.toHaveBeenCalled();
});

it('never lets subframes or unsafe links launch another app or navigate Rumazi', async () => {
  await openHost();
  await act(() => {
    for (const url of ['travelbuddy://u/ana', 'tel:+12125550100', 'javascript:alert(1)', 'http://example.com']) {
      expect(page().onRequest(url, false)).toBe(false);
    }
    expect(page().onRequest('https://frames.example/content', false)).toBe(true);
    expect(page().onRequest('about:blank', false)).toBe(true);
  });
  expect(screen.queryByTestId('browser-recovery')).toBeNull();
  await act(() => {
    for (const url of ['intent://other/#Intent;end', 'travelbuddy://auth/callback?code=fixture', 'javascript:alert(1)']) {
      expect(page().onRequest(url, true)).toBe(false);
    }
  });
  expect(Linking.openURL).not.toHaveBeenCalled();
  expect(router.push).not.toHaveBeenCalled();
  expect(page().url).toBe(INITIAL_URL);
});

it('requires an explicit choice for a Rumazi destination with unknown frame provenance', async () => {
  const beforeNavigate = jest.fn();
  await openHost(INITIAL_URL, { beforeNavigate });
  await act(() => { expect(page().onRequest('https://rumazi.com/u/ana')).toBe(false); });
  expect(screen.getByText('Open this page in Rumazi?')).toBeTruthy();
  expect(router.push).not.toHaveBeenCalled();
  expect(beforeNavigate).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole('button', { name: 'Open in Rumazi' }));
  expect(browserSessionStore.getSnapshot()).toBeNull();
  expect(beforeNavigate).toHaveBeenCalledTimes(1);
  expect(router.push).not.toHaveBeenCalled();
  await act(() => { jest.runOnlyPendingTimers(); });
  expect(router.push).toHaveBeenCalledWith('/u/ana');
});

it('shows loading and network recovery without remounting, and ignores a failed HTTP subresource', async () => {
  await openHost();
  await act(() => { page().onProgress(0.42); });
  expect(screen.getByRole('progressbar').props.accessibilityValue.now).toBe(42);
  await currentPage();
  expect(screen.queryByRole('progressbar')).toBeNull();
  await act(() => { page().onFailure('http', 'https://cdn.example/missing.css'); });
  expect(screen.queryByTestId('browser-recovery')).toBeNull();
  await act(() => { page().onFailure('network', CURRENT_URL); });
  expect(screen.getByText('This page couldn’t load')).toBeTruthy();
  expect(mockPageHandle.reload).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
  expect(mockPageHandle.loadUrl).toHaveBeenCalledWith(CURRENT_URL);
  expect(mockPageHandle.reload).not.toHaveBeenCalled();
  expect(screen.queryByTestId('browser-recovery')).toBeNull();
  expect(mockPageMounted).toHaveBeenCalledTimes(1);
  expect(page().url).toBe(INITIAL_URL);
});

it('uses native reload for a healthy page and explicit GET retry for a failed popup back to its original source', async () => {
  await openHost();
  await currentPage();
  await fireEvent.press(screen.getByTestId('browser-overflow'));
  await fireEvent.press(screen.getByRole('button', { name: 'Reload page' }));
  expect(mockPageHandle.reload).toHaveBeenCalledTimes(1);
  expect(mockPageHandle.loadUrl).not.toHaveBeenCalled();
  await act(() => { page().onLoadEnd(); });

  // A -> B -> popup A leaves sourceUrl unchanged. A failed popup must still
  // issue another native GET; changing the source prop cannot navigate it.
  await act(() => { page().onOpenWindow(INITIAL_URL); });
  expect(mockPageHandle.loadUrl).toHaveBeenCalledTimes(1);
  expect(mockPageHandle.loadUrl).toHaveBeenLastCalledWith(INITIAL_URL);
  expect(page().url).toBe(INITIAL_URL);
  await act(() => { page().onFailure('network', INITIAL_URL); });
  await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
  expect(mockPageHandle.loadUrl).toHaveBeenCalledTimes(2);
  expect(mockPageHandle.loadUrl).toHaveBeenLastCalledWith(INITIAL_URL);
  expect(mockPageHandle.reload).toHaveBeenCalledTimes(1);
  expect(mockPageMounted).toHaveBeenCalledTimes(1);
  expect(mockPageRemoved).not.toHaveBeenCalled();
  expect(screen.queryByTestId('browser-recovery')).toBeNull();
});

it('remounts a terminated website process at the current document only after explicit retry', async () => {
  await openHost();
  await currentPage();
  await act(() => { page().onFailure('process'); });
  expect(screen.getByText('This page couldn’t load')).toBeTruthy();
  expect(mockPageMounted).toHaveBeenCalledTimes(1);
  expect(mockPageRemoved).not.toHaveBeenCalled();
  expect(mockPageHandle.reload).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
  expect(page().url).toBe(CURRENT_URL);
  expect(mockPageMounted).toHaveBeenCalledTimes(2);
  expect(mockPageRemoved).toHaveBeenCalledTimes(1);
  expect(mockPageHandle.reload).not.toHaveBeenCalled();
});

it('loads an approved popup with an explicit native GET while preserving the original source and page instance', async () => {
  await openHost();
  await fireEvent.changeText(screen.getByTestId('test-website-form'), 'Keep this form');
  await act(() => { page().onOpenWindow('https://other.example/details'); });
  expect(mockPageHandle.loadUrl).toHaveBeenCalledWith('https://other.example/details');
  expect(page().url).toBe(INITIAL_URL);
  expect(mockPageMounted).toHaveBeenCalledTimes(1);
  expect(screen.getByTestId('test-website-form').props.value).toBe('Keep this form');
});

it.each(['http://example.com/page', 'https://example.com/menu.pdf'])('requires an explicit external-browser choice for %s', async url => {
  await openHost(url);
  expect(mockPageMounted).not.toHaveBeenCalled();
  expect(Linking.openURL).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole('button', { name: 'Open in browser' }));
  expect(Linking.openURL).toHaveBeenCalledWith(url);
  expect(browserSessionStore.getSnapshot()).not.toBeNull();
});

it('closes synchronously when the account scope changes before the next session render', async () => {
  await openHost();
  await act(() => {
    setDiscoveryViewerFromSession('viewer-b');
    expect(browserSessionStore.getSnapshot()).toBeNull();
  });
  expect(screen.queryByTestId('test-browser-page')).toBeNull();
  expect(screen.getByTestId('originating-route')).toBeTruthy();
});

it('preserves the current browser and edited page when ordinary Discovery caches invalidate', async () => {
  await openHost();
  await fireEvent.changeText(screen.getByTestId('test-website-form'), 'Keep the booking');
  const session = browserSessionStore.getSnapshot();
  const generation = browserSessionStore.getGeneration();
  await act(() => { invalidateDiscoveryCaches(); });
  expect(browserSessionStore.getSnapshot()).toBe(session);
  expect(browserSessionStore.getGeneration()).toBe(generation);
  expect(screen.getByTestId('test-website-form').props.value).toBe('Keep the booking');
  expect(mockPageMounted).toHaveBeenCalledTimes(1);
  expect(mockPageRemoved).not.toHaveBeenCalled();
});

it.each(['ios', 'android'] as const)('clears the browser before a notification opens over the same route on %s', async os => {
  jest.replaceProperty(Platform, 'OS', os);
  await openHost();
  await currentPage({ canGoBack: true });
  await fireEvent.press(screen.getByTestId('browser-overflow'));
  let dismissal: Promise<void> | null = null;
  await act(async () => { dismissal = closeCovers(); });
  expect(dismissal).not.toBeNull();
  expect(browserSessionStore.getSnapshot()).toBeNull();
  expect(mockPageHandle.goBack).not.toHaveBeenCalled();
  expect(mockPageRemoved).toHaveBeenCalledTimes(1);
  await act(async () => { await jest.advanceTimersByTimeAsync(COVER_GONE_MS); });
  await dismissal;
  expect(closeCovers()).toBeNull();
  expect(router.back).not.toHaveBeenCalled();
});

it('closes an obsolete browser when a notification navigates the underlying route', async () => {
  const view = await openHost();
  const generation = browserSessionStore.getGeneration();
  jest.mocked(usePathname).mockReturnValue('/messages/new-message');
  await view.rerender(surface());
  expect(browserSessionStore.getSnapshot()).toBeNull();
  expect(browserSessionStore.getGeneration()).toBeGreaterThan(generation);
  expect(mockPageRemoved).toHaveBeenCalledTimes(1);
  expect(router.back).not.toHaveBeenCalled();
  expect(router.push).not.toHaveBeenCalled();
});

it.each(['route change', 'host unmount'] as const)('cancels a queued Rumazi destination after %s even when the browser has already closed', async transition => {
  const view = await openHost();
  await act(() => { expect(page().onRequest('https://rumazi.com/u/ana', true)).toBe(false); });
  expect(browserSessionStore.getSnapshot()).toBeNull();
  expect(router.push).not.toHaveBeenCalled();
  if (transition === 'route change') {
    jest.mocked(usePathname).mockReturnValue('/messages/new-message');
    await view.rerender(surface());
  } else await view.unmount();
  await act(() => { jest.runOnlyPendingTimers(); });
  expect(router.push).not.toHaveBeenCalled();
});

it.each([
  { userId: 'viewer-b', sessionRevision: 2 },
  { userId: 'viewer-a', sessionRevision: 2 },
])('clears the browser when the published session changes to %j', async session => {
  const view = await openHost();
  jest.mocked(useSession).mockReturnValue(session as ReturnType<typeof useSession>);
  await view.rerender(surface());
  expect(browserSessionStore.getSnapshot()).toBeNull();
  expect(screen.queryByTestId('test-browser-page')).toBeNull();
  expect(mockPageRemoved).toHaveBeenCalledTimes(1);
});

it('closes the browser before returning to an active minimized call', async () => {
  jest.mocked(useCallState).mockReturnValue({ phase: 'connected', minimized: true } as ReturnType<typeof useCallState>);
  setMinimized.mockImplementation(() => { expect(browserSessionStore.getSnapshot()).toBeNull(); });
  await openHost();
  await fireEvent.press(screen.getByRole('button', { name: 'Return to call' }));
  expect(setMinimized).toHaveBeenCalledWith(false);
  expect(screen.queryByTestId('test-browser-page')).toBeNull();
  expect(router.back).not.toHaveBeenCalled();
});

it('preserves the same form across minimize, app navigation and restore', async () => {
  const view = await openHost();
  await currentPage();
  await fireEvent.changeText(screen.getByTestId('test-website-form'), 'Window table');
  await fireEvent.press(screen.getByTestId('browser-overflow'));
  await fireEvent.press(screen.getByText('Minimize browser'));
  expect(closeCovers()).toBeNull();
  jest.mocked(usePathname).mockReturnValue('/trips');
  await view.rerender(surface());
  const restore = screen.getByLabelText('Restore browser');
  expect(restore.props.accessibilityValue.text).toBe('restaurant.example');
  await fireEvent.press(restore);
  expect(screen.getByTestId('test-website-form').props.value).toBe('Window table');
  expect(mockPageMounted).toHaveBeenCalledTimes(1);
  expect(mockPageRemoved).not.toHaveBeenCalled();
});

it('discards the recipient and delivery confirmation before asking Compass', async () => {
  const recipient = { id: 'private-thread', name: 'Dinner group', detail: 'group' };
  jest.mocked(destinations).mockResolvedValueOnce([recipient]);
  jest.mocked(shareToThread).mockResolvedValueOnce(undefined);
  jest.mocked(askAboutText).mockResolvedValueOnce('Tea');
  await openHost();
  await currentPage({ title: 'Reservation confirmed' });
  await fireEvent.press(screen.getByText('Possible booking · Review for trip'));
  await fireEvent.press(screen.getByText('Send to Telegraph'));
  await fireEvent.press(screen.getByText('Dinner group'));
  expect(shareToThread).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByText('Send this link'));
  expect(shareToThread).toHaveBeenCalledTimes(1);
  expect(screen.getByText('Sent to Dinner group')).toBeTruthy();
  await fireEvent.press(screen.getByText('Back'));
  await fireEvent.press(screen.getByText('Translate text'));
  expect(screen.queryByText(/Dinner group/)).toBeNull();
  expect(screen.getByLabelText('Review text').props.value).toBe('');
  await fireEvent.changeText(screen.getByLabelText('Review text'), 'Trà');
  await fireEvent.press(screen.getByText('Send reviewed text to Compass'));
  expect(askAboutText).toHaveBeenCalledWith(
    { ownerId: 'viewer-a', current: expect.any(Function) }, 'restaurant.example', 'Trà', 'English', true,
  );
  expect(screen.getByText('Tea')).toBeTruthy();
});

it('offers a booking for review and never submits a trip change automatically', async () => {
  await openHost();
  await currentPage({ title: 'Reservation confirmed' });
  await fireEvent.press(screen.getByText('Possible booking · Review for trip'));
  expect(screen.getByText('Save to Trip')).toBeTruthy();
  expect(screen.getByText('Send to Telegraph')).toBeTruthy();
  await fireEvent.press(screen.getByText('Translate text'));
  expect(screen.getByLabelText('Review text').props.value).toBe('');
  await fireEvent.press(screen.getByText('Done'));
  expect(mockPageMounted).toHaveBeenCalledTimes(1);
  expect(router.push).not.toHaveBeenCalled();
});
