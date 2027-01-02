/**
 * trailAdmin — `11` §8's Trail merge, Trail archive and trend integrity review,
 * `02` §15's other moderation moves, and §6's edge review (census-discovery
 * §86, lane W10-T: DV-74, DC-04, DV-24).
 *
 * Every write is ONE call to a 3486 function that makes the change AND appends
 * its `discovery_admin_audit_events` row in one transaction (`11` §10 "admin
 * actions are audited", the same door §52's ledger actions use). The admin is
 * the actor; a reason is required; an idempotency key makes a retry a replay,
 * and a key reused for a different request is a conflict. The only caller is
 * routes/adminTrails.ts, behind lib/requireAdmin.ts.
 *
 * Without 3486 each action answers `unavailable` (503): nothing is changed
 * unaudited, and no fallback writes the tables directly.
 */
import { createHash } from "node:crypto";
import { logger as rootLogger } from "../../lib/logger.js";
import { trailTrending, servableMembers } from "./TrailService.js";
import { verifyAttachSources } from "./trailAttachIntegrity.js";

const logger = rootLogger.child({ mod: "trailAdmin" });

export type TrailAdminOutcome =
  | { ok: true; replayed: boolean; value: Record<string, unknown> }
  | { ok: false; reason: string; detail?: Record<string, unknown> };

/** A caller that sent no key gets one derived from the request, so a retried identical request is a replay. */
export function adminIdempotencyKey(action: string, actorId: string, request: Record<string, unknown>, supplied?: string | null): string {
  if (typeof supplied === "string" && supplied.trim().length > 0) return `client:${supplied.trim()}`;
  const stable = JSON.stringify(Object.keys(request).sort().map((k) => [k, request[k]]));
  return `derived:${action}:${createHash("sha256").update(`${actorId}|${stable}`).digest("hex").slice(0, 40)}`;
}

function isMissingFunction(error: any): boolean {
  const code = String(error?.code ?? "");
  return code === "PGRST202" || code === "42883" || code === "42P01" || code === "PGRST205";
}

async function callAdmin(sc: any, fn: string, args: Record<string, unknown>): Promise<TrailAdminOutcome> {
  if (!sc) return { ok: false, reason: "unavailable" };
  let data: any, error: any;
  try {
    ({ data, error } = await sc.rpc(fn, args));
  } catch (err) {
    logger.warn({ fn, err: (err as Error)?.message }, "trail admin call threw");
    return { ok: false, reason: "degraded" };
  }
  // A resolved error is a FAILED admin action, never a success: supabase-js resolves every
  // failure, and the audited function either committed the change and its audit row or neither.
  if (error) {
    if (isMissingFunction(error)) return { ok: false, reason: "unavailable" };
    logger.warn({ fn, code: error?.code, message: error?.message }, "trail admin call failed — nothing was changed");
    return { ok: false, reason: "degraded" };
  }
  const res = { data };
  const out = (res.data ?? {}) as Record<string, any>;
  const outcome = String(out.outcome ?? "");
  if (outcome === "refused") return { ok: false, reason: String(out.reason ?? "refused"), detail: out };
  if (outcome === "conflict") return { ok: false, reason: "idempotency_key_reused", detail: out };
  if (outcome === "replayed") return { ok: true, replayed: true, value: args.p_subject_kind === "place" ? out : { outcome } };
  if (outcome === "merged") {
    // Counts describe the completed merge. The stored procedure also builds
    // the audit envelope internally; the HTTP response must not echo it.
    const detail: Record<string, number> = {};
    for (const field of ["members_moved", "members_dropped_as_duplicates", "follows_moved", "edges_rehomed", "children_reparented", "open_reports_moved", "trail_reports_resolved_merged"]) {
      if (Number.isSafeInteger(out.detail?.[field])) detail[field] = out.detail[field];
    }
    return { ok: true, replayed: false, value: { outcome, detail } };
  }
  if (!outcome) return { ok: false, reason: "db_error" };
  return { ok: true, replayed: false, value: out };
}

export interface AdminActor { userId: string; reason: string; idempotencyKey: string }

/** §15 "mark stale", needs_update, reactivation, and `11` §8 "Trail archive" (`to: "archived"`). */
export function moveTrailLifecycleAsAdmin(sc: any, trailId: string, to: string, a: AdminActor): Promise<TrailAdminOutcome> {
  return callAdmin(sc, "trail_admin_move_lifecycle", {
    p_trail_id: trailId, p_to: to, p_actor: a.userId, p_reason: a.reason, p_idempotency_key: a.idempotencyKey,
  });
}

