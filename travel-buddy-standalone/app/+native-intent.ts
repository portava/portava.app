import { routeOf } from '../src/lib/recoveryLink.ts'; import { closeCovers } from '../src/lib/covers.ts';

/**
 * Expo WebBrowser owns native OAuth returns. Android also forwards the same
 * URL to Expo Router. On a warm return, an empty href leaves the active screen
 * alone. A cold launch has no waiting browser, so start at the session gate.
 *
 * The page of any other link opens below an open sheet, so the sheets go first. The router waits for the answer
 * when the app is running; at the start it cannot, and nothing is open then.
 */
export function redirectSystemPath({ path, initial }: { path: string; initial: boolean }): string | Promise<string> {
  if (/^(?:travelbuddy|exps?):\/\//i.test(path) && routeOf(path) === 'auth/callback') {
    return initial ? '/' : '';
  }
  const link = withTextOnce(path);
  return (initial ? null : closeCovers()?.then(() => link)) ?? link;
}

/**
 * For a link of the app's own scheme the router decodes the query a second time and joins it again unescaped. "100%" then
 * stops the start of the app, and an "&" in a text cuts it. A path that starts with "/" is taken as it stands.
 */
function withTextOnce(link: string): string {
  const own = /^(?:travelbuddy|com\.passporttravelbuddy\.app):\/\/\/*([^?#]*\?[^#]*%[^#]*)/i.exec(link)?.[1];
  return own && !/^expo-development-client\b/i.test(own) ? `/${own}` : link;
}
