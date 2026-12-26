/**
 * Moderation routes — V-3
 *
 * POST /api/moderation/report       — file a moderation report
 * GET  /api/moderation/reports/mine — reporter reads own history
 *
 * Design guarantees:
 *   - subject_user_id is ALWAYS derived server-side (never client-supplied).
 *   - Self-reports are rejected 400.
 *   - Duplicate open reports for the same reporter+subject collapse to 200. A story, highlight, memory or shared moment only by somebody who may open it.
 *   - Rate limited: 10 reports per 24 h (per-user, in-process).
 *   - For E2EE message reports: subject_id=messageId, thread_id stored for
 *     future attachment flow.
 */

import { Router } from "express";
import { z } from "zod";
import { requireUser, sendError } from "../lib/http.js";
import { asyncHandler } from "../lib/asyncHandler.js"; import { addToOpenReport } from "../lib/openReportAddition.js";
import { getServiceClient } from "../lib/supabase.js";
import { moderationReportRateLimit } from "../lib/rateLimit.js";
import { refuseUnlessReporterSees } from "../lib/reportTargetAccess.js";  // a message report needs a reporter who can see the message (PR #537 rule)
import { resolveContentOwnerDetailed, type ContentOwnerResolution } from "../lib/contentOwner.js";
import { captureReportedContent, recordReportCapture } from "../lib/moderationReportSnapshots.js"; import { storedMediaRef } from "../lib/storedMediaRef.js"; import { namesAnotherPersonsFile } from "../lib/mediaPathOwnership.js";

const router = Router();

// ── Enum constants ─────────────────────────────────────────────────────────────

const SUBJECT_TYPES = [
  "user", "post", "comment", "message", "event", "review", "buddy_listing", "media", "place", "story", "highlight", "memory", "shared_moment",
] as const;

const CATEGORIES = [
  "impersonation", "harassment", "scam_fraud", "inappropriate_content",
  "safety_concern", "underage", "spam", "other",
] as const;

/** Place-specific report categories — validated when subjectType === 'place'. */
const PLACE_CATEGORIES = [
  "wrong_place", "wrong_photo", "duplicate", "closed",
  "incorrect_address", "incorrect_category", "outdated_image",
] as const;

// ── Zod schema ────────────────────────────────────────────────────────────────

const ReportSchema = z.object({
  subjectType: z.enum(SUBJECT_TYPES),
  subjectId:   z.string().uuid("subjectId must be a UUID"),
  category:    z.union([z.enum(CATEGORIES), z.enum(PLACE_CATEGORIES)]),
  details:     z.string().max(500).optional().nullable(),
  /** Only for message reports in E2EE threads */
  threadId:    z.string().uuid().optional().nullable(),
  /** Optional photo evidence for safety_concern reports, as POST /media/upload answers it: a bare post-media/<path>, which z.url() refused, and the whole report with it. */
  imageUrl:    storedMediaRef.optional().nullable(),
});

// ── Helper: resolve subject_user_id from the relevant table ───────────────────
//
// Delegates to the shared resolver so intake and the admin moderation paths
// agree on who owns a piece of content. This used to be a second, independent
// implementation; see lib/contentOwner.ts for why having several was a problem.

// Returns the DETAILED resolution, not just the id. `resolveContentOwner`
// collapses "this content has no owner" and "the owner lookup could not run"
// into the same null, and this route makes TWO decisions on that value — the
// attribution written into the row, and the self-report guard below — so it
// needs to know which one happened.
async function resolveSubjectOwner(
  sc: NonNullable<ReturnType<typeof getServiceClient>>,
  subjectType: (typeof SUBJECT_TYPES)[number],
  subjectId: string,
): Promise<ContentOwnerResolution> {
  return resolveContentOwnerDetailed(sc, subjectType, subjectId);
}

/* ===========================================================================
 * POST /moderation/report
 * ===========================================================================
 */
router.post("/moderation/report", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  // Rate limit: 10 reports per 24 h
  const rl = moderationReportRateLimit(user.id);
  if (!rl.allowed) {
    const retryAfterSecs = Math.ceil(rl.retryAfterMs / 1000);
    res.setHeader("Retry-After", String(retryAfterSecs));
    sendError(res, "rate_limited", "Too many reports. Please try again later.");
    return;
  }

  const parsed = ReportSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues.map((i) => i.message).join("; "));
    return;
  }

  const { subjectType, subjectId, category, details, threadId, imageUrl } = parsed.data;

  if (namesAnotherPersonsFile(imageUrl, user.id)) { sendError(res, "invalid_payload", "That photo is someone else's upload. Attach one of your own."); return; } // Self-report guard
  if (subjectType === "user" && subjectId === user.id) {
    sendError(res, "invalid_payload", "Cannot report yourself");
    return;
  }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }  if (!(await refuseUnlessReporterSees(sc, req, res, { type: subjectType, id: subjectId, userId: user.id }))) return;  // tm-followups A1
  if (subjectType === "message" && threadId && !(await refuseUnlessReporterSees(sc, req, res, { type: "thread", id: threadId, userId: user.id }))) return; answerFiled(res, await fileModerationReport(sc, req.log, user.id, parsed.data)); }));  // a supplied threadId must be a conversation the reporter is in

