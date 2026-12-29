/**
 * §15.2 — the disruption state a layover is actually IN, remembered between
 * requests.
 *
 * ── THE DEFECT THIS FILE EXISTS FOR ──────────────────────────────────────────
 * `nextDisruptionState` (LayoverSafeReturnService.ts) is total, deterministic
 * and makes one guarantee the spec asks for by name: **the delay chain cannot
 * be re-entered from the cancellation chain.** Once a flight is CANCELLED, a
 * delay event leaves it CANCELLED.
 *
 * That guarantee was defeated at the only place the machine was ever called.
 * `handleEvent` reads the prior state from `ctx.disruptionStates?.[id] ?? "CONNECTION"`
 * (LayoverEventReplanner.ts:884) and NOTHING has ever populated that map —
 * `replanForWindowChange` does not pass it (LayoverReplanService.ts:967-973).
 * So every request starts from CONNECTION, and the next window edit after a
 * cancellation publishes `disruptionState: "DELAYED"`.
 *
 * A traveller whose flight is cancelled being told, by the API, that their
 * connection is merely delayed is the exact defect family §15/§16/§17 live in:
 * the server stating as fact about the traveller something it does not know.
 * The state machine was right; the memory was missing.
 *
 * ── WHY THE LEDGER, AND NOT A COLUMN ─────────────────────────────────────────
 * `layover_sessions` has no disruption column and this lane may not write a
 * migration. `layover_events` already exists, is already the §20 decision
 * ledger, is already owner-scoped, and is already cascade-deleted with the
 * session. The state is therefore an ATTRIBUTE OF A RECORDED DECISION rather
 * than a mutable field, which is the stronger shape anyway: the transition and
 * its cause are both retained.
 *
 * `layover_events.event_type` carries a closed CHECK constraint (0127:197-207,
 * widened once by 2741). `'disruption_recorded'` is NOT in it, so a row using
 * that value would be rejected by the database in production while passing
 * every in-memory double. This file therefore writes `'session_updated'` — a
 * value the constraint already accepts, and an honest description of what a
 * disruption is — and carries the disruption in `metadata.disruption`. The
 * dedicated event type is named in the report as the schema change it needs.
 *
 * ── FAIL CLOSED, TWICE ───────────────────────────────────────────────────────
 *  1. A ledger read that FAILS is not an absent history. `readDisruptionState`
 *     returns `ok:false`; callers must refuse rather than fall back to
 *     CONNECTION, because falling back is precisely the bug above with an
 *     outage as its cause instead of an omission.
 *  2. A stored value that is not one of the seven states is not CONNECTION
 *     either — it is a tree whose vocabulary has moved under the data. That is
 *     also `ok:false`, named.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { logger } from "../../lib/logger.js";
import {
  DISRUPTION_STATES,
  nextDisruptionState,
  type DisruptionEvent,
  type DisruptionState,
} from "./LayoverSafeReturnService.js";

/** Shape of `metadata.disruption`. Travels on every recorded transition. */
export const LAYOVER_DISRUPTION_LEDGER_VERSION = "2026.09.14-1";

/**
 * The `layover_events.event_type` this file writes.
 *
 * Constrained by the database, not chosen for taste — see the header. Exported
 * so the route test asserts the value the CHECK accepts rather than the value
 * this module would prefer.
 */
export const DISRUPTION_LEDGER_EVENT_TYPE = "session_updated";

/** The most disruption-carrying rows one state read returns (pass 12 C6: a page of REPORTS, filtered server-side — never of edits). */
export const DISRUPTION_LEDGER_SCAN_LIMIT = 50;

export function isDisruptionState(v: unknown): v is DisruptionState {
  return typeof v === "string" && (DISRUPTION_STATES as readonly string[]).includes(v);
}

