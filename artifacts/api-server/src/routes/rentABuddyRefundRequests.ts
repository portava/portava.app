/**
 * A traveller asks for a refund from the booking itself (owner decision, 2026-12-18).
 *
 *   GET  /rent-a-buddy/bookings/:bookingId/refund-request   what happened to the payment and to the last request
 *   POST /rent-a-buddy/bookings/:bookingId/refund-request   { reason, details?, after? }: store the request and act on it
 *
 * `after` is the id of the finished request that the traveller saw, if there was one. A repeated POST names the same
 * one and is the same request, so it takes no Idempotency-Key. Both answers say what our records show about the
 * payment, and never that it was cancelled before the provider has confirmed that.
 * Support reads the requests in the existing queue, GET /rent-a-buddy/admin/support/reports.
 */
import { Router, type Request, type Response } from "express";
import { asyncHandler } from "../lib/asyncHandler.js";
import { requireUser, sendError } from "../lib/http.js";
import { getServiceClient } from "../lib/supabase.js";
import type { PaymentSliceDeps, SliceOutcome } from "../services/payments/bookingPayments/deps.js";
import {
  readRefundRequest, REFUND_REASONS, REFUND_REQUEST_DETAILS_MAX, submitRefundRequest, supabaseRefundRequestStore,
  type RefundRequestReason, type RefundRequestStore,
} from "../services/payments/bookingPayments/refundRequests.js";
import { requireRentBuddyEnabled } from "./rentABuddy.js";
import { productionPaymentDeps } from "./rentABuddyPayments.js";

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** The router, over injectable dependencies (tests pass an in-memory store and the fake provider). */
export function createRefundRequestsRouter(
  makeDeps: (sc: any) => PaymentSliceDeps = productionPaymentDeps, makeRequests: (sc: any) => RefundRequestStore = supabaseRefundRequestStore,
): Router {
  const router = Router();
  const path = "/rent-a-buddy/bookings/:bookingId/refund-request"; router.use(path, refundRequestInReadersLanguage);

  const ctx = async (req: Request, res: Response) => {
    const auth = await requireUser(req, res);
    if (!auth) return null;
    const sc = getServiceClient() ?? auth.client;
    if (!(await requireRentBuddyEnabled(sc, res))) return null;
    const bookingId = String(req.params["bookingId"]);
    if (!UUID.test(bookingId)) { res.status(404).json({ error: "not_found", message: "Booking not found." }); return null; }
    return { userId: auth.user.id, bookingId, deps: makeDeps(sc), requests: makeRequests(sc) };
  };
  const send = (res: Response, o: SliceOutcome) => { res.set("Cache-Control", "private, no-store").status(o.httpStatus).json(o.body); };

  router.get(path, asyncHandler(async (req, res) => {
    const c = await ctx(req, res);
    if (c) send(res, await readRefundRequest(c.deps, c.requests, c));
  }));

  router.post(path, asyncHandler(async (req, res) => {
    const c = await ctx(req, res);
    if (!c) return;
    const { reason, details = "", after = null } = req.body ?? {};
    if (typeof reason !== "string" || !Object.hasOwn(REFUND_REASONS, reason)) return sendError(res, "invalid_payload", `reason must be one of ${Object.keys(REFUND_REASONS).join(", ")}`);
    if (typeof details !== "string" || details.length > REFUND_REQUEST_DETAILS_MAX) return sendError(res, "invalid_payload", `details must be at most ${REFUND_REQUEST_DETAILS_MAX} characters`);
    if (reason === "other" && !details.trim()) return sendError(res, "invalid_payload", "Please say what happened.");
    if (after !== null && !(typeof after === "string" && UUID.test(after))) return sendError(res, "invalid_payload", "after must be the id of a request");
    send(res, await submitRefundRequest(c.deps, c.requests, { ...c, reason: reason as RefundRequestReason, details: details.trim(), after }));
  }));

  return router;
}

export default createRefundRequestsRouter();

import { refundRequestInReadersLanguage } from "../services/rentBuddy/buddyTexts.js";
