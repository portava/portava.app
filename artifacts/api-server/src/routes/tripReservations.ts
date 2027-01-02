import { localDayString } from "../services/airport/AirportTime.js";
/**
 * Trip reservations — paste-to-import (confirm-before-commit) + manual CRUD.
 *
 * All routes are gated by the reservation_import_enabled flag and trip
 * membership.
 *
 *   POST   /trips/:tripId/reservations/import       — LLM-extract pasted text →
 *          rows land as status 'pending_confirm'. NEVER touches the trip plan.
 *   POST   /trips/:tripId/reservations              — manual create (confirmed)
 *   GET    /trips/:tripId/reservations?status=      — list for members (what each may read: server/trips/bookingAnswer.ts)
 *   PATCH  /trips/:tripId/reservations/:id          — creator or owner/co_host
 *   POST   /trips/:tripId/reservations/:id/confirm  — {addToPlan?} plan item only here
 *   POST   /trips/:tripId/reservations/:id/dismiss
 *   DELETE /trips/:tripId/reservations/:id          — creator or trip owner
 */
import { Router } from "express";
import { createHash,randomUUID } from "node:crypto";
import { z } from "zod";
import { asyncHandler } from "../lib/asyncHandler.js";
import {
  tripKernelClient,
  readCommandEnvelope,
  executeTripCommand,
  sendKernelRejection,
  setTripVersionHeader,
} from "../domain/trips/commands/tripKernel.js";
import { requireUser, requireTripMember, sendError } from "../lib/http.js";
import { canManageBooking } from "../domain/trips/policies/tripPolicy.js";
import { sendTripRefusal } from "../domain/trips/contracts/tripReasonCodes.js";
import { reservationHistoryGate } from "../domain/trips/events/tripReservationHistory.js";
import { getServiceClient } from "../lib/supabase.js"; import { onlyLayoversInTheWay } from "../domain/trips/commands/layoverOverlap.js"; import { refuseTripActionIfRestricted } from "../lib/tripTrustGate.js"; import { calendarMoments, earlierTimes, endForPlan, reviewAsWritten, withBookingTimes, withBookingZones } from "../server/trips/planItemTimes.js"; import { afterReview, moveLinked } from "../server/trips/linkedPlanItem.js"; import { storedMs, typedInPlan } from "../domain/trips/services/PlanItemTime.js";
import { isFlagEnabled } from "../lib/featureFlags.js"; import { bookingAnswer, bookingOpens, isUnsettledBooking, linkedBookings, openBookings } from "../server/trips/bookingAnswer.js";
import { extractReservations, RESERVATION_TYPES } from "../server/trips/integrationAdapters/reservationExtract.js";

const router = Router();
const UUID_RE = /^[0-9a-f-]{36}$/i;

const RESERVATION_STATUSES = ["pending_confirm", "confirmed", "dismissed"] as const;

/** reservation type → trip_plan_items category */
const PLAN_CATEGORY_MAP: Record<string, string> = {
  stay:      "accommodation",
  flight:    "transport",
  transport: "transport",
  activity:  "activity",
  other:     "other",
};

/** Parse a model/user-supplied datetime; null when unusable (never guess). */
function toIsoOrNull(value: string | null | undefined): string | null {
  // storedMs, as the database: an hour without an offset keeps its digits. Date.parse read it on this server's own clock.
  const t = storedMs(value);
  if (t === null) return null;
  return new Date(t).toISOString();
}

// ── Shared preamble: auth + flag + trip + membership ──────────────────────────