export interface DisruptionLedgerEntry {
  ledgerVersion: string;
  state: DisruptionState;
  previousState: DisruptionState;
  event: DisruptionEvent;
  /**
   * The departure time this session's delays are measured AGAINST — set once,
   * on the first recorded transition, and carried forward unchanged.
   *
   * §15.2's machine takes the TOTAL delay against the original schedule, not
   * the delta since the last edit, so two 90-minute slips must not add up to a
   * SEVERE_DELAY. Without a baseline there is nothing to total against;
   * `layover_sessions.departure_time` has already moved by the time the second
   * slip arrives.
   */
  baselineDepartureTime: string;
  /** The departure this transition moved the session to, when it moved one. */
  departureTime: string | null;
  recordedAt: string;
}

export type DisruptionStateRead =
  | {
      ok: true;
      state: DisruptionState;
      /** The baseline to measure total delay against; null when never recorded. */
      baselineDepartureTime: string | null;
      /** `"ledger"` when a transition was found, `"default"` when none ever was. */
      source: "ledger" | "default";
      recordedAt: string | null; /** The row it was read from; null when there is none. */ rowId?: string | null;
    }
  | { ok: false; message: string };

/**
 * The disruption state this session is in, as last recorded.
 *
 * A session with no recorded transition is genuinely `CONNECTION` and says so
 * with `source: "default"` — the caller can tell "never disrupted" from
 * "recovered back to CONNECTION", which the bare state cannot.
 */
export async function readDisruptionState(
  db: SupabaseClient,
  sessionId: string,
  userId: string,
): Promise<DisruptionStateRead> {
  const { data, error, exhausted } = await readDisruptionLedgerRows(db, sessionId, userId);
  // Round 2 (layover lane A's finding): this read was ONE page of the newest DISRUPTION_LEDGER_SCAN_LIMIT
  // `session_updated` rows. Window edits write that same event type, so about 25 edits after a report pushed
  // the report out of view and the read said "nothing reported": a CONNECTION from a page boundary. Round 2 paged
  // back; pass 12 C6 filters server-side (readDisruptionLedgerRows, appended): only rows CARRYING a disruption are
  // read, newest first, in ONE read — no number of edits hides a report, and there is no page boundary to tie on;
  // a FULL page holding no disruption record is stated unknown, never CONNECTION.
  // (The scan loop below, its order and its other filters are unchanged.)

  if (error) {
    logger.warn(
      { err: error, sessionId },
      "layover disruption ledger unreadable — refusing rather than assuming CONNECTION",
    );
    return { ok: false, message: String(error.message ?? "layover_events unreadable") };
  }

  const rows = Array.isArray(data) ? data : [];
  for (const row of rows) {
    const d = (row as any)?.metadata?.disruption;
    if (!d || typeof d !== "object") continue;
    if (!isDisruptionState(d.state)) {
      // A row that CLAIMS a disruption but names a state this build does not
      // know is not an absent history and must not be skipped past: the next
      // transition would be computed from a state that is not the real one.
      return {
        ok: false,
        message: `layover_events carries an unrecognised disruption state: ${String(d.state)}`,
      };
    }
    return {
      ok: true,
      state: d.state,
      baselineDepartureTime:
        typeof d.baselineDepartureTime === "string" ? d.baselineDepartureTime : null,
      source: "ledger",
      recordedAt: (row as any)?.created_at ?? null, rowId: (row as any)?.id ?? null,
    };
  }

  if (exhausted) { logger.warn({ sessionId, rows: DISRUPTION_LEDGER_SCAN_LIMIT }, "layover disruption ledger: a full page of rows carrying a disruption, none of them a record — refusing rather than assuming CONNECTION"); return { ok: false, message: "layover disruption history holds no readable record in its newest rows; the state cannot be established" }; } return { ok: true, state: "CONNECTION", baselineDepartureTime: null, source: "default", recordedAt: null, rowId: null };
}

export type DisruptionWrite = { ok: true; entry: DisruptionLedgerEntry } | { ok: false; message: string };

