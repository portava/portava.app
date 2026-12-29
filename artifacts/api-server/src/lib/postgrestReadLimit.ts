/**
 * A single Discovery page starts many independent Supabase reads. Share one
 * FIFO budget across screens, workers and clients in this API process. Keep
 * each request's headers, authorization, signal and response independent.
 *
 * A slot covers dispatch through response headers (the database query), not
 * consumption of the body. Writes, RPC POSTs, auth and storage never queue here.
 */
export function createReadLimit(limit = 6, capacity = 512, waitMs = 8000) {
  let active = 0;
  const pending = new Set<() => void>();

  function acquire(signal?: AbortSignal | null): Promise<void> {
    if (signal?.aborted) return Promise.reject(signal.reason);
    if (active < limit) {
      active++;
      return Promise.resolve();
    }
    if (pending.size >= capacity) return Promise.reject(new Error("postgrest_read_queue_full"));

    return new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
        pending.delete(admit);
      };
      const admit = () => { cleanup(); resolve(); };
      const abort = () => { cleanup(); reject(signal?.reason); };
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error("postgrest_read_queue_timeout"));
      }, waitMs);
      pending.add(admit);
      signal?.addEventListener("abort", abort, { once: true });
    });
  }

  return (base: string, send: typeof fetch): typeof fetch => {
    const rest = new URL("rest/v1/", base.replace(/\/?$/, "/"));
    return async (input, init) => {
      const request = input instanceof Request ? input : undefined;
      const method = (init?.method ?? request?.method ?? "GET").toUpperCase();
      if (method !== "GET" && method !== "HEAD") return send(input, init);
      const url = new URL(request?.url ?? String(input));
      if (url.origin !== rest.origin || !url.pathname.startsWith(rest.pathname)) return send(input, init);

      const signal = init?.signal === undefined ? request?.signal : init.signal;
      await acquire(signal);
      try {
        signal?.throwIfAborted();
        return await send(input, init);
      } finally {
        // Transfer the slot directly, including after an abort or a thrown fetch.
        const next = pending.values().next().value;
        if (next) next();
        else active--;
      }
    };
  };
}

export const limitPostgrestReads = createReadLimit();
