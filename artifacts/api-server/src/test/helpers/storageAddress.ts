/**
 * The key Storage looks up when its client is asked for `given` by `info` or `download`.
 *
 * The client writes that path into the address as it stands, and Storage decodes what
 * arrives. So a key that was not escaped ends at its first `?` or `#`, and one that was
 * escaped comes out whole. A fake that looks `given` up directly does neither: it misses
 * every escaped key that is not plain, and finds an unescaped one that Storage would not.
 */
export const storedKey = (given: string): string =>
  new URL(`https://storage.invalid/${given}`).pathname.slice(1).split('/').map(decodeURIComponent).join('/');

/**
 * What Storage's client reports for a key that is not there, as measured with server 1.112.4 and
 * 1.112.28. The 404 is only in the body, and the client drops the code `NoSuchKey` beside it.
 */
export const OBJECT_MISSING = { name: 'StorageApiError', status: 400, statusCode: '404', message: 'Object not found' } as const;
