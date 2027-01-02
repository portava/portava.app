/**
 * liveReferenceMessages — the reads and the one write behind Telegraph's live
 * references (lib/liveReference): thread membership, the newest version ids
 * a reference pins to, the messages row a reference rides in, and reading it
 * back. Every failure is a REFUSAL with a name; none of these reads as empty.
 *
 * ── WHY THE WRITE IS THE SERVICE ROLE'S ──────────────────────────────────────
 * public.messages carries `msg_insert ... WITH CHECK (false)` (baseline; read
 * on the lane's replica of the 2026-09-08 production snapshot, and pinned in
 * src/test/db/telegraphLiveReferences.db.test.ts): an authenticated member
 * cannot INSERT a message through PostgREST at all. So the row is written
 * with the service client AFTER membership is established here, by the same
 * predicate `authz.is_active_thread_member` uses — a present member row with
 * `left_at IS NULL`. Migration 4324 keeps the stored reference behind the
 * service reader so membership alone cannot disclose historical claims.
 *
 * The client is injected; this module names no credential.
 */
import {
  LIVE_REFERENCE_MSG_SUBTYPE,
  LIVE_REFERENCE_MSG_TYPE,
  liveReferenceBody,
  type LiveReference,
} from "./liveReference.js"; import { isTableAbsentError } from "./tableAbsence.js"; import { isIdempotencyConflict } from "../services/telegraphReliability.js"; // one line: census-sensing cites this file by line

import { readPairExclusion, isExcluded } from "./exclusionSet.js";
import { readFlagState } from "./featureFlags.js";
import { membershipSelect, visibleFromOf, withinWindow } from "../services/groupChatHistoryBound.js";
import { withinSequenceWindow } from "../services/telegraph/sequenceState.js"; import { withoutBlockedSeats } from "./circleSeat.js";

export const MESSAGES_TABLE = "messages";
export const THREAD_MEMBERS_TABLE = "message_thread_members";
export const SNAPSHOT_VERSIONS_TABLE = "intel_state_snapshot_versions";
/** Versions read per claim type — the newest is the one that can pin. */
export const VERSIONS_PER_TYPE = 5;

export type MembershipResult = { ok: true; member: boolean } | { ok: false; reason: "no_client" | "error" };

/** Is `userId` an ACTIVE member of `threadId` — present and not left. Mirrors authz.is_active_thread_member. */
export async function isActiveThreadMember(sc: any, threadId: string, userId: string,
  window?: { message: LiveReferenceMessageRow; history: boolean; sequence: boolean },
): Promise<MembershipResult> {
  if (!sc) return { ok: false, reason: "no_client" };
  try {
    const { data, error } = await withoutBlockedSeats<{ data: any; error: any }>(sc, { threadId, userId }, sc
      .from(THREAD_MEMBERS_TABLE)
      .select(membershipSelect(window?.sequence ? "user_id, left_at, visible_from_sequence, visible_until_sequence" : "user_id, left_at", !!window?.history))
      .eq("thread_id", threadId)
      .eq("user_id", userId)
      .maybeSingle());
    if (error) return { ok: false, reason: "error" };
    if (!data || data.user_id !== userId || data.left_at !== null) return { ok: true, member: false };
    if (!window) return { ok: true, member: true };
    const { message, history, sequence } = window;
    const visible = withinWindow(message.createdAt, visibleFromOf(data, history),
      { senderId: message.senderId, viewerId: userId });
    return { ok: true, member: visible && (!sequence || withinSequenceWindow(
      { sequence: message.sequence, sender_id: message.senderId ?? "" }, data, userId)) };
  } catch {
    return { ok: false, reason: "error" };
  }
}

function isMissingRelation(err: unknown): boolean {
  // lib/tableAbsence: the TABLE is absent, nothing wider. "does not exist" also
  // matched 42703 (column) and 42883 (operator/function), labelling a drift or
  // an outage `versions_unavailable` ("apply 2273") instead of `error`.
  // A code, when present, decides; see that module for the rule.
  // Same line count as before: census-sensing cites this file by line.
  return isTableAbsentError(err);
}

export type LatestVersionsResult =
  | { ok: true; versions: Map<string, { id: string; value: unknown }> }
  | { ok: false; reason: "no_client" | "versions_unavailable" | "error" };

/** The newest privacy-eligible version per claim type, from the projection's own record (2273). */
export async function readLatestVersions(sc: any, subjectId: string, claimTypes: readonly string[]): Promise<LatestVersionsResult> {
  if (!sc) return { ok: false, reason: "no_client" };
  if (!subjectId || claimTypes.length === 0) return { ok: true, versions: new Map() };
  try {
    const { data, error } = await sc
      .from(SNAPSHOT_VERSIONS_TABLE)
      .select("id, claim_type, value, generated_at")
      .eq("subject_id", subjectId)
      .eq("privacy_eligible", true)
      .in("claim_type", claimTypes)
      .order("generated_at", { ascending: false })
      .limit(VERSIONS_PER_TYPE * claimTypes.length);
    if (error) return { ok: false, reason: isMissingRelation(error) ? "versions_unavailable" : "error" };
    // Newest first is asserted here as well as asked of the query: the pin
    // must be the LATEST version of a type, whatever order the rows arrived in.
    const rows = (((data as any[]) ?? []) as Array<{ id?: unknown; claim_type?: unknown; value?: unknown; generated_at?: unknown }>)
      .filter((r) => r && typeof r.claim_type === "string" && typeof r.id === "string")
      .sort((a, b) => (Date.parse(String(b.generated_at ?? "")) || 0) - (Date.parse(String(a.generated_at ?? "")) || 0));
    const versions = new Map<string, { id: string; value: unknown }>();
    for (const row of rows) {
      const claimType = row.claim_type as string;
      if (!versions.has(claimType)) versions.set(claimType, { id: row.id as string, value: row.value });
    }
    return { ok: true, versions };
  } catch {
    return { ok: false, reason: "error" };
  }
}