/** `11` §8 "Trail merge" (E-5, D-W10T-10): `fromId` is merged INTO `intoId` and archived. */
export function mergeTrailsAsAdmin(sc: any, fromId: string, intoId: string, a: AdminActor): Promise<TrailAdminOutcome> {
  return callAdmin(sc, "trail_admin_merge", {
    p_from: fromId, p_into: intoId, p_actor: a.userId, p_reason: a.reason, p_idempotency_key: a.idempotencyKey,
  });
}

/** DV-24: accept (navigable) or reject a declared relationship, or declare one outright. */
export function reviewTrailEdgeAsAdmin(
  sc: any, fromId: string, toId: string, edgeType: string, verdict: "accepted" | "rejected", a: AdminActor,
): Promise<TrailAdminOutcome> {
  return callAdmin(sc, "trail_admin_review_edge", {
    p_from: fromId, p_to: toId, p_edge_type: edgeType, p_verdict: verdict,
    p_actor: a.userId, p_reason: a.reason, p_idempotency_key: a.idempotencyKey,
  });
}

/**
 * `02` §5 "Portava-curated catalog" → Local Picks (DV-21, D-W10T-3): curate one
 * member. The content must exist and be PUBLIC — verified exactly as attach
 * verifies it, as an ANONYMOUS viewer (`verifyAttachSources` with no actor), so
 * moderation cannot curate what the product would not serve to everyone.
 */
export async function curateTrailContentAsAdmin(
  sc: any, trailId: string, label: { sourceType: string; sourceId: string; relationship: string; signal?: string | null }, a: AdminActor,
): Promise<TrailAdminOutcome> {
  if (!sc) return { ok: false, reason: "unavailable" };
  const verified = await verifyAttachSources(sc, [label], null, servableMembers);
  if (verified.unreadable) return { ok: false, reason: "source_unreadable" };
  if (verified.reasons[0] !== null) return { ok: false, reason: verified.reasons[0] === "unverifiable_source_type" ? "unverifiable_source_type" : "unknown_content" };
  return callAdmin(sc, "trail_admin_curate", {
    p_trail_id: trailId, p_source_type: label.sourceType, p_source_id: label.sourceId, p_relationship: label.relationship,
    p_signal: label.relationship === "signal" ? (label.signal ?? null) : null,
    p_actor: a.userId, p_reason: a.reason, p_idempotency_key: a.idempotencyKey,
  });
}

/** `11` §8 "trend integrity review": record a verdict, with the evidence the admin saw. */
export function recordTrendIntegrityReview(
  sc: any, subjectKind: "trail" | "place", subjectId: string, verdict: string, evidence: Record<string, unknown>, a: AdminActor,
): Promise<TrailAdminOutcome> {
  return callAdmin(sc, "trend_integrity_review_record", {
    p_subject_kind: subjectKind, p_subject_id: subjectId, p_verdict: verdict, p_evidence: evidence,
    p_actor: a.userId, p_reason: a.reason, p_idempotency_key: a.idempotencyKey,
  });
}

/**
 * The evidence a trend integrity review is taken on, for ONE Trail: its
 * momentum and per-item order as GET …/trending computes them (anonymous
 * viewer, so only what every viewer may be served), the review history, and
 * the verdict in force. `11` §4 permits raw numbers "for admin diagnostics";
 * this is the only place they leave the server, and only to an admin.
 */
export async function trailTrendEvidence(sc: any, staffId: string, trailId: string, nowMs = Date.now()): Promise<TrailAdminOutcome> {
  const access = await trailAuditAssignment(sc, staffId, trailId);
  if (access !== "allowed" && access !== "legacy") return { ok: false, reason: access };
  const reading = await trailTrending(sc, trailId, nowMs, { viewerId: null, ignoreTrendReview: true });
  if (reading.refusal === "unknown_trail") return { ok: false, reason: "unknown_trail" };
  if (reading.refusal) return { ok: false, reason: reading.refusal === "trails_unavailable" ? "unavailable" : "db_error" };
  const { data, error } = await sc.from("trend_integrity_reviews")
    .select("verdict, reason, reviewed_by, created_at")
    .eq("subject_kind", "trail").eq("subject_id", trailId).order("created_at", { ascending: false }).limit(20);
  if (error) return { ok: false, reason: ["42P01", "PGRST205"].includes(String(error.code)) ? "unavailable" : "db_error" };
  // The assignment can expire during the trend and review queries.
  const current = await trailAuditAssignment(sc, staffId, trailId);
  if (current !== access) return { ok: false, reason: current === "forbidden" ? "forbidden" : "unavailable" };
  if (!Array.isArray(data)) return { ok: false, reason: "unavailable" };
  return {
    ok: true, replayed: false,
    value: {
      trailId,
      momentum: reading.momentum,
      momentumUnread: reading.momentumUnread === true, ...(reading.momentumWithheld ? { momentumWithheld: reading.momentumWithheld } : {}), // 2026-10-17 (wave 4): why no reading — the protected-zone rule, not an outage
      items: reading.items,
      readingProvenance: reading.momentumProvenance,
      reviews: (data ?? []).map((r: any) => ({ verdict: r.verdict, reason: r.reason, reviewed_by: r.reviewed_by, created_at: r.created_at })),
    },
  };
}

