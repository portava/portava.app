/**
 * Telegraph realtime delivery — Server-Sent Events (SSE) transport.
 *
 * GET  /api/telegraph/stream   — long-lived SSE connection; pushes per-user
 *                                events from the in-memory bus (telegraphEvents).
 * POST /api/threads/:threadId/typing — typing relay (no persistence); fans out
 *                                typing.started / typing.stopped to other members.
 *
 * Auth: SSE clients (EventSource) cannot set Authorization headers, so the
 * stream accepts the bearer token either in the Authorization header OR a
 * `?token=` query param. The token is verified via Supabase Auth getUser()
 * (Auth endpoint, not PostgREST) exactly like requireUser().
 *
 * The mobile client always retains polling as a fallback, so this transport is
 * an enhancement, never a hard dependency.
 *
 * RECONNECT RESUME (§17.3)
 * ========================
 * census-telegraph T233 recorded this stream as carrying no cursor: it closed
 * at thirty minutes and the client re-authenticated from scratch, with gap
 * recovery delegated entirely to polling. It now carries one.
 *
 * WHAT IS RESUMED IS THE CONVERSATION, NOT THE EVENT LOG. The bus is in-memory
 * and lossy by design (census T369) — there is no durable event log to replay,
 * and pretending otherwise would mean inventing one. What IS durable is
 * `messages`, so a resume re-reads the rows that landed in the caller's live
 * threads while they were away and replays them as `message.created` frames
 * marked `replay: true`. Transient events — typing, presence — are NOT replayed
 * and cannot be: a typing indicator from four minutes ago is a false statement
 * about the present, not a recovered fact about the past.
 *
 * THE CURSOR IS A TIMESTAMP AND IT IS INCLUSIVE. `messages` has no sequence
 * column on this tree (census T228: `messages.sequence` exists only in
 * migration 2810, which no database has), so the cursor is expressed in
 * `created_at` coordinates — the same convention migration 2400 used for the
 * §14.3 visibility bound, and for the same reason. `created_at` is not unique,
 * so the comparison is `>=` rather than `>`: the boundary row is re-sent rather
 * than risked. A duplicate is something the client already absorbs — every
 * replayed frame carries a messageId and a `replay` marker — and a gap is
 * recoverable by nothing.
 *
 * A RESUME THAT DID NOT HAPPEN SAYS SO. `stream.resumed` is emitted on every
 * connection, whether or not a cursor was supplied and whether or not the read
 * worked, and `resumed: false` is the instruction to fall back to a full poll.
 * This matters most in the failure case: supabase-js resolves `{data: null,
 * error}` on a database error, so an unchecked read would make "nothing arrived
 * while you were away" byte-identical to "we could not look", and a client that
 * believed the first would stop polling and lose the conversation.
 */

import { Router } from "express";
import { getServiceClient } from "../lib/supabase";
import { requireUser, sendError, requireUserFromToken, getGatedUser, isAccountGateRefusal } from "../lib/http"; import { authServiceDidNotAnswer } from "../lib/accountStateGate.js"; import { tokenRunsOut } from "../lib/hotPathCache.js"; import type { SupabaseClient } from "@supabase/supabase-js";
import { logger as rootLogger } from "../lib/logger.js"; import { sessionIdFromAccessToken } from "../lib/deviceRevocation.js"; import { presentedDeviceId } from "../lib/preciseLocationDevice.js";
import {
  subscribe,
  registerTerminator, PendingStreamWrite, PRESENCE_CLASS_EVENTS,
  publishToThread,
  type TelegraphEvent,
} from "../lib/telegraphEvents";
import {
  historyBoundEnabled,
  visibleFromOf,
  withinWindow,
} from "../services/groupChatHistoryBound.js";
import { readSequenceResume, parseSequenceCursors, SEQUENCE_CURSOR_HEADER, type SequenceResume } from "../services/telegraphStreamSequenceResume.js"; // census-telegraph T233 (§71)
import { sequenceResumeEnabled, dropBlockedSenders } from "../services/telegraphReliability.js"; import { withoutBlockedSeats } from "../lib/circleSeat.js";
import { apiShutdown } from "../lib/apiShutdown.js"; import { streamDelivery, type StreamVerdict } from "../lib/streamDelivery.js";
const router = Router();

