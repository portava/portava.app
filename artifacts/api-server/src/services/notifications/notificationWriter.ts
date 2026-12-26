import type { SupabaseClient } from "@supabase/supabase-js";
import { DEPLOYMENT_ENV_VAR } from "../../lib/deploymentEnvironment.js";
import type { NotificationLedgerFence } from "./NotificationDeduplicationService.js";

// Writers must stop during the upgrade. Do not cache a choice across requests,
// and never retry with a plain insert after an uncertain RPC result.
const baseline = "4022_telegraph_receipt_and_window_compatibility.sql";
const atomic = "4362_notification_atomic_delivery.sql";
const cutover = "4387_notification_cutover.sql";
const receipts = new Map([
  [baseline, "e053982f1d61d16b97bd149506a89e497861d20b9de8a65085484975b35c0db5"],
  [atomic, "b58b537c0bd2923839b4420f10c1f397e412523456806d3a102b2c6f0cbd9fe2"],
  [cutover, "4a4b314605bebab03f392a37b032de6e9fe150ef5b78c77a6590a5878de15196"],
]);

async function writer(db: SupabaseClient) {
  if (process.env[DEPLOYMENT_ENV_VAR] !== "beta") return "direct";
  const { data, error, count } = await db.from("schema_migration_ledger")
    .select("filename,checksum", { count: "exact" }).in("filename", [...receipts.keys()]);
  if (error || !Array.isArray(data) || count !== data.length ||
      !data.every(r => r && receipts.has(r.filename) && receipts.get(r.filename) === r.checksum)) return "stop";
  const seen = new Set(data.map(r => r.filename));
  if (!seen.has(baseline) || seen.size !== data.length) return "stop";
  if (seen.size === 1) return "direct";
  return seen.size === receipts.size ? "guarded" : "stop";
}

type Row = Record<string, unknown>;
type Result = { data: Row | null; error: Error | null; duplicate?: boolean };
const failed = (): Result => ({ data: null, error: new Error("Notification insert unconfirmed") });

export async function writeNotification(db: SupabaseClient, row: Row,
    fence: NotificationLedgerFence[] = [], returnRow = true): Promise<Result> {
  try {
    const mode = await writer(db);
    if (mode === "stop") return failed();
    if (mode === "direct") {
      const query = db.from("notifications").insert(row);
      if (!returnRow) {
        const { error } = await query;
        return error ? failed() : { data: null, error: null };
      }
      const { data, error } = await query.select("*").single();
      if (error || !data) return failed();
      if (process.env[DEPLOYMENT_ENV_VAR] === "beta" &&
          (!data.id || data.user_id !== row.user_id || (row.id !== undefined && data.id !== row.id))) return failed();
      return { data, error: null };
    }
    const { data, error } = await db.rpc("notification_insert_unless_duplicate", { p_row: row, p_fence: fence });
    if (error) return failed();
    if (data?.outcome === "duplicate" && returnRow) return { data: null, error: null, duplicate: true };
    const stored = data?.row;
    if (data?.outcome !== "created" || typeof stored?.id !== "string" || !stored.id.trim() ||
        stored.user_id !== row.user_id || (row.id !== undefined && stored.id !== row.id)) return failed();
    return { data: stored, error: null };
  } catch {
    return failed();
  }
}

export function insertInAppNotice(db: SupabaseClient, row: Row) {
  return writeNotification(db, row, [], false);
}
