/**
 * Either lookup can return a stored Google photo. Its media reference is
 * already encoded. Native image loaders need an origin, unlike a web page.
 */
export function placePhotoUrl(value: unknown, apiBase: string): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const url = value.trim();
  if (/^https?:\/\//i.test(url)) return url;
  // Only expand this API's media route. In particular, never turn a
  // protocol-relative host or an unrelated path into an image request.
  if (!url.startsWith('/api/places/photo/media?')) return null;
  const base = apiBase.trim().replace(/\/+$/, '');
  return base ? base + url : url;
}
