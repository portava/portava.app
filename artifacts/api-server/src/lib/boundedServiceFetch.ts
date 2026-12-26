/** A request to Storage with the bytes of one file. Removing files is none: it only names them, in its body. */
const FILE_REQUEST = /\/storage\/v1\/object\/[^/?]+\/[^?]/;

/** An operation-wide deadline, including response bodies. Used only by bounded
 * media-copy/retention jobs; ordinary clients keep their existing transport.
 *
 * `fileMs` is for a job that moves whole files. One request then carries up to 100 MB
 * (MEDIA_SIZE_LIMITS), which may take longer than an answer of the database. The
 * deadline of the operation counts for these requests too. */
export function boundedServiceFetch(totalMs = 300_000, requestMs = 30_000, transport: typeof fetch = fetch, fileMs = requestMs): typeof fetch {
  const deadline = Date.now() + totalMs;
  return async (input, init) => {
    const left = deadline - Date.now();
    const own = FILE_REQUEST.test(input instanceof Request ? input.url : String(input)) ? fileMs : requestMs;
    const remaining = Math.min(own, left);
    // The database client repeats a read that failed, up to three times and after 1, 2 and 4
    // seconds. ABORT_ERR stops that: once the operation is over, no time is left for it.
    const over = () => Object.assign(new Error('service_operation_deadline'), left <= own ? { code: 'ABORT_ERR' } : {});
    if (remaining <= 0) throw over();
    const controller = new AbortController();
    const parent = init?.signal ?? (input instanceof Request ? input.signal : undefined);
    if (parent?.aborted) throw new Error('service_operation_aborted');
    let timer: ReturnType<typeof setTimeout>;
    let onAbort = () => {};
    const expired = new Promise<never>((_, reject) => {
      onAbort = () => { controller.abort(); reject(new Error('service_operation_aborted')); };
      timer = setTimeout(() => { controller.abort(); reject(over()); }, remaining);
      parent?.addEventListener('abort', onAbort, { once: true });
      if (parent?.aborted) onAbort();
    });
    try {
      return await Promise.race([expired, (async () => {
        const response = await transport(input, { ...init, signal: controller.signal });
        const bytes = await response.arrayBuffer();
        return new Response(bytes.byteLength ? bytes : null, {
          status: response.status, statusText: response.statusText, headers: response.headers,
        });
      })()]);
    } finally {
      clearTimeout(timer!);
      parent?.removeEventListener('abort', onAbort);
    }
  };
}
