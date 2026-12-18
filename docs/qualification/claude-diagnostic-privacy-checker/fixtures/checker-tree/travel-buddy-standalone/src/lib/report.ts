import * as Crash from '@sentry/react-native';
declare const __DEV__: boolean;
export function tell(message: string, coords: { lat: number }) {
  if (__DEV__) console.log('[dev]', message);
  if (!__DEV__) { console.error('[release]', JSON.stringify({ message })); }
  console.warn('[all]', coords.lat);
  Crash.addBreadcrumb({ message });
  Crash.captureException(new Error(message));
}
export function early(message: string) {
  if (!__DEV__) { console.error('[early release]', message); return; }
  console.warn('[early development]', message);
}
