import { Alert, Linking, Platform } from 'react-native';
import { router, type Href } from 'expo-router';
import { classifyBrowserLink } from './browserLinkPolicy.ts';
import { browserSessionStore, type BrowserOpenOptions } from './browserSessionStore.ts';
import { closeThenRun } from './deferredNavigate.ts';
import { supportsRumaziBrowser } from './browserNativeSupport.ts';

export type { BrowserOpenOptions } from './browserSessionStore.ts';

import { trustedBrowserOrigin } from './browserPreferences.ts';

let navigating = false;
let systemBrowserOpening = false;

/** Native app routes retain their existing authentication/authorization gates. */
export function navigateFromBrowser(path: string, beforeNavigate?: () => void): boolean {
  if (navigating || browserSessionStore.isBlocked()) return false;
  navigating = true;
  const generation = browserSessionStore.getGeneration();
  const hadBrowser = !!browserSessionStore.getSnapshot();
  browserSessionStore.close();
  const push = () => {
    try {
      if (!browserSessionStore.isBlocked() && browserSessionStore.getGeneration() === generation) router.push(path as Href);
    }
    catch { Alert.alert('Could not open Rumazi page', 'Please try opening the link again.'); }
    finally { navigating = false; }
  };
  try {
    if (hadBrowser || beforeNavigate) closeThenRun(() => beforeNavigate?.(), push);
    else push();
    return true;
  } catch {
    navigating = false;
    Alert.alert('Could not open Rumazi page', 'Please close this sheet and try the link again.');
    return false;
  }
}

/** Explicit escape hatch; never pass app auth headers or app cookies to a website. */
export async function openBrowserExternally(raw: string): Promise<boolean> {
  const target = classifyBrowserLink(raw);
  if (target.kind !== 'web' && target.kind !== 'external') return false;
  try {
    await Linking.openURL(target.url);
    return true;
  } catch {
    return false;
  }
}

/**
 * Ordinary user-tapped links enter here. Phone/maps and OAuth keep their own
 * purpose-built handlers. Web uses a new browser tab: arbitrary sites cannot
 * reliably or safely be embedded in a Rumazi iframe.
 */
export async function openInAppBrowser(raw: string, options: BrowserOpenOptions = {}): Promise<boolean> {
  const target = classifyBrowserLink(raw);
  if (target.kind === 'blocked') {
    Alert.alert('Cannot open this link', 'This link is not a supported website or Rumazi destination.');
    return false;
  }
  if (browserSessionStore.isBlocked()) return false;
  if (target.kind === 'internal') {
    return navigateFromBrowser(target.path, options.beforeNavigate);
  }
  if (target.kind === 'external' || Platform.OS === 'web') {
    const opened = await openBrowserExternally(target.url);
    if (!opened) Alert.alert('Could not open link', 'Try again, or check whether an app is available to open it.');
    return opened;
  }
  if (target.secure && !browserSessionStore.getSnapshot() && trustedBrowserOrigin(new URL(target.url).origin)) {
    return openDeviceBrowser(target.url);
  }
  if (!supportsRumaziBrowser()) {
    return openDeviceBrowser(target.url);
  }
  return browserSessionStore.open(target.url, options);
}

export async function openDeviceBrowser(url: string) {
    const target = classifyBrowserLink(url);
    if (target.kind !== 'web' || browserSessionStore.isBlocked()) return false;
    // Expo Go and older installed clients retain a working system in-app
    // browser. Only a rebuilt client with the native policy gets the shell.
    if (systemBrowserOpening) return true;
    systemBrowserOpening = true;
    try {
      const browser = require('expo-web-browser') as typeof import('expo-web-browser');
      await browser.openBrowserAsync(target.url, {
        toolbarColor: '#252C1C', controlsColor: '#FAF9F6',
        showTitle: true, enableBarCollapsing: true, enableDefaultShareMenuItem: true,
      });
      return true;
    } catch {
      Alert.alert('Could not open website', 'Please try again or update the app.');
      return false;
    } finally { systemBrowserOpening = false; }
}
