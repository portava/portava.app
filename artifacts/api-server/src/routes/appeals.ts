/**
 * Appeals router — moderation appeal queue
 *
 * POST   /api/appeals              — user submits an appeal
 * GET    /api/appeals/me           — user's own appeal history (paginated)
 * GET    /api/appeals              — admin: full queue with state filter; GET /api/appeals/:id/evidence and /photos open photos (foot of file)
 * PATCH  /api/appeals/:id          — admin: update state (approved/denied) + resolution_note
 *
 * On PATCH approved: calls resolveAppeal() to run the reversal action and sends
 * a notification to the appellant.
 */

import { insertInAppNotice } from "../services/notifications/insertInAppNotice.js"; import { sentences } from "../i18n/format.js"; import { refusalInLanguage } from "../i18n/errors/failureAnswers.js"; import { noticeLocale, ownWords } from "../services/notifications/noticeLanguage.js"; import { tr, type MessageKey } from "../i18n/index.js";
import { Router } from "express";
import { asyncHandler } from "../lib/asyncHandler.js";
import { z } from "zod";
import { requireUser, sendError } from "../lib/http.js";
import { getServiceClient } from "../lib/supabase.js";
import { isUuid } from "../lib/followDecisions.js"; import { isStoredMediaRef } from "../lib/storedMediaRef.js"; import { namesAnotherPersonsFile, OTHER_PERSONS_FILE_REFUSAL } from "../lib/mediaPathOwnership.js"; import { evidenceOf, isWebLink, openAppealedPhotos, openAppealPhoto } from "../lib/appealEvidence.js"; import { readAppealSubjects } from "../lib/appealSubject.js"; import { accessReason, logAdminAccess } from "../lib/adminAudit.js";
import { resolveAppeal, isDeferred, NOTHING_TAKEN_BACK } from "../services/appeals/resolveAppeal.js";
import { listPendingRestorations } from "../services/appeals/pendingRestorations.js";

import { requireAdmin } from "../lib/requireAdmin.js"; import { refusedOwnGeneralReview, refusedOwnHostingRestriction } from "../lib/adminOwnCases.js";

const router = Router();

/**
 * What the appellant is told when the appeal is upheld but the restoration did
 * not happen. It must never be omitted from a deferred approval — "your appeal
 * was approved" alone reads as "you have your trip back".
 */
const RESTORATION_PENDING_SENTENCE: MessageKey =
  "notifications.appealPendingByHand";

/** Where an admin can see every restoration an approved appeal still owes. */
const RESTORATION_QUEUE_PATH = "/api/appeals/restorations/pending";

// ── POST /api/appeals ─────────────────────────────────────────────────────────

const CreateAppealSchema = z.object({
  targetType:  z.enum([
    "post",
    "memory",
    "highlight",
    "account_warning",
    "trust_score_event",
    "no_show",
    "event",
    "event_membership",
    "trip",
    "trip_membership",
    "review", "trust_restriction", // 3933 (lane B wave 3): the person's own ACTIVE Trust restriction; checked below
  ]),
  targetId:    z.string().uuid(),
  reason:      z.string().min(10).max(3000),
  evidenceUrl: z.string().refine((v) => isStoredMediaRef(v) || isWebLink(v), "The evidence link must be a full web address, beginning with https.").optional(), // what POST /media/upload answers is a bare post-media/<path>: z.url() refused it, and the whole appeal with it
});

router.post("/appeals", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;

  const parsed = CreateAppealSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues.map((i) => i.message).join("; "));
    return;
  }

  const { targetType, targetId, reason, evidenceUrl } = parsed.data; if (namesAnotherPersonsFile(evidenceUrl, auth.user.id)) { sendError(res, "invalid_payload", OTHER_PERSONS_FILE_REFUSAL); return; }
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; } if (targetType === "trust_restriction" && !await requireOwnActiveRestriction(sc, auth.user.id, targetId, req, res)) return; // foot of file

  const { data: appeal, error } = await sc
    .from("appeals")
    .insert({
      appellant_id:  auth.user.id,
      target_type:   targetType,
      target_id:     targetId,
      reason,
      evidence_url:  evidenceUrl ?? null,
      state:         "submitted",
      updated_at:    new Date().toISOString(),
    })
    .select("id, target_type, target_id, state, created_at")
    .single();

  if (error) {
    if (error.code === "23505") {
      sendError(res, "appeal_already_active", "An active appeal already exists for this target");
    } else if (error.code === "22P02" && targetType === "trust_restriction") { res.status(503).json({ error: "appeal_target_unavailable", message: "Appealing a restriction isn't available yet. Please try again later." }); /* 3933 not applied: never db_error, never filed as another target */ } else {
      req.log.error({ err: error }, "create appeal");
      sendError(res, "db_error", error.message);
    }
    return;
  }

  res.status(201).json({
    id:         (appeal as any).id,
    targetType: (appeal as any).target_type,
    targetId:   (appeal as any).target_id,
    state:      (appeal as any).state,
    createdAt:  (appeal as any).created_at,
  });
}));

// ── GET /api/appeals/me ───────────────────────────────────────────────────────

