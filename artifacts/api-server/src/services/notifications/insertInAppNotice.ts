import type { SupabaseClient } from "@supabase/supabase-js";
import { isPostgrestBackedClient } from "../../lib/supabase.js";

// Existing in-app-only producers have no dispatch intent or duplicate rules.
// Use the two-argument writer and require proof of insertion before reporting
// success (a consent trigger can withhold the notice).
export async function insertInAppNotice(db: SupabaseClient, row: Record<string, unknown>) {
  if (!isPostgrestBackedClient(db)) return db.from("notifications").insert(row);
  const { data, error } = await db.rpc("notification_insert_unless_duplicate", { p_row: row, p_fence: [] });
  const inserted = data?.outcome === "created" && data.row?.id && data.row.user_id === row.user_id;
  return { error: error ?? (inserted ? null : new Error("In-app notification not stored")) };
}
