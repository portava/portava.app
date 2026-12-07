export const TRAIL_READ_PAGE_SIZE = 500;
export const MAX_TRAIL_READ_ROWS = 20_000;
export const MAX_TRAIL_READ_PAGES = 100;

interface TrailReadPage {
  data: any[] | null;
  error: any;
  count?: number | null;
}

export async function readBoundedTrailRows(
  read: (from: number, to: number) => PromiseLike<TrailReadPage>,
  window?: { limit: number; pageSize?: number },
): Promise<{ data: any[] | null; error: any }> {
  const incomplete = { data: null, error: { code: "TRAIL_READ_INCOMPLETE", message: "Trail read could not establish a complete bounded result" } };
  const limit = window?.limit ?? MAX_TRAIL_READ_ROWS;
  const pageSize = window?.pageSize ?? TRAIL_READ_PAGE_SIZE;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_TRAIL_READ_ROWS
      || !Number.isSafeInteger(pageSize) || pageSize < 1) return incomplete;
  // A bounded prefix can finish at its application limit even when older rows exist.
  // A smaller gateway cap can require one nonempty response per requested row.
  const pageBudget = window ? limit : MAX_TRAIL_READ_PAGES;
  const rows: any[] = [];
  const seen = new Set<string>();
  let total: number | null = null;
  try {
    for (let page = 0; page < pageBudget && rows.length < limit; page += 1) {
      const size = Math.min(pageSize, limit - rows.length);
      const result = await read(rows.length, rows.length + size - 1);
      if (result.error) return { data: null, error: result.error };
      if (!Array.isArray(result.data) || result.data.length > size) return incomplete;
      if (total !== null && result.count == null) return incomplete;
      if (result.count != null) {
        if (!Number.isSafeInteger(result.count) || result.count < 0 || (!window && result.count > MAX_TRAIL_READ_ROWS)
            || (total !== null && total !== result.count)) return incomplete;
        total = result.count;
      }
      if (window) {
        for (const row of result.data) {
          if (typeof row?.id !== "string" || !row.id || seen.has(row.id)) return incomplete;
          seen.add(row.id);
        }
      }
      rows.push(...result.data);
      if (total !== null && rows.length > total) return incomplete;
      if (result.data.length === 0) return total === null || rows.length === total ? { data: rows, error: null } : incomplete;
      if ((total !== null && rows.length === total) || (window && rows.length === limit)) return { data: rows, error: null };
    }
  } catch (error) {
    return { data: null, error: error || incomplete.error };
  }
  return incomplete;
}

/** Read matching IDs in URL-sized batches, preserving completeness under a smaller gateway row cap. */
export async function readTrailRowsById(
  ids: readonly string[],
  select: (batch: string[]) => { order(column: string, options: { ascending: boolean }): { range(from: number, to: number): PromiseLike<TrailReadPage> } },
): Promise<any[] | null> {
  const unique = [...new Set(ids)];
  const rows: any[] = [];
  for (let offset = 0; offset < unique.length; offset += 100) {
    const batch = unique.slice(offset, offset + 100);
    const { data, error } = await readBoundedTrailRows((from, to) =>
      select(batch).order("id", { ascending: true }).range(from, to), { limit: batch.length });
    if (error || !data || data.some(row => !batch.includes(row.id))) return null;
    rows.push(...data);
  }
  return rows;
}