async function requireReservationMember(
  req: any,
  res: any,
): Promise<{ sc: any; userId: string; trip: any; role: string } | null> {
  const auth = await requireUser(req, res);
  if (!auth) return null;
  const { user } = auth;

  const { tripId } = req.params;
  if (!UUID_RE.test(tripId)) { sendError(res, "invalid_payload", "Invalid tripId"); return null; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured"); return null; }

  if (!(await isFlagEnabled(sc, "reservation_import_enabled"))) {
    sendError(res, "feature_disabled", "Reservation import is not enabled");
    return null;
  }

  // `error` is bound because `!trip` is this gate's whole answer. Unbound, a
  // failed read became "Trip not found" — a confident, non-retryable claim
  // about a trip nobody actually looked at. Unreadable is not absent.
  const { data: trip, error: tripErr } = await sc
    .from("trips")
    .select("id, owner_id, timezone")
    .eq("id", tripId)
    .maybeSingle();
  if (tripErr) {
    sendError(res, "degraded_unavailable", "We could not read this trip right now. Please try again shortly.");
    return null;
  }
  if (!trip) { sendError(res, "not_found", "Trip not found"); return null; }

  // §6.1 canManageBooking: any accepted crew member may read and edit
  // reservations. requireTripMember already answers "owner" for the trip's
  // owner_id with no membership row, so one call covers both.
  const membership = await requireTripMember(sc, tripId, user.id);
  const booking = await canManageBooking(sc, { userId: user.id }, tripId, "read", { role: membership?.role ?? null });
  if (!booking.allowed) { sendTripRefusal(res, "not_member", booking.reason, "You must be an accepted trip member"); return null; }
  const role = membership?.role ?? "owner";

  return { sc, userId: user.id, trip, role };
}

/** Fetch a reservation row belonging to this trip; writes 404 when absent. */
async function fetchReservation(
  sc: any,
  res: any,
  tripId: string,
  reservationId: string, viewerId: string,
): Promise<any | null> {
  if (!UUID_RE.test(reservationId)) {
    sendError(res, "invalid_payload", "Invalid reservation id");
    return null;
  }
  // `error` bound (census-trips §79). supabase-js RESOLVES on a database error,
  // so an unread row answered 404 "Reservation not found" to edit, confirm,
  // dismiss, delete, history and compensation — a non-retryable sentence about
  // a booking that is still there. Unreadable is 503; absent stays 404.
  const { data, error } = await sc.from("trip_reservations").select("*").eq("id", reservationId).eq("trip_id", tripId).maybeSingle();
  if (error) { sendError(res, "degraded_unavailable", "We could not read this reservation right now. Please try again shortly."); return null; }
  const opens = data ? await bookingOpens(sc, viewerId, data) : "closed"; if (opens === "unchecked") { sendError(res, "degraded_unavailable", "We could not check this reservation right now. Please try again shortly."); return null; }
  if (opens === "closed") { sendError(res, "not_found", "Reservation not found"); return null; } return data;
}

/** `If-Match: 3` or `If-Match: "3"` → 3; absent or unparseable → null. */
function readIfMatch(req: any): number | null {
  const raw = req.headers?.["if-match"];
  const text = Array.isArray(raw) ? raw[0] : raw;
  if (typeof text !== "string") return null;
  const m = /^\s*(?:W\/)?"?(\d+)"?\s*$/.exec(text);
  return m ? Number(m[1]) : null;
}

/** creator OR trip owner/co_host may edit / confirm / dismiss. */
function canManageReservation(reservation: any, userId: string, role: string): boolean {
  if ((reservation as any).user_id === userId) return true;
  return role === "owner" || role === "co_host";
}

const calendarReview=z.discriminatedUnion('mode',[
  z.object({mode:z.literal('timed'),origin:z.string().uuid(),destination:z.string().uuid(),version:z.number().int().nonnegative()}).strict(),
  z.object({mode:z.literal('lodging'),version:z.number().int().nonnegative()}).strict(),
  z.object({mode:z.literal('withdraw'),version:z.number().int().nonnegative()}).strict(),
]);
const calendarRoute=asyncHandler(async(req,res)=>{
  const ctx=await requireReservationMember(req,res);if(!ctx)return;
  const input=req.method==='POST'?calendarReview.safeParse(req.body):z.object({search:z.string().trim().max(100).optional()}).strict().safeParse(req.query);
  if(!UUID_RE.test(req.params.id) || !input.success)return sendError(res,'invalid_payload');
  res.set('Cache-Control','private, no-store'); if(input.data && 'mode' in input.data && input.data.mode==='timed'){const exact=await calendarMoments(ctx.sc,ctx.trip.id,req.params.id);if(!exact)return sendError(res,'degraded_unavailable');if(exact.missing)return sendError(res,'invalid_payload',exact.missing);if(exact.store){const version=await storeMoments(ctx,req.params.id,input.data.version,exact.store);if(typeof version==='string')return sendError(res,version);input.data.version=version;}}
  const {data,error}=await ctx.sc.rpc('trip_reservation_calendar_review',{actor:ctx.userId,target:ctx.trip.id,item:req.params.id,p:input.data});
  if(error)return sendError(res,'degraded_unavailable');
  if(data?.error)return sendError(res,data.error==='forbidden'?'forbidden':'conflict');
  res.json(data);
});
router.route('/trips/:tripId/reservations/:id/calendar').get(calendarRoute).post(calendarRoute);

const linkChange = z.discriminatedUnion("action", [
  z.object({action:z.literal("link"),trip:z.string().uuid(),version:z.number().int().nonnegative(),note:z.string().max(1000).optional()}).strict(),
  z.object({action:z.literal("unlink"),trip:z.string().uuid()}).strict(),
]);
const reservationLinks = asyncHandler(async (req,res) => {
  const ctx = await requireReservationMember(req,res);
  if (!ctx) return;
  const body = req.method === "POST" ? linkChange.safeParse(req.body) : null;
  if ((req.params.id && !UUID_RE.test(req.params.id)) || (body && !body.success)) return sendError(res,"invalid_payload");
  if (body?.success && body.data.action==="link" && await refuseTripActionIfRestricted(res,ctx.sc,body.data.trip,ctx.userId,"change_shared_plan")) return;
  const {data,error} = await ctx.sc.rpc("trip_reservation_links_for",{
    actor:ctx.userId,target:ctx.trip.id,item:req.params.id ?? null,p:body?.data ?? {},
  });
  if (error || !data) return sendError(res,"degraded_unavailable");
  if (data.error) return sendError(res,data.error === "forbidden" ? "forbidden" : "conflict"); const linked = Array.isArray(data.links) ? await linkedBookings(ctx.sc,ctx.userId,data.links) : {}; if (!linked) return sendError(res,"degraded_unavailable");
  res.set("Cache-Control","private, no-store").json({...data,...linked});
});
router.get("/trips/:tripId/linked-reservations",reservationLinks);
router.route("/trips/:tripId/reservations/:id/links").get(reservationLinks).post(reservationLinks);

// ── POST /trips/:tripId/reservations/import ───────────────────────────────────

const ImportSchema = z.object({
  command:z.string().uuid().optional(),
  text: z.string().min(1).max(20_000),
});

router.post("/trips/:tripId/reservations/import", asyncHandler(async (req, res) => {
  const ctx = await requireReservationMember(req, res);
  if (!ctx) return;
  const { sc, userId, trip } = ctx;

  const parsed = ImportSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "text is required (max 20000 chars)");
    return;
  }
  const { text } = parsed.data;

  const extraction = await extractReservations(text);
  if (extraction.error) {
    // Honest empty import — nothing inserted, nothing guessed.
    res.json({ reservations: [], error: "extraction_failed" });
    return;
  }
  if (extraction.reservations.length === 0) {
    res.json({ reservations: [] });
    return;
  }

  // ── §15.2: a RE-import is a new VERSION of a fact, not a second fact ──────
  //
  // census-trips TR290. §15.2 asks for cancellation / refund policies
  // "imported as VERSIONED facts, treated with provenance and confidence".
  // Provenance and confidence were already kept per row (0172's `raw_text`,
  // `extraction`, `extraction_confidence`) and 2784 added the version:
  // `trip_reservations.version`, bumped by trigger on every UPDATE, with an
  // append-only `trip_reservation_events` row naming the keys that changed.
  //
  // What was missing was the writer. This route INSERTED unconditionally, so
  // pasting the airline's "your booking has changed" email produced a SECOND
  // reservation beside the first — two rows, two cancellation deadlines, no
  // relation between them and nothing to say which is current. The policy had
  // no history because it had no identity.
  //
  // THE MATCH, AND WHY IT IS THIS NARROW. `confirmation_ref` is the only
  // identifier a booking carries that survives a reschedule (the times are
  // exactly what changes). It is matched together with `type`, and ONLY when
  // it resolves to exactly ONE live row: one PNR routinely covers an outbound
  // and a return, and collapsing two flights into one is a worse outcome than
  // a duplicate a member can delete. An ambiguous ref therefore inserts, and
  // the response says so rather than picking.
  //
  // Re-reading the email does not un-confirm a booking the member already
  // confirmed: only the FACTS move, and `updated_at` with them. One that they
  // dismissed waits for them again: they have just asked for it.
  // One key per (reference, type). JSON rather than a joined string so a
  // reference that happens to contain the separator cannot collide with a
  // different pair — a booking reference is whatever the airline printed.
  const refTypeKey = (ref: string, type: string) => JSON.stringify([ref.trim(), type]);
  const refsWanted = [...new Set(
    extraction.reservations
      .map((r) => (typeof r.confirmationRef === "string" ? r.confirmationRef.trim() : ""))
      .filter((ref) => ref.length > 0),
  )];
  type Prior = { id: string; version: number; title:string; location_name:string|null; extraction: { occurrenceRef?: string;title?:string;locationName?:string } | null };
  const existingByKey = new Map<string, Prior[]>();
  if (refsWanted.length > 0) {
    const { data: priorRows, error: priorErr } = await sc
      .from("trip_reservations")
      .select("id, type, confirmation_ref, status, version, extraction, title, location_name, starts_at, ends_at, created_from")
      .eq("user_id", userId)
      .eq("trip_id", (trip as any).id)
      .in("confirmation_ref", refsWanted);
    // FAIL CLOSED. supabase-js RESOLVES on a database error, so an unbound
    // error here reads exactly like "no reservation has this reference" and
    // the import would go on to insert a duplicate of every booking on the
    // trip. The import is safe to retry; a duplicated itinerary is not.
    if (priorErr) {
      req.log?.error({ err: priorErr, tripId: (trip as any).id }, "reservation import: existing-reference lookup failed — refusing to import");
      sendError(res, "degraded_unavailable", "We could not check this trip's existing bookings right now. Please try again shortly.");
      return;
    }
    for (const row of ((priorRows ?? []) as any[])) {
      if (String(row.status) === "cancelled") continue;
      const key = refTypeKey(String(row.confirmation_ref), String(row.type));
      const seen = existingByKey.get(key) ?? [];
      seen.push(row);
      existingByKey.set(key, seen);
    }
  }

  // Every extracted row lands as pending_confirm — extraction NEVER
  // auto-commits to the plan; that only happens via explicit /confirm.
  const rows = extraction.reservations.map((r) => ({
    trip_id:                  (trip as any).id,
    user_id:                  userId,
    type:                     r.type,
    title:                    r.title,
    starts_at:                toIsoOrNull(r.startsAt),
    ends_at:                  toIsoOrNull(r.endsAt),
    location_name:            r.locationName ?? null,
    confirmation_ref:         r.confirmationRef?.trim() || null,
    cancellation_deadline_at: toIsoOrNull(r.cancellationDeadlineAt),
    raw_text:                 text,
    extraction:               r as unknown as Record<string, unknown>,
    extraction_confidence:    r.confidence,
    status:                   "pending_confirm",
    created_from:             "paste",
  }));

  // Split the extraction into the rows that are a NEW version of a booking
  // this trip already holds, and the rows that are new bookings.
  type ImportRow = (typeof rows)[number];
  const updates: { prior: Prior; original: ImportRow }[] = [];
  const inserts: ImportRow[] = [];
  let ambiguousReferences = 0;
  for (const row of rows) {
    const ref = row.confirmation_ref;
    if (!ref) { inserts.push(row); continue; }
    const prior = existingByKey.get(refTypeKey(ref, row.type)) ?? [];
    const siblings = rows.filter(other => other.type === row.type && other.confirmation_ref === ref);
    const occurrence = row.extraction.occurrenceRef;
    const matches = occurrence
      ? prior.filter(other => other.extraction?.occurrenceRef === occurrence)
      : prior;
    const ambiguous = matches.length > 1 || (occurrence
      ? siblings.some(other => other !== row && other.extraction.occurrenceRef === occurrence)
        || (matches.length === 0 && prior.some(other => !other.extraction?.occurrenceRef))
      : siblings.length > 1 || prior.some(other => other.extraction?.occurrenceRef));
    if (ambiguous) ambiguousReferences++;
    if (ambiguous || !matches.length) inserts.push(row);
    else updates.push({ prior: matches[0]!, original: row });
  }

  const changes=[...updates.map(({prior,original})=>({id:prior.id,facts:{...original,extraction:{...original.extraction,...earlierTimes(prior)},
    title:prior.extraction?.title && prior.title!==prior.extraction.title ? prior.title : original.title,
    location_name:prior.extraction && prior.location_name!==(prior.extraction.locationName??null) ? prior.location_name : original.location_name}})),
    ...inserts.map(facts=>({facts}))];
  const prior=Object.fromEntries([...existingByKey.values()].flat().map(row=>[row.id,row.version]));
  const {data,error}=await sc.rpc('trip_write_reservation_import',{actor:userId,target:trip.id,
    batch:{refs:refsWanted,prior,changes,ambiguous:ambiguousReferences,command:parsed.data.command??null,hash:createHash('sha256').update(text).digest('hex')}});
  if(error?.code==='P4127')return sendError(res,'conflict','This confirmation matches a linked booking. Review the occurrence on the original trip.');
  if(error)return sendError(res,'degraded_unavailable','Could not save these reservations.'); if(!data || data.error)return sendError(res,data?.error==='forbidden'?'forbidden':'conflict','Review current reservations before importing again.');
  const pasted=(data.reservations??[]) as any[],dismissed=pasted.filter(b=>b.status==='dismissed').map(b=>b.id); // pasted again is asked for again: these wait for their owner's confirmation once more
  const again=dismissed.length?await sc.from("trip_reservations").update({status:'pending_confirm',updated_at:new Date().toISOString()}).in('id',dismissed).eq('user_id',userId).eq('status','dismissed').select('*'):{data:[],error:null}; if(again.error || !Array.isArray(again.data))return sendError(res,'degraded_unavailable','Could not save these reservations.');
  res.status(201).json(Array.isArray(data.reservations)?{...data,reservations:(await withBookingZones(sc,trip.id,pasted.map(b=>again.data.find((a:any)=>a.id===b.id)??b))).map(b=>bookingAnswer(userId,b))}:data);
}));
// ── POST /trips/:tripId/reservations (manual create) ──────────────────────────