router.get("/appeals/me", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const page  = Math.max(1, parseInt((req.query.page as string) ?? "1"));
  const limit = Math.min(50, Math.max(1, parseInt((req.query.limit as string) ?? "20")));
  const offset = (page - 1) * limit;

  const { data, error } = await sc
    .from("appeals")
    .select("id, target_type, target_id, reason, evidence_url, state, resolution_note, created_at, updated_at")
    .eq("appellant_id", auth.user.id)
    .order("created_at", { ascending: false })
    .range(offset, offset + limit - 1);

  if (error) { req.log.error({ err: error }, "get my appeals"); sendError(res, "db_error", error.message); return; }

  res.json({
    appeals: ((data as any[]) ?? []).map((a: any) => ({
      id:             a.id,
      targetType:     a.target_type,
      targetId:       a.target_id,
      reason:         a.reason,
      evidenceUrl:    a.evidence_url ?? null,
      state:          a.state,
      resolutionNote: a.resolution_note ?? null,
      createdAt:      a.created_at,
      updatedAt:      a.updated_at,
    })),
    page,
    limit,
  });
}));

// ── GET /api/appeals/restorations/pending ─────────────────────────────────────
// Admin-only — the restorations an APPROVED appeal owes and the database does
// not show.
//
// This is the operator surface for `restore_requires_policy`. Before it, a
// deferred restoration existed only as a `req.log.error` line at the moment the
// appeal was approved: nobody could ask "what are we still holding?" and get an
// answer, so the debt was real, unbounded and invisible. Being unable to
// perform the restoration is a decision; being unable to SEE the ones we owe is
// just a missing endpoint.
//
// Declared before GET /api/appeals so no future `/appeals/:something` route can
// swallow it.
router.get("/appeals/restorations/pending", asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc } = admin;

  const page   = Math.max(1, parseInt((req.query.page as string) ?? "1"));
  const limit  = Math.min(200, Math.max(1, parseInt((req.query.limit as string) ?? "50")));
  const offset = (page - 1) * limit;

  const result = await listPendingRestorations(sc, { limit, offset });

  // A failed read is NOT an empty queue. Returning `pending: []` here would tell
  // an operator that nothing is owed, which is the same lie one layer up as the
  // appeal that reported a restoration it never performed.
  if (!result.ok) {
    req.log.error({ reason: result.reason }, "pending restoration queue read failed");
    sendError(res, "db_error", result.reason);
    return;
  }

  const rows = result.pending.map((p) => ({ id: p.appealId, appellant_id: p.appellantId, target_type: p.targetType, target_id: p.targetId })), people = await readAppellantProfiles(sc, rows); if (!people) { sendError(res, "db_error", "Appellant profiles could not be read"); return; } const subjects = await readAppealSubjects(req, res, sc, admin.userId, rows); if (!subjects) return; res.json({
    pending: result.pending.map((p) => ({ ...p, appellant: { handle: people.get(p.appellantId)?.handle ?? null, displayName: people.get(p.appellantId)?.display_name ?? null }, ...subjects.get(p.appealId)! })),
    page,
    limit,
    // `scanned` larger than `pending.length` is the honest statement that the
    // rest of the page was checked and found already restored.
    scanned: result.scanned,
  });
}));

// ── GET /api/appeals ──────────────────────────────────────────────────────────
// Admin-only — full queue with optional state filter

router.get("/appeals", asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc } = admin;

  const page  = Math.max(1, parseInt((req.query.page as string) ?? "1"));
  const limit = Math.min(100, Math.max(1, parseInt((req.query.limit as string) ?? "50")));
  const offset = (page - 1) * limit;
  const stateFilter = req.query.state as string | undefined;

  const VALID_STATES = ["submitted", "under_review", "approved", "denied"];

  let q = sc
    .from("appeals")
    .select("id, appellant_id, target_type, target_id, reason, evidence_url, state, moderator_id, resolution_note, created_at, updated_at", { count: "exact" }) // census-trust wave 5: no `profiles!appellant_id(...)` embed — appeals.appellant_id keys auth.users, not profiles (PGRST200); see readAppellantProfiles
    .order("created_at", { ascending: true }).order("id", { ascending: true });

  if (stateFilter && VALID_STATES.includes(stateFilter)) {
    q = q.eq("state", stateFilter);
  }

  q = q.range(offset, offset + limit - 1);

  const { data, error, count } = await q;
  if (error) { req.log.error({ err: error }, "admin get appeals"); sendError(res, "db_error", error.message); return; }
  const appellants = await readAppellantProfiles(sc, (data as any[]) ?? []); if (!appellants) { req.log.error("admin get appeals: appellant profiles unreadable"); sendError(res, "db_error", "Appellant profiles could not be read"); return; } const subjects = await readAppealSubjects(req, res, sc, admin.userId, (data as any[]) ?? []); if (!subjects) return; // census-trust wave 5: step two, one batched profiles read
  res.json({
    appeals: ((data as any[]) ?? []).map((a: any) => ({
      id:             a.id,
      appellantId:    a.appellant_id,
      appellant: {
        handle:      appellants.get(a.appellant_id)?.handle ?? null,
        displayName: appellants.get(a.appellant_id)?.display_name ?? null,
        avatarUrl:   appellants.get(a.appellant_id)?.avatar_url ?? null,
      },
      targetType:     a.target_type, ...subjects.get(a.id)!, // about: what it is about; closed: why this administrator does not decide it
      targetId:       a.target_id,
      reason:         a.reason,
      evidence:       evidenceOf(a.evidence_url), // a link, or that there is a photo: the photo itself is asked for by itself
      state:          a.state,
      moderatorId:    a.moderator_id ?? null,
      resolutionNote: a.resolution_note ?? null,
      createdAt:      a.created_at,
      updatedAt:      a.updated_at,
    })),
    page, total: count ?? null,
    limit,
  });
}));