export type InsertReferenceResult = { ok: true; messageId: string; createdAt: string | null } | { ok: false; reason: "no_client" | "error" | /** The key is on a card already. */ "repeated" };

/** Write the card. Service client — see the header — after the caller established membership. */
export async function insertLiveReferenceMessage(
  sc: any,
  input: { threadId: string; senderId: string; reference: LiveReference; idempotencyKey?: string | null },
): Promise<InsertReferenceResult> {
  if (!sc) return { ok: false, reason: "no_client" };
  try {
    const { data, error } = await sc
      .from(MESSAGES_TABLE)
      .insert({
        thread_id: input.threadId,
        sender_id: input.senderId,
        body: liveReferenceBody(input.reference),
        msg_type: LIVE_REFERENCE_MSG_TYPE,
        subtype: LIVE_REFERENCE_MSG_SUBTYPE, ...(input.idempotencyKey ? { idempotency_key: input.idempotencyKey } : {}),
      })
      .select("id, created_at")
      .single();
    if (error || !data || typeof (data as any).id !== "string") return { ok: false, reason: isIdempotencyConflict(error) ? "repeated" : "error" };
    const createdAt = (data as any).created_at;
    return { ok: true, messageId: (data as any).id, createdAt: typeof createdAt === "string" ? createdAt : null };
  } catch {
    return { ok: false, reason: "error" };
  }
}

export interface LiveReferenceMessageRow {
  id: string;
  threadId: string;
  senderId: string | null;
  createdAt: string | null;
  sequence?: number | string | null;
  /** The stored body, unparsed — lib/liveReference.parseLiveReference decides what it is. */
  body: string;
}

export type ReadReferenceResult =
  | { ok: true; message: LiveReferenceMessageRow }
  | { ok: false; reason: "no_client" | "not_found" | "error" };

/** Apply the same viewer history and sequence windows as the conversation, even for a direct message link. */
export async function readLiveReferenceMessage(sc: any, messageId: string, viewerId: string): Promise<ReadReferenceResult> {
  if (!sc) return { ok: false, reason: "no_client" };
  try {
    const [history, sequence] = await Promise.all([
      readFlagState(sc, "telegraph_history_bound_enabled"), readFlagState(sc, "telegraph_sequence_state_enabled"),
    ]);
    if (history === "unknown" || sequence === "unknown") return { ok: false, reason: "error" };
    const { data, error } = await sc
      .from(MESSAGES_TABLE)
      .select(sequence === "on"
        ? "id, thread_id, sender_id, body, msg_type, subtype, created_at, deleted_at, sequence"
        : "id, thread_id, sender_id, body, msg_type, subtype, created_at, deleted_at")
      .eq("id", messageId)
      .maybeSingle();
    if (error) return { ok: false, reason: "error" };
    if (!data) return { ok: false, reason: "not_found" };
    const row = data as Record<string, unknown>;
    if (row.msg_type !== LIVE_REFERENCE_MSG_TYPE || row.subtype !== LIVE_REFERENCE_MSG_SUBTYPE || row.deleted_at !== null) return { ok: false, reason: "not_found" };
    if (typeof row.body !== "string" || typeof row.thread_id !== "string") return { ok: false, reason: "not_found" };
    const message: LiveReferenceMessageRow = {
      id: String(row.id),
      threadId: row.thread_id,
      senderId: typeof row.sender_id === "string" ? row.sender_id : null,
      createdAt: typeof row.created_at === "string" ? row.created_at : null,
      sequence: typeof row.sequence === "number" || typeof row.sequence === "string" ? row.sequence : null,
      body: row.body,
    };
    const access = await isActiveThreadMember(sc, message.threadId, viewerId, {
      message, history: history === "on", sequence: sequence === "on",
    });
    if (!access.ok) return access;
    if (!access.member) return { ok: false, reason: "not_found" };
    // The service role bypasses messages_hide_blocked_sender. Reapply the
    // viewer/sender check here before resolving any private part of the card.
    if (message.senderId && message.senderId !== viewerId) {
      const blocked = await readPairExclusion(sc, viewerId, message.senderId);
      if (!blocked.ok) return { ok: false, reason: "error" };
      if (isExcluded(blocked, message.senderId)) return { ok: false, reason: "not_found" };
    }
    return { ok: true, message };
  } catch {
    return { ok: false, reason: "error" };
  }
}
