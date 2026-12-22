/**
 * The case an administrator decides when a Buddy keeps writing words like "my
 * whatsapp" in a booking's chat (the patterns and the count: routes/messaging.ts).
 *
 * Owner, 2026-12-19: the third such message alerts an administrator, who decides.
 * The Buddy is no longer suspended by the server.
 *
 * The case is a row of rent_buddy_policy_flags, the queue behind the screen "Policy
 * Flags" (Rent a Buddy administration → Safety Flags). It names the Buddy and the
 * booking on which it was opened. The messages are NOT copied into it: they are the
 * warnings in buddy_booking_events, read when the list is opened, so a message that
 * comes later is counted without changing the case.
 *
 * services/notifications/offAppCaseNotifier.ts opens the case and tells the
 * administrators; lib/adminOwnCases.ts leaves it out for an administrator who is
 * the Buddy, or who is on a booking with such a message.
 */
/** buddy_booking_events.event of one message with such words. `admin_only`, as before. */
export const OFF_APP_WARNING = "off_app_solicitation_warning";
/** rent_buddy_policy_flags.category of the case. The scanner of booking notes uses `off_app_payment`. */
export const OFF_APP_CASE = "off_app_solicitation";
/** A flag in any other status is still in somebody's hands. */
export const CLOSED_FLAG_STATUSES: readonly string[] = ["dismissed", "resolved"];

const MESSAGES_SHOWN = 20;
const AT_ONCE = 5;
type Row = Record<string, any>;

/** What the list shows about one case. A part that could not be read is null, never nought or empty. */
export interface OffAppDetails {
  buddy: { id: string; name: string | null; city: string | null; status: string; adminStatus: string } | null;
  count: number | null;
  messages: Array<{ bookingId: string; excerpt: string | null; at: string }> | null;
}

/** The messages of one case: all until now, or for a closed case those until it was closed. */
async function messagesOf(sc: any, flag: Row): Promise<Pick<OffAppDetails, "count" | "messages">> {
  let query = sc.from("buddy_booking_events").select("id, booking_id, metadata, created_at", { count: "exact" })
    .eq("event", OFF_APP_WARNING).eq("actor_user_id", flag.flagged_user_id);
  if (CLOSED_FLAG_STATUSES.includes(flag.status) && flag.resolved_at) query = query.lte("created_at", flag.resolved_at);
  const { data, error, count } = await query.order("created_at", { ascending: false }).order("id").limit(MESSAGES_SHOWN);
  if (error || !Array.isArray(data) || typeof count !== "number") throw error ?? new Error("the messages: not a counted row list");
  return { count, messages: data.map((m: Row) => ({ bookingId: m.booking_id, excerpt: m.metadata?.excerpt ?? null, at: m.created_at })) };
}

/**
 * The flags as the screen reads them. It names the columns in camelCase and the
 * database does not, so booking, person, words and time never reached it; the raw
 * columns stay beside them. An off-app case also carries `offApp`.
 */
export async function flagsForAdministrators(sc: any, log: any, flags: Row[]): Promise<Row[]> {
  const cases = flags.filter((f) => f.category === OFF_APP_CASE && f.flagged_user_id);
  const details = new Map<string, OffAppDetails>();
  if (cases.length > 0) {
    const { data: profiles, error } = await sc.from("rent_buddy_profiles").select("id, user_id, display_name, city, status, admin_status")
      .in("user_id", [...new Set(cases.map((f) => f.flagged_user_id))]);
    if (error) log?.error?.({ err: error }, "off-app cases: the Buddies could not be read — the list says so");
    const queue = [...cases];
    await Promise.all(Array.from({ length: AT_ONCE }, async () => {
      for (let flag = queue.shift(); flag; flag = queue.shift()) {
        const p = (Array.isArray(profiles) ? profiles : []).find((row: Row) => row.user_id === flag!.flagged_user_id);
        const buddy = p ? { id: p.id, name: p.display_name ?? null, city: p.city ?? null, status: p.status, adminStatus: p.admin_status } : null;
        try {
          details.set(flag.id, { buddy, ...await messagesOf(sc, flag) });
        } catch (err) {
          log?.error?.({ err, flagId: flag.id }, "off-app case: its messages could not be read — the list says so");
          details.set(flag.id, { buddy, count: null, messages: null });
        }
      }
    }));
  }
  return flags.map((f) => ({
    ...f,
    bookingId: f.booking_id ?? null, flaggedUserId: f.flagged_user_id ?? null, reporterUserId: f.reporter_user_id ?? null,
    sourceType: f.source_type, matchedTextExcerpt: f.matched_text_excerpt ?? null, adminNotes: f.admin_notes ?? null,
    resolvedAt: f.resolved_at ?? null, createdAt: f.created_at,
    ...(f.category === OFF_APP_CASE ? { offApp: details.get(f.id) ?? { buddy: null, count: null, messages: null } } : {}),
  }));
}
