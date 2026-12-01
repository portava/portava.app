import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { requireUser, sendError } from "../lib/http.js";
import { getServiceClient } from "../lib/supabase.js";
import { isBlockedBetween } from "../lib/blockGuard.js";
import { bookingHasTourAccess, itineraryUpdate, tourPreview } from "../lib/rentBuddyTourItinerary.js";
import { requireRentBuddyEnabled } from "./rentABuddy.js";

const router = Router();
const id = z.string().uuid();
const table = "rent_buddy_package_itineraries";
const DB_FAILURE = "Could not load this itinerary. Please try again.";

async function context(req: Request, res: Response) {
  const auth = await requireUser(req, res);
  if (!auth) return null;
  const db = getServiceClient();
  if (!db) { sendError(res, "degraded_unavailable", DB_FAILURE); return null; }
  if (!await requireRentBuddyEnabled(db, res)) return null;
  res.set("Cache-Control", "private, no-store");
  return { db, userId: auth.user.id };
}

async function packageContext(req: Request, res: Response, owner: boolean) {
  const ctx = await context(req, res);
  if (!ctx) return null;
  const parsedId = id.safeParse(req.params.packageId);
  if (!parsedId.success) { sendError(res, "not_found"); return null; }
  const packageId = parsedId.data;
  let query = ctx.db.from("rent_buddy_packages")
    .select("id,city, host:rent_buddy_profiles!inner(user_id,status,admin_status,city)")
    .eq("id", packageId).eq("host.status", "active");
  query = owner ? query.eq("host.user_id", ctx.userId) : query.eq("is_active", true).eq("admin_review_status", "approved").eq("host.admin_status", "active");
  const { data, error } = await query.maybeSingle();
  if (error) { sendError(res, "db_error", DB_FAILURE); return null; }
  const host = data?.host as unknown as { user_id: string; city?: string } | null;
  if (!host?.user_id || (owner && host.user_id !== ctx.userId) ||
      (host.user_id !== ctx.userId && await isBlockedBetween(ctx.db, ctx.userId, host.user_id))) {
    sendError(res, "not_found"); return null;
  }
  return { db: ctx.db, packageId, city: data?.city || host.city || null };
}

async function readTour(db: NonNullable<ReturnType<typeof getServiceClient>>, packageId: string, res: Response) {
  const { data, error } = await db.from(table).select("revision,stops").eq("package_id", packageId).maybeSingle();
  if (error) { sendError(res, "db_error", DB_FAILURE); return null; }
  const parsed = itineraryUpdate.safeParse(data ?? { revision: 0, stops: [] });
  if (!parsed.success) { sendError(res, "db_error", DB_FAILURE); return null; }
  return parsed.data;
}

const editor = "/rent-a-buddy/dashboard/packages/:packageId/itinerary";
router.get(editor, async (req, res) => {
  const ctx = await packageContext(req, res, true);
  if (!ctx) return;
  const tour = await readTour(ctx.db, ctx.packageId, res);
  if (tour) res.json(tour);
});
router.put(editor, async (req, res) => {
  const ctx = await packageContext(req, res, true);
  if (!ctx) return;
  const parsed = itineraryUpdate.safeParse(req.body);
  if (!parsed.success) return sendError(res, "invalid_payload", parsed.error.issues[0].message);
  const { revision, stops } = parsed.data;
  const next = { revision: revision + 1, stops };
  const query = revision === 0
    ? ctx.db.from(table).insert({ package_id: ctx.packageId, ...next })
    : ctx.db.from(table).update(next).eq("package_id", ctx.packageId).eq("revision", revision);
  const { data, error } = await query.select("revision,stops").maybeSingle();
  if (error?.code === "23505" || (!error && !data)) return sendError(res, "conflict", "The itinerary changed. Reopen it before saving.");
  if (error) return sendError(res, "db_error", "Could not save this itinerary.");
  res.json(data);
});

router.get("/rent-a-buddy/packages/:packageId/itinerary-preview", async (req, res) => {
  const ctx = await packageContext(req, res, false);
  if (!ctx) return;
  const tour = await readTour(ctx.db, ctx.packageId, res);
  if (tour) res.json({ ...tourPreview(tour.stops), city: ctx.city });
});

router.get("/rent-a-buddy/bookings/:bookingId/itinerary", async (req, res) => {
  const ctx = await context(req, res);
  if (!ctx) return;
  if (!id.safeParse(req.params.bookingId).success) return sendError(res, "not_found");
  const { data, error } = await ctx.db.from("rent_buddy_bookings")
    .select("traveler_id,buddy_id,status, package:rent_buddy_packages!inner(id,buddy_id), host:rent_buddy_profiles!inner(user_id)")
    .eq("id", req.params.bookingId).maybeSingle();
  if (error) return sendError(res, "db_error", DB_FAILURE);
  const pkg = data?.package as unknown as { id: string; buddy_id: string } | null;
  const host = data?.host as unknown as { user_id: string } | null;
  if (!data || !pkg || !host || pkg.buddy_id !== data.buddy_id || !bookingHasTourAccess(data.status) ||
      (ctx.userId !== data.traveler_id && ctx.userId !== host.user_id) ||
      await isBlockedBetween(ctx.db, data.traveler_id, host.user_id)) return sendError(res, "not_found");
  const tour = await readTour(ctx.db, pkg.id, res);
  if (tour) res.json(tour);
});

export default router;
