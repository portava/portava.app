/**
 * Reads that answer completely, in limited time, or throw.
 *
 * For rules that leave rows out of a list (lib/adminOwnCases.ts): a read that
 * failed, was cut off or never answers must not look like "nothing to leave out".
 */
type Row = Record<string, any>;
export class UnreadableError extends Error {
  constructor(readonly what: string, readonly cause: unknown) { super(`${what} could not be read`); }
}

const PAGE = 500;
export const CHUNK = 100;
/** How long one read may take. The administrator gets an error and can try again; a request that hangs offers nothing. */
let readLimitMs = 5_000;
/** Test seam. */
export function _setReadLimit(ms = 5_000): void { readLimitMs = ms; }

async function inTime(what: string, read: PromiseLike<any>): Promise<any> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([read, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new UnreadableError(what, `no answer within ${readLimitMs} ms`)), readLimitMs);
    })]);
  } finally { clearTimeout(timer); }
}
/** The rows of one read. */
export async function rowsOf(what: string, read: PromiseLike<any>): Promise<Row[]> {
  const { data, error }: { data: any; error: unknown } = await inTime(what, read);
  if (error || !Array.isArray(data)) throw new UnreadableError(what, error ?? "not a row list");
  return data;
}
/** Every row of a read that selects `id`, however many there are. */
export async function everyRow(what: string, read: () => any): Promise<Row[]> {
  const out: Row[] = [];
  for (let last: string | null = null; ;) {
    const query: any = last === null ? read() : read().gt("id", last);
    const page = await rowsOf(what, query.order("id").limit(PAGE));
    out.push(...page);
    if (page.length < PAGE) return out;
    last = page.at(-1)!.id;
  }
}
export function chunksOf<T>(values: T[]): T[][] {
  return Array.from({ length: Math.ceil(values.length / CHUNK) }, (_, n) => values.slice(n * CHUNK, (n + 1) * CHUNK));
}
export async function inChunks(what: string, ids: string[], read: (chunk: string[]) => any): Promise<Row[]> {
  const out: Row[] = [];
  for (const chunk of chunksOf(ids)) out.push(...await everyRow(what, () => read(chunk)));
  return out;
}
export const unique = (values: unknown[]) => [...new Set(values.filter((v): v is string => typeof v === "string" && v !== ""))];

/** Rejects when `work` has not answered in time. */
export async function within<T>(ms: number, what: string, work: PromiseLike<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${what}: no answer within ${ms} ms`)), ms);
    })]);
  } finally { clearTimeout(timer); }
}
