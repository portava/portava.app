import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { asyncHandler } from "../lib/asyncHandler.js";
import { requireUser, sendError } from "../lib/http.js";
import { getServiceClient } from "../lib/supabase.js";
import { requireRentBuddyEnabled } from "./rentABuddy.js";
import { isBlockedBetween } from "../lib/blockGuard.js";
import { resolveProfileVisibility } from "../lib/profileVisibility.js";
import { refuseIfTrustRestricted } from "../lib/discoveryTrustGate.js";
import { readCommandEnvelope, setTripVersionHeader, sendKernelRejection } from "../domain/trips/commands/tripKernel.js";
import { sendTripPush } from "../domain/trips/policies/tripPush.js";
import { tripStatusAtRead } from "../domain/trips/invariants/tripStatus.js";
import { absenceDisclosure } from "../lib/privacy/absenceDisclosure.js";

const router = Router();
const uuid = z.string().uuid();
const sharing = z.object({ shareMode: z.enum(["private", "shared", "request_to_join"]), packageId: uuid.nullable().optional() }).strict();
const join = z.object({ message: z.string().trim().max(500).optional() }).strict();
const PAGE = 100;
const shares = "rent_buddy_trip_shares";
const trips = "id,owner_id,title,start_date,end_date,timezone,status,destination_city,destination_country,visibility,show_on_profile,allow_join_requests,show_destination_city,show_exact_dates";
type Mode = z.infer<typeof sharing>["shareMode"];
interface Trip {
  id: string; title: string; start_date: string | null; end_date: string | null; timezone: string | null; status: string;
  destination_city: string | null; destination_country: string | null; visibility: string; show_on_profile: boolean;
  allow_join_requests: boolean; show_destination_city: boolean; show_exact_dates: boolean;
}
type Db = NonNullable<ReturnType<typeof getServiceClient>>;
const unavailable = (res: Response) => sendError(res, "degraded_unavailable", "Host trip sharing is unavailable on this server.");

/** Migration 4025 installs its procedures, share rows and request origin in one
 * transaction. Probe the schema without reading a traveler's data or executing
 * a write procedure. The individual RPC calls also fail closed on a missing function. */
async function hostTripSchemaReady(db: Db, res: Response) {
  try {
    const [share, origin] = await Promise.all([
      db.from("rent_buddy_trip_shares").select("trip_id,owner_id,buddy_id,share_mode,package_id").limit(0),
      db.from("trip_join_requests").select("rent_buddy_host_id").limit(0),
    ]);
    if (share?.error === null && origin?.error === null) return true;
  } catch { /* Connection and schema-cache failures cannot establish readiness. */ }
  unavailable(res);
  return false;
}

export function tripPeriod(t: Trip, now = new Date()) {
  const status = tripStatusAtRead(t, now);
  if (status === "completed") return "past";
  if (!t.start_date) return "undated";
  if (status === "upcoming") return "upcoming";
  if (status === "active") return "current";
  return "undated";
}
export function tripCard(t: Trip, mode: Mode, owner: boolean, now = new Date()) {
  const period = tripPeriod(t, now);
  const dated = owner || (t.show_exact_dates === true && !absenceDisclosure(t, now.getTime(), true).withholdDates);
  const shareMode = mode === "request_to_join" && (!t.allow_join_requests || !["upcoming", "current"].includes(period)) ? "shared" : mode;
  return { tripId: t.id, title: t.title, period, shareMode, city: owner || t.show_destination_city === true ? t.destination_city : null,
    country: t.destination_country, startDate: dated ? t.start_date : null, endDate: dated ? t.end_date : null };
}

async function context(req: Request, res: Response) {
  res.set("Cache-Control", "private, no-store");
  const auth = await requireUser(req, res);
  if (!auth) return null;
  const db = getServiceClient();
  if (!db) { unavailable(res); return null; }
  return { db, viewer: auth.user.id };
}

type Session = NonNullable<Awaited<ReturnType<typeof context>>>;