const log = rootLogger.child({ route: "telegraphStream" });

const UUID = /^[0-9a-f-]{36}$/i;

/** Heartbeat keeps proxies from closing the idle socket and detects dead peers. */
const HEARTBEAT_MS = 25_000;

/**
 * Maximum lifetime for a single SSE connection.  After this interval the
 * server sends a `reconnect` event and closes the socket so the client
 * re-authenticates.  This ensures revoked sessions (blocked user, privacy
 * change) cannot hold open an indefinite connection.
 */
const MAX_CONNECTION_AGE_MS = 30 * 60 * 1000; // 30 minutes

/**
 * How far back a resume cursor may reach.
 *
 * Beyond this the answer is a refusal rather than a truncated replay, because a
 * truncated replay is the one outcome a client cannot tell from a complete one.
 * Twenty-four hours is chosen so that a phone that spent a night offline
 * resumes; a device gone longer than that syncs from the list endpoint, which
 * is paginated and cheaper than fanning a week of history down a socket.
 */
const MAX_RESUME_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * Ceiling on replayed rows. A client that hits it is told `truncated: true` AND
 * `resumed: false` — a partial replay that reported success would leave a hole
 * the client had no reason to look for.
 */
const MAX_RESUME_MESSAGES = 200;

/** Threads scanned for a resume. A member of more is told to poll instead. */
const MAX_RESUME_THREADS = 200;

/** Why a resume did or did not close the gap. */
type ResumeReason =
  | "ok"
  | "no_cursor"
  | "cursor_invalid"
  | "cursor_too_old"
  | "read_failed"
  | "too_many_threads"
  | "truncated"
  /** §73 (V-TM B-F1): block state could not be read — nothing replayed rather than a frame across a block. */
  | "blocks_unreadable";

interface ResumeOutcome {
  resumed: boolean;
  reason: ResumeReason;
  since: string | null;
  replayed: number;
  truncated: boolean;
}

/** Parse and bound a client-supplied cursor. Returns null when unusable. */
function parseCursor(raw: unknown): { iso: string } | { bad: ResumeReason } {
  if (typeof raw !== "string" || raw.trim() === "") return { bad: "no_cursor" };
  const t = Date.parse(raw.trim());
  if (!Number.isFinite(t)) return { bad: "cursor_invalid" };
  const now = Date.now();
  // A future cursor is not "too old"; it is not a cursor this server issued, so
  // it is refused as malformed rather than clamped into something plausible.
  if (t > now + 60_000) return { bad: "cursor_invalid" };
  if (now - t > MAX_RESUME_WINDOW_MS) return { bad: "cursor_too_old" };
  return { iso: new Date(t).toISOString() };
}

/**
 * Read the messages that landed in the caller's LIVE threads at or after the
 * cursor.
 *
 * Every read here binds its error. A roster that cannot be read admits NOTHING
 * — an empty audience and an unreadable one are different facts, and only one
 * of them means "you missed nothing".
 */
async function readResume(
  sc: ReturnType<typeof getServiceClient>,
  userId: string,
  since: string,
  /** census-telegraph T233 (§71): threads the SEQUENCE replay already closed; the timestamp replay skips them. */
  exclude: ReadonlySet<string> = new Set(),
): Promise<
  | { rows: Array<Record<string, unknown>>; truncated: boolean }
  | { failed: ResumeReason }