/**
 * Record a transition.
 *
 * Unlike `emitLayoverEvent`, a failure here is NOT swallowed. The ledger is the
 * only memory this state has: a dropped write means the next request reads a
 * stale state and can tell a cancelled traveller they are merely delayed —
 * the defect this whole file is about, arriving by a different door.
 */
async function insertDisruption( // for a database without 4477, through recordDisruptionState at the end of this file
  db: SupabaseClient,
  input: {
    sessionId: string;
    userId: string;
    previousState: DisruptionState;
    state: DisruptionState;
    event: DisruptionEvent;
    baselineDepartureTime: string;
    departureTime?: string | null;
    nowMs: number;
    certification?: Record<string, unknown> | null;
  },
): Promise<DisruptionWrite> {
  const entry: DisruptionLedgerEntry = {
    ledgerVersion: LAYOVER_DISRUPTION_LEDGER_VERSION,
    state: input.state,
    previousState: input.previousState,
    event: input.event,
    baselineDepartureTime: input.baselineDepartureTime,
    departureTime: input.departureTime ?? null,
    recordedAt: new Date(input.nowMs).toISOString(),
  };

  const { error } = await db.from("layover_events").insert({
    session_id: input.sessionId,
    user_id: input.userId,
    event_type: DISRUPTION_LEDGER_EVENT_TYPE,
    metadata: {
      disruption: entry,
      ...(input.certification ? { certification: input.certification } : {}),
    },
  });

  if (error) {
    logger.error(
      { err: error, sessionId: input.sessionId, state: input.state },
      "layover disruption transition NOT recorded — the next read will be stale",
    );
    return { ok: false, message: String(error.message ?? "layover_events unwritable") };
  }
  return { ok: true, entry };
}

/**
 * The disruption state after a traveller moved their own flight window.
 *
 * This is the correction to `replanForWindowChange`, which cannot see prior
 * state and so always publishes a transition out of CONNECTION. Two properties
 * it has and that one does not:
 *
 *  * **The cancellation chain survives an edit.** `nextDisruptionState` returns
 *    the current state for every delay arriving in CANCELLED/REBOOKING/RECOVERY,
 *    so carrying the prior state in is all that is required — this function
 *    adds no special case of its own, which is why it cannot disagree with the
 *    machine.
 *  * **Delay is measured against the BASELINE**, not the pre-edit departure, so
 *    two 90-minute slips are a 180-minute SEVERE_DELAY rather than two DELAYEDs.
 *
 * An edit that moves the departure EARLIER against the baseline is a delay of
 * `<= 0`, which the machine reads as on-time — correct: the flight is no longer
 * late.
 */
export function disruptionAfterWindowEdit(input: {
  prior: DisruptionState;
  baselineDepartureTime: string | null;
  beforeDepartureTime: string;
  afterDepartureTime: string;
}): { state: DisruptionState; delayMinutes: number; baselineDepartureTime: string } {
  const baseline = input.baselineDepartureTime ?? input.beforeDepartureTime;
  const baselineMs = new Date(baseline).getTime();
  const afterMs = new Date(input.afterDepartureTime).getTime();
  if (!Number.isFinite(baselineMs) || !Number.isFinite(afterMs)) {
    // Unparseable times cannot produce a delay; the state stands where it was
    // rather than being reset by arithmetic on NaN.
    return { state: input.prior, delayMinutes: 0, baselineDepartureTime: baseline };
  }
  const delayMinutes = Math.round((afterMs - baselineMs) / 60_000);
  return {
    state: nextDisruptionState(input.prior, { kind: "delay", delayMinutes }),
    delayMinutes,
    baselineDepartureTime: baseline,
  };
}

/**
 * §15 L145 — "rebooking / airline / airport help becomes available".
 *
 * `offerRecoveryHelp` is a boolean, and a boolean is not help. This publishes
 * WHAT IS AND IS NOT THERE beside it, in the same `available/reason` shape
 * `LayoverDegradedService` uses, so a client cannot render a rebooking button
 * over an integration that does not exist. None of the three is built; the row
 * stays `N` and this is the honest statement of why, on the wire.
 */
