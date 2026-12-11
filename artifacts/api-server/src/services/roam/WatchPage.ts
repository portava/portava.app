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
  | { surface: "grid"; session: string; filter: string; nearby: string | null };
export function signPage(s: WatchSlate, offset: number) {
  const head = "rw1." + s.id + "." + offset;
  return (
    head + "." + createHmac("sha256", s.key).update(head).digest("base64url")
  );
}
export async function watchSlate(
  sc: Client,
  viewer: string,
  scope: WatchScope,
  token: string | null,
  ids: string[] | null,
) {
  const match = token?.match(
    /^rw1\.([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.(0|[1-9]\d{0,2})\.([\w-]{43})$/,
  );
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
    (token &&
      (offset >= s.ids.length ||
        !timingSafeEqual(Buffer.from(signPage(s, offset)), Buffer.from(token))))
  )
    return null;
  return { slate: s, offset };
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
