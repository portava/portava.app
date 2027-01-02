import { Alert, Linking, Platform } from 'react-native';
import { router } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import { browserSessionStore } from '../browserSessionStore.ts';
import { browserDisplayHost, classifyBrowserLink } from '../browserLinkPolicy.ts';
import { supportsRumaziBrowser } from '../browserNativeSupport.ts';
import { navigateFromBrowser, openBrowserExternally, openDeviceBrowser, openInAppBrowser } from '../inAppBrowser.ts';

jest.mock('../browserNativeSupport.ts', () => ({
  ...jest.requireActual('../browserNativeSupport.ts'), supportsRumaziBrowser: jest.fn(),
}));
jest.mock('expo-web-browser', () => ({
  ...jest.requireActual('expo-web-browser'), openBrowserAsync: jest.fn(),
}));

// Use the real policy, session store and closeThenRun timer. Only platform
// boundaries are spied on, so these tests cover the actual routing decision.
const releases: Array<() => void> = [];

beforeEach(() => {
  // React Native's official Linking mock is already a jest.fn(), so restoring
  // spies alone does not clear that mock's call history between test cases.
  jest.clearAllMocks();
  jest.useFakeTimers();
  jest.mocked(supportsRumaziBrowser).mockReturnValue(true);
  jest.mocked(WebBrowser.openBrowserAsync).mockResolvedValue({ type: WebBrowser.WebBrowserResultType.DISMISS });
  browserSessionStore.close();
  jest.replaceProperty(Platform, 'OS', 'ios');
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
  jest.spyOn(router, 'push').mockImplementation(() => {});
});

