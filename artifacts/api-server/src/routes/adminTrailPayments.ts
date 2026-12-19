/**
 * Operators: Trail payments that have no outcome, or that somebody has to settle (4395).
 *
 *   GET  /admin/trail-payments?after=<instruction>        fifty at a time, oldest identifiers first
 *   POST /admin/trail-payments/:instruction/cancel        { case }  ask the processor to cancel one
 *
 * The carrier is not involved. An operator can ask and cannot decide: the answer is `canceled` only
 * once the processor has said so, what was taken if money was, and `reconciling` otherwise.
 * Listed are payments whose capture was started, whose permission ended, or whose trip, review or
 * terms have ended. So are payments that were taken (`taken`) and cannot stay as they are: somebody else's share
 * of the fare cannot follow (`others_unpaid`), or the payer's new fare for the same activity waits until this
 * money went back (`blocks_new_fare`). Those cannot be cancelled. They leave the list when the other share is
 * paid or the money was refunded in full, which takes the carrier's credit. The carrier is not asked for this list:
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
import { openFarePayments, operatorCancel, operatorCancelFare } from "../services/payments/trailFareAuthority.js";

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

export default router;
