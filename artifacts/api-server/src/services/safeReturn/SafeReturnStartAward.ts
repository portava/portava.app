/**
 * The "Safety First" stamp and its notice for a started Safe Return timer.
 *
 * The first start awards right after it answers. If that process stops, or a
 * write fails, a replay returns the same receipt and schedules one scoped
 * check. The periodic scheduler also covers starts that nobody replays.
 *
 * Nothing new is stored for this. `awardStamp` is idempotent for a session and
 * inserts a stamp that is missing behind a recorded award, and the notice has
 * one fixed id for each session, so several workers can do this at once.
 */
import { setTimeout as delay } from "node:timers/promises";
import { isFlagEnabled } from "../../lib/featureFlags.js";
import type { SupabaseClient } from "@supabase/supabase-js";
import { logger as rootLogger } from "../../lib/logger.js";
import { derivedUuid } from "../memory/memoryIdentity.js";
import { NotificationRouter } from "../notifications/NotificationRouter.js";
import { NotificationService } from "../notifications/NotificationService.js";
import { awardStamp } from "../passport/StampAwardEngine.js";

const logger = rootLogger.child({ service: "SafeReturnStartAward" });

const NOTICE = "passport.stamp_earned";
const SOURCE = "safe_return";
/** The first start has this long to finish by itself. */
const GRACE_MS = 60_000;
/** Older starts are left alone: this recovers an interruption and never rewrites history. */
const WINDOW_MS = 24 * 60 * 60_000;
const PAGE = 100;

/** Answers of the award engine that need no other attempt. */
const SETTLED = new Set(["already_awarded", "already_earned", "definition_inactive"]);
/** Answers that hold for everybody: the rest of this pass would get the same one. */
const FOR_EVERYBODY = new Set(["feature_disabled", "switch_unreadable", "definition_not_found", "definition_unavailable", "definition_inactive"]);

export type StartAward = { settled: boolean; reason: string };

/** Awards one started timer and tells its owner. Safe to repeat for the same timer. */
export async function awardSafeReturnStart(db: SupabaseClient, start: { userId: string; sessionId: string }): Promise<StartAward> {
  const { userId, sessionId } = start;
  try {
    const result = await awardStamp(db, { userId, definitionSlug: "safe_return_ready", sourceType: SOURCE, sourceId: sessionId });
    const reason = result.awarded ? "awarded" : result.reason ?? "unknown";
    // "Already awarded" is this timer's own award. The worker that made it may have stopped before the notice.
    if (result.awarded || reason === "already_awarded") {
      const made = await new NotificationService(db).createDetailed({
        idempotentId: derivedUuid("portava:safe-return:start-award", sessionId),
        userId, eventType: NOTICE, sourceType: SOURCE, sourceId: sessionId, params: { location: "Safe Return" },
      });
      if (made.row) await new NotificationRouter(db).route(made.row);
      else if (made.refusal !== "duplicate" && made.refusal !== "privacy_blocked") {
        logger.warn({ sessionId, refusal: made.refusal }, "Safe Return start: the stamp is there, its notice is not");
        return { settled: false, reason: `notice_${made.refusal}` };
      }
      return { settled: true, reason };
    }
    if (!SETTLED.has(reason)) logger.warn({ sessionId, reason }, "Safe Return start: no stamp was awarded");
    return { settled: SETTLED.has(reason), reason };
  } catch (err) {
    logger.error({ err, sessionId }, "Safe Return start: the award was not finished");
    return { settled: false, reason: "threw" };
  }
}

type Started = { id: string; user_id: string };
type Stamp = { user_id: string; source_id: string | null; is_revoked: boolean };

async function rowsOf<T>(what: string, query: PromiseLike<{ data: unknown; error: unknown }>): Promise<T[]> {
  const { data, error } = await query;
  if (error || !Array.isArray(data)) throw Object.assign(new Error(`${what} could not be read`), { cause: error });
  return data as T[];
}

