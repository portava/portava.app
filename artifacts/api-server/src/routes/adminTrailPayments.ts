/**
 * Operators: Trail payments that have no outcome, or that somebody has to settle (4395).
 *
 *   GET  /admin/trail-payments?after=<instruction>        fifty at a time, oldest identifiers first
 *   GET  /admin/trail-payments/find?word=<payment or case> any payment, also one that has left the list
 *   POST /admin/trail-payments/:instruction/cancel        { case }  ask the processor to cancel one
 *   POST /admin/trail-payments/:instruction/close         { case, seen, by_hand_minor }  close the case of one that was taken. `seen` is from the list
 *   POST /admin/trail-payments/:instruction/returns       { case, entry, amount_minor, credit?, already_sent?, whole? }  record money sent back by hand, or 0: nothing was.
 *                                                         `credit` says what for, and null: for none of the refunds and credits. `whole`: all of it was, also when others still wait for as much
 *   POST /admin/trail-payments/:instruction/replaced      { case, entry, credit, same_as, smaller? }  one refund is the same money as another one, or, with null,
 *                                                         as money that went back without a name
 *   GET  /admin/trail-payments/returns?before=<entry>     every such entry, fifty at a time, the newest first
 *   POST /admin/trail-payments/returns/:entry/correct     { case }  say that an entry was wrong
 *
 * The carrier is not involved. An operator can ask and cannot decide: the answer is `canceled` only
 * once the processor has said so, what was taken if money was, and `reconciling` otherwise.
 * Listed are payments whose capture was started, whose permission ended, or whose trip, review or
 * terms have ended. So are payments that were taken (`taken`) and cannot stay as they are, or of which money still has to go
 * back. trail_fare_to_settle and trail_fare_operator_row in 4395 explain every reason and every amount.
 * Those cannot be cancelled. They leave the list when the money went back, when what stood in the way is over,
 * or when an operator closes the case and nothing is owed. Not because time passed. Closing moves no money and
 * allows no charge, and anything else that has to be settled later puts the payment back on the list. It is refused while a refund
 * that was asked for within the hour, or sent again just now, has no outcome (`refund_waiting`), and while the payer's bank has not decided a dispute
 * (`dispute_open`), because the same money may go back that way. So is closing what looks different by now, and closing again under another case: the answer
 * names the first one. Whoever closes says how much they send back by hand (`by_hand_minor`). That is owed, and the payment is listed, until it is recorded.
 * What an operator sent back outside the processor is recorded, counts as returned, and is not refunded again. A credit of the carrier that comes after
 * that, or after a case was closed, waits until an operator said what it is: new money that the payer can take, money sent by hand for it, or the
 * same money as another refund. So does a refund that still has to go back, when the payer's bank took money or the processor returned some that nobody asked for here. The caller chooses `entry`, so that the same request sent twice counts once.
 * Nobody closes, records, answers or corrects anything about a payment of their own (`own_payment`): another administrator has to. Cancelling one is allowed.
 * A share whose payer asked to withdraw while somebody else was charged is listed too (`withdrawal_paused`).
 * Cancelling it lets the withdrawal go through. Until then the other payment's case cannot be closed. The carrier is not asked for this list:
 * whether its terms still stand goes by its last answer, and `carrier_answered_at` says when that was. Guarded by the shared `requireAdmin`. Every list read and every request, refused
 * ones too, goes to the admin access log before it is answered or carried out. The payment itself
 * keeps who asked first.
 */
import { Router, type Response } from "express";
import { z } from "zod";
import { asyncHandler } from "../lib/asyncHandler.js";
import { requireAdmin } from "../lib/requireAdmin.js";
import { sendError } from "../lib/http.js";
import { getServiceClient } from "../lib/supabase.js";
import { accessReason, logAdminAccess } from "../lib/adminAudit.js";
import { closeFareCase, correctReturn, findFarePayments, openFarePayments, operatorCancel, operatorCancelFare, operatorClose, operatorReplaced, operatorReturn, recordReplaced, recordReturn, returnedByHand } from "../services/payments/trailFareAuthority.js";

const router = Router();
const id = z.string().uuid();
const ownPayment = (res: Response) => sendError(res, "conflict", "You are the payer of this payment, so you cannot settle it yourself. Nothing was changed. Ask another administrator.");
/** A refusal that is a question: if the money has left already, the same entry can be sent again with `already_sent`. */
const askFirst = (res: Response, message: string) => sendError(res, "conflict", message, { reason: "already_sent" });