async function ownerHost(ctx: Session, res: Response) {
  const host = await ctx.db.from("rent_buddy_profiles").select("id").eq("user_id", ctx.viewer)
    .eq("status", "active").eq("admin_status", "active").maybeSingle();
  if (host.error) { unavailable(res); return null; }
  if (!host.data) { sendError(res, "forbidden", "An active host profile is required."); return null; }
  return { ...ctx, buddyId: host.data.id as string };
}

async function visibleHost(ctx: Session, req: Request, res: Response) {
  const id = uuid.safeParse(req.params.buddyId);
  if (!id.success) { sendError(res, "not_found"); return null; }
  const host = await ctx.db.from("rent_buddy_profiles").select("user_id").eq("id", id.data)
    .eq("status", "active").eq("admin_status", "active").maybeSingle();
  if (host.error) { unavailable(res); return null; }
  if (!host.data || (host.data.user_id !== ctx.viewer && await isBlockedBetween(ctx.db, ctx.viewer, host.data.user_id))) {
    sendError(res, "not_found"); return null;
  }
  const owner: string = host.data.user_id;
  const profile = await ctx.db.from("profiles").select("is_private,passport_visibility,account_status").eq("id", owner).maybeSingle();
  if (profile.error) { unavailable(res); return null; }
  if (!profile.data) { sendError(res, "not_found"); return null; }
  const visibility = await resolveProfileVisibility(ctx.db, ctx.viewer, owner, profile.data);
  if (visibility.visibility !== "full" || visibility.privacySettingsUnavailable) { sendError(res, "not_found"); return null; }
  return { ...ctx, owner, buddyId: id.data, maySeePast: visibility.privacySettings?.show_past_trips !== false,
    maySeeUpcoming: visibility.privacySettings?.show_upcoming_trips !== false };
}

async function publishedPackages(db: Db, buddyId: string, listings: { package_id: string | null }[]) {
  const ids = [...new Set(listings.flatMap(s => s.package_id ? [s.package_id] : []))];
  if (!ids.length) return new Set<string>();
  const result = await db.from("rent_buddy_packages").select("id").in("id", ids).eq("buddy_id", buddyId)
    .eq("is_active", true).eq("admin_review_status", "approved");
  return result.error ? null : new Set<string>(result.data.map(p => p.id));
}

const dashboard = "/rent-a-buddy/dashboard/trips";
const listing = "/rent-a-buddy/hosts/:buddyId/trips";
router.get(dashboard, asyncHandler(async (req: Request, res: Response) => {
  const session = await context(req, res);
  if (!session || !await requireRentBuddyEnabled(session.db, res) || !await hostTripSchemaReady(session.db, res)) return;
  const ctx = await ownerHost(session, res);
  if (!ctx) return;
  const cursor = uuid.optional().safeParse(req.query.cursor);
  if (!cursor.success) return sendError(res, "invalid_payload", "Invalid page cursor.");
  let q = ctx.db.from("trips").select(trips).eq("owner_id", ctx.viewer).order("id").limit(PAGE + 1);
  if (cursor.data) q = q.gt("id", cursor.data);
  const page = await q;
  if (page.error) return unavailable(res);
  const rows = page.data.slice(0, PAGE);
  if (!rows.length) { res.json({ trips: [], nextCursor: null }); return; }
  const modes = await ctx.db.from(shares).select("trip_id,share_mode,package_id").eq("owner_id", ctx.viewer)
    .in("trip_id", rows.map(r => r.id));
  if (modes.error) return unavailable(res);
  const packages = await publishedPackages(ctx.db, ctx.buddyId, modes.data);
  if (!packages) return unavailable(res);
  const byTrip = new Map(modes.data.map(r => [r.trip_id, r]));
  res.json({ trips: rows.map(t => ({ ...tripCard(t, byTrip.get(t.id)?.share_mode ?? "private", true), packageId: packages.has(byTrip.get(t.id)?.package_id) ? byTrip.get(t.id)?.package_id : null, visibility: t.visibility,
    showOnProfile: t.show_on_profile === true, allowJoinRequests: t.allow_join_requests === true })),
    nextCursor: page.data.length > PAGE ? rows[PAGE - 1].id : null });
}));