// ── PATCH /api/appeals/:id ────────────────────────────────────────────────────
// Admin-only — transition state + add resolution note

const UpdateAppealSchema = z.object({
  state:          z.enum(["under_review", "approved", "denied"]),
  resolutionNote: z.string().max(2000).optional(),
});

router.patch("/appeals/:id", asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { userId: adminId, sc } = admin;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid appeal id"); return; }

  const parsed = UpdateAppealSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues.map((i) => i.message).join("; "));
    return;
  }

  const { state, resolutionNote } = parsed.data;

  // Fetch current appeal
  const { data: appeal, error: fetchErr } = await sc
    .from("appeals")
    .select("id, appellant_id, target_type, target_id, state, resolution_note, created_at")
    .eq("id", id)
    .maybeSingle();

  if (fetchErr) { req.log.error({ err: fetchErr }, "patch appeal: read"); sendError(res, "degraded_unavailable", "This appeal could not be read right now, so nothing was changed. Please try again."); return; } if (!appeal) { sendError(res, "not_found", "Appeal not found"); return; }
  if (await refusedOwnAppeal(req, res, sc, adminId, appeal)) return;

  const current = (appeal as any).state as string;

  // Enforce strict state machine: submitted → under_review → approved | denied
  // Terminal states (approved, denied) cannot be reopened or re-resolved.
  const ALLOWED: Record<string, string[]> = {
    submitted:    ["under_review"],
    under_review: ["approved", "denied"],
    approved:     [],
    denied:       [],
  };
  const allowed = ALLOWED[current] ?? [];
  if (!allowed.includes(state)) {
    const hint = allowed.length > 0 ? `Allowed next states: ${allowed.join(", ")}` : "This appeal is in a terminal state";
    sendError(res, "invalid_state_transition", `Cannot transition from '${current}' to '${state}'. ${hint}`);
    return;
  }

  const now = new Date().toISOString();

  // ── Reversal on approval — run BEFORE committing the state ────────────────
  // resolveAppeal returns { ok:false, action:'noop', reason } when the reversal
  // cannot be applied (wrong owner scope, DB error, or unknown target_type).
  // 'approved' is a terminal state that the state machine can never re-drive,
  // so committing it first and only then discovering the reversal failed would
  // leave the content moderated while the appellant is told it was restored.
  // Gate the state write on a successful reversal: if it fails, hold the appeal
  // in its current state and surface an error instead.
  let reversal: Awaited<ReturnType<typeof resolveAppeal>> | null = null;
  let restorationDeferred = false;
  if (state === "approved") {
    reversal = await resolveAppeal(sc, {
      id:              (appeal as any).id,
      appellant_id:    (appeal as any).appellant_id,
      target_type:     (appeal as any).target_type,
      target_id:       (appeal as any).target_id,
      resolution_note: resolutionNote ?? null, moderator_id: adminId, created_at: (appeal as any).created_at,
    });

    req.log.info({ appealId: id, reversal }, "appeal reversal");

    // ── Restoration owed, appeal still resolves ───────────────────────────
    // A DEFERRED reversal is not a failure of the appeal: the appeal is upheld
    // and must be allowed to reach its terminal state (holding it under_review
    // forever is not "truthful", it is a queue that can never be closed). What
    // failed is the RESTORATION, and that must not be dressed up as a success:
    // the action recorded is `restore_requires_policy`, the appellant is NOT
    // told the action was reversed, and an operator gets the ids they need to
    // do it by hand.
    if (isDeferred(reversal)) {
      req.log.error(
        {
          appealId:    id,
          action:      reversal.action,
          reason:      reversal.reason,
          targetType:  (appeal as any).target_type,
          targetId:    (appeal as any).target_id,
          appellantId: (appeal as any).appellant_id,
          evidence:    reversal.evidence,
        },
        "appeal approved but the restoration did NOT happen — manual restoration required",
      );
      restorationDeferred = true;
    } else if (!reversal.ok) {
      // Do NOT commit 'approved' and do NOT notify the appellant that the
      // action was reversed. Leave the appeal in under_review so a moderator
      // can retry once the underlying cause is fixed.
      req.log.error(
        { appealId: id, reason: reversal.reason, targetType: (appeal as any).target_type },
        "appeal reversal failed — holding under_review, not approving",
      );
      sendError(
        res,
        "reversal_failed",
        `The moderated action could not be reversed (${reversal.reason}). The appeal remains under review.`,
      );
      return;
    }
  }

  const { data: updated, error: updateErr } = await sc
    .from("appeals")
    .update({
      state,
      moderator_id:    adminId,
      resolution_note: resolutionNote ?? (appeal as any).resolution_note ?? null,
      updated_at:      now,
    })
    .eq("id", id).eq("state", current) // two administrators at once: the second one changes nothing
    .select("id, state, resolution_note, updated_at")
    .maybeSingle();

  if (updateErr) { req.log.error({ err: updateErr }, "patch appeal"); sendError(res, "db_error", updateErr.message); return; } if (!updated) { decidedMeanwhile(req, res, id, reversal); return; }

  // ── Notify on approval (reversal already succeeded above) ─────────────────

  // ── THE APPELLANT'S ONLY NOTICE, WRITTEN INTO A VOID ──────────────────────
  // Both notification inserts below were `.then(() => {}).catch(() => {})`.
  // supabase-js RESOLVES on a database error, so the `.catch` was dead code for
  // the failure that actually happens, and the `.then(() => {})` threw away the
  // `{ error }` that WAS delivered. The result: the one message telling a person
  // their appeal was approved (and, when restoration is deferred, that their
  // content still has to be restored by hand) or denied could fail to write with
  // no log line, no response field, and no exception -- while the moderator's
  // response said the appeal was resolved.
  //
  // Direction unchanged and deliberately so: the appeal state transition is
  // already committed above and a notification failure must not undo or block
  // it. NOTHING here touches what "approved" does or what gets restored -- that
  // is a separate, open decision (APPEAL_RESTORE_SEMANTICS) and this change does
  // not enter it. The only thing that changes is that a failure to notify is now
  // observed, logged at ERROR, and reported to the moderator in `notified`, so
  // "the appellant was told" stops being an assumption.
  let notified: boolean | undefined = undefined; const nothingTakenBack = reversal?.ok ? NOTHING_TAKEN_BACK[reversal.action] : undefined; const restored = !restorationDeferred && nothingTakenBack === undefined; // an upheld appeal is not a reversal: some approvals take nothing back, and neither the person nor the administrator is told that they did

  if (state === "approved") {
    const l = await noticeLocale(sc, (appeal as any).appellant_id), approved = tr(l, "notifications.appealApprovedBody"), note = resolutionNote ? ownWords(l, resolutionNote) : null; // Notify appellant, in their language; the moderator's note stays as it was written
    const { error: notifyErr } = await insertInAppNotice(sc, {
      user_id:           (appeal as any).appellant_id,
      actor_id:          adminId,
      event_type:        "appeal.approved",
      category:          "admin",
      title:             tr(l, "notifications.appealApprovedTitle"),
      // A deferred restoration ALWAYS says so, note or no note. The previous
      // wording dropped the "still needs to be restored" sentence the moment a
      // moderator supplied a resolution note — so the appellant most likely to
      // be reassured by a personal note was the one who never learned the
      // removal had not actually been undone.
      body:              restorationDeferred
        ? sentences(l, [approved, ...(note ? [note] : []), tr(l, pendingOf(reversal) ? "notifications.appealPendingCrewFull" : (reversal as { appellantMessageKey?: MessageKey }).appellantMessageKey ?? RESTORATION_PENDING_SENTENCE)])
        : nothingTakenBack ? sentences(l, [approved, ...(note ? [note] : []), tr(l, nothingTakenBack)]) : (note
            ? sentences(l, [approved, note, ...(reversal!.action === "event_visibility_restored_state_kept" ? [tr(l, "notifications.appealEventVisible")] : [])])
            : tr(l, reversal!.action === "event_visibility_restored_state_kept" ? "notifications.appealApprovedBodyVisible" : "notifications.appealApprovedBodyReversed")), // a KEPT state (wave 5): the hide was reversed, the event's own state stands, so it is not "the action has been reversed"
      action_url:        "/appeals",
      metadata: {
        appealId:       id,
        targetType:     (appeal as any).target_type,
        resolutionNote: resolutionNote ?? null,
        reversalAction: reversal!.action, ...((reversal as any).stateKept ? { stateKept: (reversal as any).stateKept } : {}),
        // Explicit, so an audit reader never has to infer restoration from the
        // appeal reaching 'approved'.
        restored,
        ...(restorationDeferred ? { restorationPending: (reversal as any).reason, restorationPendingCode: pendingOf(reversal)?.code ?? null } : {}),
      },
    });
    notified = !notifyErr;
    if (notifyErr) {
      req.log?.error?.(
        { err: notifyErr, appealId: id, appellantId: (appeal as any).appellant_id, restorationDeferred },
        "appeal APPROVED but the appellant was NOT notified — " +
          (restorationDeferred
            ? "they have not been told the restoration is still outstanding"
            : "they have not been told what came of it"),
      );
    }
  }

  if (state === "denied") {
    const l = await noticeLocale(sc, (appeal as any).appellant_id); // Notify appellant of denial
    const { error: notifyErr } = await insertInAppNotice(sc, {
      user_id:           (appeal as any).appellant_id,
      actor_id:          adminId,
      event_type:        "appeal.denied",
      category:          "admin",
      title:             tr(l, "notifications.appealDeniedTitle"),
      body:              resolutionNote
        ? tr(l, "notifications.appealDeniedBodyNote", { note: resolutionNote })
        : tr(l, "notifications.appealDeniedBody"),
      action_url:        "/appeals",
      metadata: {
        appealId:       id,
        targetType:     (appeal as any).target_type,
        resolutionNote: resolutionNote ?? null,
      },
    });
    notified = !notifyErr;
    if (notifyErr) {
      req.log?.error?.(
        { err: notifyErr, appealId: id, appellantId: (appeal as any).appellant_id },
        "appeal DENIED but the appellant was NOT notified — they do not know the outcome",
      );
    }
  }

  res.json({
    id:             (updated as any).id,
    state:          (updated as any).state,
    resolutionNote: (updated as any).resolution_note ?? null,
    updatedAt:      (updated as any).updated_at,
    ...(notified === undefined ? {} : { notified }),
    ...(reversal
      ? {
          reversalAction: reversal.action,
          // The admin who approved must see, in the response to their own
          // request, that the restoration is still owed. `restored: false` without restorationRequired owes nothing (reversalAction says why).
          restored,
          ...(restorationDeferred
            ? {
                restorationRequired: (reversal as any).reason,
                // Point the admin who just approved it at the queue, so the
                // owed restoration is something they can go and look at rather
                // than a sentence that scrolls past once.
                restorationQueue:    RESTORATION_QUEUE_PATH, ...(pendingOf(reversal) ? { restorationPending: pendingOf(reversal) } : {}), ...((appeal as any).target_type === "event" ? { restorationClose: wayToClose(id), laterDecision: (reversal as { laterDecision?: unknown }).laterDecision ?? null } : {}), // crew full: code, message, retry path; event: nothing recorded could be reversed, so it can be closed
              }
            : {}),
        }
      : {}),
  });
}));

