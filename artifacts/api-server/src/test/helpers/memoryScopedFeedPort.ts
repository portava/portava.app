/** In-process port of public.memory_public_feed_scoped (migration 4377). The real-database test holds the SQL to it. */
/** In-process port of public.memory_public_feed_scoped (4377). Not evidence for the SQL. */
export function scopedFeedPort(rows: Array<Record<string, any>>, a: any, blocks: Array<Record<string, any>>): Array<Record<string, any>> {
  if (!a.p_canonical && !a.p_city && !a.p_country) return [];
  const rungs = a.p_canonical ? ["exact", "venue"]
    : a.p_city ? ["exact", "venue", "neighborhood", "city"]
    : ["exact", "venue", "neighborhood", "city", "country"];
  return rows
    .filter((r) => r.state === "published" && r.visibility === "public"
      && !(r.hidden_user_ids ?? []).includes(a.p_viewer)
      && !blocks.some((b) => (b.blocker_id === a.p_viewer && b.blocked_id === r.owner_id) || (b.blocker_id === r.owner_id && b.blocked_id === a.p_viewer))
      && (!a.p_canonical || r.canonical_location_id === a.p_canonical)
      && (!a.p_city || r.location_city === a.p_city)
      && (!a.p_country || r.location_country === a.p_country)
      && (r.owner_id === a.p_viewer || rungs.includes(r.location_precision))
      && (!a.p_cursor_at || r.created_at < a.p_cursor_at || (a.p_cursor_id && r.created_at === a.p_cursor_at && r.id < a.p_cursor_id)))
    .sort((x, y) => (x.created_at === y.created_at ? (x.id < y.id ? 1 : -1) : (x.created_at < y.created_at ? 1 : -1)))
    .slice(0, a.p_limit);
}

