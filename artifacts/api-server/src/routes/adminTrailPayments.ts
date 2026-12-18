/**
 * Operators: Trail payments that have no outcome (4395).
 *
 *   GET  /admin/trail-payments?after=<instruction>        fifty at a time, oldest identifiers first
 *   POST /admin/trail-payments/:instruction/cancel        { case }  ask the processor to cancel one
 *
 * The carrier is not involved. An operator can ask and cannot decide: the answer is `canceled` only
 * once the processor has said so, what was taken if money was, and `reconciling` otherwise.
 * Guarded by the shared `requireAdmin`. Who asked, when and under which case is stored with the payment.
 */
import { Router } from "express";
import { z } from "zod";
import { asyncHandler } from "../lib/asyncHandler.js";
import { requireAdmin } from "../lib/requireAdmin.js";
import { sendError } from "../lib/http.js";
import { openFarePayments, operatorCancel, operatorCancelFare } from "../services/payments/trailFareAuthority.js";

const router = Router();
const id = z.string().uuid();

router.get("/admin/trail-payments", asyncHandler(async (req, res) => {
  if (!await requireAdmin(req, res)) return;
  const after = id.optional().safeParse(req.query.after);
  if (!after.success) return sendError(res, "invalid_payload");
  res.set("Cache-Control", "private, no-store").json(await openFarePayments(after.data ?? null));
}));

router.post("/admin/trail-payments/:instruction/cancel", asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const instruction = id.safeParse(req.params.instruction), input = operatorCancel.safeParse(req.body);
  if (!instruction.success || !input.success) return sendError(res, "invalid_payload");
  const result = await operatorCancelFare(admin.userId, instruction.data, input.data.case, req.app.locals.trailFareOwners);
  res.set("Cache-Control", "private, no-store");
  if (result.error === "not_found") return sendError(res, "not_found");
  if (result.error) return sendError(res, "conflict", "Nobody withdrew this payment and no capture was started for it.");
  res.json(result);
}));

export default router;