// ── Trust restrictions: what is restricted, for how long, and how to appeal (lane B wave 3, 3933) ──
// Appended at the foot so every cited line above keeps its number.
//
// OD-TRUST-4: "Show the user what is restricted, the reason at an appropriate
// level of detail, duration or review timing, and a clear appeal path."
// Lead ruling D-24: the sentence the person is shown names everything the
// restriction stops (services/trust/TrustPrivacyGuard.ts restrictionSentence).
// The moderator's free-text reason is NOT sent: it may name a reporter (the
// same rule TV-4b's 403 follows, `why: { shared: false }`).

const RESTRICTION_TYPES = new Set<string>(["hosting", "private_plan_access", "messaging", "location_plan_join"]);

/**
 * The caller's ACTIVE restrictions: not lifted, not expired. A failed read is `null`, never an empty list.
 * services/trust owns trust_restrictions (check:trust-table-ownership): its subject seam selects no `reason`.
 */
async function readOwnActiveRestrictions(sc: SupabaseClient, userId: string): Promise<OwnActiveRestrictionRow[] | null> {
  const read = await listOwnActiveRestrictions(sc, userId);
  return read.state === "ok" ? read.rows : null;
}

/**
 * POST /api/appeals with targetType `trust_restriction`: the target must be the
 * appellant's OWN restriction and still active. Writes the refusal and answers
 * false otherwise. An unreadable table is a 503, not a "not found".
 */
