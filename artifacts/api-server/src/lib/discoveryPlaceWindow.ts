interface PlacePage<T> {
  data: T[] | null;
  error: unknown;
  count: number | null;
}

interface OrderedPlaceQuery<T> {
  limit(size: number): PromiseLike<PlacePage<T>>;
  range(from: number, to: number): PromiseLike<PlacePage<T>>;
}

/** Read the ordered prefix of qualifying rows, even when the gateway caps each page. */
export async function readDiscoveryPlaceWindow<T extends { id: string }>(
  query: OrderedPlaceQuery<T>,
  limit: number,
  signal = discoveryDirectoryReadSignal(),
  filterPage?: (page: T[]) => Promise<T[]>,
): Promise<{ data: T[] | null; error: unknown }> {
  const rows: T[] = [];
  const seen = new Set<string>();
  let expected: number | undefined;
  let offset = 0;
  do {
    const size = filterPage ? limit : limit - rows.length;
    const request = offset === 0 ? query.limit(size) : query.range(offset, offset + size - 1);
    const page = await withDirectoryReadSignal(request, signal);
    if (page.error) return { data: null, error: page.error };
    const { count, data } = page;
    if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 0 ||
        (expected !== undefined && count !== expected) || !Array.isArray(data)) {
      throw new Error("Unreadable Discovery place count");
    }
    expected = count;
    if (data.length > size || offset + data.length > count || (!data.length && offset < count)) {
      throw new Error("Incomplete Discovery place window");
    }
    for (const row of data) {
      if (typeof row?.id !== "string" || !row.id || seen.has(row.id)) throw new Error("Unstable Discovery place order");
      seen.add(row.id);
    }
    offset += data.length;
    const eligible = filterPage ? await filterPage(data) : data;
    rows.push(...eligible.slice(0, limit - rows.length));
  } while (rows.length < limit && offset < expected);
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

/** Read all matching rows, verifying a stable count and key across gateway pages. */
export async function readCompletePlaceRows(
  query: () => any, key: 'id' | 'provider_place_id' | 'scope_key', maximum?: number, signal?: AbortSignal,
): Promise<Record<string, any>[]> {
  const first = await withDirectoryReadSignal(maximum === undefined ? query() : query().limit(maximum + 1), signal);
  const total = first?.count;
  if (first?.error || !Array.isArray(first?.data) || !Number.isSafeInteger(total)
    || total < 0 || (maximum !== undefined && total > maximum) || first.data.length > total) {
    throw new Error('Unreadable Discovery place records', { cause: first?.error });
  }
  if (first.data.length === total) return first.data;
  if (!first.data.length) throw new Error('Incomplete Discovery place records');

  const rows: Record<string, any>[] = [];
  const seen = new Set<string>();
  let after: string | undefined;
  while (rows.length < total) {
    let next = query().order(key, { ascending: true });
    if (after !== undefined) next = next.gt(key, after);
    const page = await withDirectoryReadSignal(next.limit(total - rows.length), signal);
    if (page?.error || !Array.isArray(page?.data) || !page.data.length
      || page.count !== total - rows.length || page.data.length > page.count) {
      throw new Error('Incomplete Discovery place records', { cause: page?.error });
    }
    for (const row of page.data) {
      const value = row?.[key];
      if (typeof value !== 'string' || !value || seen.has(value)) throw new Error('Duplicate or missing place record key');
      seen.add(value);
      after = value;
      rows.push(row);
    }
  }
  return rows;
}
