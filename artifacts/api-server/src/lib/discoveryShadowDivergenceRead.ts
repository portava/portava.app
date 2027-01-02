import type { SupabaseClient } from "@supabase/supabase-js";
import type { ReportWindow } from "./discoveryServePointReport.js";

const columns = "serve_point,sort_by,cohort_reason,page_size,legacy_total,pde_total,overlap_count,displaced_count,top_changed,legacy_ms,pde_ms,pde_suppressed_writes";

function missingRelation(error: { code: string; message: string } | null, relation: string): boolean {
  return !!error && (error.code === "PGRST205" || error.code === "42P01")
    && new RegExp("\\b" + relation + "\\b", "i").test(error.message);
}

/** Both new relations are absent on pre-4075 databases. A missing view
 * alone cannot open raw reads on an installation with the selected policy. */
export async function readShadowDivergence(sc: SupabaseClient, window: Pick<ReportWindow,"since"|"until">) {
  const policy = await sc.from("discovery_shadow_retention_policy").select("cutoff").single();
  if (policy.error && !missingRelation(policy.error, "discovery_shadow_retention_policy")) return policy;
  if (!policy.error) {
    const cutoff = policy.data?.cutoff;
    if (cutoff !== null && (typeof cutoff !== "string" || !Number.isFinite(Date.parse(cutoff))
      || !(Date.parse(window.since) > Date.parse(cutoff)))) {
      return { data: null, error: { message: "Shadow window includes expired records or the retention cutoff is unreadable." } };
    }
  }
  const bounded = sc.from("discovery_shadow_serves_visible").select(columns).gte("observed_at", window.since);
  const result = await (window.until === null ? bounded : bounded.lte("observed_at", window.until));
  if (!policy.error) return result;
  if (!missingRelation(result.error, "discovery_shadow_serves_visible")) return { data: null, error: policy.error };
  // A stale API schema cache can hide both views after installation.
  const receipt = await sc.from("schema_migration_ledger").select("filename")
    .eq("filename", "4075_discovery_shadow_event_retention.sql").limit(1);
  if (receipt.error || !Array.isArray(receipt.data) || receipt.data.length !== 0) {
    return { data: null, error: receipt.error ?? policy.error };
  }
  const legacy = sc.from("discovery_shadow_serves").select(columns).gte("observed_at", window.since);
  return await (window.until === null ? legacy : legacy.lte("observed_at", window.until));
}