afterEach(() => {
  jest.runOnlyPendingTimers();
  for (const release of releases.splice(0)) release();
  browserSessionStore.close();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it.each(['ios', 'android'] as const)('opens a website in the app on %s and keeps the originating sheet intact', async os => {
  jest.replaceProperty(Platform, 'OS', os);
  const beforeNavigate = jest.fn();
  await expect(openInAppBrowser('HTTPS://Example.COM:443/guide', {
    source: { title: '  Lisbon trip  ', subtitle: 'Day 2' }, beforeNavigate,
  })).resolves.toBe(true);
  expect(browserSessionStore.getSnapshot()).toMatchObject({
    url: 'https://example.com/guide', source: { title: 'Lisbon trip', subtitle: 'Day 2' }, beforeNavigate,
  });
  expect(browserDisplayHost(browserSessionStore.getSnapshot()!.url)).toBe('example.com');
  expect(Linking.openURL).not.toHaveBeenCalled();
  expect(router.push).not.toHaveBeenCalled();
  expect(beforeNavigate).not.toHaveBeenCalled();
});

it('deduplicates normalized links and refuses replacing an active website', async () => {
  const originalClose = jest.fn();
  await openInAppBrowser('https://example.com/guide', { source: { title: 'Trip A' }, beforeNavigate: originalClose });
  const original = browserSessionStore.getSnapshot();
  const notify = jest.fn();
  const unsubscribe = browserSessionStore.subscribe(notify);
  try {
    await expect(openInAppBrowser('HTTPS://EXAMPLE.COM:443/guide', { source: { title: 'Trip B' } })).resolves.toBe(true);
    await expect(openInAppBrowser('https://other.example/booking')).resolves.toBe(false);
    expect(browserSessionStore.getSnapshot()).toBe(original);
    expect(notify).not.toHaveBeenCalled();
    expect(originalClose).not.toHaveBeenCalled();
    expect(Linking.openURL).not.toHaveBeenCalled();
  } finally { unsubscribe(); }
});

it.each([
  ['ẩmthực.vn', 'xn--mthc-9r5art.vn'],
  ['例え.テスト', 'xn--r8jz45g.xn--zckzah'],
  ['أهلا.example', 'xn--igbi0gl.example'],
  ['faß.de', 'xn--fa-hia.de'],
])('loads and displays the same normalized IDN for %s in the native URL runtime', async (unicode, ascii) => {
  const raw = `https://${unicode}:8443/guide`;
  await expect(openInAppBrowser(raw)).resolves.toBe(true);
  const session = browserSessionStore.getSnapshot();
  expect(session?.url).toBe(`https://${ascii}:8443/guide`);
  expect(browserDisplayHost(raw)).toBe(`${ascii}:8443`);
  expect(browserDisplayHost(session!.url)).toBe(`${ascii}:8443`);
  expect(classifyBrowserLink(session!.url)).toMatchObject({ kind: 'web', host: `${ascii}:8443` });
  await expect(openInAppBrowser(`https://${ascii}:8443/guide`)).resolves.toBe(true);
  expect(browserSessionStore.getSnapshot()).toBe(session);
  expect(Linking.openURL).not.toHaveBeenCalled();
  expect(router.push).not.toHaveBeenCalled();
});

it('rejects malformed IDNs and app-domain compatibility spellings in the native URL runtime', async () => {
  const open = jest.spyOn(browserSessionStore, 'open');
  for (const host of [
    'aא.example', 'אa.example', 'xn--ab-m1t.example', 'xn--a.example', 'xn--.example',
    '\u0301a.example', `${'é'.repeat(64)}.example`,
    'ｒｕｍａｚｉ.com', 'rumazi。com', 'ｐｏｒｔａｖａ.replit.app',
  ]) {
    await expect(openInAppBrowser(`https://${host}/u/ana`)).resolves.toBe(false);
    expect(browserDisplayHost(`https://${host}/u/ana`)).toBe('');
  }
  expect(open).not.toHaveBeenCalled();
  expect(Linking.openURL).not.toHaveBeenCalled();
  expect(router.push).not.toHaveBeenCalled();
});

it('routes a validated Rumazi permalink directly when no sheet needs closing', async () => {
  const open = jest.spyOn(browserSessionStore, 'open');
  await expect(openInAppBrowser('HTTPS://RUMAZI.COM:443/event/event-1?share=share-1&redirect=%2Fadmin')).resolves.toBe(true);
  expect(router.push).toHaveBeenCalledWith('/event/event-1?share=share-1');
  expect(open).not.toHaveBeenCalled();
  expect(Linking.openURL).not.toHaveBeenCalled();
});

it('closes the browser, then the originating sheet, before deferred native navigation', async () => {
  const order: string[] = [];
  browserSessionStore.open('https://example.com/guide');
  const unsubscribe = browserSessionStore.subscribe(() => {
    if (!browserSessionStore.getSnapshot()) order.push('browser closed');
  });
  const beforeNavigate = jest.fn(() => {
    expect(browserSessionStore.getSnapshot()).toBeNull();
    order.push('source closed');
  });
  jest.mocked(router.push).mockImplementation(() => { order.push('navigated'); });
  try {
    await expect(openInAppBrowser('travelbuddy://u/ana', { beforeNavigate })).resolves.toBe(true);
    expect(order).toEqual(['browser closed', 'source closed']);
    expect(router.push).not.toHaveBeenCalled();
    jest.runOnlyPendingTimers();
    expect(order).toEqual(['browser closed', 'source closed', 'navigated']);
    expect(router.push).toHaveBeenCalledWith('/u/ana');
    expect(beforeNavigate).toHaveBeenCalledTimes(1);
  } finally { unsubscribe(); }
});

it('honors beforeNavigate even without a browser session and suppresses repeated navigation during dismissal', async () => {
  const beforeNavigate = jest.fn();
  await openInAppBrowser('https://rumazi.com/posts/post-1', { beforeNavigate });
  await expect(openInAppBrowser('https://rumazi.com/posts/post-1', { beforeNavigate })).resolves.toBe(false);
  expect(beforeNavigate).toHaveBeenCalledTimes(1);
  expect(router.push).not.toHaveBeenCalled();
  jest.runOnlyPendingTimers();
  expect(router.push).toHaveBeenCalledTimes(1);
  expect(router.push).toHaveBeenCalledWith('/posts/post-1');
});

it('reports a throwing source close callback and releases navigation ownership for a retry', async () => {
  browserSessionStore.open('https://example.com/guide');
  const beforeNavigate = jest.fn(() => { throw new Error('The source sheet has unmounted'); });
  await expect(openInAppBrowser('https://rumazi.com/u/ana', { beforeNavigate })).resolves.toBe(false);
  expect(beforeNavigate).toHaveBeenCalledTimes(1);
  expect(browserSessionStore.getSnapshot()).toBeNull();
  expect(router.push).not.toHaveBeenCalled();
  expect(Alert.alert).toHaveBeenCalledWith('Could not open Rumazi page', expect.any(String));
  jest.runOnlyPendingTimers();
  expect(router.push).not.toHaveBeenCalled();

  await expect(openInAppBrowser('https://rumazi.com/u/ana')).resolves.toBe(true);
  expect(router.push).toHaveBeenCalledTimes(1);
  expect(router.push).toHaveBeenCalledWith('/u/ana');
});

it('reports a synchronous router failure and permits the next navigation', async () => {
  jest.mocked(router.push).mockImplementationOnce(() => { throw new Error('Navigator unavailable'); });
  await expect(openInAppBrowser('https://rumazi.com/u/ana')).resolves.toBe(false);
  expect(Alert.alert).toHaveBeenCalledWith('Could not open Rumazi page', expect.any(String));
  await expect(openInAppBrowser('https://rumazi.com/u/ben')).resolves.toBe(true);
  expect(router.push).toHaveBeenCalledTimes(2);
  expect(router.push).toHaveBeenLastCalledWith('/u/ben');
});

it('contains a deferred router failure and releases ownership after the dismissal timer', async () => {
  browserSessionStore.open('https://example.com/guide');
  jest.mocked(router.push).mockImplementationOnce(() => { throw new Error('Navigator unavailable'); });
  await expect(openInAppBrowser('https://rumazi.com/u/ana')).resolves.toBe(true);
  expect(router.push).not.toHaveBeenCalled();
  expect(() => jest.runOnlyPendingTimers()).not.toThrow();
  expect(Alert.alert).toHaveBeenCalledWith('Could not open Rumazi page', expect.any(String));

  await expect(openInAppBrowser('https://rumazi.com/u/ben')).resolves.toBe(true);
  expect(router.push).toHaveBeenCalledTimes(2);
  expect(router.push).toHaveBeenLastCalledWith('/u/ben');
});

it.each(['tel:+12125550100', 'mailto:hello@example.com', 'sms:+12125550100?body=Hello%20there'])('hands %s to the OS without destroying a live website', async url => {
  browserSessionStore.open('https://example.com/guide');
  const session = browserSessionStore.getSnapshot();
  const beforeNavigate = jest.fn();
  await expect(openInAppBrowser(url, { beforeNavigate })).resolves.toBe(true);
  expect(Linking.openURL).toHaveBeenCalledWith(url);
  expect(browserSessionStore.getSnapshot()).toBe(session);
  expect(beforeNavigate).not.toHaveBeenCalled();
  expect(router.push).not.toHaveBeenCalled();
});

it('uses the external browser boundary for websites on the web build', async () => {
  jest.replaceProperty(Platform, 'OS', 'web');
  const beforeNavigate = jest.fn();
  const open = jest.spyOn(browserSessionStore, 'open');
  await expect(openInAppBrowser('www.example.com/guide', { beforeNavigate })).resolves.toBe(true);
  expect(Linking.openURL).toHaveBeenCalledWith('https://www.example.com/guide');
  expect(open).not.toHaveBeenCalled();
  expect(router.push).not.toHaveBeenCalled();
  expect(beforeNavigate).not.toHaveBeenCalled();
});

it.each(['ios', 'android'] as const)('uses the system in-app browser on %s when the installed client lacks the native policy', async os => {
  jest.replaceProperty(Platform, 'OS', os);
  jest.mocked(supportsRumaziBrowser).mockReturnValue(false);
  const open = jest.spyOn(browserSessionStore, 'open');
  const beforeNavigate = jest.fn();
  await expect(openInAppBrowser('HTTPS://Example.COM/guide', { beforeNavigate })).resolves.toBe(true);
  expect(WebBrowser.openBrowserAsync).toHaveBeenCalledWith('https://example.com/guide', expect.objectContaining({
    showTitle: true, enableDefaultShareMenuItem: true,
  }));
  expect(open).not.toHaveBeenCalled();
  expect(Linking.openURL).not.toHaveBeenCalled();
  expect(router.push).not.toHaveBeenCalled();
  expect(beforeNavigate).not.toHaveBeenCalled();
});

it('deduplicates taps while the system browser owns a pending presentation', async () => {
  jest.mocked(supportsRumaziBrowser).mockReturnValue(false);
  let dismiss!: (result: WebBrowser.WebBrowserResult) => void;
  jest.mocked(WebBrowser.openBrowserAsync).mockReturnValueOnce(new Promise(resolve => { dismiss = resolve; }));
  const first = openInAppBrowser('https://example.com/first');
  const duplicate = openInAppBrowser('https://EXAMPLE.com:443/first');
  await expect(openInAppBrowser('https://example.com/second')).resolves.toBe(false);
  await expect(openBrowserExternally('https://example.com/first')).resolves.toBe(false);
  await expect(openInAppBrowser('mailto:test@example.com')).resolves.toBe(false);
  await expect(openInAppBrowser('https://rumazi.com/invite/token-a')).resolves.toBe(false);
  expect(Linking.openURL).not.toHaveBeenCalled();
  expect(router.push).not.toHaveBeenCalled();
  expect(WebBrowser.openBrowserAsync).toHaveBeenCalledTimes(1);
  dismiss({ type: WebBrowser.WebBrowserResultType.DISMISS });
  await expect(first).resolves.toBe(true);
  await expect(duplicate).resolves.toBe(true);
  await expect(openInAppBrowser('https://example.com/second')).resolves.toBe(true);
  expect(WebBrowser.openBrowserAsync).toHaveBeenCalledTimes(2);
});

it.each(['dismiss', 'fail'])('protects the next login while a device browser is pending and then settles (%s)', async outcome => {
  jest.mocked(supportsRumaziBrowser).mockReturnValue(false);
  let finish!: () => void;
  jest.mocked(WebBrowser.openBrowserAsync).mockImplementationOnce(() => new Promise((resolve, reject) => {
    finish = () => outcome === 'fail' ? reject(Error('old failure')) : resolve({ type: WebBrowser.WebBrowserResultType.DISMISS });
  }));
  const old = 'https://example.com/first';
  const next = 'https://example.com/second';
  const opening = openInAppBrowser(old);
  browserSessionStore.invalidate();
  await expect(openInAppBrowser(old)).resolves.toBe(false);
  await expect(openInAppBrowser(next)).resolves.toBe(false);
  // Never open a shell underneath a pending system browser.
  jest.mocked(supportsRumaziBrowser).mockReturnValue(true);
  await expect(openInAppBrowser(next)).resolves.toBe(false);
  expect(browserSessionStore.getSnapshot()).toBeNull();
  expect(WebBrowser.openBrowserAsync).toHaveBeenCalledTimes(1);
  finish();
  await expect(opening).resolves.toBe(false);
  expect(Alert.alert).not.toHaveBeenCalled();
  jest.mocked(supportsRumaziBrowser).mockReturnValue(false);
  await expect(openInAppBrowser(next)).resolves.toBe(true);
  expect(WebBrowser.openBrowserAsync).toHaveBeenNthCalledWith(2, next, expect.any(Object));
});

it('shares a failed device handoff once, then accepts the next tap', async () => {
  jest.mocked(WebBrowser.openBrowserAsync).mockRejectedValueOnce(Error('No browser'));
  const first = openDeviceBrowser('https://example.com/guide');
  const duplicate = openDeviceBrowser('https://EXAMPLE.COM:443/guide');
  await expect(Promise.all([first, duplicate])).resolves.toEqual([false, false]);
  expect(WebBrowser.openBrowserAsync).toHaveBeenCalledTimes(1);
  expect(Alert.alert).toHaveBeenCalledTimes(1);
  await expect(openDeviceBrowser('https://example.com/retry')).resolves.toBe(true);
});

it('reports a locked device browser as unavailable and allows a later tap', async () => {
  jest.mocked(WebBrowser.openBrowserAsync).mockResolvedValueOnce({ type: WebBrowser.WebBrowserResultType.LOCKED });
  await expect(openDeviceBrowser('https://example.com/guide')).resolves.toBe(false);
  await expect(openDeviceBrowser('https://example.com/retry')).resolves.toBe(true);
  expect(WebBrowser.openBrowserAsync).toHaveBeenCalledTimes(2);
});

it('keeps a pending OS link exclusive across an account change and discards its late success', async () => {
  let finish!: () => void;
  jest.mocked(Linking.openURL).mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve(undefined);
  }));
  const url = 'mailto:test@example.com';
  const first = openInAppBrowser(url);
  const duplicate = openBrowserExternally(url);
  browserSessionStore.invalidate();
  await expect(openInAppBrowser(url)).resolves.toBe(false);
  await expect(openInAppBrowser('https://example.com/guide')).resolves.toBe(false);
  expect(browserSessionStore.getSnapshot()).toBeNull();
  expect(Linking.openURL).toHaveBeenCalledTimes(1);
  expect(WebBrowser.openBrowserAsync).not.toHaveBeenCalled();
  finish();
  await expect(Promise.all([first, duplicate])).resolves.toEqual([false, false]);
  expect(Alert.alert).not.toHaveBeenCalled();
  await expect(openInAppBrowser(url)).resolves.toBe(true);
  expect(Linking.openURL).toHaveBeenCalledTimes(2);
});

