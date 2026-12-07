import { scopedSchemaQuery } from "../../lib/capability/scopedSchemaQuery.js";
/** Only IDs returned by the service-only read can attest a reciprocal direct conversation. */
export async function reciprocalTagPeers(
  db: any, actor: string, targets: TagCandidate[], followsActor: Set<string>, privacy?: Map<string, TagPrivacy>,
): Promise<Set<string>> {
  const candidates = targets.filter(target => {
    const needsInteraction = target.tag_permission === "interacted" || privacy?.get(target.id)?.who_can_tag === "interacted";
    return needsInteraction && !followsActor.has(target.id);
  }).map(target => target.id);
  if (candidates.length === 0) return new Set();
  try {
    const { data, error } = await scopedSchemaQuery<unknown[]>("tagConversation", () => db.rpc("reciprocal_tag_dm_peers", { p_actor: actor, p_candidates: candidates }));
    if (!error && Array.isArray(data)) {
      return new Set(data.filter((id): id is string => typeof id === "string" && candidates.includes(id)));
    }
  } catch { return new Set(); }
  return new Set();
}

/** Follows are relative to the person trying to tag. */
function tagRelationshipAllows(setting: unknown, followsTarget: boolean, followsActor: boolean, mutualDm: boolean): boolean {
  switch (setting) {
    case "anyone": case "everyone": return true;
    case "followers": return followsTarget;
    case "friends": case "friends_only": return followsTarget && followsActor;
    case "interacted": return followsActor || mutualDm;
    default: return false;
  }
}

type TagPrivacy = { who_can_tag?: string | null; allow_tagging?: boolean | null };
type TagCandidate = { id: string; tag_permission?: string | null };

/** Optional settings have at most one row per recipient. PostgREST can return
 * only a prefix, while its exact count includes all matching rows. */
async function readTagPrivacyRows(
  ids: string[],
  field: keyof TagPrivacy,
  read: (pending: string[]) => PromiseLike<{ data: unknown; count: number | null; error?: unknown }>,
): Promise<Map<string, TagPrivacy> | null> {
  const result = new Map<string, TagPrivacy>();
  for (let start = 0; start < ids.length; start += 64) {
    const pending = new Set(ids.slice(start, start + 64));
    while (pending.size) {
      const { data, count, error } = await read([...pending]);
      if (error || !Array.isArray(data) || typeof count !== "number" || !Number.isSafeInteger(count) ||
          count < data.length || count > pending.size || (count > 0 && data.length === 0)) return null;
      for (const row of data) {
        if (!row || typeof row.user_id !== "string" || !pending.delete(row.user_id)) return null;
        const value = row[field];
        if (value !== null && typeof value !== (field === "who_can_tag" ? "string" : "boolean")) return null;
        result.set(row.user_id, { [field]: value });
      }
      if (data.length === count) break;
    }
  }
  return result;
}

/** Read any additional recipient opt-outs. A failed read withholds the affected surface. */
export async function tagPrivacyByRecipient(db: any, targets: TagCandidate[]): Promise<Map<string, TagPrivacy> | null> {
  const ids = [...new Set(targets.map(target => target.id))];
  try {
    const [legacy, toggles] = await Promise.all([
      readTagPrivacyRows(ids, "who_can_tag", page =>
        db.from("user_privacy_settings").select("user_id, who_can_tag", { count: "exact" }).in("user_id", page)),
      readTagPrivacyRows(ids, "allow_tagging", page =>
        db.from("profile_privacy_settings").select("user_id, allow_tagging", { count: "exact" }).in("user_id", page)),
    ]);
    if (!legacy || !toggles) return null;
    for (const [id, choice] of toggles) legacy.set(id, { ...legacy.get(id), ...choice });
    return legacy;
  } catch { return null; }
}

export function tagCreationStatus(
  profile: unknown, privacy: TagPrivacy | undefined, followsTarget: boolean, followsActor: boolean, mutualDm: boolean,
): "approved" | "pending" | null {
  if (privacy?.allow_tagging === false) return null;
  const settings = privacy?.who_can_tag == null ? [profile] : [profile, privacy.who_can_tag];
  if (!settings.every(setting => setting === "approval_required" || tagRelationshipAllows(setting, followsTarget, followsActor, mutualDm))) return null;
  return settings.includes("approval_required") ? "pending" : "approved";
}
