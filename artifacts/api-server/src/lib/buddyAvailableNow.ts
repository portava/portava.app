/**
 * "Available now" is a switch of the Buddy. With a time it holds until that time, and nobody turns the switch back when the
 * time is over. So whoever reads `available_now` reads `available_now_until` with it, by this one rule: without a time it
 * holds until the Buddy switches it off, and with one it holds strictly before it.
 */
export function isAvailableNow(buddy: { available_now?: unknown; available_now_until?: unknown } | null | undefined, now: number = Date.now()): boolean {
  if (buddy?.available_now !== true) return false;
  return buddy.available_now_until == null || Date.parse(String(buddy.available_now_until)) > now;
}

/** The same rule for a query on rent_buddy_profiles. */
export function whereAvailableNow<Q>(query: Q, now: number = Date.now()): Q {
  return (query as any).eq("available_now", true).or(`available_now_until.is.null,available_now_until.gt.${new Date(now).toISOString()}`);
}

/**
 * Saves settings of a Buddy together with the switch turned on: both or neither. It is on without a time then, unless it
 * was on already: a time that is still running stays as the Buddy chose it. The dashboard sends the switch with the whole
 * page, and saving something else must not make an hour endless. `write` stores the settings and `more` on the profile.
 */
export async function switchOnAvailableNow(write: (more: { available_now?: true; available_now_until?: null }) => any): Promise<{ error: { message: string } | null }> {
  const now = new Date().toISOString();
  // Each write asks for the state that it is right for. The second round is for a switch that was turned between the two.
  for (let round = 0; round < 2; round += 1) {
    const started = await write({ available_now: true, available_now_until: null }).or(`available_now.eq.false,available_now_until.lte.${now}`).select("id");
    if (started.error || started.data?.length) return { error: started.error ?? null };
    const running = await write({}).eq("available_now", true).or(`available_now_until.is.null,available_now_until.gt.${now}`).select("id");
    if (running.error || running.data?.length) return { error: running.error ?? null };
  }
  return { error: { message: "The settings changed while they were being saved." } };
}

/** Turns back the switches whose time is over. Readers do not wait for it: it is for lists that the database puts in order. */
export async function clearEndedAvailability(db: any): Promise<void> {
  const { error } = await db.from("rent_buddy_profiles").update({ available_now: false, available_now_until: null })
    .eq("available_now", true).lte("available_now_until", new Date().toISOString());
  if (error) throw error;
}