const IsoDatetime = z
  .string()
  .max(40)
  .refine((s) => storedMs(s) !== null, "must be an ISO 8601 datetime");

const ManualCreateSchema = z.object({
  type:                   z.enum(RESERVATION_TYPES),
  title:                  z.string().min(1).max(300),
  startsAt:               IsoDatetime.optional(),
  endsAt:                 IsoDatetime.optional(),
  locationName:           z.string().max(300).optional(),
  confirmationRef:        z.string().max(100).optional(),
  cancellationDeadlineAt: IsoDatetime.optional(),
});

router.post("/trips/:tripId/reservations", asyncHandler(async (req, res) => {
  const ctx = await requireReservationMember(req, res);
  if (!ctx) return;
  const { sc, userId, trip } = ctx;

  const parsed = ManualCreateSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid body");
    return;
  }
  const b = parsed.data;

  const { data: reservation, error } = await sc
    .from("trip_reservations")
    .insert({
      trip_id:                  (trip as any).id,
      user_id:                  userId,
      type:                     b.type,
      title:                    b.title,
      starts_at:                toIsoOrNull(b.startsAt),
      ends_at:                  toIsoOrNull(b.endsAt),
      location_name:            b.locationName ?? null,
      confirmation_ref:         b.confirmationRef ?? null,
      cancellation_deadline_at: toIsoOrNull(b.cancellationDeadlineAt),
      raw_text:                 null,
      extraction:               null,
      extraction_confidence:    null,
      status:                   "confirmed",
      created_from:             "manual",
    })
    .select("*")
    .single();
  if (error) { sendError(res, "db_error", error.message); return; }

  res.status(201).json({ reservation: bookingAnswer(userId, reservation) });
}));

// ── GET /trips/:tripId/reservations ───────────────────────────────────────────

