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
 *   GET    /trips/:tripId/reservations?status=      — list for members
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
import { getServiceClient } from "../lib/supabase.js"; import { refuseTripActionIfRestricted } from "../lib/tripTrustGate.js";
import { isFlagEnabled } from "../lib/featureFlags.js";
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
  if (!value) return null;
  const t = Date.parse(String(value));
  if (Number.isNaN(t)) return null;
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
  reservationId: string,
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
  if (!data) { sendError(res, "not_found", "Reservation not found"); return null; }
  return data;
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
  res.set('Cache-Control','private, no-store');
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
  if (data.error) return sendError(res,data.error === "forbidden" ? "forbidden" : "conflict");
  res.set("Cache-Control","private, no-store").json(data);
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
  // STATUS IS NEVER PATCHED. Re-reading the email does not un-confirm a
  // booking the member already confirmed, and does not resurrect one they
  // dismissed — only the FACTS move, and `updated_at` with them.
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
      .select("id, type, confirmation_ref, status, version, extraction, title, location_name")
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

  const changes=[...updates.map(({prior,original})=>({id:prior.id,facts:{...original,
    title:prior.extraction?.title && prior.title!==prior.extraction.title ? prior.title : original.title,
    location_name:prior.extraction && prior.location_name!==(prior.extraction.locationName??null) ? prior.location_name : original.location_name}})),
    ...inserts.map(facts=>({facts}))];
  const prior=Object.fromEntries([...existingByKey.values()].flat().map(row=>[row.id,row.version]));
  const {data,error}=await sc.rpc('trip_write_reservation_import',{actor:userId,target:trip.id,
    batch:{refs:refsWanted,prior,changes,ambiguous:ambiguousReferences,command:parsed.data.command??null,hash:createHash('sha256').update(text).digest('hex')}});
  if(error?.code==='P4127')return sendError(res,'conflict','This confirmation matches a linked booking. Review the occurrence on the original trip.');
  if(error)return sendError(res,'degraded_unavailable','Could not save these reservations.');
  if(!data || data.error)return sendError(res,data?.error==='forbidden'?'forbidden':'conflict','Review current reservations before importing again.');
  res.status(201).json(data);
}));

// ── POST /trips/:tripId/reservations (manual create) ──────────────────────────

const IsoDatetime = z
  .string()
  .max(40)
  .refine((s) => !Number.isNaN(Date.parse(s)), "must be an ISO 8601 datetime");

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

  res.status(201).json({ reservation });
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
  res.json({ reservations: ((data as any[]) ?? []).map(r=>({...r,canReviewCalendar:r.user_id===ctx.userId && r.status==="confirmed"})) });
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

  const reservation = await fetchReservation(sc, res, (trip as any).id, req.params.id);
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
  const p = parsed.data;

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
    res.json({ reservation: updated });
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

  res.json({ reservation: updated });
}));

// ── POST /trips/:tripId/reservations/:id/confirm ──────────────────────────────

const ConfirmSchema = z.object({
  addToPlan: z.boolean().optional().default(false),
  reviewed:z.object({version:z.number().int().nonnegative(),title:z.string().trim().min(1).max(300),type:z.enum(RESERVATION_TYPES),
    startsAt:z.string().datetime({offset:true}).nullable(),endsAt:z.string().datetime({offset:true}).nullable()}).strict()
    .refine(r=>!r.startsAt || !r.endsAt || Date.parse(r.startsAt)<Date.parse(r.endsAt)).optional(),
});

