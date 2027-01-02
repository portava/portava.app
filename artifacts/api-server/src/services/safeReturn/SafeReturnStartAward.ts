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
/** One read names each timer and its owner in its address. More of them would come close to the 8 KB a gateway accepts. */
const PAGE = 50;
/** A pass stops after this long, before the scheduler starts the next one of this server. */
const PASS_MS = 45_000;
/** Where a pass that ran out of time stopped. The next one goes on there: starts that fail every time must not hold up the later ones. */
let goOnFrom: string | null = null;

/** Nothing is left to do for this timer. */
const SETTLED = new Set(["already_awarded", "already_earned"]);
/** The same answer for everybody: the rest of this pass would get it too. The switches are a decision, not a failure. */
const SWITCHED_OFF = new Set(["feature_disabled", "definition_inactive"]);
const FOR_EVERYBODY = new Set([...SWITCHED_OFF, "switch_unreadable", "definition_not_found", "definition_unavailable"]);
/** The person has the notice, or does not get one. */
const NO_NOTICE = new Set(["duplicate", "privacy_blocked", "switched_off"]);

export type StartAward = { settled: boolean; reason: string };
type Started = { id: string; user_id: string; timer_start_at: string };
type Stamp = { user_id: string; source_id: string | null; is_revoked: boolean };

async function rowsOf<T>(what: string, query: PromiseLike<{ data: unknown; error: unknown }>): Promise<T[]> {
  const { data, error } = await query;
  if (error || !Array.isArray(data)) throw Object.assign(new Error(`${what} could not be read`), { cause: error });
  return data as T[];
}

/**
 * Which of these timers have a stamp notice. An earlier server told people when the timer was saved, under another id.
 * The owners are named because the notices are indexed by owner: without them every look reads the whole table.
 */
async function toldOf(db: SupabaseClient, sessionIds: string[], userIds: string[]): Promise<Set<string>> {
  const rows = await rowsOf<{ source_id: string }>("the notices", db.from("notifications").select("source_id")
    .in("user_id", userIds).eq("event_type", NOTICE).eq("source_type", SOURCE).in("source_id", sessionIds));
  return new Set(rows.map((row) => row.source_id));
}

/** Awards one timer that started and tells its owner. Never throws. Safe to repeat for the same timer. */
export async function awardSafeReturnStart(db: SupabaseClient, start: { userId: string; sessionId: string }): Promise<StartAward> {
  const { userId, sessionId } = start;
  try {
    const result = await awardStamp(db, { userId, definitionSlug: "safe_return_ready", sourceType: SOURCE, sourceId: sessionId });
    const reason = result.awarded ? "awarded" : result.reason;
    // "Already awarded" is this timer's own award. Whoever made it may have stopped before the notice.
    if (result.awarded || (reason === "already_awarded" && !(await toldOf(db, [sessionId], [userId])).has(sessionId))) {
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
  const owners = [...new Set(started.map((s) => s.user_id))];
  const [stamps, told] = await Promise.all([
    rowsOf<Stamp>("the stamps", db.from("user_stamps").select("user_id, source_id, is_revoked")
      .eq("stamp_definition_id", definitionId).in("user_id", owners)),
    toldOf(db, started.map((s) => s.id), owners),
  ]);
  return started.filter((s) => {
    const own = stamps.filter((stamp) => stamp.user_id === s.user_id);
    const fromThis = own.find((stamp) => stamp.source_id === s.id);
    if (fromThis) return !fromThis.is_revoked && !told.has(s.id); // a stamp that was taken back stays taken back
    return !own.some((stamp) => !stamp.is_revoked);
  });
}

/**
 * A closed account, or one that is being deleted, gets nothing new: a deletion removes the notices early and the stamp
 * last, and in between it would look as if the notice were missing. Somebody who comes back within the day still gets it.
 * A ban or a suspension is no account_status and makes no difference here.
 */
async function isActive(db: SupabaseClient, userId: string): Promise<boolean> {
  const [account] = await rowsOf<{ account_status: string }>("the account", db.from("profiles").select("account_status").eq("id", userId).limit(1));
  return account?.account_status === "active";
}

/** One look at the last day, or at the rest of it after a pass that ran out of time. Null: it could not be done, and the next minute tries again. */
export async function finishSafeReturnStartAwards(db: SupabaseClient, now = Date.now(), passMs = PASS_MS): Promise<{ settled: number; waiting: number } | null> {
  const pass = { settled: 0, waiting: 0 }, began = Date.now(), outOfTime = () => Date.now() - began >= passMs;
  try {
    const [definition] = await rowsOf<{ id: string }>("the stamp definition",
      db.from("stamp_definitions").select("id").eq("slug", "safe_return_ready").eq("is_active", true).limit(1));
    if (!definition) return pass;
    const oldest = now - WINDOW_MS, since = goOnFrom && Date.parse(goOnFrom) > oldest ? goOnFrom : new Date(oldest).toISOString(), until = new Date(now - GRACE_MS).toISOString();
    for (let from = 0; ; from += PAGE) {
      const started = await rowsOf<Started>("the started timers", db.from("safe_return_sessions").select("id, user_id, timer_start_at")
        .gte("timer_start_at", since).lte("timer_start_at", until)
        .order("timer_start_at").order("id").range(from, from + PAGE - 1));
      for (const s of started.length > 0 ? await owed(db, definition.id, started) : []) {
        if (pass.settled + pass.waiting > 0 && outOfTime()) { goOnFrom = s.timer_start_at; return pass; }
        if (!(await isActive(db, s.user_id))) continue;
        const result = await awardSafeReturnStart(db, { userId: s.user_id, sessionId: s.id });
        pass[result.settled ? "settled" : "waiting"] += 1;
        if (FOR_EVERYBODY.has(result.reason)) return pass;
      }
      if (started.length < PAGE) { goOnFrom = null; return pass; }
      if (outOfTime()) { goOnFrom = started[started.length - 1]!.timer_start_at; return pass; }
    }
  } catch (err) {
    logger.error({ err }, "Safe Return start awards: could not look for unfinished ones");
    return null;
  }
}
