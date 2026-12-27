/**
 * A story, highlight, memory or shared moment comes back after an approved appeal. Which of them may, and why the record
 * of the removal is read first: `case "story"` in resolveAppeal.ts.
 */
import { logModerationAction } from "../../lib/moderationAudit.js"; import { errorText } from "../../lib/logger.js";
import type { Appeal, ReversalResult } from "./resolveAppeal.js";

export type TakenDownKind = "story" | "highlight" | "memory" | "shared_moment";

/** The audited removal of reported content records itself with this command. */
const REMOVAL = "REMOVE_REPORTED_CONTENT_V1";

/** Every state it can have been in before, the first one where no record says it. Never one that its owner's deletion leaves. */
const BEFORE: Readonly<Record<Exclude<TakenDownKind, "highlight">, readonly string[]>> = {
  story: ["expired", "active", "saved"], // in the archive of its owner, whom it is shown to anyway
  memory: ["published", "archived", "draft"],
  shared_moment: ["active", "archived"],
};

const noop = (reason: string): ReversalResult => ({ ok: false, action: "noop", reason });

function readOwn(sc: any, kind: TakenDownKind, id: string, owner: string): PromiseLike<{ data: any; error: { message: string } | null }> {
  switch (kind) {
    case "story": return sc.from("stories").select("state").eq("id", id).eq("owner_id", owner).maybeSingle();
    case "highlight": return sc.from("highlights").select("deleted_at").eq("id", id).eq("owner_id", owner).maybeSingle();
    case "memory": return sc.from("memories").select("state").eq("id", id).eq("owner_id", owner).maybeSingle();
    case "shared_moment": return sc.from("shared_moments").select("status").eq("id", id).eq("owner_id", owner).maybeSingle();
  }
}

/** It asks for the row as it was read: one that changed meanwhile is left alone. */
function writeBack(sc: any, kind: TakenDownKind, id: string, owner: string, row: any, before: string): PromiseLike<{ data: unknown; error: { message: string } | null }> {
  const now = new Date().toISOString();
  switch (kind) {
    case "story": return sc.from("stories").update({ state: before }).eq("id", id).eq("owner_id", owner).eq("state", row.state).select("id");
    case "highlight": return sc.from("highlights").update({ deleted_at: null, updated_at: now }).eq("id", id).eq("owner_id", owner).eq("deleted_at", row.deleted_at).select("id");
    case "memory": return sc.from("memories").update({ state: before, updated_at: now }).eq("id", id).eq("owner_id", owner).eq("state", row.state).select("id");
    case "shared_moment": return sc.from("shared_moments").update({ status: before, updated_at: now }).eq("id", id).eq("owner_id", owner).eq("status", row.status).select("id");
  }
}

export async function giveBackTakenDown(sc: any, appeal: Appeal, kind: TakenDownKind): Promise<ReversalResult> {
  const { appellant_id: owner, target_id: id } = appeal, what = `${kind.replace("_", " ")} restore`;
  const { data: row, error } = await readOwn(sc, kind, id, owner);
  if (error) return noop(`${what} failed: ${error.message}`);
  if (!row) return noop(`${what} matched no row (target missing, already gone, or not owned by the appellant)`);
  if (kind === "highlight" ? row.deleted_at == null : (row.state ?? row.status) !== "removed") return { ok: true, action: "decision_not_in_force" };

  const { data: actions, error: unread } = await sc.from("moderation_actions").select("metadata, created_at")
    .eq("target_user_id", owner).eq("action_type", "content_removed").order("created_at", { ascending: false }).limit(1000);
  if (unread) return noop(`${what} failed: ${unread.message}`);
  const removal = ((actions ?? []) as any[]).find(({ metadata: m, created_at }) => m?.command === REMOVAL && m.target_type === kind && m.target_id === id
    && (kind !== "highlight" || Date.parse(created_at) === Date.parse(row.deleted_at)));
  if (kind === "highlight" && !removal) return { ok: true, action: "decision_not_in_force" }; // its owner deleted it

  const known: readonly string[] = kind === "highlight" ? ["visible"] : BEFORE[kind];
  const before = known.find((state) => state === removal?.metadata.previous_status) ?? known[0]!;
  const { data, error: unwritten } = await writeBack(sc, kind, id, owner, row, before);
  if (unwritten) return noop(`${what} failed: ${unwritten.message}`);
  if (!Array.isArray(data) || data.length === 0) return noop(`${what} matched no row: it changed meanwhile, so nothing was written`); // a write that matched nothing is no error

  const recorded = await logModerationAction(sc, owner, appeal.moderator_id ?? null, "content_approved", appeal.resolution_note, { target_type: kind, target_id: id, appeal_id: appeal.id, restored_status: before });
  if (!recorded.ok) console.error(`[resolveAppeal] the ${kind} is back, but the record of it was not written: ${errorText({ code: recorded.code, message: recorded.error })}. appeal=${appeal.id} target=${id}`);
  return { ok: true, action: `${kind}_restored` };
}