async function requireOwnActiveRestriction(sc: SupabaseClient, userId: string, restrictionId: string, req: Request, res: Response): Promise<boolean> {
  const rows = await readOwnActiveRestrictions(sc, userId);
  if (rows === null) {
    req.log.error({ userId }, "appeal: trust_restrictions unreadable");
    sendError(res, "degraded_unavailable", "We couldn't check that restriction right now. Please try again shortly.");
    return false;
  }
  if (!rows.some((r) => r.id === restrictionId)) {
    sendError(res, "not_found", "There is no active restriction on your account with that id.");
    return false;
  }
  return true;
}

/**
 * GET /api/appeals/me/restrictions — the caller's active Trust restrictions,
 * each with the sentence that names what it stops, when it ends, and the appeal
 * path. An unreadable table answers 503: "no restrictions" is a claim this
 * route may only make from a successful read.
 */
router.get("/appeals/me/restrictions", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }
  const rows = await readOwnActiveRestrictions(sc, auth.user.id);
  if (rows === null) {
    req.log.error({ userId: auth.user.id }, "GET /appeals/me/restrictions: trust_restrictions unreadable");
    sendError(res, "degraded_unavailable", "We couldn't load your restrictions right now. Please try again shortly.");
    return;
  }
  res.json({
    restrictions: rows
      .filter((r) => RESTRICTION_TYPES.has(r.restriction_type))
      .map((r) => ({
        id:      r.id,
        type:    r.restriction_type,
        summary: refusalInLanguage(req, restrictionSentence(r.restriction_type as RestrictionType)),
        since:   r.created_at,
        until:   r.expires_at, // null: until it is reviewed or lifted
        why:     { shared: false },
        appeal:  { method: "POST", path: "/api/appeals", targetType: "trust_restriction", targetId: r.id },
      })),
  });
}));

