import { routeOf } from '../src/lib/recoveryLink.ts';

/**
 * Expo WebBrowser owns native OAuth returns. Android also forwards the same
 * URL to Expo Router. On a warm return, an empty href leaves the active screen
 * alone. A cold launch has no waiting browser, so start at the session gate.
 */
export function redirectSystemPath({ path, initial }: { path: string; initial: boolean }): string {
  if (/^(?:travelbuddy|exps?):\/\//i.test(path) && routeOf(path) === 'auth/callback') {
    return initial ? '/' : '';
  }
  return path;
}