it('does not show a late OS handoff failure to another viewer', async () => {
  jest.mocked(Linking.openURL).mockRejectedValueOnce(Error('old failure'));
  const attempt = openInAppBrowser('mailto:hello@example.com');
  browserSessionStore.invalidate();
  await expect(attempt).resolves.toBe(false);
  expect(Alert.alert).not.toHaveBeenCalled();
});

it('reports a failed system-browser presentation, releases its guard, and still refuses unsafe URLs', async () => {
  jest.mocked(supportsRumaziBrowser).mockReturnValue(false);
  jest.mocked(WebBrowser.openBrowserAsync).mockRejectedValueOnce(new Error('Browser unavailable'));
  await expect(openInAppBrowser('https://example.com/guide')).resolves.toBe(false);
  expect(Alert.alert).toHaveBeenCalledWith('Could not open website', expect.any(String));
  await expect(openInAppBrowser('https://example.com/retry')).resolves.toBe(true);
  await expect(openInAppBrowser('javascript:alert(1)')).resolves.toBe(false);
  expect(WebBrowser.openBrowserAsync).toHaveBeenCalledTimes(2);
  expect(browserSessionStore.getSnapshot()).toBeNull();
  expect(Linking.openURL).not.toHaveBeenCalled();
});

it('never sends unsafe content links to Linking, the router, or the session store', async () => {
  browserSessionStore.open('https://example.com/guide');
  const original = browserSessionStore.getSnapshot();
  const open = jest.spyOn(browserSessionStore, 'open');
  const close = jest.spyOn(browserSessionStore, 'close');
  const beforeNavigate = jest.fn();
  const unsafe = [
    'javascript:alert(1)', 'data:text/html,hello', 'intent://other/#Intent;end',
    'https://user:password@example.com', 'https://example.com/a\nb',
    'travelbuddy://auth/callback?code=fixture', 'travelbuddy://settings',
  ];
  for (const raw of unsafe) await expect(openInAppBrowser(raw, { beforeNavigate })).resolves.toBe(false);
  expect(Linking.openURL).not.toHaveBeenCalled();
  expect(router.push).not.toHaveBeenCalled();
  expect(open).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
  expect(beforeNavigate).not.toHaveBeenCalled();
  expect(browserSessionStore.getSnapshot()).toBe(original);
  expect(Alert.alert).toHaveBeenCalledTimes(unsafe.length);
  expect(Alert.alert).toHaveBeenLastCalledWith('Cannot open this link', expect.any(String));
});