router.get("/trips/:tripId/reservations", asyncHandler(async (req, res) => {
  const ctx = await requireReservationMember(req, res);
  if (!ctx) return;
  const { sc, trip } = ctx;

  const status = typeof req.query.status === "string" ? req.query.status.trim() : "";
  if (status && !(RESERVATION_STATUSES as readonly string[]).includes(status)) {
    sendError(res, "invalid_payload", `status must be one of: ${RESERVATION_STATUSES.join(", ")}`);
    return;
  }

  let query = sc
    .from("trip_reservations")
    .select("*")
    .eq("trip_id", (trip as any).id)
    .order("starts_at", { ascending: true });
  if (status) query = query.eq("status", status);

  const { data, error } = await query;
  if (error) { sendError(res, "db_error", error.message); return; }
  const { open, notShown } = await openBookings(sc, ctx.userId, (data as any[]) ?? []); res.json({ reservations: (await withBookingZones(sc, (trip as any).id, open)).map(r=>({...bookingAnswer(ctx.userId,r),canReviewCalendar:r.user_id===ctx.userId && r.status==="confirmed"})), notShown });
}));

// ── PATCH /trips/:tripId/reservations/:id ─────────────────────────────────────

const PatchSchema = z.object({
  type:                   z.enum(RESERVATION_TYPES).optional(),
  title:                  z.string().min(1).max(300).optional(),
  startsAt:               IsoDatetime.nullable().optional(),
  endsAt:                 IsoDatetime.nullable().optional(),
  locationName:           z.string().max(300).nullable().optional(),
  confirmationRef:        z.string().max(100).nullable().optional(),
  cancellationDeadlineAt: IsoDatetime.nullable().optional(),
});

router.patch("/trips/:tripId/reservations/:id", asyncHandler(async (req, res) => {
  const ctx = await requireReservationMember(req, res);
  if (!ctx) return;
  const { sc, userId, trip, role } = ctx;

  const reservation = await fetchReservation(sc, res, (trip as any).id, req.params.id, ctx.userId);
  if (!reservation) return;

  if (!canManageReservation(reservation, userId, role)) {
    sendError(res, "forbidden", "Only the reservation creator or trip owner/co-host can edit it");
    return;
  }

  const parsed = PatchSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid body");
    return;
  }
  const p = parsed.data; if (p.confirmationRef !== undefined && reservation.user_id !== userId) { sendError(res, "forbidden", "Only the person whose booking it is can change its code"); return; } // they do not see it, and the import finds the booking by it

  const patch: Record<string, any> = { updated_at: new Date().toISOString() };
  if (p.type                   !== undefined) patch.type                     = p.type;
  if (p.title                  !== undefined) patch.title                    = p.title;
  if (p.startsAt               !== undefined) patch.starts_at                = toIsoOrNull(p.startsAt);
  if (p.endsAt                 !== undefined) patch.ends_at                  = toIsoOrNull(p.endsAt);
  if (p.locationName           !== undefined) patch.location_name            = p.locationName;
  if (p.confirmationRef        !== undefined) patch.confirmation_ref         = p.confirmationRef;
  if (p.cancellationDeadlineAt !== undefined) patch.cancellation_deadline_at = toIsoOrNull(p.cancellationDeadlineAt);

  // §18.3 (2784): optimistic concurrency on the ROW version. An If-Match that
  // names a version the row no longer has is a conflict, stated by name, and
  // nothing is written. Legacy behaviour — last write wins — where the gate is
  // off or the schema is not there.
  const history = await reservationHistoryGate(sc);
  const ifMatch = readIfMatch(req);
  if (history.enabled && ifMatch !== null) {
    if (ifMatch !== Number((reservation as any).version ?? 0)) {
      sendTripRefusal(res, "conflict", "TRIP_VERSION_CONFLICT",
        `If-Match ${ifMatch} does not match the reservation's version ${(reservation as any).version}`);
      return;
    }
    const { data: updated, error } = await sc
      .from("trip_reservations")
      .update(patch)
      .eq("id", (reservation as any).id)
      .eq("version", ifMatch)
      .select("*")
      .maybeSingle();
    if (error) { sendError(res, "db_error", error.message); return; }
    if (!updated) {
      sendTripRefusal(res, "conflict", "TRIP_VERSION_CONFLICT", "The reservation changed while you were editing it");
      return;
    }
    res.setHeader("ETag", String((updated as any).version));
    res.json({ reservation: bookingAnswer(userId, updated) });
    return;
  }
  const { data: updated, error } = await sc
    .from("trip_reservations")
    .update(patch)
    .eq("id", (reservation as any).id)
    .select("*")
    .single();
  if (error) { sendError(res, "db_error", error.message); return; }
  if (history.enabled) res.setHeader("ETag", String((updated as any).version));

  res.json({ reservation: bookingAnswer(userId, updated) });
}));

// ── POST /trips/:tripId/reservations/:id/confirm ──────────────────────────────

const ConfirmSchema = z.object({
  addToPlan: z.boolean().optional().default(false),
  reviewed:z.object({version:z.number().int().nonnegative(),title:z.string().trim().min(1).max(300),type:z.enum(RESERVATION_TYPES),
    startsAt:z.string().datetime({offset:true}).nullable(),endsAt:z.string().datetime({offset:true}).nullable(),written:z.array(z.enum(["startsAt","endsAt"])).optional(), // these are digits, no instants (reviewAsWritten, which also compares the two)
    exact:z.array(z.enum(["startsAt","endsAt"])).optional()}).strict().optional(), // these were read in the zone in which the form showed an exact time
});