router.put(dashboard + "/:tripId/sharing", asyncHandler(async (req: Request, res: Response) => {
  const session = await context(req, res);
  if (!session || !await requireRentBuddyEnabled(session.db, res) || !await hostTripSchemaReady(session.db, res)) return;
  const ctx = await ownerHost(session, res);
  if (!ctx) return;
  const tid = uuid.safeParse(req.params.tripId), parsed = sharing.safeParse(req.body);
  if (!tid.success || !parsed.success) return sendError(res, "invalid_payload", "Choose a valid sharing option.");
  if (parsed.data.shareMode !== "private" && await refuseIfTrustRestricted(res, ctx.db, ctx.viewer, "hosting")) return;
  const { data, error } = await ctx.db.rpc("set_rent_buddy_trip_sharing", { p_owner: ctx.viewer, p_trip: tid.data, p_mode: parsed.data.shareMode, p_package: parsed.data.packageId ?? null, p_replace_package: parsed.data.packageId !== undefined });
  if (error) return unavailable(res);
  if (data === "not_found") return sendError(res, "not_found");
  if (data === "edit_privacy") return sendError(res, "conflict", "Review this trip in Trips. It must be public, visible on your profile, and published before you can share it here.");
  if (data === "invalid_package") return sendError(res, "conflict", "Choose an active, approved package from your own host profile.");
  if (data === "not_joinable") return sendError(res, "conflict", "Open this trip in Trips, add its dates and turn on join requests. Only current and upcoming trips can accept requests.");
  if (data !== "ok") return unavailable(res);
  res.json({ tripId: tid.data, shareMode: parsed.data.shareMode });
}));

async function viewerStates(db: Db, viewer: string, ids: string[]) {
  const [requests, members] = await Promise.all([
    db.from("trip_join_requests").select("id,trip_id,status").eq("user_id", viewer).in("trip_id", ids),
    db.from("trip_members").select("trip_id,role,status").eq("user_id", viewer).in("trip_id", ids),
  ]);
  if (requests.error || members.error) return null;
  const states = new Map<string, { requestStatus: string; requestId: string | null }>();
  for (const r of requests.data) if (["pending", "approved", "declined"].includes(r.status)) {
    states.set(r.trip_id, { requestStatus: r.status, requestId: r.status === "pending" ? r.id : null });
  }
  for (const m of members.data) if ((m.status === null || m.status === "accepted") && ["owner","co_host","member","viewer"].includes(m.role)) {
    states.set(m.trip_id, { requestStatus: "member", requestId: null });
  }
  return states;
}

router.get(listing, asyncHandler(async (req: Request, res: Response) => {
  const session = await context(req, res);
  if (!session || !await requireRentBuddyEnabled(session.db, res) || !await hostTripSchemaReady(session.db, res)) return;
  const ctx = await visibleHost(session, req, res);
  if (!ctx) return;
  const cursor = uuid.optional().safeParse(req.query.cursor);
  if (!cursor.success) return sendError(res, "invalid_payload", "Invalid page cursor.");
  const cards: { trip: Trip; mode: Mode; package_id: string | null }[] = [];
  let after = cursor.data;
  if (ctx.maySeePast || ctx.maySeeUpcoming) {
    // Keep private or since-hidden trip identifiers out of nextCursor too.
    while (cards.length <= PAGE) {
      let q = ctx.db.from(shares).select("trip_id,share_mode,package_id").eq("owner_id", ctx.owner).order("trip_id").limit(PAGE + 1);
      if (after) q = q.gt("trip_id", after);
      const selected = await q;
      if (selected.error) return unavailable(res);
      if (!selected.data.length) break;
      const byTrip = new Map(selected.data.map(s => [s.trip_id, s]));
      const visible = await ctx.db.from("trips").select(trips).in("id", [...byTrip.keys()]).eq("owner_id", ctx.owner)
        .eq("visibility", "public").eq("show_on_profile", true).not("status", "in", "(cancelled,archived,draft)").order("id");
      if (visible.error) return unavailable(res);
      for (const trip of visible.data) {
        if (tripPeriod(trip) === "past" ? !ctx.maySeePast : !ctx.maySeeUpcoming) continue;
        const selectedTrip = byTrip.get(trip.id)!;
        cards.push({ trip, mode: selectedTrip.share_mode, package_id: selectedTrip.package_id });
      }
      if (selected.data.length <= PAGE) break;
      after = selected.data[selected.data.length - 1].trip_id;
    }
  }
  const page = cards.slice(0, PAGE);
  const [states, packages] = await Promise.all([
    page.length ? viewerStates(ctx.db, ctx.viewer, page.map(s => s.trip.id)) : new Map(),
    publishedPackages(ctx.db, ctx.buddyId, page),
  ]);
  if (!states || !packages) return unavailable(res);
  res.json({ trips: page.map(s => ({ ...tripCard(s.trip, s.mode, false), packageId: s.package_id && packages.has(s.package_id) ? s.package_id : null,
    ...(states.get(s.trip.id) ?? { requestStatus: null, requestId: null }) })), nextCursor: cards.length > PAGE ? page[PAGE - 1].trip.id : null });
}));

