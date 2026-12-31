import { Alert, Linking, Platform } from 'react-native';
import { router, type Href } from 'expo-router';
import { classifyBrowserLink } from './browserLinkPolicy.ts';
import { browserSessionStore, type BrowserOpenOptions } from './browserSessionStore.ts';
import { closeThenRun } from './deferredNavigate.ts';
import { supportsRumaziBrowser } from './browserNativeSupport.ts';
import { trustedBrowserOrigin } from './browserPreferences.ts';

export type { BrowserOpenOptions } from './browserSessionStore.ts';

type Handoff = 'browser' | 'external';
let navigating: number | undefined;
let pending: { via: Handoff; url: string; generation: number; result: Promise<boolean> } | undefined;
const current = (generation: number) =>
  browserSessionStore.getGeneration() === generation && !browserSessionStore.isBlocked();

/** Native app routes retain their existing authentication/authorization gates. */
export function navigateFromBrowser(path: string, beforeNavigate?: () => void): boolean {
  const generation = browserSessionStore.getGeneration();
  if (navigating === generation || pending || browserSessionStore.isBlocked()) return false;
  navigating = generation;
  // A timer from a previous login must never unlock the new login's navigation.
  const release = () => { if (navigating === generation) navigating = undefined; };
  const hadBrowser = !!browserSessionStore.getSnapshot();
  const push = () => {
    try {
      if (!current(generation) || browserSessionStore.getSnapshot()) return false;
      router.push(path as Href);
      return true;
    } catch {
      if (current(generation)) Alert.alert('Could not open Rumazi page', 'Please try opening the link again.');
      return false;
    } finally {
      release();
    }
  };
  try {
    if (!hadBrowser && !beforeNavigate) return push();
    browserSessionStore.close();
    if (!current(generation)) { release(); return false; }
    closeThenRun(() => beforeNavigate?.(), push);
    return current(generation);
  } catch {
    release();
    if (current(generation)) Alert.alert('Could not open Rumazi page', 'Please close this sheet and try the link again.');
    return false;
  }
}

/** Explicit escape hatch; never pass app auth headers or app cookies to a website. */
export async function openBrowserExternally(raw: string): Promise<boolean> {
  const target = classifyBrowserLink(raw);
  if (target.kind !== 'web' && target.kind !== 'external') return false;
  return handoff('external', target.url, false);
}

/**
 * Ordinary user-tapped links enter here. Phone/maps and OAuth keep their own
 * purpose-built handlers. Web uses a new browser tab: arbitrary sites cannot
 * reliably or safely be embedded in a Rumazi iframe.
 */
export async function openInAppBrowser(raw: string, options: BrowserOpenOptions = {}): Promise<boolean> {
  if (browserSessionStore.isBlocked() || navigating === browserSessionStore.getGeneration()) return false;
  const target = classifyBrowserLink(raw);
  if (target.kind === 'blocked') {
    Alert.alert('Cannot open this link', 'This link is not a supported website or Rumazi destination.');
    return false;
  }
  if (target.kind === 'internal') {
    return navigateFromBrowser(target.path, options.beforeNavigate);
  }
  if (target.kind === 'external' || Platform.OS === 'web') {
    return handoff('external', target.url, true);
  }
  // Never open a second surface under an existing system presentation.
  if (pending || !supportsRumaziBrowser() ||
      (target.secure && !browserSessionStore.getSnapshot() && trustedBrowserOrigin(new URL(target.url).origin))) {
    return handoff('browser', target.url, true);
  }
  return browserSessionStore.open(target.url, options);
}

export async function openDeviceBrowser(url: string): Promise<boolean> {
  const target = classifyBrowserLink(url);
  return target.kind === 'web' && handoff('browser', target.url, true);
}

// A native window can outlive the login that opened it. Only the same
// destination, API and generation may share the original outcome.
async function handoff(via: Handoff, url: string, alertOnFailure: boolean): Promise<boolean> {
  const generation = browserSessionStore.getGeneration();
  if (browserSessionStore.isBlocked() || navigating === generation) return false;
  if (pending) {
    return pending.generation === generation && pending.via === via && pending.url === url ? pending.result : false;
  }

  const result = present(via, url, generation, alertOnFailure);
  pending = { via, url, generation, result };
  try { return await result; }
  finally { pending = undefined; }
}

async function present(via: Handoff, url: string, generation: number, alertOnFailure: boolean): Promise<boolean> {
  try {
    if (via === 'external') {
      await Linking.openURL(url);
      return current(generation);
    }
    const browser = require('expo-web-browser') as typeof import('expo-web-browser');
    const response = await browser.openBrowserAsync(url, {
      toolbarColor: '#252C1C', controlsColor: '#FAF9F6',
      showTitle: true, enableBarCollapsing: true, enableDefaultShareMenuItem: true,
    });
    // CANCEL means the iOS user closed the website. LOCKED means it never opened.
    return current(generation) && response.type !== browser.WebBrowserResultType.LOCKED;
  } catch {
    if (alertOnFailure && current(generation)) {
      if (via === 'external') Alert.alert('Could not open link', 'Try again, or check whether an app is available to open it.');
      else Alert.alert('Could not open website', 'Please try again or update the app.');
    }
    return false;
  }
}
