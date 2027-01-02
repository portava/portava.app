import type { SupabaseClient } from "@supabase/supabase-js";
import { logger } from "../../lib/logger.js";
import { listContacts, mapSession, markContactNotified, recordMiss, type SafeReturnSession } from "./SafeReturnService.js";
import {
  alertFellShort, CHECKED_IN, notifyHost, notifyTripCrew, notifyTrustedCircle,
  sendMissedCheckIn, type AlertOutcome,
} from "./SafeReturnNotificationService.js";
import { apiShutdown } from "../../lib/apiShutdown.js";
type Audience = "traveller" | "trustedCircle" | "host" | "crew";
const skipped: AlertOutcome = { attempted: 0, delivered: 0, failed: 0, incomplete: false };

export async function acknowledgeAlert(db: SupabaseClient, session: SafeReturnSession, audience: Audience, result: AlertOutcome) {
  if (!session.lastPromptAt || alertFellShort(result)) return;
  try {
    const { error } = await db.from("safe_return_pending_alerts").delete()
      .eq("session_id", session.id).eq("missed_at", session.lastPromptAt).eq("audience", audience);
    if (error) throw error;
  } catch {
    // An uncertain acknowledgement can be repeated using the same notice ids.
    logger.error({ sessionId: session.id, audience }, "Safe Return alert acknowledgement unconfirmed");
  }
}

export async function deliverAudience(db: SupabaseClient, session: SafeReturnSession, audience: Audience, circleEnabled: boolean): Promise<AlertOutcome> {
  switch (audience) {
    case "traveller": return sendMissedCheckIn(db, session);
    case "host": return session.escalationLevel >= 3 ? notifyHost(db, session) : skipped;
    case "crew": return session.escalationLevel >= 3 ? notifyTripCrew(db, session) : skipped;
    case "trustedCircle": {
      if (!circleEnabled || session.escalationLevel < 1 || !session.trustedCircleEnabled) return skipped;
      const read = await listContacts(db, session.id, session.userId);
      const contacts = read.ok ? read.value : [];
      const outcome = await notifyTrustedCircle(db, session, contacts, !read.ok);
      if (!alertFellShort(outcome) && outcome.reason !== CHECKED_IN.reason) {
        const stamps = await Promise.all(contacts.filter(c => c.contactMethod === "in_app" && c.contactUserId)
          .map(c => markContactNotified(db, c.id)));
        if (stamps.some(s => !s.ok)) logger.error({ sessionId: session.id }, "Safe Return contact stamp incomplete");
      }
      return outcome;
    }
    default: throw new Error("Unknown Safe Return audience");
  }
}

/** How many sessions are alerted at the same time. One whose reads fail or hang waits for a second or more, and the others must not wait with it. */
const SESSIONS_AT_ONCE = 10;
/** Starts the work in the order given. `work` handles its own errors. */
export async function severalAtOnce<T>(items: Iterable<T>, work: (item: T) => Promise<void>): Promise<void> {
  const next = [...items].values();
  await Promise.all(Array.from({ length: SESSIONS_AT_ONCE }, async () => { for (const item of next) await work(item); }));
}

// A worker that loses an UPDATE response can retry after the lease expires.
// An old acknowledgement cannot retire the next miss of an extended timer.
export async function resumeMissedAlerts(db: SupabaseClient, circleEnabled: boolean, now = Date.now()) {
  try {
    const { data, error } = await db.from("safe_return_pending_alerts").select("session_id,missed_at,audience,attempt")
      .lte("retry_at", new Date(now).toISOString()).order("retry_at").limit(50);
    if (error || !Array.isArray(data)) throw error;
    const jobsOf = new Map<string, typeof data>(); // one session's alerts stay one after another, in their order
    for (const job of data) jobsOf.set(job.session_id, [...(jobsOf.get(job.session_id) ?? []), job]);
    await severalAtOnce(jobsOf.values(), async (jobs) => { for (const job of jobs) {
      if (apiShutdown.stopping()) return;
      try {
        const claim = await db.from("safe_return_pending_alerts").update({
          attempt: job.attempt + 1, retry_at: new Date(now + 60_000).toISOString(),
        }).eq("session_id", job.session_id).eq("missed_at", job.missed_at)
          .eq("audience", job.audience).eq("attempt", job.attempt).select("session_id").maybeSingle();
        if (claim.error) throw claim.error;
        if (!claim.data) continue;
        const current = await db.from("safe_return_sessions").select("*").eq("id", job.session_id)
          .eq("status", "missed").eq("last_prompt_at", job.missed_at).maybeSingle();
        if (current.error) throw current.error;
        if (!current.data) continue;
        const session = mapSession(current.data);
        const outcome = await deliverAudience(db, session, job.audience, circleEnabled);
        // Every miss owes the traveller an alert. The process that stored the miss may have ended before it wrote the history.
        const recorded = job.audience !== "traveller" || await recordMiss(db, session);
        if (recorded) await acknowledgeAlert(db, session, job.audience, outcome);
        if (!recorded || alertFellShort(outcome)) throw new Error("Alert incomplete");
      } catch {
        logger.error({ sessionId: job.session_id, audience: job.audience }, "Safe Return retry incomplete");
      }
    } });
  } catch {
    logger.error("Safe Return pending alerts unreadable this tick");
  }
}

export async function deliverMissedAlerts(db: SupabaseClient, session: SafeReturnSession, circleEnabled: boolean) {
  const outcomes: Record<string, AlertOutcome> = {};
  const groups: Audience[] = ["traveller"];
  if (session.escalationLevel >= 1 && circleEnabled) groups.push("trustedCircle");
  // An explicit off decision must also retire the pending circle work.
  if (!circleEnabled && session.trustedCircleEnabled && session.escalationLevel >= 1)
    await acknowledgeAlert(db, session, "trustedCircle", skipped);
  if (session.escalationLevel >= 3) groups.push("host", "crew");
  for (const audience of groups) {
    try {
      const result = await deliverAudience(db, session, audience, circleEnabled);
      outcomes[audience] = result;
      await acknowledgeAlert(db, session, audience, result);
    } catch {
      outcomes[audience] = { attempted: 0, delivered: 0, failed: 0, incomplete: true };
      logger.error({ sessionId: session.id, audience }, "Safe Return delivery interrupted");
    }
  }
  return outcomes;
}