router.post("/trips/:tripId/reservations/:id/confirm", asyncHandler(async (req, res) => {
  const ctx = await requireReservationMember(req, res);
  if (!ctx) return;
  const { sc, userId, trip, role } = ctx;

  const reservation = await fetchReservation(sc, res, (trip as any).id, req.params.id, ctx.userId);
  if (!reservation) return;

  if (!canManageReservation(reservation, userId, role)) {
    sendError(res, "forbidden", "Only the reservation creator or trip owner/co-host can confirm it");
    return;
  }

  const parsed = ConfirmSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid body");
    return;
  }
  const { addToPlan } = parsed.data; if (addToPlan && await refuseTripActionIfRestricted(res, sc, (trip as any).id, userId, "change_shared_plan")) return; if (addToPlan && await refuseLinkedPrivatePlan(res, sc, reservation, userId)) return; // census-trips §84 / TRV2-08 (lane C reading): adding it to a GROUP trip's plan is hosting; refused before the confirm so nothing is half-done

  const again=()=>confirmedAsReviewed(res,sc,{userId,trip,addToPlan},reservation.id,parsed.data.reviewed); /* the reply to the same review was lost, or it came twice */ const review=reviewAsWritten(reservation,parsed.data.reviewed); if(!review.ok && review.code==='conflict' && await again())return; if(!review.ok)return sendError(res,review.code,review.message); const {reviewed,extraction}=review;
  const planClient=addToPlan ? await tripKernelClient(sc) : null;
  const apart=!!reviewed?.startsAt && !!reviewed.endsAt && Date.parse(reviewed.endsAt)<Date.parse(reviewed.startsAt); // a journey over two clocks: the plan item cannot hold this end, so the command below would refuse all of it
  if(reviewed && planClient && !apart) {
    const env=readCommandEnvelope(req);
    if(!env.ok)return sendError(res,'invalid_payload',env.message); if(extraction){const {data:kept,error}=await sc.from("trip_reservations").update({starts_at:reviewed.startsAt,ends_at:reviewed.endsAt,extraction,updated_at:new Date().toISOString()}).eq("id",reservation.id).eq("trip_id",trip.id).eq("version",reviewed.version).select("version").maybeSingle();if(error)return sendError(res,'degraded_unavailable');if(!kept)return (await again()) || sendError(res,'conflict','The reservation changed. Review the latest version.');reviewed.version=Number((kept as any).version);} // the command below does not know the text: it comes first, with its times
    const confirm=(expected_trip:number|null)=>sc.rpc('trip_confirm_reviewed_reservation',{actor:userId,target:trip.id,item:reservation.id,
      p:reviewed,expected_trip}); let {data,error}=await confirm(env.expectedTripVersion??null);
    if(!error && data?.error==='conflict')({data,error}=await confirmPastLayovers({sc,planClient,userId,trip,log:req.log},{...reservation,...(extraction && {extraction,version:reviewed.version})},reviewed,env.expectedTripVersion??null,()=>confirm(null)) ?? {data,error}); if(error)return sendError(res,'degraded_unavailable');
    if(data?.error==='conflict' && await again())return; if(!data || data.error)return sendError(res,data?.error==='forbidden'?'forbidden':'conflict','Review the current reservation and plan.');
    await afterReview(req,planClient,trip.id,userId,data);
    setTripVersionHeader(res,data.tripVersion);
    res.json(data.reservation?{...data,reservation:bookingAnswer(userId,data.reservation)}:data);return;
  }
  if (reviewed && addToPlan && !planClient) {
    const {data:linked,error}=await sc.from('trip_plan_items').select('starts_at, ends_at, category, notes')
      .eq('trip_id',trip.id).eq('source_type','manual').eq('source_id',reservation.id).is('removed_at',null).maybeSingle();
    if (error) return sendError(res,'degraded_unavailable');
    const instant=(value:string|null)=>value ? Date.parse(value) : null;
    const plan=linked && endForPlan({...reservation,type:reviewed.type,starts_at:reviewed.startsAt,ends_at:reviewed.endsAt,...(extraction?{extraction}:{})},linked.notes ?? null);
    if (linked && (Object.values(typedInPlan(linked)).includes(true) || instant(linked.starts_at)!==instant(reviewed.startsAt) || instant(linked.ends_at)!==instant(plan!.ends_at) || (linked.notes ?? null)!==plan!.notes
        || linked.category!==(PLAN_CATEGORY_MAP[reviewed.type]??'other'))) {
      return sendError(res,'degraded_unavailable','This booking is already on the plan with other details, and we cannot change it there right now. Nothing was saved. You can confirm it without adding it to the plan.');
    }
  }
  const canonical=reviewed?{title:reviewed.title,type:reviewed.type,starts_at:reviewed.startsAt,ends_at:reviewed.endsAt,...(extraction?{extraction}:{})}:{};
  let confirming=sc.from("trip_reservations").update({ ...canonical,status:"confirmed",updated_at:new Date().toISOString() })
    .eq("id",reservation.id).eq("trip_id",trip.id).eq("status",reservation.status); // not over an answer that came in between
  if(reviewed) confirming=confirming.eq("version",reviewed.version);
  let {data:updated,error}=await confirming.select("*").maybeSingle(); if(!error && !updated && !reviewed)({data:updated,error}=await alreadyInState(sc,reservation.id,"confirmed"));
  if(error){sendError(res,"db_error",error.message);return;}
  if(!updated){if(await again())return; sendError(res,"conflict","The reservation changed. Review the latest version.");return;}
  let planItem: any = null;
  if (addToPlan) {
    // Duplicate guard: one plan item per reservation (source_id = reservation id).
    // supabase-js RESOLVES on a DB error, so an unbound `error` read an
    // unreadable trip_plan_items as "not in the plan yet" and added a SECOND
    // plan item for this reservation on every confirm — two identical hotel /
    // flight rows in the trip timeline, each visible to the whole crew. The
    // reservation itself is already confirmed above and that update is
    // idempotent, so refusing here leaves a retry clean.
    const { data: dup, error: dupErr } = await sc
      .from("trip_plan_items")
      .select("id, version, starts_at, ends_at, category, notes")
      .eq("trip_id", (trip as any).id)
      .eq("source_type", "manual")
      .eq("source_id", updated.id)
      .is("removed_at", null)
      .maybeSingle();

    if (dupErr) {
      req.log.error({ err: dupErr, reservationId: updated.id }, "reservation plan-item duplicate check failed — reservation confirmed, plan item not added");
      sendError(res, "db_error", dupErr.message);
      return;
    }

    const startsAt: string | null = updated.starts_at ?? null, category = PLAN_CATEGORY_MAP[updated.type] ?? "other", dayDate = startsAt ? (await withBookingTimes(sc, trip.id, [updated]))[0].plan_time.day ?? localDayString(trip.timezone ?? "UTC", new Date(startsAt)) : null; // the day of the hour that the plan shows
    const plan = endForPlan(updated, dup ? dup.notes ?? null : null); // the crew reads the notes: the booking code stays with the booking
    if (dup) {
      planItem = apart && planClient ? await moveLinked(req, res, planClient, trip.id, userId, dup, { category, day_date: dayDate, starts_at: startsAt, ...plan }) : dup; if (!planItem) return;
    } else {
      // Trip Kernel path (§4.1 ADD_PLAN, capability crew). requireReservationMember
      // + canManageReservation above are the authorization; the kernel re-checks
      // crew. The payload is the direct insert's column set, key for key. Off =>
      // the insert below.
      if (planClient) {
        const env = readCommandEnvelope(req);
        if (!env.ok) { sendError(res, "invalid_payload", env.message); return; }
        const r = await executeTripCommand(planClient, {
          commandId: randomUUID(),
          tripId: (trip as any).id,
          actorUserId: userId,   // always from token
          expectedTripVersion: env.expectedTripVersion,
          idempotencyKey: env.idempotencyKey,
          type: "ADD_PLAN",
          payload: {
            title:               updated.title,
            category,
            status:              "confirmed",
            source_type:         "manual",
            source_id:           updated.id,
            day_date:            dayDate,
            starts_at:           startsAt,
            ends_at:             plan.ends_at,
            location_name:       updated.location_name ?? null,
            lat:                 null,
            lng:                 null,
            location_is_private: false,
            notes:               plan.notes,
            sort_order:          0,
            lock_type:           startsAt ? "fixed" : "flexible",
            visibility:          "members",
          },
        });
        if (!r.ok) { const there = await placedMeanwhile(sc, trip.id, updated.id, r.code); if (there) res.json({ reservation: bookingAnswer(userId, updated), planItem: there }); else sendKernelRejection(res, r, req.log); return; }
        setTripVersionHeader(res, r.version);
        res.json({ reservation: bookingAnswer(userId, updated), planItem: r.result });
        return;
      }
      // trip-kernel:legacy-path — flag-off twin of ADD_PLAN above.
      // Column shape mirrors POST /trips/:tripId/plan/items (src/routes/trips.ts).
      const { data: item, error: planError } = await sc
        .from("trip_plan_items")
        .insert({
          trip_id:             (trip as any).id,
          creator_id:          userId, // always from token
          title:               updated.title,
          category,
          status:              "confirmed",
          source_type:         "manual",
          source_id:           updated.id,
          day_date:            dayDate,
          starts_at:           startsAt,
          ends_at:             plan.ends_at,
          location_name:       updated.location_name ?? null,
          lat:                 null,
          lng:                 null,
          location_is_private: false,
          notes:               plan.notes,
          sort_order:          0,
          lock_type:           startsAt ? "fixed" : "flexible",
          visibility:          "members",
        })
        .select("*")
        .single();
      planItem = item ?? await placedMeanwhile(sc, trip.id, updated.id, planError?.code);
      if (!planItem) { sendError(res, "db_error", planError?.message); return; }
    }
  }

  res.json({ reservation: bookingAnswer(userId, updated), planItem });
}));

