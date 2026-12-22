/**
 * Operators: Trail payments that have no outcome, or that somebody has to settle (4395).
 *
 *   GET  /admin/trail-payments?after=<instruction>        fifty at a time, oldest identifiers first
 *   POST /admin/trail-payments/:instruction/cancel        { case }  ask the processor to cancel one
 *   POST /admin/trail-payments/:instruction/close         { case, seen }  close the case of one that was taken. `seen` is from the list
 *   POST /admin/trail-payments/:instruction/returns       { case, entry, amount_minor }  record money sent back by hand, or 0: nothing was
 *   GET  /admin/trail-payments/returns?before=<entry>     every such entry, fifty at a time, the newest first
 *   POST /admin/trail-payments/returns/:entry/correct     { case }  say that an entry was wrong
 *
 * The carrier is not involved. An operator can ask and cannot decide: the answer is `canceled` only
 * once the processor has said so, what was taken if money was, and `reconciling` otherwise.
 * Listed are payments whose capture was started, whose permission ended, or whose trip, review or
 * terms have ended. So are payments that were taken (`taken`) and cannot stay as they are: somebody else's share
 * of the fare cannot follow (`others_unpaid`), somebody who shares it asked to withdraw (`others_withdrawing`), a
 * new fare for the same activity waits until this money went back (`blocks_new_fare`), the processor refused a refund
 * for good (`refund_refused`), one has no answer after an hour (`refund_unanswered`; the sweep goes on sending it until the case is closed),
 * the processor accepted one and did not say how it ended (`refund_accepted`), or it took one up after the case was closed (`refund_after_close`).
 * A credit of the carrier that comes after a case was closed or money was recorded waits (`credit_held`) until the operator
 * recorded how much went back by hand, or that nothing did. If a part did, the rest has to go back by hand too (`credit_short`).
 * Those cannot be cancelled. They leave the list when the other share is paid, when the money was refunded in full, which
 * takes the carrier's credit, or when an operator closes the case. Not because time passed. Closing moves no money and
 * allows no charge, and anything else that has to be settled later puts the payment back on the list. It is refused while a refund
 * that was asked for within the hour, or sent again just now, has no outcome (`refund_waiting`), because it may be on its way. So is
 * closing what looks different by now, and closing again under another case: the answer names the first one.
 * Closing says nothing about the money: while some still has to go back (`return_owed`), the payment stays on the list. What an
 * operator sent back outside the processor is recorded, counts as returned, and is not refunded again. The caller chooses `entry`,
 * so that the same request sent twice counts once.
 * A share whose payer asked to withdraw while somebody else was charged is listed too (`withdrawal_paused`).
 * Cancelling it lets the withdrawal go through. Until then the other payment's case cannot be closed. The carrier is not asked for this list:
 * whether its terms still stand goes by its last answer, and `carrier_answered_at` says when that was. Guarded by the shared `requireAdmin`. Every list read and every request, refused
 * ones too, goes to the admin access log before it is answered or carried out. The payment itself
 * keeps who asked first.
 */
import { Router } from "express";
import { z } from "zod";
import { asyncHandler } from "../lib/asyncHandler.js";
import { requireAdmin } from "../lib/requireAdmin.js";
import { sendError } from "../lib/http.js";
import { getServiceClient } from "../lib/supabase.js";
import { accessReason, logAdminAccess } from "../lib/adminAudit.js";
import { closeFareCase, correctReturn, openFarePayments, operatorCancel, operatorCancelFare, operatorClose, operatorReturn, recordReturn, returnedByHand } from "../services/payments/trailFareAuthority.js";

const router = Router();
const id = z.string().uuid();

router.get("/admin/trail-payments", asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const after = id.optional().safeParse(req.query.after);
  if (!after.success) return sendError(res, "invalid_payload");
  await logAdminAccess(getServiceClient(), admin.userId, "trip", "list", "view", `trail payments${accessReason(req) ? `: ${accessReason(req)}` : ""}`);
  res.set("Cache-Control", "private, no-store").json(await openFarePayments(after.data ?? null));
}));

