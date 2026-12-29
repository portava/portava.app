/**
 * The address an image can be loaded from. A photo the server passes on itself may be answered as a
 * path on that server, without a host. A web page can load that; the installed app cannot, so it gets
 * the address of the server that answered. Only that one route is completed: any other path, and an
 * address that names a host without a protocol, is not a photo.
 */
const PASSED_ON = '/api/places/photo/media?';

export function placePhotoUrl(value: unknown, apiBase: string): string | null {
  if (typeof value !== 'string') return null;
  const url = value.trim();
  if (/^https?:\/\//i.test(url)) return url;
  return url.startsWith(PASSED_ON) ? apiBase.trim().replace(/\/+$/, '') + url : null;
}
