/**
 * Whether an answer came from another address than the one that was asked.
 *
 * On a phone, React Native's fetch (the whatwg-fetch library) adds `_=<time>` to the end of the
 * address of a GET or HEAD with cache 'no-store' or 'no-cache', and response.url names the
 * address with it. That is our own request, not a redirect, so exactly that stamp at the end is
 * left out of the comparison. Any other difference still counts as another address.
 *
 * The addresses are compared as text on purpose: an older URL constructor of React Native adds
 * a '/' when it parses an address again, which made good answers look redirected.
 */
export function answeredElsewhere(response: Pick<Response, 'redirected' | 'url'>, asked: string): boolean {
  if (response.redirected) return true;
  return !!response.url && response.url !== asked && response.url.replace(/[?&]_=\d+$/, '') !== asked;
}
