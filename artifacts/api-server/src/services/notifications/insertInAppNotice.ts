import type { SupabaseClient } from "@supabase/supabase-js";
import { isPostgrestBackedClient } from "../../lib/supabase.js";

export interface InAppNotice {
  user_id: string; actor_id: string; event_type: string; category: string;
  title: string; body: string; action_url?: string; metadata: Record<string, unknown>;
}

// Existing in-app-only producers have no dispatch intent or duplicate rules.
// Use the two-argument writer and require proof of insertion before reporting
// success (a consent trigger can withhold the notice).
export async function insertInAppNotice(db: SupabaseClient, row: InAppNotice) {
  if (!isPostgrestBackedClient(db)) {
    // Each column by name, so check:write-path-columns can compare it with the live table.
    return db.from("notifications").insert({
      user_id: row.user_id, actor_id: row.actor_id, event_type: row.event_type, category: row.category,
      title: row.title, body: row.body, action_url: row.action_url, metadata: row.metadata,
    });
  }
  const { data, error } = await db.rpc("notification_insert_unless_duplicate", { p_row: row, p_fence: [] });
  const inserted = data?.outcome === "created" && data.row?.id && data.row.user_id === row.user_id;
  return { error: error ?? (inserted ? null : new Error("In-app notification not stored")) };
}
