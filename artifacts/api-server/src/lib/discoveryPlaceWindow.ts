interface PlacePage<T> {
  data: T[] | null;
  error: unknown;
  count: number | null;
}

interface OrderedPlaceQuery<T> {
  limit(size: number): PromiseLike<PlacePage<T>>;
  range(from: number, to: number): PromiseLike<PlacePage<T>>;
}

/** Read the ordered prefix across gateway pages. Both callers include the primary key as their final sort. */
export async function readDiscoveryPlaceWindow<T extends { id: string }>(
  query: OrderedPlaceQuery<T>,
  limit: number,
): Promise<{ data: T[] | null; error: unknown }> {
  const signal = discoveryDirectoryReadSignal();
  const rows: T[] = [];
  const seen = new Set<string>();
  let expected: number | undefined;
  do {
    const page = await withDirectoryReadSignal(rows.length === 0 ? query.limit(limit) : query.range(rows.length, limit - 1), signal);
    if (page.error) return { data: null, error: page.error };
    const { count, data } = page;
    if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 0 ||
        (expected !== undefined && count !== expected) || !Array.isArray(data)) {
      throw new Error("Unreadable Discovery place count");
    }
    expected = count;
    const target = Math.min(count, limit);
    if (rows.length + data.length > target || (data.length === 0 && rows.length < target)) {
      throw new Error("Incomplete Discovery place window");
    }
    for (const row of data) {
      if (typeof row?.id !== "string" || !row.id || seen.has(row.id)) throw new Error("Unstable Discovery place order");
      seen.add(row.id);
      rows.push(row);
    }
  } while (rows.length < Math.min(expected, limit));
  return { data: rows, error: null };
}

/** One budget across all pages of a directory read, including SDK retry delays. */
export function discoveryDirectoryReadSignal(): AbortSignal {
  return AbortSignal.timeout(4_000);
}

export function withDirectoryReadSignal<T>(request: T, signal?: AbortSignal): T {
  if (!signal) return request;
  signal.throwIfAborted();
  if (request && typeof request === 'object' && 'abortSignal' in request && typeof request.abortSignal === 'function') {
    return request.abortSignal(signal);
  }
  return request;
}