export interface RecoveryPosture {
  /** TRUE in the states where recovery help is what the traveller needs. */
  recoveryNeeded: boolean;
  rebooking: { available: false; reason: "no_airline_integration" };
  airlineContact: { available: false; reason: "no_airline_directory" };
  airportHelp: { available: false; reason: "no_airport_help_directory" };
}

export function recoveryPosture(state: DisruptionState): RecoveryPosture {
  return {
    recoveryNeeded:
      state === "CANCELLED" ||
      state === "REBOOKING" ||
      state === "SEVERE_DELAY" ||
      state === "OVERNIGHT",
    rebooking: { available: false, reason: "no_airline_integration" },
    airlineContact: { available: false, reason: "no_airline_directory" },
    airportHelp: { available: false, reason: "no_airport_help_directory" },
  };
}

// ═══ Pass 12 C6: the disruption ledger is filtered server-side — one read, no paging ═══
// Round 2 paged this read (up to 40 reads of 50 `session_updated` rows for a session whose newest rows carry no report —
// on every overview load and 60 s refresh, the disruption route and the replan). The database now returns only the rows
// that carry a disruption, so the newest report is the first row whatever the number of edits since it.

/**
 * The `session_updated` rows of one session that CARRY `metadata.disruption`, newest first, in ONE read of at most
 * DISRUPTION_LEDGER_SCAN_LIMIT rows: PostgREST `metadata->disruption=not.is.null`, supabase-js
 * `.not("metadata->disruption", "is", null)` (a window edit's row has no `disruption` key; `->` yields SQL NULL then).
 * `exhausted` is a FULL page in which no row carries a disruption RECORD (an object): the newest report could lie
 * beyond it, so the caller states the state unknown, never CONNECTION. The one writer (recordDisruptionState) always
 * writes an object, so production does not reach it. A failed read is the read's error, exactly as before.
 */
async function readDisruptionLedgerRows(
  db: SupabaseClient,
  sessionId: string,
  userId: string,
): Promise<{ data: unknown[] | null; error: any; exhausted: boolean }> {
  const q: any = db
    .from("layover_events")
    .select("id, metadata, created_at, event_type")
    .eq("session_id", sessionId)
    .eq("user_id", userId)
    .eq("event_type", DISRUPTION_LEDGER_EVENT_TYPE);
  const { data, error } = await q.not("metadata->disruption", "is", null).order("created_at", { ascending: false }).limit(DISRUPTION_LEDGER_SCAN_LIMIT);
  if (error) return { data: null, error, exhausted: false };
  const rows: unknown[] = Array.isArray(data) ? data : [];
  const holdsRecord = rows.some((r: any) => r?.metadata?.disruption && typeof r.metadata.disruption === "object");
  return { data: rows, error: null, exhausted: !holdsRecord && rows.length >= DISRUPTION_LEDGER_SCAN_LIMIT };
}

// ═══ A report counts on top of the last one, not on top of the one that was read ═══

const REPORT_TRIES = 4;
type Prior = Extract<DisruptionStateRead, { ok: true }>;
type Decided = { state: DisruptionState; event: DisruptionEvent; baselineDepartureTime: string };
export type StoredReport = { written: DisruptionWrite; prior: Prior } & Decided;

const entryOf = (prior: Prior, decided: Decided, departureTime: string | null, nowMs: number): DisruptionLedgerEntry => ({
  ledgerVersion: LAYOVER_DISRUPTION_LEDGER_VERSION, state: decided.state, previousState: prior.state, event: decided.event,
  baselineDepartureTime: decided.baselineDepartureTime, departureTime, recordedAt: new Date(nowMs).toISOString(),
});

/**
 * Records what was reported. `decide` says what a report means after the one before it. When another one was stored since
 * `prior` was read, it is decided again from that one, so a delay that is stored after a cancellation leaves the flight
 * cancelled. 4477's function compares and stores in one step; a database without it is read once more right before.
 */