it('reports an unavailable OS handler without losing the current browser session', async () => {
  browserSessionStore.open('https://example.com/guide');
  const original = browserSessionStore.getSnapshot();
  jest.mocked(Linking.openURL).mockRejectedValueOnce(new Error('No activity can handle this URL'));
  await expect(openInAppBrowser('mailto:hello@example.com')).resolves.toBe(false);
  expect(Alert.alert).toHaveBeenCalledWith('Could not open link', expect.any(String));
  expect(browserSessionStore.getSnapshot()).toBe(original);
  expect(router.push).not.toHaveBeenCalled();
});

it('revalidates the explicit external-browser escape hatch', async () => {
  for (const raw of ['javascript:alert(1)', 'https://user:password@example.com', 'https://rumazi.com/u/ana', 'travelbuddy://u/ana']) {
    await expect(openBrowserExternally(raw)).resolves.toBe(false);
  }
  expect(Linking.openURL).not.toHaveBeenCalled();
  await expect(openBrowserExternally('HTTPS://EXAMPLE.COM/guide')).resolves.toBe(true);
  expect(Linking.openURL).toHaveBeenCalledWith('https://example.com/guide');
  jest.mocked(Linking.openURL).mockRejectedValueOnce(new Error('Browser unavailable'));
  await expect(openBrowserExternally('https://example.com/other')).resolves.toBe(false);
});