// ── POST /trips/:tripId/reservations/:id/dismiss ──────────────────────────────

router.post("/trips/:tripId/reservations/:id/dismiss", asyncHandler(async (req, res) => {
  const ctx = await requireReservationMember(req, res);
  if (!ctx) return;
  const { sc, userId, trip, role } = ctx;

  const reservation = await fetchReservation(sc, res, (trip as any).id, req.params.id, ctx.userId);
  if (!reservation) return;

  if (!canManageReservation(reservation, userId, role)) {
    sendError(res, "forbidden", "Only the reservation creator or trip owner/co-host can dismiss it");
    return;
  }

  let { data: updated, error } = await sc
    .from("trip_reservations")
    .update({ status: "dismissed", updated_at: new Date().toISOString() })
    .eq("id", (reservation as any).id).eq("status", (reservation as any).status)
    .select("*").maybeSingle(); if (!error && !updated) ({ data: updated, error } = await alreadyInState(sc, (reservation as any).id, "dismissed"));
  if (error) { sendError(res, "db_error", error.message); return; }
  if (!updated) { sendError(res, "conflict", "This booking was changed meanwhile, so it was not dismissed. Look at it again before you decide."); return; }

  res.json({ reservation: bookingAnswer(userId, updated) });
}));

// ── DELETE /trips/:tripId/reservations/:id ────────────────────────────────────

router.delete("/trips/:tripId/reservations/:id", asyncHandler(async (req, res) => {
  const ctx = await requireReservationMember(req, res);
  if (!ctx) return;
  const { sc, userId, trip, role } = ctx;

  const reservation = await fetchReservation(sc, res, (trip as any).id, req.params.id, ctx.userId);
  if (!reservation) return;

  // Delete is stricter than edit: creator or trip OWNER only — §6.1
  // canManageBooking("delete"), with the creator read off the row in hand.
  const del = await canManageBooking(sc, { userId }, (trip as any).id, "delete",
    { role, reservationCreatorId: (reservation as any).user_id ?? null });
  if (!del.allowed) {
    sendTripRefusal(res, "forbidden", del.reason, "Only the reservation creator or trip owner can delete it");
    return;
  }

  // A linked plan changes the shared itinerary. Authorize before asking the
  // database to cancel both records, including on a retry after a lost reply.
  const history = await reservationHistoryGate(sc);
  if (history.enabled || history.reason === "flag_off") {
    const match = readIfMatch(req);
    if (history.enabled && match !== null && match !== reservation.version && !["cancelled", "dismissed"].includes(reservation.status)) {
      return sendTripRefusal(res, "conflict", "TRIP_VERSION_CONFLICT", "Review the latest reservation before cancelling.");
    }
    // Pre-history deployments lack both reviewed versions and the v2 writer.
    if (reservation.version != null) {
      const { data: plan, error: planError } = await sc.from("trip_plan_items")
        .select("id, status, version").eq("trip_id", trip.id).eq("source_type", "manual")
        .eq("source_id", reservation.id).is("removed_at", null).maybeSingle();
      if (planError) return sendError(res, "degraded_unavailable", "Could not verify the linked plan. Please retry.");
      if (plan) {
        if (await refuseTripActionIfRestricted(res, sc, trip.id, userId, "change_shared_plan")) return; if (plan.status !== "cancelled" && reservation.user_id !== userId && await refusePrivateItemChange(res, sc, { tripId: trip.id, itemId: plan.id, userId }, ["status"])) return;
        const { data, error } = await sc.rpc("trip_cancel_reviewed_reservation", {
          actor: userId, target: trip.id, item: reservation.id, expected_version: reservation.version,
          plan_id: plan.id, expected_plan_version: plan.version,
        });
        if (error) return sendError(res, "degraded_unavailable", "Could not verify cancellation. Refresh the reservation.");
        if (data?.error === "forbidden") return sendError(res, "forbidden");
        if (data?.error === "conflict") return sendError(res, "conflict", "Review the current reservation and plan.");
        if (data?.error || data?.reservation?.id !== reservation.id || data.reservation.trip_id !== trip.id ||
            data.reservation.status !== "cancelled" || !data.reservation.cancelled_at) {
          return sendError(res, "degraded_unavailable", "Could not verify cancellation. Refresh the reservation.");
        }
        setTripVersionHeader(res, data.tripVersion);
        if (!history.enabled) return res.status(204).end();
        return res.json({ reservation: bookingAnswer(userId, data.reservation), ...(data.idempotent ? { idempotent: true } : {}) });
      }
    }
  }
  if (history.enabled) {
    if (["cancelled", "dismissed"].includes(reservation.status)) {
      res.json({ reservation: bookingAnswer(userId, reservation), idempotent: true });
      return;
    }
    const { data: cancelled, error } = await sc
      .from("trip_reservations")
      .update({ ...(isUnsettledBooking(reservation) ? { status: "dismissed" } : { status: "cancelled", cancelled_at: new Date().toISOString() }), updated_at: new Date().toISOString() }) // the others are told of a cancelled one, and of this one they were not
      .eq("id", reservation.id).eq("trip_id", trip.id).eq("version", reservation.version)
      .select("*")
      .maybeSingle();
    if (error) { sendError(res, "db_error", error.message); return; }
    if (!cancelled) return sendError(res, "conflict", "Review the current reservation and plan.");
    res.json({ reservation: bookingAnswer(userId, cancelled) });
    return;
  }
  if (history.reason === "schema_missing") { sendError(res, "feature_disabled", "Reservation cancellation is not available on this deployment yet (schema_missing); the reservation was not deleted."); return; } if (history.reason !== "flag_off") { sendTripRefusal(res, "degraded_unavailable", "TRIP_PROJECTION_UNAVAILABLE", "The reservation could not be cancelled just now, and it is never deleted instead. Please try again."); return; } // follow-up hotfix 2026-10-24, + fix to #803: the legacy hard delete is the flag-DEFINITELY-OFF behaviour only. flag_unknown / schema_unknown (the flag or the schema could not be read, a transient error included) refuse with a retryable 503 and destroy nothing; schema_missing (flag ON, history schema absent: a stable state) is feature_disabled, as refusalForGate answers it, so a client is not told to retry forever
  const { error } = await sc
    .from("trip_reservations")
    .delete()
    .eq("id", (reservation as any).id);
  if (error) { sendError(res, "db_error", error.message); return; }

  res.status(204).end();
}));

