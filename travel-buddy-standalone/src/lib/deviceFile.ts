/**
 * Whether a picture or video is still only on this phone. The server knows nothing about it, so there is
 * nothing to ask, and its path on the phone is nobody else's business.
 */
export function isDeviceFile(uri: string): boolean {
  return /^(file|content|ph|assets-library|blob|data):/i.test(uri);
}