async function notifyHostOfRequest(req: Request, db: Db, owner: string, tripId: string) {
  // Delivery is optional. Filing a request never depends on the push flag.
  try {
    const target = await db.from("profiles").select("expo_push_token").eq("id", owner).maybeSingle();
    if (target.data?.expo_push_token) await sendTripPush(db, { userId: owner, tokens: [target.data.expo_push_token] },
      { title: "New join request", body: "Someone requested to join your trip.", data: { type: "trip_join_request_received", tripId } });
  } catch (err) { req.log?.warn({ err }, "Could not notify the host of a trip request"); }
}

router.post(listing + "/:tripId/join-request", asyncHandler(async (req: Request, res: Response) => {
  const session = await context(req, res);
  if (!session || !await requireRentBuddyEnabled(session.db, res) || !await hostTripSchemaReady(session.db, res)) return;
  const ctx = await visibleHost(session, req, res);
  if (!ctx) return;
  if (!ctx.maySeeUpcoming) return sendError(res, "not_found");
  const tid = uuid.safeParse(req.params.tripId), parsed = join.safeParse(req.body ?? {});
  if (!tid.success || !parsed.success) return sendError(res, "invalid_payload", "Messages can be up to 500 characters.");
  const { data, error } = await ctx.db.rpc("request_rent_buddy_shared_trip", { p_actor: ctx.viewer, p_host: ctx.buddyId,
    p_trip: tid.data, p_message: parsed.data.message || null });
  if (error) return unavailable(res);
  if (data?.status === "not_found") return sendError(res, "not_found");
  if (data?.status === "full") return sendError(res, "conflict", "This trip is full.");
  if (data?.status === "declined") return sendError(res, "conflict", "The host declined your earlier request.");
  if (!["pending", "member", "approved"].includes(data?.status)) return unavailable(res);
  if (data.created === true) await notifyHostOfRequest(req, ctx.db, ctx.owner, tid.data);
  res.json({ status: data.status, requestId: data.requestId ?? null });
}));

/** Called by the existing Trip moderator route after its actor, request and trust checks. */
export async function approveSharedTripRequest(req: Request, res: Response, db: Db, actor: string, trip: string, request: string) {
  // This exported entry is also reached through the ordinary Trips inbox.
  if (!await requireRentBuddyEnabled(db, res) || !await hostTripSchemaReady(db, res)) return false;
  const envelope = readCommandEnvelope(req);
  if (!envelope.ok) { sendError(res, "invalid_payload", envelope.message); return false; }
  const { data, error } = await db.rpc("approve_rent_buddy_shared_trip", { p_actor: actor, p_trip: trip, p_request: request,
    p_expected: envelope.expectedTripVersion, p_key: envelope.idempotencyKey });
  if (error) { unavailable(res); return false; }
  if (data?.status === "kernel_refused") {
    sendKernelRejection(res, { ok: false, reason: data.result.reason, detail: data.result.detail, contractVersion: data.result.contract_version ?? null }, req.log);
    return false;
  }
  if (data?.status === "not_found") { sendError(res, "not_found"); return false; }
  if (data?.status !== "approved") {
    sendError(res, "conflict", data?.status === "full" ? "This trip is full." : "The request or trip is no longer open for approval.");
    return false;
  }
  if (typeof data.version === "number") setTripVersionHeader(res, data.version);
  return true;
}

export default router;