// ── POST /api/appeals/:id/restoration/retry ───────────────────────────────────
// Admin-only. The operator retry path the owner ruled on 2026-10-12 for PR #691:
// "An upheld appeal does not override the crew cap or displace another member.
//  Keep restoration pending with a clear explanation and an operator retry path."
//
// It re-attempts the restoration an UPHELD trip_membership appeal still owes
// (listed in GET /api/appeals/restorations/pending with this path). It does not
// re-decide the appeal and never writes trip_members itself: it re-runs
// resolveAppeal's whole trip_membership path with the retrying admin as the
// kernel actor — the admin check, the removal ledger, the plan, the
// trip_kernel_enabled flag, and ADMIN_RESTORE_PARTICIPANT under the same appeal
// key, which re-checks the cap and the ledger and, with 3979 absent, refuses
// before any write. Idempotent: a member row this appeal already restored is
// recognised before any command is sent, and the appellant is told once.
//   restored            200 restored:true (+ one notice to the appellant)
//   still pending       200 restored:false + restorationPending (crew still full)
//   cannot run now      422 reversal_failed (flag off, 3979 absent, ledger
//                       unreadable, …): nothing written, still pending
// An appeal still under_review is not upheld: approving it (PATCH) runs the restore. An `event` is answered by retryOwedEvent (foot of file).
router.post("/appeals/:id/restoration/retry", asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { userId: adminId, sc } = admin;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid appeal id"); return; }

  const { data: appeal, error: fetchErr } = await sc
    .from("appeals")
    .select("id, appellant_id, target_type, target_id, state, resolution_note, created_at, updated_at")
    .eq("id", id)
    .maybeSingle();
  if (fetchErr) { req.log.error({ err: fetchErr }, "restoration retry: appeal read"); sendError(res, "db_error", fetchErr.message); return; }
  if (!appeal) { sendError(res, "not_found", "Appeal not found"); return; }

  if (await refusedOwnAppeal(req, res, sc, adminId, appeal)) return; const a = appeal as UpheldAppeal;
  if (a.target_type !== "trip_membership" && a.target_type !== "event") {
    sendError(res, "invalid_payload", "Only an upheld appeal about an event or a place on a trip has a restoration this path can retry");
    return;
  }
  if (a.state !== "approved") {
    sendError(res, "invalid_state_transition",
      `This appeal is '${a.state}', not upheld. Approving it (PATCH /api/appeals/${id} with state 'approved') runs the restoration.`);
    return;
  } if (a.target_type === "event") { await retryOwedEvent(req, res, sc, adminId, a); return; }

  const reversal = await resolveAppeal(sc, {
    id: a.id, appellant_id: a.appellant_id, target_type: a.target_type, target_id: a.target_id,
    resolution_note: a.resolution_note ?? null, moderator_id: adminId,
  });
  req.log.info({ appealId: id, reversal }, "appeal restoration retry");

  if (!reversal.ok) {
    sendError(res, "reversal_failed",
      `The restoration was not performed (${reversal.reason}). The appeal stays upheld and the restoration stays pending; retry once the cause is fixed.`);
    return;
  }
  if (isDeferred(reversal)) {
    res.json({
      id, state: a.state, restored: false, reversalAction: reversal.action,
      restorationRequired: reversal.reason, restorationQueue: RESTORATION_QUEUE_PATH,
      ...(pendingOf(reversal) ? { restorationPending: pendingOf(reversal) } : {}),
    });
    return;
  }

  // Restored now (not a replay, not a member who was never gone): tell the
  // appellant once, the same way the approval notice was written.
  let notified: boolean | undefined = undefined;
  if (reversal.restored === true && reversal.replayed !== true) { const l = await noticeLocale(sc, a.appellant_id);
    const { error: notifyErr } = await insertInAppNotice(sc, {
      user_id:    a.appellant_id,
      actor_id:   adminId,
      event_type: "appeal.approved",
      category:   "admin",
      title:      tr(l, "notifications.appealRestoredTitle"),
      body:       reversal.action === "trip_record_access_restored"
        ? tr(l, "notifications.appealRestoredBodyRecord")
        : tr(l, "notifications.appealRestoredBody"),
      action_url: "/appeals",
      metadata:   { appealId: id, targetType: a.target_type, reversalAction: reversal.action, restored: true, restorationRetry: true },
    });
    notified = !notifyErr;
    if (notifyErr) req.log?.error?.({ err: notifyErr, appealId: id }, "appeal restoration retried and DONE, but the appellant was NOT notified");
  }

  res.json({
    id, state: a.state, restored: (reversal as { restored?: boolean }).restored === true, reversalAction: reversal.action,
    ...(notified === undefined ? {} : { notified }),
  });
}));

/** The crew-full pending detail a deferred reversal carries, if any (owner ruling 2026-10-12). */
function pendingOf(r: unknown): RestorationPending | null {
  const p = (r as { pending?: RestorationPending } | null)?.pending;
  return p && typeof p === "object" ? p : null;
}

import type { RestorationPending } from "../services/appeals/resolveAppeal.js";
import { restrictionSentence } from "../services/trust/TrustPrivacyGuard.js";
import { listOwnActiveRestrictions, type OwnActiveRestrictionRow, type RestrictionType } from "../services/trust/TrustRestrictionService.js";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Request, Response } from "express";

export default router;

/**
 * census-trust (wave 5, 2026-10-17) — the appellant, read in two steps.
 *
 * WHAT WAS BROKEN. GET /api/appeals embedded `profiles!appellant_id(...)` from
 * `appeals`. The only foreign key on public.appeals is
 * `appeals_appellant_id_fkey`: appeals.appellant_id → auth.users(id) (read from
 * the production catalog 2026-10-17; migration 0070 and the 2026-08-19 baseline
 * agree). PostgREST had no relationship from `appeals` to `profiles` to follow,
 * answered PGRST200, and the admin queue answered `db_error` on every call.
 *
 * NOW, no migration. The page of appeals is read on its own; then ONE batched
 * read of public.profiles by id finds its appellants. profiles.id IS the auth
 * user id (`profiles_id_fkey` → auth.users(id)), so `appellant_id` is the
 * profile key. The fields are exactly the embed's three.
 *
 * STANDING. None applied, deliberately: this is an ADMIN queue, and the admin
 * user surfaces (GET /admin/users, /admin/users/:id/moderation-summary) read a
 * profile whatever its account_status. A deactivated, pending-deletion or
 * deleted account's appeal is still owed a decision, so it stays listed with
 * its appellant's handle. An appellant with no profile row is listed with null
 * fields, as the embed rendered a missing row; the appeal is never dropped.
 *
 * FAILURE. `null` when the read fails, and the route answers `db_error`, as it
 * does for an unreadable appeals page. A queue of nameless appellants would
 * read as appeals from accounts that have no profile.
 */
const APPELLANT_PROFILE_COLUMNS = "id, handle, display_name, avatar_url";

interface AppellantProfile {
  handle: string | null;
  display_name: string | null;
  avatar_url: string | null;
}

