// On Hermes the native fetch shim can be wrapped by instrumentation. Pin
// cache-busting to an explicit URL before dispatch, independent of wrappers.
export async function dispatchApi(url: string, init: RequestInit) {
  const native = 'HermesInternal' in globalThis || (globalThis.fetch as typeof fetch & {polyfill?:boolean}).polyfill;
  let sent = url;
  if (native && (init.method ?? 'GET') === 'GET' &&
      (init.cache === 'no-store' || init.cache === 'no-cache')) {
    sent += (sent.includes('?') ? '&' : '?') + '_=' + Date.now();
    const headers = new Headers(init.headers);
    headers.set('Cache-Control', 'no-store, no-cache');
    headers.set('Pragma', 'no-cache');
    // Avoid a second timestamp added by whatwg-fetch after this check.
    init = {...init, headers, cache: undefined};
  }
  const response = await globalThis.fetch(sent, init);
  if (response.redirected || (response.url && response.url !== sent)) throw new Error('API request redirected.');
  return response;
}