router.post("/admin/trail-payments/:instruction/cancel", asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const instruction = id.safeParse(req.params.instruction), input = operatorCancel.safeParse(req.body);
  if (!instruction.success || !input.success) return sendError(res, "invalid_payload");
  await logAdminAccess(getServiceClient(), admin.userId, "trip", `trail-payment:${instruction.data}`, "expand", `asked to cancel, case ${input.data.case}`);
  const result = await operatorCancelFare(admin.userId, instruction.data, input.data.case, req.app.locals.trailFareOwners);
  res.set("Cache-Control", "private, no-store");
  if (result.error === "not_found") return sendError(res, "not_found");
  if (result.error) return sendError(res, "conflict", "This payment is still permitted and can still be taken. Only its payer can withdraw it.");
  res.json(result);
}));

router.post("/admin/trail-payments/:instruction/close", asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const instruction = id.safeParse(req.params.instruction), input = operatorClose.safeParse(req.body);
  if (!instruction.success || !input.success) return sendError(res, "invalid_payload");
  await logAdminAccess(getServiceClient(), admin.userId, "trip", `trail-payment:${instruction.data}`, "expand", `asked to close, case ${input.data.case}`);
  const result = await closeFareCase(admin.userId, instruction.data, input.data);
  res.set("Cache-Control", "private, no-store");
  if ("closed" in result) return res.json(result);
  if (result.error === "not_found") return sendError(res, "not_found");
  if (result.error === "refund_waiting") return sendError(res, "conflict", "A refund for this payment was asked for less than an hour ago, or sent again a few minutes ago, and has no outcome yet. Do not send the money back yourself. Try again later, at the latest in an hour.");
  if (result.error === "changed") return sendError(res, "conflict", "This payment changed since the list was read. Nothing was closed. Look at it again first.");
  if (result.error === "already_closed") return sendError(res, "conflict", `Somebody closed this case already, as ${result.case}. Do not send any money before you know what was done under that case.`);
  sendError(res, "conflict", "This payment has no case to close, or somebody who shares the fare is still waiting to withdraw. Settle that first.");
}));

/** Every entry of money that was returned outside the processor, also those that were corrected. */
router.get("/admin/trail-payments/returns", asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const before = id.optional().safeParse(req.query.before);
  if (!before.success) return sendError(res, "invalid_payload");
  await logAdminAccess(getServiceClient(), admin.userId, "trip", "list", "view", `trail money returned by hand${accessReason(req) ? `: ${accessReason(req)}` : ""}`);
  res.set("Cache-Control", "private, no-store").json(await returnedByHand(before.data ?? null));
}));

router.post("/admin/trail-payments/:instruction/returns", asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const instruction = id.safeParse(req.params.instruction), input = operatorReturn.safeParse(req.body);
  if (!instruction.success || !input.success) return sendError(res, "invalid_payload");
  await logAdminAccess(getServiceClient(), admin.userId, "trip", `trail-payment:${instruction.data}`, "expand", input.data.amount_minor ? `recorded ${input.data.amount_minor} as returned by hand, case ${input.data.case}` : `said that nothing was returned by hand, case ${input.data.case}`);
  const result = await recordReturn(admin.userId, instruction.data, input.data);
  res.set("Cache-Control", "private, no-store");
  if ("entry" in result) return res.json(result);
  if (result.error === "not_found") return sendError(res, "not_found");
  if (result.error === "refund_waiting") return sendError(res, "conflict", "A refund for this payment has no outcome yet, so the same money can still go back by itself. Nothing was recorded. Wait for it, or close the case first.");
  if (result.error === "too_much") return sendError(res, "conflict", "This is more than was charged and has not gone back yet. Nothing was recorded.");
  if (result.error === "conflict") return sendError(res, "conflict", "No credit of the carrier waits for this answer. Nothing was recorded.");
  sendError(res, "conflict", "This case already has another amount on record for this payment, or the entry was corrected. Correct the old entry, or use another case reference.");
}));

router.post("/admin/trail-payments/returns/:entry/correct", asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const entry = id.safeParse(req.params.entry), input = operatorCancel.safeParse(req.body);
  if (!entry.success || !input.success) return sendError(res, "invalid_payload");
  await logAdminAccess(getServiceClient(), admin.userId, "trip", `trail-return:${entry.data}`, "expand", `corrected money returned by hand, case ${input.data.case}`);
  const result = await correctReturn(admin.userId, entry.data, input.data.case);
  res.set("Cache-Control", "private, no-store");
  if ("corrected" in result) return res.json(result);
  sendError(res, result.error === "not_found" ? "not_found" : "invalid_payload");
}));

export default router;