export async function recordDisruptionState(
  db: SupabaseClient,
  input: { sessionId: string; userId: string; departureTime: string | null; nowMs: number; certification: Record<string, unknown> },
  first: Prior,
  decide: (prior: Prior) => Decided,
): Promise<StoredReport> {
  let prior = first, decided = decide(prior);
  for (let tries = 0; tries < REPORT_TRIES; tries += 1) {
    const entry = entryOf(prior, decided, input.departureTime, input.nowMs);
    const { data, error } = await db.rpc("layover_disruption_record", {
      p_session: input.sessionId, p_user: input.userId, p_seen: prior.rowId ?? null, p_metadata: { disruption: entry, certification: input.certification },
    });
    if (!error && (data as { result?: string } | null)?.result === "recorded") return { written: { ok: true, entry }, prior, ...decided };
    if (error && !isMissingFunction(error) || !error && (data as { result?: string } | null)?.result !== "changed") {
      logger.error({ err: error, sessionId: input.sessionId, state: decided.state }, "layover disruption transition NOT recorded — the next read will be stale");
      return { written: { ok: false, message: String(error?.message ?? "layover_events unwritable") }, prior, ...decided };
    }
    const now = await readDisruptionState(db, input.sessionId, input.userId);
    if (!now.ok) return { written: { ok: false, message: now.message }, prior, ...decided };
    prior = error ? now : { ...now, rowId: String((data as { id: unknown }).id) }; decided = decide(prior);
    if (error) return { written: await insertDisruption(db, { ...input, previousState: prior.state, ...decided }), prior, ...decided };
  }
  return { written: { ok: false, message: "the reports on this layover keep changing" }, prior, ...decided };
}

/**
 * Stores a new departure together with the report of it. The original departure is the one that the layover has while it holds
 * no report, and the first report fixes it for good. So the two are stored in one step (4490): afterwards nobody can find a
 * departure that has moved without the report that says from where. When another edit or report was stored since `read` and
 * `first` were read, `decide` is asked again with what is there now.
 *
 * Null: this database has not got the function. The caller then stores the departure first and the report of it afterwards.
 */
export async function moveDepartureAndRecord(
  db: SupabaseClient,
  read: LayoverSession,
  input: { departureTime: string; boardingTime?: string | null; nowMs: number },
  first: Prior,
  decide: (prior: Prior, from: LayoverSession) => Decided & { certification: Record<string, unknown> },
): Promise<{ ok: true; session: LayoverSession | null; before: LayoverSession; refusal?: string; report?: StoredReport } | { ok: false; message: string } | null> {
  let prior = first, from = read;
  for (let tries = 0; tries < REPORT_TRIES; tries += 1) {
    const { certification, ...decided } = decide(prior, from);
    const entry = entryOf(prior, decided, input.departureTime, input.nowMs);
    const stored = await storeDepartureWithReport(db, from, prior.rowId ?? null, input, { disruption: entry, certification });
    if (!stored || !stored.ok) return stored;
    if (!stored.changed) return { ok: true, session: stored.session, before: from, report: { written: { ok: true, entry }, prior, ...decided } };
    const now = await getSession(db, read.id, read.userId);
    if (!now.ok) return now;
    if (!now.session || !["active", "returning"].includes(now.session.status)) return { ok: true, session: null, before: from };
    from = now.session;
    const refusal = layoverWindowRefusal({
      arrivalTime: from.arrivalTime, departureTime: input.departureTime, boardingTime: input.boardingTime === undefined ? from.boardingTime : input.boardingTime,
    }, Date.now());
    if (refusal) return { ok: true, session: null, before: from, refusal };
    const last = await readDisruptionState(db, read.id, read.userId);
    if (!last.ok) return last;
    prior = last;
  }
  return { ok: false, message: "this layover keeps changing" };
}
import { getSession, isMissingFunction, layoverWindowRefusal, storeDepartureWithReport, type LayoverSession } from "./LayoverSessionService.js";