router.post("/trips/:tripId/reservations/:id/confirm", asyncHandler(async (req, res) => {
  const ctx = await requireReservationMember(req, res);
  if (!ctx) return;
  const { sc, userId, trip, role } = ctx;

  const reservation = await fetchReservation(sc, res, (trip as any).id, req.params.id);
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
  const { addToPlan } = parsed.data; if (addToPlan && await refuseTripActionIfRestricted(res, sc, (trip as any).id, userId, "change_shared_plan")) return; // census-trips §84 / TRV2-08 (lane C reading): adding it to a GROUP trip's plan is hosting; refused before the confirm so nothing is half-done

  const reviewed=parsed.data.reviewed;
  if(reviewed && addToPlan && await tripKernelClient(sc)) {
    const env=readCommandEnvelope(req);
    if(!env.ok)return sendError(res,'invalid_payload',env.message);
    const {data,error}=await sc.rpc('trip_confirm_reviewed_reservation',{actor:userId,target:trip.id,item:reservation.id,
      p:reviewed,expected_trip:env.expectedTripVersion??null});
    if(error)return sendError(res,'degraded_unavailable');
    if(!data || data.error)return sendError(res,data?.error==='forbidden'?'forbidden':'conflict','Review the current reservation and plan.');
    setTripVersionHeader(res,data.tripVersion);
    res.json(data);return;
  }
  if (reviewed && addToPlan) {
    const {data:linked,error}=await sc.from('trip_plan_items').select('starts_at, ends_at, category')
      .eq('trip_id',trip.id).eq('source_type','manual').eq('source_id',reservation.id).is('removed_at',null).maybeSingle();
    if (error) return sendError(res,'degraded_unavailable');
    const instant=(value:string|null)=>value ? Date.parse(value) : null;
    if (linked && (instant(linked.starts_at)!==instant(reviewed.startsAt) || instant(linked.ends_at)!==instant(reviewed.endsAt)
        || linked.category!==(PLAN_CATEGORY_MAP[reviewed.type]??'other'))) {
      return sendError(res,'degraded_unavailable','Updating this linked plan requires the Trips command service.');
    }
  }
  const canonical=reviewed?{title:reviewed.title,type:reviewed.type,starts_at:reviewed.startsAt,ends_at:reviewed.endsAt}:{};
  let confirming=sc.from("trip_reservations").update({ ...canonical,status:"confirmed",updated_at:new Date().toISOString() })
    .eq("id",reservation.id).eq("trip_id",trip.id);
  if(reviewed) confirming=confirming.eq("version",reviewed.version);
  const {data:updated,error}=await confirming.select("*").maybeSingle();
  if(error){sendError(res,"db_error",error.message);return;}
  if(!updated){sendError(res,"conflict","The reservation changed. Review the latest version.");return;}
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
      .select("id, version, starts_at, ends_at")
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

    if (dup) {
      planItem = dup;
    } else {
      const startsAt: string | null = updated.starts_at ?? null;
      // Trip Kernel path (§4.1 ADD_PLAN, capability crew). requireReservationMember
      // + canManageReservation above are the authorization; the kernel re-checks
      // crew. The payload is the direct insert's column set, key for key. Off =>
      // the insert below.
      const kernel = await tripKernelClient(sc);
      if (kernel) {
        const env = readCommandEnvelope(req);
        if (!env.ok) { sendError(res, "invalid_payload", env.message); return; }
        const r = await executeTripCommand(kernel, {
          commandId: randomUUID(),
          tripId: (trip as any).id,
          actorUserId: userId,   // always from token
          expectedTripVersion: env.expectedTripVersion,
          idempotencyKey: env.idempotencyKey,
          type: "ADD_PLAN",
          payload: {
            title:               updated.title,
            category:            PLAN_CATEGORY_MAP[updated.type] ?? "other",
            status:              "confirmed",
            source_type:         "manual",
            source_id:           updated.id,
            day_date:            startsAt ? localDayString(trip.timezone ?? "UTC", new Date(startsAt)) : null,
            starts_at:           startsAt,
            ends_at:             updated.ends_at ?? null,
            location_name:       updated.location_name ?? null,
            lat:                 null,
            lng:                 null,
            location_is_private: false,
            notes:               updated.confirmation_ref
              ? `Confirmation: ${updated.confirmation_ref}`
              : null,
            sort_order:          0,
            lock_type:           startsAt ? "fixed" : "flexible",
            visibility:          "members",
          },
        });
        if (!r.ok) { sendKernelRejection(res, r, req.log); return; }
        setTripVersionHeader(res, r.version);
        res.json({ reservation: updated, planItem: r.result });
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
          category:            PLAN_CATEGORY_MAP[updated.type] ?? "other",
          status:              "confirmed",
          source_type:         "manual",
          source_id:           updated.id,
          day_date:            startsAt ? localDayString(trip.timezone ?? "UTC", new Date(startsAt)) : null,
          starts_at:           startsAt,
          ends_at:             updated.ends_at ?? null,
          location_name:       updated.location_name ?? null,
          lat:                 null,
          lng:                 null,
          location_is_private: false,
          notes:               updated.confirmation_ref
            ? `Confirmation: ${updated.confirmation_ref}`
            : null,
          sort_order:          0,
          lock_type:           startsAt ? "fixed" : "flexible",
          visibility:          "members",
        })
        .select("*")
        .single();
      if (planError) { sendError(res, "db_error", planError.message); return; }
      planItem = item;
    }
  }

  res.json({ reservation: updated, planItem });
}));

