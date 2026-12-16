import type { SupabaseClient } from "@supabase/supabase-js";
import { scopedSchemaQuery } from "../../lib/capability/scopedSchemaQuery.js";
import type { logger } from "../../lib/logger.js";

type Log = Pick<typeof logger, "error">;

function returnedCandidates(requested: string[], result: unknown): string[] {
  if (!Array.isArray(result)) return [];
  const candidates = new Set(requested.map(id => id.toLowerCase()));
  return [...new Set(result.filter((id): id is string =>
    typeof id === "string" && candidates.has(id.toLowerCase())).map(id => id.toLowerCase()))];
}

/** An older kernel accepts all candidate IDs. Send only IDs the current database
 * has positively checked. The migrated writer checks again in its transaction. */
export async function eligibleMemoryTagRecipients(db: SupabaseClient, actor: string, candidates: string[], log: Log): Promise<string[]> {
  const requested = candidates.filter(id => id.toLowerCase() !== actor.toLowerCase());
  if (!requested.length) return [];
  const { data, error } = await scopedSchemaQuery("memoryTagInvites", () =>
    db.rpc("memory_tag_recipients", { p_actor: actor, p_candidates: requested }));
  if (error || !Array.isArray(data)) log.error({ code: error?.code }, "Memory participant consent could not be verified");
  return returnedCandidates(requested, data);
}

/** Only newly inserted pending invitations generate a notification or count. */
export async function createdMemoryTagRecipients(
  db: SupabaseClient, memoryId: string, actor: string, eligible: string[],
  command: { duplicate?: boolean; taggedUserIds?: string[] | null }, log: Log,
): Promise<string[]> {
  if (command.duplicate || !eligible.length) return [];
  if (command.taggedUserIds != null) return returnedCandidates(eligible, command.taggedUserIds);
  const { data, error } = await scopedSchemaQuery("memoryTagInvites", () =>
    db.rpc("memory_invite_participants", { p_actor: actor, p_candidates: eligible, p_memory_id: memoryId }));
  if (error || !Array.isArray(data)) log.error({ code: error?.code, memoryId }, "Memory creation: memory_tags insert failed");
  return returnedCandidates(eligible, data);
}

export const memoryTagApproval = (db: SupabaseClient, recipient: string) =>
  scopedSchemaQuery<boolean>("memoryTagInvites", () => db.rpc("memory_tag_approval_allowed", { p_recipient: recipient }));

export const memoryTagNotice = (db: SupabaseClient, recipient: string, memoryId: string) =>
  scopedSchemaQuery<boolean>("memoryTagInvites", () => db.rpc("memory_tag_notice_allowed", { p_recipient: recipient, p_memory_id: memoryId }));
