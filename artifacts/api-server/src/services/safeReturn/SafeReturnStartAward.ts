/**
 * The "Safety First" stamp of a Safe Return timer that runs, and its notice.
 *
 * The request that starts a timer answers first and awards afterwards. When that process stops, or a write fails, the
 * timer runs without the stamp, and a retry of the start only replays its receipt. So the scheduler looks for timers
 * of the last day that started and are still owed something.
 *
 * Nothing new is stored for this. `awardStamp` gives one award for each timer and puts back a stamp that is missing
 * behind a recorded award, and the notice has one id for each timer: two servers can do this at the same time.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { logger as rootLogger } from "../../lib/logger.js";
import { derivedUuid } from "../memory/memoryIdentity.js";
import { NotificationRouter } from "../notifications/NotificationRouter.js";
import { NotificationService } from "../notifications/NotificationService.js";
import { awardStamp } from "../passport/StampAwardEngine.js";

const logger = rootLogger.child({ service: "SafeReturnStartAward" });

const NOTICE = "passport.stamp_earned";
const SOURCE = "safe_return";
/** The request that started the timer has this long to finish by itself. */
const GRACE_MS = 60_000;
/** Earlier starts are left as they are: this finishes what was interrupted, and does not hand out stamps for the past. */
const WINDOW_MS = 24 * 60 * 60_000;
const PAGE = 100;

/** Nothing is left to do for this timer. */
const SETTLED = new Set(["already_awarded", "already_earned"]);
/** The same answer for everybody: the rest of this pass would get it too. The switches are a decision, not a failure. */
const SWITCHED_OFF = new Set(["feature_disabled", "definition_inactive"]);
const FOR_EVERYBODY = new Set([...SWITCHED_OFF, "switch_unreadable", "definition_not_found", "definition_unavailable"]);
/** The person has the notice, or does not get one. */
const NO_NOTICE = new Set(["duplicate", "privacy_blocked", "switched_off"]);

export type StartAward = { settled: boolean; reason: string };
type Started = { id: string; user_id: string };
type Stamp = { user_id: string; source_id: string | null; is_revoked: boolean };

async function rowsOf<T>(what: string, query: PromiseLike<{ data: unknown; error: unknown }>): Promise<T[]> {
  const { data, error } = await query;
  if (error || !Array.isArray(data)) throw Object.assign(new Error(`${what} could not be read`), { cause: error });
  return data as T[];
}

/** Which of these timers have a stamp notice. An earlier server told people when the timer was saved, under another id. */
async function toldOf(db: SupabaseClient, sessionIds: string[]): Promise<Set<string>> {
  const rows = await rowsOf<{ source_id: string }>("the notices", db.from("notifications").select("source_id")
    .eq("event_type", NOTICE).eq("source_type", SOURCE).in("source_id", sessionIds));
  return new Set(rows.map((row) => row.source_id));
}

/** Awards one timer that started and tells its owner. Never throws. Safe to repeat for the same timer. */
export async function awardSafeReturnStart(db: SupabaseClient, start: { userId: string; sessionId: string }): Promise<StartAward> {
  const { userId, sessionId } = start;
  try {
    const result = await awardStamp(db, { userId, definitionSlug: "safe_return_ready", sourceType: SOURCE, sourceId: sessionId });
    const reason = result.awarded ? "awarded" : result.reason;
    // "Already awarded" is this timer's own award. Whoever made it may have stopped before the notice.
    if (result.awarded || (reason === "already_awarded" && !(await toldOf(db, [sessionId])).has(sessionId))) {
      const made = await new NotificationService(db).createDetailed({
        idempotentId: derivedUuid("safe-return:start-award", sessionId),
        userId, eventType: NOTICE, sourceType: SOURCE, sourceId: sessionId, params: { location: "Safe Return" },
      });
      if (made.row) await new NotificationRouter(db).route(made.row);
      else if (!NO_NOTICE.has(made.refusal)) {
        logger.warn({ sessionId, refusal: made.refusal }, "Safe Return start: the stamp is there, its notice is not yet");
        return { settled: false, reason: `notice_${made.refusal}` };
      }
      return { settled: true, reason };
    }
    if (!SETTLED.has(reason) && !SWITCHED_OFF.has(reason)) logger.warn({ sessionId, reason }, "Safe Return start: no stamp yet");
    return { settled: SETTLED.has(reason), reason };
  } catch (err) {
    logger.error({ err, sessionId }, "Safe Return start: the award was not finished");
    return { settled: false, reason: "threw" };
  }
}

/** The timers that have no stamp, or a stamp of this very timer without its notice. */
async function owed(db: SupabaseClient, definitionId: string, started: Started[]): Promise<Started[]> {
  const [stamps, told] = await Promise.all([
    rowsOf<Stamp>("the stamps", db.from("user_stamps").select("user_id, source_id, is_revoked")
      .eq("stamp_definition_id", definitionId).in("user_id", [...new Set(started.map((s) => s.user_id))])),
    toldOf(db, started.map((s) => s.id)),
  ]);
  return started.filter((s) => {
    const own = stamps.filter((stamp) => stamp.user_id === s.user_id);
    const fromThis = own.find((stamp) => stamp.source_id === s.id);
    if (fromThis) return !fromThis.is_revoked && !told.has(s.id); // a stamp that was taken back stays taken back
    return !own.some((stamp) => !stamp.is_revoked);
  });
}

/** One look at the last day. Null: it could not be done, and the next minute tries again. */
export async function finishSafeReturnStartAwards(db: SupabaseClient, now = Date.now()): Promise<{ settled: number; waiting: number } | null> {
  const pass = { settled: 0, waiting: 0 };
  try {
    const [definition] = await rowsOf<{ id: string }>("the stamp definition",
      db.from("stamp_definitions").select("id").eq("slug", "safe_return_ready").eq("is_active", true).limit(1));
    if (!definition) return pass;
    const since = new Date(now - WINDOW_MS).toISOString(), until = new Date(now - GRACE_MS).toISOString();
    for (let from = 0; ; from += PAGE) {
      const started = await rowsOf<Started>("the started timers", db.from("safe_return_sessions").select("id, user_id")
        .gte("timer_start_at", since).lte("timer_start_at", until)
        .order("timer_start_at").order("id").range(from, from + PAGE - 1));
      for (const s of started.length > 0 ? await owed(db, definition.id, started) : []) {
        const result = await awardSafeReturnStart(db, { userId: s.user_id, sessionId: s.id });
        pass[result.settled ? "settled" : "waiting"] += 1;
        if (FOR_EVERYBODY.has(result.reason)) return pass;
      }
      if (started.length < PAGE) return pass;
    }
  } catch (err) {
    logger.error({ err }, "Safe Return start awards: could not look for unfinished ones");
    return null;
  }
}
