import type { SupabaseClient } from "@supabase/supabase-js";
import { isExcluded, readBlockExclusions } from "./exclusionSet.js";

/**
 * Which of these people agreed to be in this circle.
 *
 * A circle_memberships row alone does not show it: the accepted invitation does. Both accept routes
 * write both, and only the API writes circle_invites. Ask this before a membership gives the OWNER
 * something about the member, such as their position or a way to message them.
 */
export async function confirmedCircleMembers(
  sc: SupabaseClient, ownerId: string, memberIds: readonly string[],
): Promise<{ ok: true; ids: Set<string> } | { ok: false; message: string }> {
  if (memberIds.length === 0) return { ok: true, ids: new Set() };
  const { data, error } = await sc.from("circle_invites").select("recipient_id")
    .eq("owner_id", ownerId).eq("status", "accepted").in("recipient_id", [...memberIds]);
  if (error) return { ok: false, message: error.message };
  return { ok: true, ids: new Set((data ?? []).map((r: { recipient_id: string }) => r.recipient_id)) };
}

/**
 * Who of these a chat sync may put in the circle's chat: the owner, whoever is in it already, and
 * newcomers who agreed. Nobody already there is taken out for an older membership without an invite.
 * A block between the owner and a member, in either direction, takes that member out of the answer.
 */
export async function maySitInCircleChat(
  sc: SupabaseClient, ownerId: string, memberIds: readonly string[], inChat: ReadonlySet<string>,
): Promise<{ ok: true; ids: Set<string> } | { ok: false; message: string }> {
  const members = await notAcrossABlock(sc, ownerId, memberIds);
  if (!members.ok) return members;
  const there = members.ids.filter((id) => id === ownerId || inChat.has(id));
  const agreed = await confirmedCircleMembers(sc, ownerId, members.ids.filter((id) => !there.includes(id)));
  return agreed.ok ? { ok: true, ids: new Set([...there, ...agreed.ids]) } : agreed;
}

/** Of these people, those without a block between them and the circle's owner, in either direction. The owner stays. */
export async function notAcrossABlock(
  sc: SupabaseClient, ownerId: string, ids: readonly string[],
): Promise<{ ok: true; ids: string[] } | { ok: false; message: string }> {
  const blocked = await readBlockExclusions(sc, ownerId, { among: [...new Set(ids)].filter((id) => id !== ownerId) });
  if (!blocked.ok) return { ok: false, message: `blocks: ${blocked.reason}` };
  return { ok: true, ids: ids.filter((id) => !isExcluded(blocked, id)) };
}
