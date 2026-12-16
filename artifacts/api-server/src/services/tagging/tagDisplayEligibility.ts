const visibleChoices = new Set(["anyone", "interacted", "friends_only", "approval_required"]);

/** A public tag display needs a current, positive choice for the tagged person. */
export async function publicTagRecipientIds(sc: any, ids: readonly string[]): Promise<Set<string>> {
  const visible = new Set<string>();
  const unique = [...new Set(ids.filter(id => typeof id === "string" && id.length > 0))];
  for (let start = 0; start < unique.length; start += 64) {
    const pending = new Set(unique.slice(start, start + 64));
    // A low PostgREST row cap can return only part of this batch. Recheck
    // the remaining IDs. A missing profile never supplies display consent.
    while (pending.size) {
      try {
        const { data, error } = await sc.from("profiles").select("id, tag_permission").in("id", [...pending]);
        if (error || !Array.isArray(data) || !data.length) break;
        const received = new Set(data.map(row => row?.id));
        if (received.size !== data.length || data.some(row => !pending.has(row?.id))) break;
        for (const row of data) {
          pending.delete(row.id);
          if (visibleChoices.has(row.tag_permission)) visible.add(row.id);
        }
      } catch {
        break;
      }
    }
  }
  return visible;
}