> {
  if (!sc) return { failed: "read_failed" };

  // §14.3. The roster read is also where the caller's per-thread history bound
  // comes from, because the resume spans EVERY live thread and each one has its
  // own window. See the window comment below the message read.
  const boundOn = await historyBoundEnabled(sc);

  // Literal projections keep both the general window and the required
  // 4329 return floor visible to check:write-path-columns.
  const rosterQuery = boundOn
    ? sc.from("message_thread_members").select("thread_id, visible_from_at")
    : sc.from("message_thread_members").select("thread_id, trip_return_from_at");
  const { data: memberRows, error: memberErr } = await withoutBlockedSeats<{ data: any; error: any }>(sc, { userId }, rosterQuery
    .eq("user_id", userId)
    .is("left_at", null)
    .limit(MAX_RESUME_THREADS + 1));

  if (memberErr) {
    log.error(
      { userId, code: (memberErr as any)?.code, err: memberErr },
      "stream resume: roster read FAILED — resuming nothing and telling the client to poll",
    );
    return { failed: "read_failed" };
  }

  const roster = (memberRows ?? []) as Array<{ thread_id?: string; visible_from_at?: string | null }>;
  const threadIds = roster
    .map((r) => r.thread_id)
    .filter((t): t is string => typeof t === "string" && !exclude.has(t.toLowerCase()));

  if (threadIds.length === 0) return { rows: [], truncated: false };
  if (threadIds.length > MAX_RESUME_THREADS) return { failed: "too_many_threads" };

  const windowByThread = new Map<string, string | null>();
  for (const r of roster) {
    if (typeof r.thread_id === "string") {
      windowByThread.set(r.thread_id, visibleFromOf(r, boundOn));
    }
  }

  const { data: msgRows, error: msgErr } = await sc
    .from("messages")
    .select("id,thread_id,sender_id,msg_type,subtype,created_at")
    .in("thread_id", threadIds)
    // INCLUSIVE — see the file header. `created_at` is not unique.
    .gte("created_at", since)
    // The caller's own sends are not a gap in their conversation; their client
    // wrote them optimistically and already holds them.
    .neq("sender_id", userId)
    .order("created_at", { ascending: true })
    .limit(MAX_RESUME_MESSAGES + 1);

  if (msgErr) {
    log.error(
      { userId, code: (msgErr as any)?.code, err: msgErr },
      "stream resume: message read FAILED — resuming nothing and telling the client to poll",
    );
    return { failed: "read_failed" };
  }

  const raw = (msgRows ?? []) as Array<Record<string, unknown>>;
  // A replay is a RETRIEVAL, so §14.3 applies to it exactly as it applies to
  // GET /threads/:id/messages.
  //
  // THE CURSOR IS THE CLIENT'S, AND THE BOUND IS NOT. `since` comes back from
  // the browser as Last-Event-ID (or `?since=`), and it is only clamped to the
  // 24h window — a member added to a trip thread ten minutes ago can present a
  // cursor from yesterday and, without this filter, be replayed the frames of
  // messages sent before they were added. The frames carry no body, but they
  // carry the message id, the sender and the timestamp: that is the existence
  // and the authorship of a pre-membership message, which is the metadata half
  // of the same disclosure, and the id is a handle for every other read.
  //
  // FILTERED PER THREAD, not by one global floor: each membership row has its
  // own `visible_from_at`, and a caller with ten threads has up to ten windows.
  // An ordinary member can have a NULL window. A returned trip member
  // keeps a floor even when general history bounds are off.
  //
  // `truncated` is computed on the RAW read, not on the windowed set: the limit
  // was hit or it was not, and that fact decides whether the client is told to
  // poll. Deciding it after the filter could report a complete resume while
  // windowed rows sat beyond the limit — the one outcome the header says a
  // client cannot detect.
  const truncated = raw.length > MAX_RESUME_MESSAGES;
  // Q6 IS A NO-OP HERE, BY CONSTRUCTION, AND THAT IS THE RIGHT ANSWER. The
  // query above carries `.neq("sender_id", userId)` — a resume never replays
  // the caller's OWN sends, because their client wrote them optimistically and
  // already holds them. So the population Q6 would admit has already been
  // removed before this filter sees it, and there is nothing for the exception
  // to add. The context is passed anyway so this reads like every other call
  // and so a future edit that drops the `neq` inherits the rule rather than
  // silently losing it.
  const rows = raw.filter((r) =>
    withinWindow(
      typeof r.created_at === "string" ? r.created_at : null,
      windowByThread.get(String(r.thread_id)) ?? null,
      { senderId: typeof r.sender_id === "string" ? r.sender_id : null, viewerId: userId },
    ),
  );

  // §73 (V-TM B-F1): a replay never carries a message across a block, in either direction — the sibling
  // readers' rule (dropBlockedSenders, PR-TREL-1). This path never consulted blocks on main; it does now, and
  // an unreadable block state fails the replay closed (nothing framed, `resumed: false`) instead of guessing.
  const kept = await dropBlockedSenders(sc, userId, rows);
  if (!kept.ok) {
    log.error({ userId }, "stream resume: block state unreadable — replaying nothing rather than risking a frame across a block");
    return { failed: "blocks_unreadable" };
  }
  return { rows: kept.rows, truncated };
}