router.get("/admin/trail-payments", asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const after = id.optional().safeParse(req.query.after);
  if (!after.success) return sendError(res, "invalid_payload");
  await logAdminAccess(getServiceClient(), admin.userId, "trip", "list", "view", `trail payments${accessReason(req) ? `: ${accessReason(req)}` : ""}`);
  res.set("Cache-Control", "private, no-store").json(await openFarePayments(after.data ?? null));
}));

/** Also one that has left the list, so that money which was sent for it can still be recorded. */
router.get("/admin/trail-payments/find", asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const word = z.string().trim().min(4).max(128).safeParse(req.query.word);
  if (!word.success) return sendError(res, "invalid_payload");
  await logAdminAccess(getServiceClient(), admin.userId, "trip", "list", "view", `looked for a trail payment${accessReason(req) ? `: ${accessReason(req)}` : ""}`);
  res.set("Cache-Control", "private, no-store").json(await findFarePayments(word.data));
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
  await logAdminAccess(getServiceClient(), admin.userId, "trip", `trail-payment:${instruction.data}`, "expand", `asked to close, case ${input.data.case}, ${input.data.by_hand_minor} by hand`);
  const result = await closeFareCase(admin.userId, instruction.data, input.data);
  res.set("Cache-Control", "private, no-store");
  if ("closed" in result) return res.json(result);
  if (result.error === "not_found") return sendError(res, "not_found");
  if (result.error === "own_payment") return ownPayment(res);
  if (result.error === "refund_waiting") return sendError(res, "conflict", "A refund for this payment was asked for less than an hour ago, or sent again a few minutes ago, and has no outcome yet. Do not send the money back yourself. Try again later, at the latest in an hour.");
  if (result.error === "dispute_open") return sendError(res, "conflict", "The payer's bank has not decided a dispute about this payment, so it may take the money back itself. Nothing was closed. Do not send any money before it has decided.");
  if (result.error === "too_much") return sendError(res, "conflict", "This is more than can still go back by hand. What the processor has accepted can still go back by itself: have the processor send its result again first. Nothing was closed.");
  if (result.error === "unclear") return sendError(res, "conflict", "Money went back in another way, or the carrier changed an amount, and nobody has said yet what that means for a refund of this payment. Nothing was closed. Answer that first, or say that you send nothing.");
  if (result.error === "other_case") return sendError(res, "conflict", `Case ${result.case} said that it sends this money back, and that is not on record yet. Nothing was closed. Find out what was done, and record it or close under that case.`);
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
  await logAdminAccess(getServiceClient(), admin.userId, "trip", `trail-payment:${instruction.data}`, "expand", input.data.amount_minor ? `recorded ${input.data.amount_minor} as returned by hand${input.data.already_sent ? ", sent already" : ""}${input.data.whole ? ", all of it for this one" : ""}, case ${input.data.case}` : `said that nothing was returned by hand, case ${input.data.case}`);
  const result = await recordReturn(admin.userId, instruction.data, input.data);
  res.set("Cache-Control", "private, no-store");
  if ("entry" in result) return res.json(result);
  if (result.error === "not_found") return sendError(res, "not_found");
  if (result.error === "own_payment") return ownPayment(res);
  if (result.error === "sent_for_it") return sendError(res, "conflict", "Money went back already for this credit, or for one that somebody called the same money before the carrier changed the amount. Nothing was recorded. Say which one it is the same money as. Then only what is missing still has to go back.");
  if (result.error === "dispute_open" && !input.data.amount_minor) return sendError(res, "conflict", "The payer's bank has not decided a dispute about this payment, so it may take the money back itself. Nothing was recorded, and the payer cannot take this credit yet.");
  if (result.error === "refund_waiting" && !input.data.amount_minor) return sendError(res, "conflict", "The processor has a refund whose case was closed, and this credit may be the same money. Nothing was recorded. Have the processor send its result again first.");
  if (result.error === "refund_waiting" && input.data.already_sent) return sendError(res, "conflict", "The refund that this money is for was asked for less than an hour ago, or sent again a few minutes ago, and has no answer yet. Nothing was recorded. Record it again later, at the latest in an hour: that also ends the refund, so that it is not sent as well.");
  // The app asks after these whether the money has left already.
  if (result.error === "refund_waiting") return askFirst(res, "A refund for this payment has no outcome yet, so the same money can still go back by itself. Nothing was recorded. If the processor accepted it, have the processor send its result again. If it never did, close the case first. That is possible an hour after the refund was asked for.");
  if (result.error === "dispute_open") return askFirst(res, "The payer's bank has not decided a dispute about this payment, so it may take the same money back itself. Nothing was recorded.");
  if (result.error === "other_case") return askFirst(res, `Case ${result.case} already stands for this money. Nothing was recorded. Find out what was done under that case first.`);
  if (result.error === "too_much") return input.data.already_sent
    ? sendError(res, "conflict", "This is more than was charged. Nothing was recorded.") : askFirst(res, "This is more than was charged and has not gone back yet. Nothing was recorded.");
  if (result.error === "unclear") return askFirst(res, "Money went back in another way, or the carrier changed an amount, and nobody has said yet what that means for this refund. Nothing was recorded. Answer that first.");
  if (result.error === "not_owed") return askFirst(res, "This is more than what still has to go back for this refund. Nothing was recorded. If one transfer was for several refunds, record for each of them what was sent for it.");
  // The app asks after this whether all of it was for this one.
  if (result.error === "split") return sendError(res, "conflict", input.data.credit === null
    ? "Your case said that it sends money for a refund, and this is more than it said for anything else. Nothing was recorded. Record first what was sent for the refund, under the same case, and after that what was sent for something else."
    : "This is more than what still has to go back for this refund, and not all that has to go back is for it. Nothing was recorded. Record for each refund what was sent for it, under the same case, and the rest as sent for something else.", { reason: "split" });
  if (result.error === "which_credit") return sendError(res, "conflict", input.data.amount_minor ? "Say which refund or credit this money is for, or that it is for something else. Nothing was recorded." : "More than one credit waits for this answer. Say which one it is about. Nothing was recorded.");
  if (result.error === "conflict") return sendError(res, "conflict", input.data.amount_minor ? "There is no such refund or credit any more. Nothing was recorded. Look at the payment again first." : "Nobody asks this about that refund or credit any more. Nothing was recorded. Look at the payment again first.");
  sendError(res, "conflict", "This case already has another amount on record for this refund, or the entry was corrected. Correct the old entry, or use another case reference.", { reason: "other_entry" });
}));

