import { createHmac, timingSafeEqual } from "node:crypto";
import type { getServiceClient } from "../../lib/supabase.js";
type Client = NonNullable<ReturnType<typeof getServiceClient>>;
export type WatchSlate = { id: string; ids: string[]; key: string };
export type WatchScope =
  | {
      surface: "watch";
      feedType: "following" | "for_you";
      stage24: boolean;
      session: string;
      city: string | null;
      trip: string | null;
      selection: number | null;
    }
  | { surface: "activity" }
  | { surface: "gems"; query: string }
  | { surface: "search"; query: string }
  | {
      surface: "home_for_you";
      city: string | null;
      discovery: boolean;
      opportunities: boolean;
      intent: string;
    }
  | { surface: "home_following"; city: string | null }
  | { surface: "grid"; session: string; filter: string; nearby: string | null };
export function signPage(s: Pick<WatchSlate, "id" | "key">, offset: number) {
  const head = "rw1." + s.id + "." + offset;
  return (
    head + "." + createHmac("sha256", s.key).update(head).digest("base64url")
  );
}
export function parsePageToken(token: string | null) {
  return token?.match(
    /^rw1\.([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.(0|[1-9]\d{0,9})\.([\w-]{43})$/,
  );
}
export function validPageSignature(
  token: string,
  slate: Pick<WatchSlate, "id" | "key">,
  offset: number,
) {
  const expected = Buffer.from(signPage(slate, offset)),
    actual = Buffer.from(token);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
export async function watchSlate(
  sc: Client,
  viewer: string,
  scope: WatchScope,
  token: string | null,
  ids: string[] | null,
) {
  const match = parsePageToken(token);
  if (token && !match) return null;
  const { data, error } = await sc.rpc("roam_watch_slate", {
    actor: viewer,
    context: scope,
    identity: match?.[1] ?? null,
    candidates: ids,
  });
  if (error) throw Error("Watch snapshot unavailable.");
  const s = data as WatchSlate | null,
    offset = Number(match?.[2] ?? 0);
  if (
    !s ||
    (token && (offset >= s.ids.length || !validPageSignature(token, s, offset)))
  )
    return null;
  return { slate: s, offset };
}
/** Capture eligible membership on refresh. On resume, fill past withdrawn
 * rows without advancing past any unserved eligible ID. */
export async function discoveryPage<T extends { id: string }>(
  sc: Client,
  actor: string,
  scope: WatchScope,
  frozen: { slate: WatchSlate; offset: number } | null,
  limit: number,
  candidates: () => Promise<string[]>,
  readCurrent: (ids: string[]) => Promise<T[]>,
): Promise<{ page: T[]; nextCursor: string | null; resumeCursor?: string }> {
  const ids = frozen?.slate.ids ?? (await candidates());
  const eligibleIds: string[] = [];
  const page: T[] = [];
  let offset = frozen?.offset ?? 0;
  while (offset < ids.length) {
    const batch = ids.slice(offset, offset + 48);
    const current = new Map(
      (await readCurrent(batch)).map((row) => [row.id, row]),
    );
    for (const id of batch) {
      offset++;
      const row = current.get(id);
      if (!row) continue;
      if (!frozen) eligibleIds.push(id);
      if (page.length < limit) page.push(row);
      if (frozen && page.length === limit) {
        return {
          page,
          resumeCursor: signPage(frozen.slate, 0),
          nextCursor:
            offset < ids.length ? signPage(frozen.slate, offset) : null,
        };
      }
    }
  }
  // A sparse catalog can spend several reads finding that it has just one
  // page. Refresh that page as well before returning any earlier payload.
  if (
    !frozen &&
    Number.isFinite(limit) &&
    eligibleIds.length <= limit &&
    ids.length > 48
  ) {
    const current = new Map<string, T>();
    for (let i = 0; i < eligibleIds.length; i += 48) {
      for (const row of await readCurrent(eligibleIds.slice(i, i + 48)))
        current.set(row.id, row);
    }
    return {
      page: eligibleIds.flatMap((id) => current.get(id) ?? []),
      nextCursor: null,
    };
  }
  if (frozen || eligibleIds.length <= limit)
    return {
      page,
      nextCursor: null,
      resumeCursor: frozen?.slate.ids.length
        ? signPage(frozen.slate, 0)
        : undefined,
    };
  const snapshot = await watchSlate(sc, actor, scope, null, eligibleIds);
  if (!snapshot) throw Error("Discovery snapshot unavailable.");
  // Some initial scans span many source reads. Reauthorize the actual first
  // page at delivery, using exactly the same path as a continuation.
  return discoveryPage(
    sc,
    actor,
    scope,
    snapshot,
    limit,
    candidates,
    readCurrent,
  );
}

export function pageFromSlate<T extends { id: string }>(
  s: WatchSlate,
  offset: number,
  safe: T[],
  limit: number,
) {
  const byId = new Map(safe.map((row) => [row.id, row])),
    page: T[] = [];
  while (offset < s.ids.length && page.length < limit) {
    const row = byId.get(s.ids[offset++]);
    if (row) page.push(row);
  }
  return {
    page,
    nextCursor: offset < s.ids.length ? signPage(s, offset) : null,
  };
}
