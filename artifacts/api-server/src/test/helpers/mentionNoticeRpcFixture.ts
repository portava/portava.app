/** 4050's create check runs against stored rows independently of a producer's
 * display-name lookup. Missing or mismatched evidence cannot authorize a notice. */
export function mentionNoticeAllowedByFixture(tables: Record<string, Record<string, any>[]>, args: Record<string, unknown>) {
  const { p_recipient: recipient, p_actor: actor, p_source_id: source, p_source_type: kind } = args;
  const profile = tables.profiles?.find(row => row.id === recipient);
  const legacy = tables.user_privacy_settings?.find(row => row.user_id === recipient)?.who_can_tag;
  const toggle = tables.profile_privacy_settings?.find(row => row.user_id === recipient)?.allow_tagging;
  if (typeof recipient !== "string" || typeof actor !== "string" || typeof source !== "string" ||
      !["post", "comment", "message"].includes(String(kind)) ||
      !["anyone", "approval_required", "friends_only", "interacted"].includes(profile?.tag_permission) ||
      (legacy != null && !["anyone", "everyone", "approval_required", "followers", "friends", "friends_only", "interacted"].includes(legacy)) ||
      toggle === false) return false;
  return tables.tags?.some(row => row.tagged_user_id === recipient && row.tagger_id === actor &&
    row.source_id === source && row.source_type === kind && row.suppressed === false &&
    (row.status === "pending" || row.status === "approved")) ?? false;
}