/** One refund or credit is the same money as another one, so it does not have to go back as well. */
router.post("/admin/trail-payments/:instruction/replaced", asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const instruction = id.safeParse(req.params.instruction), input = operatorReplaced.safeParse(req.body);
  if (!instruction.success || !input.success) return sendError(res, "invalid_payload");
  await logAdminAccess(getServiceClient(), admin.userId, "trip", `trail-payment:${instruction.data}`, "expand", `said that one refund stands for another${input.data.smaller ? ", and that the smaller amount is right" : ""}, case ${input.data.case}`);
  const result = await recordReplaced(admin.userId, instruction.data, input.data);
  res.set("Cache-Control", "private, no-store");
  if ("entry" in result) return res.json(result);
  if (result.error === "not_found") return sendError(res, "not_found");
  if (result.error === "own_payment") return ownPayment(res);
  if (result.error === "refund_waiting") return sendError(res, "conflict", "One of the refunds that this is about has no outcome yet. It can still go through, and then the same money would go back twice. Nothing was recorded. Wait for its outcome first. If the processor never answers it, close the case, which is possible in an hour at the latest, and say it after that.");
  if (result.error === "other_entry") return sendError(res, "conflict", "This was recorded before and then corrected. Nothing was recorded. If it is right after all, say it once more.", { reason: "other_entry" });
  // The app asks which amount is the right one.
  if (result.error === "other_case") return sendError(res, "conflict", `Case ${result.case} said that it sends money for one of these refunds. Nothing was recorded. Find out what was done, and say this under that case.`);
  if (result.error === "smaller") return sendError(res, "conflict", "The other refund is smaller than this one, or than all that it stands for. Nothing was recorded. Is its amount the right one? Then the rest does not go back.", { reason: "smaller" });
  sendError(res, "conflict", input.data.same_as === null ? "No money went back without a name that is not spoken for already, or nobody asks this any more. Nothing was recorded." : "Somebody has said already what one of them is, or there is no such refund any more. Nothing was recorded. Look at the payment again first.");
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
  if (result.error === "own_payment") return ownPayment(res);
  sendError(res, result.error === "not_found" ? "not_found" : "invalid_payload");
}));

export default router;