it('refuses new web, native and contact navigation while an urgent surface owns a blocker', async () => {
  releases.push(browserSessionStore.acquireBlock());
  const open = jest.spyOn(browserSessionStore, 'open');
  const beforeNavigate = jest.fn();
  for (const raw of ['https://example.com/guide', 'https://rumazi.com/u/ana', 'tel:+12125550100']) {
    await expect(openInAppBrowser(raw, { beforeNavigate })).resolves.toBe(false);
  }
  navigateFromBrowser('/u/ana', beforeNavigate);
  await expect(openBrowserExternally('https://example.com/guide')).resolves.toBe(false);
  await expect(openDeviceBrowser('https://example.com/guide')).resolves.toBe(false);
  expect(open).not.toHaveBeenCalled();
  expect(router.push).not.toHaveBeenCalled();
  expect(Linking.openURL).not.toHaveBeenCalled();
  expect(beforeNavigate).not.toHaveBeenCalled();
  expect(Alert.alert).not.toHaveBeenCalled();
});

it('cancels a pending native destination even if an urgent prompt opens and closes before dismissal finishes', async () => {
  browserSessionStore.open('https://example.com/guide');
  await openInAppBrowser('https://rumazi.com/u/ana');
  const release = browserSessionStore.acquireBlock();
  releases.push(release);
  release();
  expect(browserSessionStore.isBlocked()).toBe(false);
  jest.runOnlyPendingTimers();
  expect(router.push).not.toHaveBeenCalled();
  expect(Alert.alert).not.toHaveBeenCalled();
  await expect(openInAppBrowser('https://rumazi.com/u/ana')).resolves.toBe(true);
  expect(router.push).toHaveBeenCalledTimes(1);
  expect(router.push).toHaveBeenCalledWith('/u/ana');
});