// Only a verified pre-retention deployment may use the original requireAdmin
// contract. A schema-cache miss alone cannot establish which policy applies.
function absentRpc(error: any, name: string): boolean {
  return error?.code === "PGRST202" && typeof error.message === "string"
    && error.message.includes("public." + name + "(");
}

async function originalAuditSchema(sc: any): Promise<boolean> {
  const original = "3486_trail_moderation_audit.sql";
  const { data, error } = await sc.from("schema_migration_ledger").select("filename,checksum")
    .in("filename", [original, "4048_discovery_history_retention.sql", "4053_trail_audit_minimization.sql", "4066_trail_retention_boundaries.sql"])
    .order("filename", { ascending: false });
  return !error && Array.isArray(data) && data.length === 1 && data[0]?.filename === original
    && data[0].checksum === "87981591335f49ed4cb6e72c285bf2de98e009f4f06bcc3b450493c1a91eb8ce";
}

async function trailAuditAssignment(sc: any, staffId: string, trailId: string): Promise<"allowed" | "legacy" | "forbidden" | "unavailable"> {
  try {
    const args = { p_staff: staffId, p_trail: trailId };
    const { data, error } = await sc.rpc("trail_admin_audit_assigned", args);
    if (absentRpc(error, "trail_admin_audit_assigned") && await originalAuditSchema(sc)) {
      const probe = await sc.rpc("read_trail_admin_audit", args);
      if (absentRpc(probe.error, "read_trail_admin_audit")) return "legacy";
    }
    if (error || typeof data !== "boolean") return "unavailable";
    return data ? "allowed" : "forbidden";
  } catch {
    return "unavailable";
  }
}

/** The scoped RPC checks the authenticated administrator and returns only
 * this Trail's audit events in one database snapshot. */
export async function readTrailAdminAudit(sc: any, staffId: string, subjectId: string): Promise<TrailAdminOutcome> {
  const unavailable = { ok: false, reason: "unavailable" } as const;
  try {
    const args = { p_staff: staffId, p_trail: subjectId };
    const { data, error } = await sc.rpc("read_trail_admin_audit", args);
    let rows: unknown[];
    if (absentRpc(error, "read_trail_admin_audit") && await originalAuditSchema(sc)) {
      const probe = await sc.rpc("trail_admin_audit_assigned", args);
      if (!absentRpc(probe.error, "trail_admin_audit_assigned")) return unavailable;
      // Never load the original request, evidence, or caller-supplied replay key.
      const legacy = await sc.from("discovery_admin_audit_events")
        .select("action,subject_kind,subject_id,related_id,actor_user_id,reason,created_at")
        .eq("subject_id", subjectId).in("subject_kind", ["trail", "trail_edge"])
        .order("created_at", { ascending: false }).order("id", { ascending: false }).limit(200);
      if (legacy.error || !Array.isArray(legacy.data) || !await originalAuditSchema(sc)) return unavailable;
      rows = legacy.data.map((row: any) => ({ ...row, outcome: "recorded" }));
    } else {
      if (error || !data) return unavailable;
      if (data.outcome === "forbidden") return { ok: false, reason: "forbidden" };
      if (data.outcome !== "read" || !Array.isArray(data.events)) return unavailable;
      rows = data.events;
    }
    if (rows.length > 200) return unavailable;
    const events = rows.map((row: any) => {
      if (row?.subject_id !== subjectId || !["trail", "trail_edge"].includes(row.subject_kind)
          || !["action","created_at","reason","outcome"].every(key => typeof row[key] === "string")
          || (row.actor_user_id != null && typeof row.actor_user_id !== "string")
          || (row.related_id != null && typeof row.related_id !== "string")) throw new Error("Invalid Trail audit event");
      return {
        actor_user_id: row.actor_user_id ?? null, action: row.action, subject_kind: row.subject_kind,
        subject_id: row.subject_id, ...(row.related_id ? { related_id: row.related_id } : {}),
        created_at: row.created_at, reason: row.reason, outcome: row.outcome,
      };
    });
    return { ok: true, replayed: false, value: { subjectId, events } };
  } catch {
    return unavailable;
  }
}
