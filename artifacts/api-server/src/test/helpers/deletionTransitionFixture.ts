import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";

// A transport fixture for the HTTP suites. Only the PostgreSQL replay proves
// transactional isolation, timing, rollback and migration behavior.
export const cycle = { deletion_request_id: "dddddddd-0000-4000-8000-000000000014", requested_at: "2019-12-02T00:00:00Z" };

export function workerReply(row: Record<string, unknown>, args: Record<string, unknown>) {
  if (args.p_action === "preflight" || args.p_action === "prepare") {
    const preparing = args.p_action === "prepare";
    if (row.status !== (preparing ? "executing" : "pending") || row.execution_token !== args.p_claim ||
        row.user_id !== args.p_user || row.deletion_request_id !== args.p_request ||
        row.requested_at !== args.p_requested || row.scheduled_at !== args.p_due) {
      return { data: { state: "changed" }, error: null };
    }
    if (preparing) {
      row.auth_check_after = "2026-12-17T14:30:00Z";
      row.worker_version = args.p_worker;
      row.policy_version = args.p_policy;
      row.deleted_counts = args.p_deleted;
      row.tombstoned_counts = args.p_tombstoned;
    }
    return { data: { state: preparing ? "prepared" : "ready", token: row.execution_token, request: row.deletion_request_id }, error: null };
  }
  if (row.status !== "pending" || row.deletion_request_id !== args.p_request || row.user_id !== args.p_user ||
      row.scheduled_at !== args.p_due || row.requested_at !== args.p_requested) return { data: { state: "changed" }, error: null };
  if (args.p_action === "reserve" && !row.execution_token) {
    row.execution_token = randomUUID();
  } else if (args.p_action === "begin" && args.p_claim && args.p_claim === row.execution_token) {
    row.status = "executing";
  } else return { data: { state: "busy" }, error: null };
  return { data: { state: args.p_action === "reserve" ? "reserved" : "executing",
    token: row.execution_token, request: row.deletion_request_id }, error: null };
}

// Keep the old fixtures' independent profile and request write fault injection.
export function installHoldTransport(client: any) {
  const prior = client.rpc?.bind(client);
  client.rpc = async (name: string, args: Record<string, unknown>) => {
    if (name !== "account_deletion_transition") return prior(name, args);
    const schedule = args.p_action === "schedule";
    assert.ok(schedule || args.p_action === "reactivate" || args.p_action === "cancel");
    if (!schedule && args.p_request) {
      const write = await client.from("user_deletion_requests").update({ status: "cancelled" }).eq("user_id", args.p_user);
      if (write.error) return write;
    }
    const profile = await client.from("profiles").update({ account_status: schedule ? "deactivated" : "active" }).eq("id",args.p_user);
    if (profile.error) return profile;
    return { data: { state: schedule ? "scheduled" : args.p_action === "cancel" ? "cancelled" : "reactivated",
      request: schedule ? cycle.deletion_request_id : args.p_request,
      scheduledAt: schedule ? new Date(Date.now()+30*86400000).toISOString() : args.p_due }, error: null };
  };
}
