import { rankRoamFeed } from "./FeedRanking.js";
import type { getServiceClient } from "../../lib/supabase.js";
export async function orderLiveForYou<T extends { id: string }>(
  client: NonNullable<ReturnType<typeof getServiceClient>>,
  viewer: string,
  candidates: T[],
  now: number,
  session = "",
  city: string | null = null,
  trip: string | null = null,
) {
  if (candidates.length < 2) return candidates;
  const data = [];
  for (let start = 0; start < candidates.length; start += 64) {
    const ids = candidates.slice(start, start + 64).map((c) => c.id);
    const result = await Promise.resolve(
      client.rpc("roam_current_feed_facts", { actor: viewer, ids }),
    ).catch(() => ({ data: null, error: true }));
    if (
      result.error ||
      !Array.isArray(result.data) ||
      result.data.length !== ids.length
    )
      return candidates;
    data.push(...result.data);
  }
  const choice = session
    ? await Promise.resolve(
        client.rpc("roam_watch_trip_choice", {
          chosen_trip: trip,
          actor: viewer,
          watch_session: session,
          op: "read",
          chosen_city: city,
        }),
      ).catch(() => ({ data: null, error: true }))
    : null;
  const selection = choice?.error ? null : (choice?.data?.selection ?? null);
  if (
    data.some((row) => (row.scope_city ?? null) !== (selection?.city ?? null))
  )
    return candidates;
  const byId = new Map(data.map((row) => [row.key, row])),
    groups = new Map<string, (typeof data)[number]>(),
    authors = new Map<string, number>(),
    topics = new Map<string, number>();
  const index = (values: Map<string, number>, key: string) => {
    if (!values.has(key)) values.set(key, values.size);
    return values.get(key)!;
  };
  const cards = [];
  for (const item of candidates) {
    const row = byId.get(item.id);
    if (!row) return candidates;
    const group = row.outing ?? row.key;
    const prev = groups.get(group);
    if (
      !prev ||
      row.key === row.parent_id ||
      (prev.key !== prev.parent_id &&
        (Date.parse(row.released_at) > Date.parse(prev.released_at) ||
          (row.released_at === prev.released_at && row.key < prev.key)))
    )
      groups.set(group, row);
  }
  for (const row of groups.values()) {
    cards.push({
      key: row.key,
      author: index(authors, row.author),
      topic: index(topics, row.topic ?? ""),
      signals: row.signals,
      newContributor: row.new_contributor,
      explorePriority: row.explore_priority,
    });
  }
  const { selected } = rankRoamFeed({
    cards,
    count: cards.length,
    context: {
      viewer,
      session,
      trip,
      city: city?.trim().toLowerCase() ?? null,
    },
    now: Math.floor(now / 1000),
    planningTrial: selection !== null,
    selection,
    explore: choice?.data?.explore === true,
  });
  const items = new Map(candidates.map((c) => [c.id, c]));
  return selected.map((id) => items.get(id)!);
}