it('accepts a new account’s route during the old dismissal without letting the old timer release the new lock', async () => {
  const close = jest.fn();
  expect(navigateFromBrowser('/invite/old', close)).toBe(true);
  jest.advanceTimersByTime(100);
  browserSessionStore.invalidate();
  expect(navigateFromBrowser('/invite/new', close)).toBe(true);
  jest.advanceTimersByTime(221);
  expect(router.push).not.toHaveBeenCalled();
  expect(navigateFromBrowser('/invite/repeat', close)).toBe(false);
  await expect(openInAppBrowser('https://example.com/guide')).resolves.toBe(false);
  expect(browserSessionStore.getSnapshot()).toBeNull();
  jest.runOnlyPendingTimers();
  expect(router.push).toHaveBeenCalledTimes(1);
  expect(router.push).toHaveBeenCalledWith('/invite/new');
  expect(close).toHaveBeenCalledTimes(2);
});

it('suppresses a stale sheet error if the account changes while closing it', () => {
  expect(navigateFromBrowser('/invite/old', () => {
    browserSessionStore.invalidate();
    throw Error('Old sheet was removed');
  })).toBe(false);
  expect(Alert.alert).not.toHaveBeenCalled();
  expect(navigateFromBrowser('/invite/new')).toBe(true);
  expect(router.push).toHaveBeenCalledTimes(1);
  expect(router.push).toHaveBeenCalledWith('/invite/new');
});

it('cancels a deferred native destination when its account or route ownership changes after browser dismissal', async () => {
  browserSessionStore.open('https://example.com/guide');
  const beforeNavigate = jest.fn();
  await expect(openInAppBrowser('https://rumazi.com/u/ana', { beforeNavigate })).resolves.toBe(true);
  expect(beforeNavigate).toHaveBeenCalledTimes(1);
  expect(browserSessionStore.getSnapshot()).toBeNull();
  browserSessionStore.invalidate();
  expect(browserSessionStore.isBlocked()).toBe(false);
  jest.runOnlyPendingTimers();
  expect(router.push).not.toHaveBeenCalled();
  expect(Alert.alert).not.toHaveBeenCalled();

  await expect(openInAppBrowser('https://rumazi.com/u/ben')).resolves.toBe(true);
  expect(router.push).toHaveBeenCalledTimes(1);
  expect(router.push).toHaveBeenCalledWith('/u/ben');
});