/** The starts on one page that have no stamp, or a stamp from this very timer without its notice. */
async function owed(db: SupabaseClient, definitionId: string, started: Started[]): Promise<Started[]> {
  const ids = started.map((s) => s.id);
  const [stamps, notices] = await Promise.all([
    rowsOf<Stamp>("the stamps", db.from("user_stamps").select("user_id, source_id, is_revoked")
      .eq("stamp_definition_id", definitionId).in("user_id", [...new Set(started.map((s) => s.user_id))])),
    rowsOf<{ source_id: string }>("the notices", db.from("notifications").select("source_id")
      .eq("event_type", NOTICE).eq("source_type", SOURCE).in("source_id", ids)),
  ]);
  const told = new Set(notices.map((n) => n.source_id));
  return started.filter((s) => {
    const own = stamps.filter((stamp) => stamp.user_id === s.user_id);
    const fromThis = own.find((stamp) => stamp.source_id === s.id);
    // A withdrawn stamp stays withdrawn.
    if (fromThis) return !fromThis.is_revoked && !told.has(s.id);
    return !own.some((stamp) => !stamp.is_revoked);
  });
}

const checking = new Set<string>();

/**
 * A replay can land on an API process with no periodic scheduler. Check only
 * this receipt after the first writer's grace period. Concurrent replays on
 * this process share the check. The award and notice keys protect other races.
 */
export async function completeSafeReturnStart(db: SupabaseClient, start: {
  userId: string; sessionId: string; startedAt: string; replayed: boolean;
}): Promise<void> {
  const { userId, sessionId } = start;
  if (!start.replayed && (await awardSafeReturnStart(db, start)).settled) return;
  const age = Date.now() - Date.parse(start.startedAt);
  if (!Number.isFinite(age) || age < -GRACE_MS || age >= WINDOW_MS || checking.has(sessionId)) return;
  checking.add(sessionId);
  try {
    // Database timestamps can include fractional milliseconds.
    await delay(Math.max(0, GRACE_MS - age) + 1, undefined, { ref: false });
    if (!await isFlagEnabled(db, "safe_return_enabled")) return;
    const now = Date.now();
    const [timer] = await rowsOf<Started>("the replayed timer", db.from("safe_return_sessions")
      .select("id, user_id").eq("id", sessionId).eq("user_id", userId)
      .gte("timer_start_at", new Date(now - WINDOW_MS).toISOString())
      .lte("timer_start_at", new Date(now - GRACE_MS).toISOString()));
    if (!timer) return;
    const [definition] = await rowsOf<{ id: string }>("the stamp definition",
      db.from("stamp_definitions").select("id").eq("slug", "safe_return_ready").eq("is_active", true).limit(1));
    if (definition && (await owed(db, definition.id, [timer])).length) {
      await awardSafeReturnStart(db, start);
    }
  } catch (err) {
    logger.warn({ err, sessionId }, "Safe Return start: could not check the timer's award");
  } finally {
    checking.delete(sessionId);
  }
}

/** One look at the recent starts. Returns null when it could not be done; the next tick tries again. */
export async function finishSafeReturnStartAwards(db: SupabaseClient, now = Date.now()): Promise<{ settled: number; waiting: number } | null> {
  const pass = { settled: 0, waiting: 0 };
  try {
    const [definition] = await rowsOf<{ id: string }>("the stamp definition",
      db.from("stamp_definitions").select("id").eq("slug", "safe_return_ready").eq("is_active", true).limit(1));
    if (!definition) return pass;
    const since = new Date(now - WINDOW_MS).toISOString(), until = new Date(now - GRACE_MS).toISOString();
    pages: for (let from = 0; ; from += PAGE) {
      const started = await rowsOf<Started>("the started timers", db.from("safe_return_sessions").select("id, user_id")
        .gte("timer_start_at", since).lte("timer_start_at", until)
        .order("timer_start_at").order("id").range(from, from + PAGE - 1));
      for (const s of started.length > 0 ? await owed(db, definition.id, started) : []) {
        const result = await awardSafeReturnStart(db, { userId: s.user_id, sessionId: s.id });
        pass[result.settled ? "settled" : "waiting"] += 1;
        if (FOR_EVERYBODY.has(result.reason)) break pages;
      }
      if (started.length < PAGE) break;
    }
    if (pass.settled || pass.waiting) logger.info(pass, "Safe Return start awards: finished what was left");
    return pass;
  } catch (err) {
    logger.error({ err }, "Safe Return start awards: could not look for unfinished ones");
    return null;
  }
}
