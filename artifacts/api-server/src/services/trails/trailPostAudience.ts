/** Public Trails redistribute posts, including text previews and counts. An
 * author's ownership or an accepted follow grants no public distribution.
 * A missing privacy settings row has the schema's public default. */
export async function publicTrailPostAuthors(
  sc: any, members: readonly { source_type: string; creatorId: string | null }[], unread?: Set<string>,
): Promise<Set<string>> {
  const ids = [...new Set(members.flatMap(row => row.source_type === "post" && row.creatorId ? [row.creatorId] : []))];
  const allowed = new Set<string>();
  // The settings count distinguishes an absent row (public by default) from
  // a truncated response which may have omitted a restrictive setting.
  for (let offset = 0; offset < ids.length; offset += 100) {
    const batch = ids.slice(offset, offset + 100);
    try {
      const [profiles, settings] = await Promise.all([
        sc.from("profiles").select("id").in("id", batch).eq("is_private", false).eq("passport_visibility", "public"),
        sc.from("profile_privacy_settings").select("user_id, profile_visibility", { count: "exact" }).in("user_id", batch),
      ]);
      if (profiles.error || !Array.isArray(profiles.data)) { unread?.add("profiles"); continue; }
      if (settings.error || !Array.isArray(settings.data) || settings.count !== settings.data.length) { unread?.add("profile_privacy_settings"); continue; }
      if (profiles.data.length > batch.length) { unread?.add("profiles"); continue; }
      if (settings.data.length > batch.length) { unread?.add("profile_privacy_settings"); continue; }
      const privateIds = new Set<string>();
      for (const row of settings.data) {
        if (!batch.includes(row.user_id)) throw new Error("Unreadable Trail author privacy");
        if (row.profile_visibility !== "public") privateIds.add(row.user_id);
      }
      for (const row of profiles.data) if (batch.includes(row.id) && !privateIds.has(row.id)) allowed.add(row.id);
    } catch { unread?.add("profiles"); }
  }
  return allowed;
}