async function readAppellantProfiles(
  sc: any,
  rows: ReadonlyArray<{ appellant_id?: unknown }>,
): Promise<Map<string, AppellantProfile> | null> {
  const ids = [...new Set(rows.map((r) => r.appellant_id).filter((v): v is string => typeof v === "string" && v !== ""))];
  if (ids.length === 0) return new Map();
  try {
    const { data, error } = await sc.from("profiles").select(APPELLANT_PROFILE_COLUMNS).in("id", ids);
    if (error || !Array.isArray(data)) return null;
    const out = new Map<string, AppellantProfile>();
    for (const p of data as Array<Record<string, unknown>>) {
      if (typeof p?.id !== "string") continue;
      out.set(p.id, {
        handle: (p.handle as string | null | undefined) ?? null,
        display_name: (p.display_name as string | null | undefined) ?? null,
        avatar_url: (p.avatar_url as string | null | undefined) ?? null,
      });
    }
    return out;
  } catch {
    return null;
  }
}

/**
 * No step of an appeal is for an administrator whose own it is (owner, 2026-12-25: "Block own appeals"), or whose booking or
 * hosting restriction it is about: not the decision, not what it still owes, and not its photos. True after it answered.
 */
async function refusedOwnAppeal(req: any, res: any, sc: any, adminId: string, appeal: any): Promise<boolean> {
  if (appeal.target_type === "review" && await refusedOwnGeneralReview(req, res, sc, adminId, appeal.target_id)) return true;
  if (appeal.target_type === "trust_restriction" && await refusedOwnHostingRestriction(req, res, sc, adminId, appeal.target_id)) return true;
  if (appeal.appellant_id !== adminId) return false;
  res.status(403).json({ error: "own_appeal", message: "This is an appeal of your own. Another administrator has to decide it. Nothing was changed." });
  return true;
}

/**
 * GET /api/appeals/:id/evidence — admin-only: the photo that came with one appeal, with an address that lives for a
 * minute (lib/appealEvidence.ts). Every look is noted. A web link needs no door: the queue names it.
 */
router.get("/appeals/:id/evidence", asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { userId: adminId, sc } = admin, { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid appeal id"); return; }
  res.set("Cache-Control", "private, no-store");
  const { data: appeal, error } = await sc.from("appeals").select("id, appellant_id, target_type, target_id, evidence_url").eq("id", id).maybeSingle();
  if (error) { req.log.error({ err: error }, "admin get appeal evidence"); sendError(res, "degraded_unavailable", "This appeal could not be read right now. Please try again."); return; }
  if (!appeal) { sendError(res, "not_found", "Appeal not found"); return; }
  if (await refusedOwnAppeal(req, res, sc, adminId, appeal)) return;
  const photo = await openAppealPhoto(sc, appeal);
  if (!photo) { sendError(res, "not_found", "This appeal has no photo"); return; }
  await logAdminAccess(sc, adminId, "profile", appeal.appellant_id, "expand", [accessReason(req), `photo of appeal ${appeal.id}`].filter(Boolean).join(" | "));
  res.json({ photo });
}));

/**
 * GET /api/appeals/:id/photos — admin-only: the pictures of what the appeal is about, such as a review that was hidden,
 * which opens for nobody else. The rules are those of the door above.
 */
router.get("/appeals/:id/photos", asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { userId: adminId, sc } = admin, { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid appeal id"); return; }
  res.set("Cache-Control", "private, no-store");
  const { data: appeal, error } = await sc.from("appeals").select("id, appellant_id, target_type, target_id").eq("id", id).maybeSingle();
  if (error) { req.log.error({ err: error }, "admin get appealed photos"); sendError(res, "degraded_unavailable", "This appeal could not be read right now. Please try again."); return; }
  if (!appeal) { sendError(res, "not_found", "Appeal not found"); return; }
  if (await refusedOwnAppeal(req, res, sc, adminId, appeal)) return;
  const photos = await openAppealedPhotos(sc, appeal);
  if (!photos) { sendError(res, "degraded_unavailable", "The photos could not be read right now. Please try again."); return; }
  if (photos.length > 0) await logAdminAccess(sc, adminId, "profile", appeal.appellant_id, "expand", [accessReason(req), `photos of what appeal ${appeal.id} is about`].filter(Boolean).join(" | "));
  res.json({ photos });
}));

/** Another administrator was faster. After an approval, what it gives back may be back already, whatever they decided. */
function decidedMeanwhile(req: any, res: any, appealId: string, reversal: { ok: boolean; action: string } | null): void {
  if (reversal) req.log.error({ appealId, action: reversal.action }, "appeal: another administrator decided it while an approval was carried out — what was reversed stays reversed and has to be looked at");
  sendError(res, "conflict", reversal
    ? "Another administrator decided this appeal at the same moment. What your approval gives back may be back already. Look at it before you go on."
    : "Another administrator changed this appeal at the same moment. Nothing of yours was saved. Reload the list.");
}

// ── An event that an approved appeal still owes (services/appeals/owedEvents.ts; rulings of the owner, 2026-12-25) ──

type UpheldAppeal = { id: string; appellant_id: string; target_type: string; target_id: string; state: string; resolution_note: string | null; created_at: string; updated_at: string };

/** What the person reads when an administrator has closed the entry. What the administrator found is not in it. */
const NOTHING_MORE_TO_RESTORE: MessageKey = "notifications.appealEventClosedBody";