// ── GET /trips/:tripId/reservations/:id/history — §15.4 ───────────────────────

router.get("/trips/:tripId/reservations/:id/history", asyncHandler(async (req, res) => {
  const ctx = await requireReservationMember(req, res);
  if (!ctx) return;
  const { sc, trip } = ctx;
  const reservation = await fetchReservation(sc, res, (trip as any).id, req.params.id, ctx.userId);
  if (!reservation) return;
  const history = await reservationHistoryGate(sc);
  if (!history.enabled) { sendError(res, "feature_disabled", `Reservation history is not enabled (${history.reason})`); return; }
  const { data, error } = await sc
    .from("trip_reservation_events")
    .select("id, event_type, from_status, to_status, version, actor_user_id, changed_keys, payload_json, created_at")
    .eq("reservation_id", (reservation as any).id)
    .order("id", { ascending: true });
  if (error) { sendError(res, "db_error", error.message); return; }
  res.json({ reservationId: (reservation as any).id, version: (reservation as any).version ?? null, events: (data as any[]) ?? [] });
}));

// ── POST /trips/:tripId/reservations/:id/compensation — §15.4 ─────────────────

const CompensationSchema = z.object({
  amountMinor: z.number().int().nonnegative().optional(),
  currency: z.string().regex(/^[A-Z]{3}$/).optional(),
  note: z.string().max(500).optional(),
  kind: z.enum(["refund", "voucher", "credit", "rebooking", "other"]).optional().default("other"),
});