router.get("/telegraph/stream", async (req, res) => {
  res.setHeader("Cache-Control", "private, no-store"); // lib/privateByDefault.ts does not see a token in the address: from the header (preferred) or ?token= (EventSource)
  const authHeader = req.headers.authorization;
  let token: string | null = null;
  if (typeof authHeader === "string" && authHeader.startsWith("Bearer ")) {
    token = authHeader.slice(7).trim();
  } else if (typeof req.query.token === "string" && req.query.token) {
    token = req.query.token;
  }

  if (!token) {
    sendError(res, "unauthenticated", "Missing token");
    return;
  }

  const sc = getServiceClient();
  if (!sc) {
    sendError(res, "server_not_configured", "Service client not ready");
    return;
  }

  // An EventSource can only send `?token=`, so this cannot call requireUser. A bare `sc.auth.getUser` here
  // skipped the ban gate: a banned/suspended account kept a LIVE feed of its threads and history resume.
  // requireUserFromToken (lib/accountStateGate.ts) = requireUser's answers: 401 / 403 banned / 503 unreadable.
  const authUser = await requireUserFromToken(req, res, sc, token, "current"); // D32-1: a stream outlives the remembered sign-in
  if (!authUser || req.aborted || res.destroyed || res.writableEnded) return;
  const userId = authUser.id;

  // Open the SSE stream.
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "private, no-store, no-transform",
    Connection: "keep-alive",
    // Disable proxy buffering so events flush immediately.
    "X-Accel-Buffering": "no",
  });
  /**
   * One SSE frame, with an `id:` line.
   *
   * The id is the event's own timestamp, which is what makes resume work
   * WITHOUT any client change: a browser/React-Native EventSource records the
   * last id it saw and sends it back as `Last-Event-ID` on its automatic
   * reconnect, so the cursor round-trips through the transport rather than
   * through application state a client has to remember to keep.
   */
  let cleanedUp = false;
  const frame = (id: string | null, event: string, data: unknown, atOnce = false, signal = false): Promise<boolean> => {
    const wire = `${id ? `id: ${id}\n` : ""}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    if (!atOnce) return delivery.enqueue(wire, signal); // true once it is on the socket
    try { if (!closed()) res.write(wire); } catch { /* the socket is closing; the cleanup handlers will run */ }
    return Promise.resolve(true);
  };
  const closed = () => cleanedUp || res.writableEnded || res.destroyed;
  // Whatever tells of a conversation waits for an answer about the session that was asked for after it: lib/streamDelivery.ts.
  const delivery = streamDelivery({
    closed, check: () => verifyStreamSession({ client: sc, token, userId, log: req.log }), write: (wire) => { res.write(wire); }, bufferedBytes: () => res.writableLength ?? 0,
    end: (reason) => { if (reason === "refused") terminate(); else if (reason === "expired") reconnect("token_expired"); else res.end(); },
  });
  const connectedAt = new Date().toISOString();
  void frame(connectedAt, "connected", { userId, ts: connectedAt }, true); // admission was checked just now, and this tells of nothing
  const send = (evt: TelegraphEvent) => new PendingStreamWrite(frame(evt.ts ?? null, evt.type, evt, false, PRESENCE_CLASS_EVENTS.has(evt.type)));

  const unsubscribe = subscribe(userId, send);

  // A disconnect or sign-out can happen while the replay is waiting for storage.
  const heartbeat = setInterval(() => {
    try {
      res.write(`: ping ${Date.now()}\n\n`);
    } catch {
      // ignore — cleanup will handle a dead socket
    }
  }, HEARTBEAT_MS);
  heartbeat.unref?.();

  const cleanup = () => {
    if (cleanedUp) return;
    cleanedUp = true; delivery.cancel();
    clearInterval(heartbeat); stopSessionWatch();
    clearTimeout(maxAgeTimer);
    unregisterTerminator();
    unsubscribe();
  };

  /**
   * Terminator: called by terminateUserConnections() when access is revoked
   * (e.g. after a block).  Sends an access.revoked signal then closes.
   * The data payload includes `type` so the client parser can dispatch it
   * to registered listeners before the socket closes.
   */
  const terminate = () => {
    try {
      res.write(
        `event: access.revoked\ndata: ${JSON.stringify({ type: "access.revoked", code: 4403, ts: new Date().toISOString() })}\n\n`,
      );
    } catch { /* socket already gone */ }
    res.end();
  };
  const unregisterTerminator = registerTerminator(userId, terminate, { sessionId: sessionIdFromAccessToken(token), deviceId: presentedDeviceId(req.headers as unknown as Record<string, unknown>) }); // §30A.7 T401: device revocation closes THIS connection only

  /**
   * Maximum connection lifetime — forces a reconnect so the client
   * re-authenticates.  Ensures revoked sessions (block, privacy change) cannot
   * hold an SSE connection open indefinitely.
   * The data payload includes `type` so the client parser can react immediately
   * (reset failure count, reconnect with a fresh token).
   */
  const reconnect = (reason: string) => {
    try {
      res.write(
        `event: reconnect\ndata: ${JSON.stringify({ type: "reconnect", reason, ts: new Date().toISOString() })}\n\n`,
      );
    } catch { /* socket already gone */ }
    res.end();
  }; const maxAgeTimer = setTimeout(() => reconnect("max_age"), MAX_CONNECTION_AGE_MS);
  maxAgeTimer.unref?.(); const stopSessionWatch = watchStreamSession({ client: sc, token, userId, log: req.log, closed, deny: terminate, reconnect: () => reconnect("token_expired"), drop: () => { res.end(); } });
  req.on("close", cleanup);
  res.on("close", cleanup);
  res.on("finish", cleanup);
  res.on("error", cleanup);
  apiShutdown.subscription(res);
  if (res.writableEnded) return;
  try {
    // ── §17.3 resume ────────────────────────────────────────────────────────────
    // Runs BEFORE the live subscription is useful to the client but AFTER it is
    // registered, so an event arriving mid-replay is delivered rather than lost.
    // The client dedupes on messageId, which it must do anyway for the inclusive
    // cursor boundary.
    const cursor = parseCursor(
      typeof req.headers["last-event-id"] === "string" && req.headers["last-event-id"]
        ? req.headers["last-event-id"]
        : req.query.since,
    );

    // §71 (T233): per-thread SEQUENCE cursors the client acknowledged, in a header (never the URL). With
    // telegraph_sequence_resume_enabled + the kernel ON, those threads are replayed by sequence — exact, no
    // boundary duplicate, never across a block — and the timestamp replay below skips them. OFF, or no header:
    // nothing here runs and the stream is byte-identical to before.
    const seqCursors = parseSequenceCursors(req.headers[SEQUENCE_CURSOR_HEADER]);
    let seq: SequenceResume | null = null;
    if (seqCursors.size > 0 && (await sequenceResumeEnabled(sc))) {
      if (cleanedUp) return;
      seq = await readSequenceResume(sc, userId, seqCursors);
      if (cleanedUp) return;
      if (seq.ok) {
        for (const r of seq.frames) {
          frame(String(r.created_at ?? ""), "message.created", {
            type: "message.created",
            threadId: r.thread_id ?? null,
            ts: r.created_at,
            payload: { messageId: r.id, senderId: r.sender_id, msgType: r.msg_type ?? "text", subtype: r.subtype ?? null, createdAt: r.created_at, sequence: r.sequence, replay: true },
          });
        }
      }
    }
    // Threads the sequence path closed are skipped by the timestamp replay. If the sequence path REFUSED for
    // unreadable block state, the named threads are skipped too (§73, V-TM B-F1): the fallback must not serve
    // what the guard just refused. A plain read failure still falls back to the timestamp replay.
    const seqClosed: ReadonlySet<string> = seq
      ? seq.ok ? new Set(Object.keys(seq.threads)) : seq.reason === "blocks_unreadable" ? new Set(seqCursors.keys()) : new Set()
      : new Set();

    if (cleanedUp) return;
    let outcome: ResumeOutcome;
    if ("bad" in cursor) {
      outcome = { resumed: false, reason: cursor.bad, since: null, replayed: 0, truncated: false };
    } else {
      const result = await readResume(sc, userId, cursor.iso, seqClosed);
      if (cleanedUp) return;
      if ("failed" in result) {
        outcome = { resumed: false, reason: result.failed, since: cursor.iso, replayed: 0, truncated: false };
      } else {
        // `truncated` is decided by readResume on the RAW read, before the §14.3
        // window filter, so a bound that removed rows cannot turn a truncated
        // replay into a reported-complete one.
        const truncated = result.truncated;
        const rows = result.rows.slice(0, MAX_RESUME_MESSAGES);
        for (const r of rows) {
          frame(String(r.created_at ?? ""), "message.created", {
            type: "message.created",
            threadId: r.thread_id ?? null,
            ts: r.created_at ?? cursor.iso,
            payload: {
              messageId: r.id,
              senderId: r.sender_id,
              msgType: r.msg_type ?? "text",
              subtype: r.subtype ?? null,
              createdAt: r.created_at,
              // A replayed frame is labelled. A client that cannot tell a replay
              // from a live arrival will re-notify for messages the person has
              // already been notified about.
              replay: true,
            },
          });
        }
        outcome = {
          // A truncated replay is NOT a resume. Reporting success here would
          // leave a hole the client has no reason to look for.
          resumed: !truncated,
          reason: truncated ? "truncated" : "ok",
          since: cursor.iso,
          replayed: rows.length,
          truncated,
        };
      }
    }

    frame(null, "stream.resumed", { type: "stream.resumed", ...outcome, ...(seq ? { sequence: seq.ok ? { resumed: Object.values(seq.threads).every((t) => !t.hasMore), threads: seq.threads } : { resumed: false, reason: seq.reason } } : {}), ts: new Date().toISOString() }, "bad" in cursor && seqCursors.size === 0); // after a replay it queues behind the frames; without a cursor it tells of nothing
  } catch (error) {
    cleanup();
    throw error;
  }
});

/**
 * POST /api/threads/:threadId/typing
 * Body: { typing: boolean }
 * Relays a typing indicator to the other active members of the thread. Not
 * persisted — purely transient presence. Members-only.
 */
router.post("/threads/:threadId/typing", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  const { threadId } = req.params;
  if (!UUID.test(threadId)) {
    sendError(res, "invalid_payload", "Invalid thread id");
    return;
  }

  const typing = req.body?.typing === true;

  // Members-only: verify active membership before relaying.
  //
  // census-telegraph §20.7: this read discarded its error. supabase-js resolves
  // `{ data: null, error }` on a database error rather than throwing, so an
  // unreadable `message_thread_members` was indistinguishable from a genuine
  // non-member and this route answered "Not a member of this thread" — a claim
  // about the caller's own membership that no read supports, and a 403 the
  // client will not retry.
  const { data: membership, error: membershipErr } = await withoutBlockedSeats(client, { threadId, userId: user.id }, client
    .from("message_thread_members")
    .select("user_id")
    .eq("thread_id", threadId)
    .eq("user_id", user.id)
    .is("left_at", null)
    .maybeSingle());

  if (membershipErr) {
    log.error(
      { threadId, userId: user.id, message: (membershipErr as any).message },
      "typing membership read failed",
    );
    sendError(
      res,
      "degraded_unavailable",
      "We could not check your membership of this conversation just now. Please try again shortly.",
    );
    return;
  }

  if (!membership) {
    sendError(res, "forbidden", "Not a member of this thread");
    return;
  }

  // Fire-and-forget fan-out; never block the response on delivery.
  void publishToThread(
    client,
    threadId,
    {
      type: typing ? "typing.started" : "typing.stopped",
      payload: { userId: user.id },
    },
    { excludeUserId: user.id },
  );

  res.status(200).json({ ok: true, typing });
});

export default router;

const SESSION_CHECK_MS = 25_000;

/**
 * D32-1: signing out ends an open stream within one check, instead of at its
 * 30 minutes. The first check falls at a random point of the first period, so
 * that streams opened together do not ask together.
 *
 *   refused, or restricted        `deny`: access.revoked, then closed
 *   the token itself ran out      `reconnect`: the person is still signed in,
 *                                 and the app comes back with a fresh token
 *   no answer, twice in a row     `drop`: closed without a claim. One missed
 *                                 answer is allowed: admission was checked,
 *                                 and no frame passes without its own answer.
 */
export function watchStreamSession(o: {
  client: SupabaseClient; token: string; userId: string; log?: any;
  closed: () => boolean; deny: () => void; reconnect: () => void; drop: () => void;
}): () => void {
  let unanswered = 0;
  let stopped = false;
  let timer: NodeJS.Timeout;
  const schedule = (ms: number) => { timer = setTimeout(() => void checkSession(), ms); timer.unref?.(); };
  const checkSession = async () => {
    const verdict = await verifyStreamSession(o);
    if (stopped || o.closed()) return;
    if (verdict === "expired") return o.reconnect();
    if (verdict === "refused") return o.deny();
    unanswered = verdict === "ok" ? 0 : unanswered + 1;
    if (unanswered > 1) return o.drop();
    schedule(SESSION_CHECK_MS);
  };
  schedule(Math.round(SESSION_CHECK_MS * (0.2 + 0.8 * Math.random())));
  return () => { stopped = true; clearTimeout(timer); };
}

/** One question to the sign-in service and the account gate, for the watch above and for every batch of frames. */
async function verifyStreamSession(o: { client: SupabaseClient; token: string; userId: string; log?: any }): Promise<StreamVerdict> {
  if (tokenRunsOut(o.token)) return "expired";
  try {
    const { data, error } = await getGatedUser(o.client, o.token, { freshness: "current", log: o.log });
    return authServiceDidNotAnswer(error) ? "unanswered" : !error && data.user?.id === o.userId ? "ok" : "refused";
  } catch (err) {
    return isAccountGateRefusal(err) && err.status === 403 ? "refused" : "unanswered";
  }
}