/**
 * File a report. For the route above, and for POST /highlights/:id/report, which apps already installed call. The caller
 * has judged before that the person may see the thing. One open report for a person and a thing: new words join it. That
 * read is deliberately NOT fail-closed: refusing a safety report because the lookup was unreadable would be worse than
 * filing a second copy. supabase-js RESOLVES on a DB error, hence the explicit log: a run of duplicates has a visible cause.
 */
export async function fileModerationReport(sc: NonNullable<ReturnType<typeof getServiceClient>>, log: any, reporterId: string, sent: SentReport): Promise<ReportOutcome> {
  const { subjectType, subjectId, category, details, threadId, imageUrl } = sent;

  const { data: existing, error: existingErr } = await sc
    .from("moderation_reports")
    .select("id, category, details, image_url")
    .eq("reporter_id", reporterId)
    .eq("subject_type", subjectType)
    .eq("subject_id", subjectId)
    .eq("status", "open").order("created_at", { ascending: false }).order("id", { ascending: false }).limit(1) // a full report gets a second open one beside it: the newest takes the next words
    .maybeSingle();

  if (existingErr) {
    log.error(
      { err: existingErr, subjectType, subjectId },
      "moderation_reports duplicate-collapse read failed — filing the report anyway; it may duplicate an existing open one",
    );
  }

  if (existing && await addToOpenReport(sc, log, existing as any, { category, details, imageUrl })) { // new words join the open report; if they cannot, they are filed below
    return {
      reportId: (existing as any).id,
      ok: true,
      created: false,
    };
  }

  // Derive subject_user_id server-side.
  //
  // ── WHY A NULL HERE IS LOGGED AND NOT REFUSED ─────────────────────────────
  // `resolveContentOwner` is documented as never throwing and returning null
  // both for "this content has no accountable user" and for "the owner lookup
  // failed" (lib/contentOwner.ts). For `place` the first is correct by design.
  // For every other subject type a null means the report lands with
  // `subject_user_id: null` and cannot be counted against the person who wrote
  // the thing being reported — the report exists, but the escalation it should
  // feed does not see it.
  //
  // This does NOT refuse: this is the abuse-reporting path, and the deliberate
  // fail-OPEN posture documented on the dedupe read above governs here too. A
  // report filed without attribution is recoverable by a moderator; a report
  // refused because an owner lookup blinked is gone. So the fix is the operator
  // signal that was missing, not a new way to lose a report.
  const subjectOwner = await resolveSubjectOwner(sc, subjectType, subjectId);
  const subjectUserId = subjectOwner.ownerUserId;

  if (!subjectUserId && subjectType !== "place") {
    // The two cases are now told apart, because the old message said "the
    // content row is missing OR the owner lookup failed" — it could not tell,
    // because the resolver had not told it. One is a fact about the content;
    // the other is an operations event, and only one of them is worth paging
    // anyone about.
    if (subjectOwner.outcome === "lookup_failed") {
      log.error(
        { err: subjectOwner.error, subjectType, subjectId, reporterId },
        "moderation report: the subject-owner lookup COULD NOT RUN — the report is filed unattributed " +
          "because the database was unreadable, NOT because the content is unowned",
      );
    } else {
      log.error(
        { subjectType, subjectId, reporterId, outcome: subjectOwner.outcome },
        "moderation report has no accountable subject user — the content row is missing; this report will not be attributed to anyone",
      );
    }
  }

  // Second self-report guard after resolution (for non-user subject types).
  //
  // ── WHY THIS STILL DOES NOT REFUSE ON A FAILED LOOKUP ─────────────────────
  // The guard is `subjectUserId === reporterId`, so a null owner passes it. When
  // the owner lookup FAILED, that null is not evidence the reporter is someone
  // else — the guard did not run, and a self-report goes through.
  //
  // Closing it by refusing is the wrong trade here, and deliberately not taken:
  // this is the abuse-reporting intake path, governed by the same documented
  // fail-OPEN posture as the duplicate-collapse read above. A report filed by
  // someone against their own content is a nuisance a moderator can dismiss in
  // one click; a report REFUSED because an owner lookup blinked is gone, and
  // the person who needed to file it has no way of knowing it did not land.
  //
  // So the fix is the operator signal that was missing, not a new way to lose a
  // report: the skipped guard is now stated as such, at ERROR, and separately
  // from the ordinary "this content has no owner" case.
  if (subjectUserId && subjectUserId === reporterId) {
    const message = "Cannot report your own content";
    return { ok: false, code: "invalid_payload", message };
  }
  if (subjectOwner.outcome === "lookup_failed") {
    log.error(
      { subjectType, subjectId, reporterId },
      "moderation report: the self-report guard DID NOT RUN (subject owner unresolvable) — " +
        "this report may be a self-report and was filed anyway; attribute by hand",
    );
  }

  // Lead ruling Q-L23 / D-38a: capture the reported content NOW, before its
  // author can edit or delete it — for moderators only (it is never in any
  // response), deleted with the report (3705's ON DELETE CASCADE). Off
  // (moderation_report_capture_enabled FALSE or unreadable, or 3705 not
  // applied): nothing is read or written, and the report is filed as before.
  const capture = await captureReportedContent(sc, subjectType, subjectId);

  const insertRow: Record<string, unknown> = {
    reporter_id:     reporterId,
    subject_type:    subjectType,
    subject_id:      subjectId,
    subject_user_id: subjectUserId ?? null,
    category,
    details:         details?.trim() ?? null,
    status:          "open",
  };

  // For message reports: also persist thread_id
  if (subjectType === "message" && threadId) {
    insertRow.thread_id = threadId;
    // TODO(e2ee-report-attachment): recipient device can attach decrypted content here
  }

  // Optional photo evidence (safety_concern reports).
  if (imageUrl) {
    insertRow.image_url = imageUrl;
  }

  const { data: report, error } = await sc
    .from("moderation_reports")
    .insert(insertRow)
    .select("id")
    .single();

  if (error) {
    log.error({ err: error, subjectType }, "moderation_reports insert failed");
    if (error.code === "23514") return { ok: false, code: "degraded_unavailable", message: KIND_NOT_READY }; // this database does not know the kind yet
    return { ok: false, code: "db_error", message: error.message };
  }

  // The capture is stored AFTER the report exists (its key is the report id).
  // A failed store does not un-file the report — the intake path's documented
  // fail-open posture — and is logged, so a moderator's live snapshot is known
  // to be all there is for this report.
  if (capture) {
    const stored = await recordReportCapture(sc, (report as any).id as string, capture);
    if (!stored.ok) {
      log.error(
        { err: stored.error, reportId: (report as any).id, subjectType },
        "moderation report: the content capture could not be stored — the report is filed; its moderator will see only the live snapshot",
      );
    }
  }

  if (subjectType === "highlight" && subjectUserId) await highlightReported(sc, reporterId, subjectUserId); return {
    reportId: (report as any).id as string,
    ok: true, created: true,
  };
}