// ── POST /trips/:tripId/reservations/:id/dismiss ──────────────────────────────

router.post("/trips/:tripId/reservations/:id/dismiss", asyncHandler(async (req, res) => {
  const ctx = await requireReservationMember(req, res);
  if (!ctx) return;
  const { sc, userId, trip, role } = ctx;

  const reservation = await fetchReservation(sc, res, (trip as any).id, req.params.id);
  if (!reservation) return;

  if (!canManageReservation(reservation, userId, role)) {
    sendError(res, "forbidden", "Only the reservation creator or trip owner/co-host can dismiss it");
    return;
  }

  const { data: updated, error } = await sc
    .from("trip_reservations")
    .update({ status: "dismissed", updated_at: new Date().toISOString() })
    .eq("id", (reservation as any).id)
    .select("*")
    .single();
  if (error) { sendError(res, "db_error", error.message); return; }

  res.json({ reservation: updated });
}));

// ── DELETE /trips/:tripId/reservations/:id ────────────────────────────────────

router.delete("/trips/:tripId/reservations/:id", asyncHandler(async (req, res) => {
  const ctx = await requireReservationMember(req, res);
  if (!ctx) return;
  const { sc, userId, trip, role } = ctx;

  const reservation = await fetchReservation(sc, res, (trip as any).id, req.params.id);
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
    if (history.enabled && match !== null && match !== reservation.version && reservation.status !== "cancelled") {
      return sendTripRefusal(res, "conflict", "TRIP_VERSION_CONFLICT", "Review the latest reservation before cancelling.");
    }
    // Pre-history deployments lack both reviewed versions and the v2 writer.
    if (reservation.version != null) {
      const { data: plan, error: planError } = await sc.from("trip_plan_items")
        .select("id, status, version").eq("trip_id", trip.id).eq("source_type", "manual")
        .eq("source_id", reservation.id).is("removed_at", null).maybeSingle();
      if (planError) return sendError(res, "degraded_unavailable", "Could not verify the linked plan. Please retry.");
      if (plan) {
        if (await refuseTripActionIfRestricted(res, sc, trip.id, userId, "change_shared_plan")) return;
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
        return res.json({ reservation: data.reservation, ...(data.idempotent ? { idempotent: true } : {}) });
      }
    }
  }
  if (history.enabled) {
    if ((reservation as any).status === "cancelled") {
      res.json({ reservation, idempotent: true });
      return;
    }
    const { data: cancelled, error } = await sc
      .from("trip_reservations")
      .update({ status: "cancelled", cancelled_at: new Date().toISOString(), updated_at: new Date().toISOString() })
      .eq("id", reservation.id).eq("trip_id", trip.id).eq("version", reservation.version)
      .select("*")
      .maybeSingle();
    if (error) { sendError(res, "db_error", error.message); return; }
    if (!cancelled) return sendError(res, "conflict", "Review the current reservation and plan.");
    res.json({ reservation: cancelled });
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
  const reservation = await fetchReservation(sc, res, (trip as any).id, req.params.id);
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
  const reservation = await fetchReservation(sc, res, (trip as any).id, req.params.id);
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