router.post("/trips/:tripId/reservations/:id/compensation", asyncHandler(async (req, res) => {
  const ctx = await requireReservationMember(req, res);
  if (!ctx) return;
  const { sc, userId, trip, role } = ctx;
  const reservation = await fetchReservation(sc, res, (trip as any).id, req.params.id, ctx.userId);
  if (!reservation) return;
  if (!canManageReservation(reservation, userId, role)) {
    sendError(res, "forbidden", "Only the reservation creator or trip owner/co-host can record compensation");
    return;
  }
  const history = await reservationHistoryGate(sc);
  if (!history.enabled) { sendError(res, "feature_disabled", `Reservation history is not enabled (${history.reason})`); return; }
  const parsed = CompensationSchema.safeParse(req.body ?? {});
  if (!parsed.success) { sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid body"); return; }
  const p = parsed.data;
  const { data, error } = await sc.rpc("trip_reservation_record_compensation", {
    p_reservation_id: (reservation as any).id, p_actor: userId,
    p_payload: { kind: p.kind, amount_minor: p.amountMinor ?? null, currency: p.currency ?? null, note: p.note ?? null },
  });
  if (error) { sendError(res, "db_error", error.message); return; }
  const r = (data ?? {}) as { ok?: boolean; reason?: string; detail?: string; event_id?: number; version?: number };
  if (!r.ok) {
    if (r.reason === "TRIP_BOOKING_NOT_FOUND") { sendTripRefusal(res, "not_found", "TRIP_BOOKING_NOT_FOUND", "Reservation not found"); return; }
    if (r.reason === "TRIP_BOOKING_HISTORY_APPEND_ONLY") { sendTripRefusal(res, "conflict", "TRIP_BOOKING_HISTORY_APPEND_ONLY", r.detail ?? "Compensation is recorded against a cancelled reservation"); return; }
    sendError(res, "invalid_payload", r.detail ?? "Compensation refused");
    return;
  }
  res.status(201).json({ ok: true, eventId: r.event_id ?? null, version: r.version ?? null });
}));

export default router;

/** The exact times of a booking, stored with its calendar review, which goes by the stored ones. The version this makes, or why not. */
async function storeMoments(ctx: { sc: any; userId: string; trip: any }, id: string, version: number, times: { starts_at: string; ends_at: string }): Promise<number | "forbidden" | "conflict" | "degraded_unavailable"> {
  const {data:now,error:unread}=await ctx.sc.rpc('trip_reservation_calendar_review',{actor:ctx.userId,target:ctx.trip.id,item:id,p:{}}); // it only reads: may this person review it?
  if(unread || !now)return 'degraded_unavailable';
  if(now.error)return now.error==='forbidden'?'forbidden':'conflict';
  const {data,error}=await ctx.sc.from('trip_reservations').update({starts_at:times.starts_at, ends_at:times.ends_at, updated_at:new Date().toISOString()})
    .eq('id',id).eq('trip_id',ctx.trip.id).eq('user_id',ctx.userId).eq('status','confirmed').eq('version',version).select('version').maybeSingle();
  return error?'degraded_unavailable':data?Number(data.version):'conflict';
}

/**
 * The same confirmation where only layovers that are not in this person's way keep the plan out (census-trips TR425).
 * trip_confirm_reviewed_reservation sends the command of the plan itself and cannot be told to go past one. So the plan
 * goes first, by a command that can, and then the function is asked again: it finds the plan as it was reviewed, sends
 * nothing more, and confirms the booking.
 *
 * In this order nothing is confirmed without its plan, and the booking keeps the version that the person reviewed until
 * all is done. So when a step fails, the same form can be sent again. If the booking was changed or called off in that
 * moment, the plan is taken back.
 *
 * Null: the refusal stands, and nothing was written.
 */
async function confirmPastLayovers(
  { sc, planClient, userId, trip, log }: { sc: any; planClient: any; userId: string; trip: any; log: any }, booking: any,
  reviewed: { version: number; title: string; type: string; startsAt: string | null; endsAt: string | null },
  expectedTripVersion: number | null, confirm: () => PromiseLike<{ data: any; error: any }>,
): Promise<{ data: any; error: any } | null> {
  if (booking.status === "cancelled" || Number(booking.version) !== reviewed.version || !reviewed.startsAt) return null;
  const { data: linked, error } = await sc.from("trip_plan_items").select("id, version, status, category, day_date, starts_at, ends_at")
    .eq("trip_id", trip.id).eq("source_type", "manual").eq("source_id", booking.id).is("removed_at", null).maybeSingle();
  if (error) return null;
  // As the function stores them. It would send one more command for any difference, and that would be refused again.
  const plan = {
    category: PLAN_CATEGORY_MAP[reviewed.type] ?? "other", day_date: localDayString(trip.timezone || "UTC", new Date(reviewed.startsAt)),
    starts_at: reviewed.startsAt, ends_at: reviewed.endsAt,
  };
  const [{ plan_time: time }] = await withBookingTimes(sc, trip.id, [{ ...booking, type: reviewed.type, starts_at: reviewed.startsAt, ends_at: reviewed.endsAt }]);
  if (!(await onlyLayoversInTheWay(sc, trip.id, userId, { id: linked?.id, ...plan }, time))) return null;

  const send = (type: "ADD_PLAN" | "MOVE_PLAN" | "REMOVE_PLAN", payload: Record<string, unknown>, expected: number | null) => executeTripCommand(planClient, {
    commandId: randomUUID(), tripId: trip.id, actorUserId: userId, expectedTripVersion: expected, idempotencyKey: randomUUID(), type, payload,
  });
  const placed = linked
    ? await send("MOVE_PLAN", { item_id: linked.id, expected_plan_version: linked.version, patch: plan }, expectedTripVersion)
    : await send("ADD_PLAN", {
      title: reviewed.title, status: "confirmed", source_type: "manual", source_id: booking.id, ...plan, location_name: booking.location_name ?? null,
      location_is_private: false, sort_order: 0, lock_type: "fixed", visibility: "members",
    }, expectedTripVersion);
  if (!placed.ok) return placed.reason === "TRIP_KERNEL_UNAVAILABLE" ? { data: null, error: placed } : null; // unavailable: whether it was written the next try finds out

  const answer = await confirm();
  if (!answer.data?.error) return answer;
  const { status, category, day_date, starts_at, ends_at } = linked ?? {};
  const back = linked
    ? await send("MOVE_PLAN", { item_id: linked.id, expected_plan_version: placed.result.version, override_conflicts: true, patch: { status, category, day_date, starts_at, ends_at } }, null)
    : await send("REMOVE_PLAN", { item_id: placed.result.id }, null);
  if (!back.ok) log.error({ reservationId: booking.id, reason: back.reason }, "the booking changed while it was confirmed, and its plan could not be taken back");
  return answer;
}

/**
 * Somebody else's booking, confirmed into the plan: is its item on the plan already, and a private one that is not theirs
 * to change (privateItemEditRefusal)? One's own booking keeps its item in step, whoever made that private. True when it
 * was refused, and answered: before anything is written, so that the booking is not confirmed without its plan.
 */
async function refuseLinkedPrivatePlan(res: any, sc: any, booking: { id: string; trip_id: string; user_id: string }, userId: string): Promise<boolean> {
  if (booking.user_id === userId) return false;
  const { data: linked, error } = await sc.from("trip_plan_items").select("id")
    .eq("trip_id", booking.trip_id).eq("source_type", "manual").eq("source_id", booking.id).is("removed_at", null).maybeSingle();
  if (error) { sendError(res, "degraded_unavailable", "Could not verify the linked plan. Please retry."); return true; }
  return linked !== null && refusePrivateItemChange(res, sc, { tripId: booking.trip_id, itemId: linked.id, userId }, ["starts_at", "ends_at", "status"]);
}
import { refusePrivateItemChange } from "../server/trips/privateAnchorShares.js";

/** The booking, if somebody else has just given it this same answer; null when it got another one. */
async function alreadyInState(sc: any, id: string, status: "confirmed" | "dismissed"): Promise<{ data: any; error: any }> {
  return sc.from("trip_reservations").select("*").eq("id", id).eq("status", status).maybeSingle();
}

/** The plan item of a booking whose insert met another one (`code` 23505): the same confirmation, sent twice, has put it there. */
async function placedMeanwhile(sc: any, tripId: string, bookingId: string, code: string | undefined): Promise<any> {
  if (code !== "23505") return null;
  const { data } = await sc.from("trip_plan_items").select("id, version, starts_at, ends_at, category, notes").eq("trip_id", tripId).eq("source_type", "manual").eq("source_id", bookingId).is("removed_at", null).maybeSingle();
  return data ?? null;
}

/**
 * The same review of a booking, sent once more: is it exactly what this review has made of it, and nothing since? Then it
 * is answered as the first time, and nothing is written. The version tells: the review moves it by one, or by two where
 * the text of the booking was stored first (reviewAsWritten). `false`: it is not, or that could not be read.
 */
async function confirmedAsReviewed(res: any, sc: any, { userId, trip, addToPlan }: { userId: string; trip: any; addToPlan: boolean }, id: string,
  sent: { version: number; title: string; type: string; startsAt: string | null; endsAt: string | null; written?: string[]; exact?: string[] } | undefined): Promise<boolean> {
  if (!sent) return false;
  const { data: booking } = await sc.from("trip_reservations").select("*").eq("id", id).eq("trip_id", trip.id).eq("status", "confirmed").maybeSingle();
  if (!booking) return false;
  const kept = booking.extraction?.kept?.from === sent.version ? booking.extraction.kept : null, list = (fields?: string[]) => [...(fields ?? [])].sort().join();
  const same = (a: string | null, b: string | null) => (a === null || b === null ? a === b : Date.parse(a) === Date.parse(b));
  if (![sent.version + 1, ...(kept ? [Number(kept.at) + 1] : [])].includes(Number(booking.version))) return false;
  if ((kept?.written ?? "") !== list(sent.written) || (kept?.exact ?? "") !== list(sent.exact)) return false;
  if (booking.title !== sent.title || booking.type !== sent.type || !same(booking.starts_at, sent.startsAt) || !same(booking.ends_at, sent.endsAt)) return false;
  let planItem = null;
  if (addToPlan) {
    ({ data: planItem } = await sc.from("trip_plan_items").select("*").eq("trip_id", trip.id).eq("source_type", "manual").eq("source_id", id).is("removed_at", null).maybeSingle());
    if (!planItem || ["cancelled", "skipped"].includes(planItem.status) || !same(planItem.starts_at, booking.starts_at) || !same(planItem.ends_at, endForPlan(booking, planItem.notes ?? null).ends_at)) return false;
  }
  const tripVersion = await readTripVersion(sc, trip.id);
  if (tripVersion !== null) setTripVersionHeader(res, tripVersion);
  res.json({ reservation: bookingAnswer(userId, booking), planItem, ...(tripVersion !== null && { tripVersion }) });
  return true;
}
import { readTripVersion } from "../domain/trips/contracts/TripProjectionEnvelope.js";