/** The event as it is owed now, or null after this answered: it could not be read, or nothing is owed any more. */
async function stillOwed(req: Request, res: Response, sc: SupabaseClient, appeal: UpheldAppeal) {
  const read = await readOwedEvents(sc, [appeal]);
  if (!read.ok) {
    req.log.error({ appealId: appeal.id, reason: read.reason }, "owed event: read failed");
    sendError(res, "degraded_unavailable", "Whether this event is still owed could not be read right now, so nothing was changed. Please try again.");
    return null;
  }
  const event = read.byAppeal.get(appeal.id);
  if (event?.verdict.owed) return { ...event, reason: event.verdict.reason };
  sendError(res, "conflict", event && !event.verdict.owed && event.verdict.by === "closed" ? "An administrator has already recorded that nothing can be restored. Nothing was changed."
    : "No decision of a moderator holds this event back any more, so nothing is owed. Nothing was changed.");
  return null;
}

/** Tell the person, who was told at the approval that a moderator still has to see to it. */
async function tellAppellant(req: Request, sc: SupabaseClient, adminId: string, appeal: UpheldAppeal, title: MessageKey, body: MessageKey, more: Record<string, unknown>): Promise<boolean> {
  const l = await noticeLocale(sc, appeal.appellant_id); const { error } = await insertInAppNotice(sc, {
    user_id: appeal.appellant_id, actor_id: adminId, event_type: "appeal.approved", category: "admin", title: tr(l, title), body: tr(l, body), action_url: "/appeals",
    metadata: { appealId: appeal.id, targetType: appeal.target_type, ...more },
  });
  if (error) req.log.error({ err: error, appealId: appeal.id }, "owed event cleared, but the appellant was NOT notified");
  return !error;
}

/** POST /api/appeals/:id/restoration/retry for an `event`: take back a moderator's recorded decision from before the appeal. */
async function retryOwedEvent(req: Request, res: Response, sc: SupabaseClient, adminId: string, appeal: UpheldAppeal): Promise<void> {
  const owed = await stillOwed(req, res, sc, appeal);
  if (!owed) return;
  if (!owed.restore || !owed.event) {
    res.json({
      id: appeal.id, state: appeal.state, restored: false, reversalAction: "restore_requires_policy", restorationRequired: owed.reason,
      restorationQueue: RESTORATION_QUEUE_PATH, restorationClose: owed.close, laterDecision: owed.laterDecision,
    });
    return;
  }
  const done = await restoreOwedEvent(sc, req, appeal, adminId, owed.event, owed.restore);
  if (done.outcome === "conflict") { sendError(res, "conflict", done.message); return; }
  if (done.outcome !== "applied") {
    req.log.error({ appealId: appeal.id, done }, "owed event: the restore did not apply");
    sendError(res, "reversal_failed", `The event was not restored (${done.message}). It is still owed.`);
    return;
  }
  const kept = owed.restore.stateKept !== null, reversalAction = kept ? "event_visibility_restored_state_kept" : "event_restored";
  const notified = await tellAppellant(req, sc, adminId, appeal, "notifications.appealRestoredTitle",
    kept ? "notifications.appealEventVisible" : "notifications.appealRestoredBodyEvent", { reversalAction, restored: true, restorationRetry: true });
  res.json({ id: appeal.id, state: appeal.state, restored: true, reversalAction, notified });
}

const CloseRestorationSchema = z.object({ found: z.string().trim().min(1).max(2000) });

/**
 * POST /api/appeals/:id/restoration/close: admin-only. An administrator looked at an event that nothing can restore, and
 * records what they found. That record clears the entry; the event is not touched. Refused while a restore is possible.
 */
router.post("/appeals/:id/restoration/close", asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { userId: adminId, sc } = admin, { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid appeal id"); return; }
  const parsed = CloseRestorationSchema.safeParse(req.body);
  if (!parsed.success) { sendError(res, "invalid_payload", "Write down what you found, in at most 2000 characters."); return; }
  const { data, error } = await sc.from("appeals").select("id, appellant_id, target_type, target_id, state, resolution_note, created_at, updated_at").eq("id", id).maybeSingle();
  if (error) { req.log.error({ err: error }, "close owed event: appeal read"); sendError(res, "degraded_unavailable", "This appeal could not be read right now, so nothing was changed. Please try again."); return; }
  if (!data) { sendError(res, "not_found", "Appeal not found"); return; }
  const appeal = data as UpheldAppeal; if (await refusedOwnAppeal(req, res, sc, adminId, appeal)) return;
  if (appeal.target_type !== "event") { sendError(res, "invalid_payload", "Only an appeal about an event can be closed this way."); return; }
  if (appeal.state !== "approved") { sendError(res, "invalid_state_transition", `This appeal is '${appeal.state}', not approved, so it owes nothing.`); return; }
  const owed = await stillOwed(req, res, sc, appeal);
  if (!owed) return;
  if (owed.restore) { sendError(res, "conflict", "The decision on this event can still be taken back, so it cannot be closed. Restore the event instead. Nothing was changed."); return; }
  const closed = await closeOwedEvent(sc, appeal, adminId, parsed.data.found, owed.event);
  if (closed.outcome === "already_closed") { sendError(res, "conflict", "An administrator has already recorded that nothing can be restored. Nothing was changed."); return; }
  if (closed.outcome === "failed") {
    req.log.error({ appealId: id, reason: closed.reason }, "close owed event: the record could not be written");
    sendError(res, "db_error", "What you found could not be recorded, so the event is still owed.", { exposeDetail: true });
    return;
  }
  const notified = await tellAppellant(req, sc, adminId, appeal, "notifications.appealEventClosedTitle", NOTHING_MORE_TO_RESTORE, { restored: false, restorationClosed: true });
  res.json({ id, state: appeal.state, restored: false, closed: true, notified });
}));

import { closeOwedEvent, readOwedEvents, restoreOwedEvent, wayToClose } from "../services/appeals/owedEvents.js";