/* ===========================================================================
 * GET /moderation/reports/mine
 * ===========================================================================
 * Returns the caller's own report history (RLS permits this).
 */
router.get("/moderation/reports/mine", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const limit = Math.min(Number(req.query.limit ?? 50), 100);

  const { data, error } = await sc
    .from("moderation_reports")
    .select("id, subject_type, category, status, created_at")
    .eq("reporter_id", user.id)
    .order("created_at", { ascending: false })
    .limit(limit);

  if (error) {
    req.log.error({ err: error }, "moderation_reports/mine fetch failed");
    sendError(res, "db_error", error.message);
    return;
  }

  res.status(200).json({ reports: data ?? [] });
}));

export default router;

/** What a person sent. The route above checks it; POST /highlights/:id/report makes it from the older request. */
type SentReport = z.infer<typeof ReportSchema>;

/** `created` is false when the words joined a report that is still open. */
export type ReportOutcome =
  | { ok: true; created: boolean; reportId: string }
  | { ok: false; code: "invalid_payload" | "degraded_unavailable" | "db_error"; message: string };

/** The kinds a database knows are a CHECK of its own. Until it knows this one nothing was filed, and nobody is thanked. */
const KIND_NOT_READY = "This report could not be sent: reports of this kind are not taken yet. Please try again later.";

function answerFiled(res: Response, filed: ReportOutcome): void {
  if (!filed.ok) { sendError(res, filed.code, filed.message); return; }
  res.status(filed.created ? 201 : 200).json({ reportId: filed.reportId, message: "Thanks — our team will review this." });
}

/** What a report of a highlight sets off in the recommendations. It follows the report and cannot undo it. */
async function highlightReported(sc: NonNullable<ReturnType<typeof getServiceClient>>, reporterId: string, authorId: string): Promise<void> {
  const { followHighlightReport } = await import("./highlights.js"); // late: that file files its reports here
  await followHighlightReport(sc, reporterId, authorId);
}

import type { Response } from "express";
