import { Router, type Request, type Response } from "express";
import { randomUUID } from "node:crypto";
import { collectBody } from "./postcardMediaTransport.js";
import { guardUploadRequest, ALLOWED_MEDIA_MIME, MEDIA_SIZE_LIMITS } from "../lib/mediaPipeline.js";
import { photoBucket, photoTable, photoPath, photoByteLimit, prepareLandmarkPhoto, ensurePrivatePhotoBucket } from "../lib/rentBuddyLandmarkPhotos.js";
import { z } from "zod";
import { asyncHandler } from "../lib/asyncHandler.js";
import { requireUser, sendError } from "../lib/http.js";
import { getServiceClient } from "../lib/supabase.js";
import { isBlockedBetween } from "../lib/blockGuard.js";
import { bookingHasTourAccess, itinerarySnapshot, itineraryUpdate, tourPreview } from "../lib/rentBuddyTourItinerary.js";
import { offeredTourRevision } from "../services/creators/ConfirmedTourUse.js";
import { requireRentBuddyEnabled } from "./rentABuddy.js";

const router = Router();
const id = z.string().uuid();
const table = "rent_buddy_package_itineraries";
const PROBE_ID = "00000000-0000-0000-0000-000000000000";
const DB_FAILURE = "Could not load this itinerary. Please try again.";

async function context(req: Request, res: Response) {
  const auth = await requireUser(req, res);
  if (!auth) return null;
  const db = getServiceClient();
  if (!db) { sendError(res, "degraded_unavailable", DB_FAILURE); return null; }
  if (!await requireRentBuddyEnabled(db, res)) return null;
  res.set("Cache-Control", "private, no-store");
  // Beta can have the Rent-a-Buddy flag before either itinerary migration.
  // Probe without loading a user's data, before any route writes or touches Storage.
  try {
    const [tour, photos] = await Promise.all([
      db.from(table).select("package_id,revision,stops").eq("package_id", PROBE_ID).maybeSingle(),
      db.from(photoTable).select("id,owner_id,package_id,ready,removing,expires_at").eq("id", PROBE_ID).maybeSingle(),
    ]);
    if (tour?.error === null && photos?.error === null) return { db, userId: auth.user.id };
  } catch { /* A transport failure cannot establish readiness. */ }
  sendError(res, "degraded_unavailable", "Tour itineraries are unavailable on this server.");
  return null;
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
  return { db: ctx.db, packageId, ownerId: host.user_id, city: data?.city || host.city || null };
}

async function readTour(db: NonNullable<ReturnType<typeof getServiceClient>>, packageId: string, res: Response) {
  const { data, error } = await db.from(table).select("revision,stops").eq("package_id", packageId).maybeSingle();
  if (error) { sendError(res, "db_error", DB_FAILURE); return null; }
  const parsed = itinerarySnapshot.safeParse(data ?? { revision: 0, stops: [] });
  if (!parsed.success) { sendError(res, "db_error", DB_FAILURE); return null; }
  return parsed.data;
}

const editor = "/rent-a-buddy/dashboard/packages/:packageId/itinerary";
router.get(editor, asyncHandler(async (req: Request, res: Response) => {
  const ctx = await packageContext(req, res, true);
  if (!ctx) return;
  const tour = await readTour(ctx.db, ctx.packageId, res);
  if (tour) res.json(tour);
}));
router.put(editor, asyncHandler(async (req: Request, res: Response) => {
  const ctx = await packageContext(req, res, true);
  if (!ctx) return;
  const parsed = itineraryUpdate.safeParse(req.body);
  if (!parsed.success) return sendError(res, "invalid_payload", parsed.error.issues[0].message);
  const { revision, stops } = parsed.data;
  const save = (recordAuthor: boolean) => {
    const nextRevision = revision + 1;
    const next = {
      revision: nextRevision, stops,
      ...(recordAuthor ? { author_user_id: ctx.ownerId, author_revision: nextRevision } : {}),
    };
    const query = revision === 0
      ? ctx.db.from(table).insert({ package_id: ctx.packageId, ...next })
      : ctx.db.from(table).update(next).eq("package_id", ctx.packageId).eq("revision", revision);
    return query.select("revision,stops").maybeSingle();
  };
  let { data, error } = await save(true);
  // A missing field in the REST schema cache rejects the request before any write.
  // Keep editing available during rollout. A legacy write supplies no authorship proof.
  if (error?.code === "PGRST204" && /'(?:author_user_id|author_revision)' column of 'rent_buddy_package_itineraries'/.test(error.message)) {
    ({ data, error } = await save(false));
  }
  if (error?.code === "P0002") return sendError(res, "not_found");
  if (error?.code === "23505" || (!error && !data)) return sendError(res, "conflict", "The itinerary changed. Reopen it before saving.");
  if (error?.code === "23514") return sendError(res, "invalid_payload", "One of the landmark photos is unavailable. Choose it again.");
  if (error) return sendError(res, "db_error", "Could not save this itinerary.");
  res.json(data);
}));

type PackageContext = NonNullable<Awaited<ReturnType<typeof packageContext>>>;
const preview = "/rent-a-buddy/packages/:packageId/itinerary-preview";
const booked = "/rent-a-buddy/bookings/:bookingId/itinerary";

router.post(editor + "/photos", asyncHandler(async (req: Request, res: Response, next) => {
  const ctx = await packageContext(req, res, true);
  if (!ctx) return;
  const mime = req.get("Content-Type")?.split(";")[0] ?? "";
  if (ALLOWED_MEDIA_MIME[mime]?.mediaType !== "image") return sendError(res, "invalid_payload", "Choose a supported photo.");
  const guard = await guardUploadRequest(ctx.db, ctx.ownerId);
  if (!guard.ok) {
    if (guard.failure.code === "rate_limited") res.set("Retry-After", String(Math.ceil(guard.failure.retryAfterMs / 1000)));
    return sendError(res, guard.failure.code, guard.failure.message);
  }
  res.locals.tourPackage = ctx;
  next();
}), collectBody(MEDIA_SIZE_LIMITS.image), asyncHandler(async (req: Request, res: Response) => {
  const ctx = res.locals.tourPackage as PackageContext;
  let jpeg: Buffer;
  try { jpeg = await prepareLandmarkPhoto((req as Request & { rawBody: Buffer }).rawBody); }
  catch { return sendError(res, "invalid_payload", "Choose a smaller, readable photo."); }
  if (!await ensurePrivatePhotoBucket(ctx.db.storage)) return sendError(res, "degraded_unavailable", "Landmark photo storage is unavailable.");
  const receipt = { id: randomUUID(), owner_id: ctx.ownerId, package_id: ctx.packageId };
  // Reserve first so an interrupted upload still has a cleanup record.
  const held = await ctx.db.from(photoTable).insert(receipt);
  if (held.error) return sendError(res, "db_error", "Could not save the photo.");
  const uploaded = await ctx.db.storage.from(photoBucket).upload(photoPath(receipt), jpeg, { contentType: "image/jpeg", upsert: false });
  if (uploaded.error) return sendError(res, "db_error", "Could not upload the photo.");
  const saved = await ctx.db.from(photoTable).update({ ready: true }).eq("id", receipt.id);
  if (saved.error) return sendError(res, "db_error", "Could not save the photo.");
  res.status(201).json({ photoId: receipt.id });
}));

async function sendPhoto(ctx: Pick<PackageContext, "db" | "packageId" | "ownerId">, photoId: unknown, res: Response) {
  const parsed = id.safeParse(photoId);
  if (!parsed.success) return sendError(res, "not_found");
  const { data, error } = await ctx.db.from(photoTable).select("id,owner_id,package_id,expires_at")
    .eq("id", parsed.data).eq("package_id", ctx.packageId).eq("owner_id", ctx.ownerId)
    .eq("ready", true).eq("removing", false).maybeSingle();
  if (error) return sendError(res, "db_error", "Could not load this photo.");
  if (!data || (data.expires_at && Date.parse(data.expires_at) <= Date.now())) return sendError(res, "not_found");
  const object = await ctx.db.storage.from(photoBucket).download(photoPath(data));
  if (object.error || !object.data || object.data.size > photoByteLimit) return sendError(res, "not_found");
  const base64 = Buffer.from(await object.data.arrayBuffer()).toString("base64");
  res.json({ dataUri: `data:image/jpeg;base64,${base64}` });
}

router.get(editor + "/photos/:photoId", asyncHandler(async (req: Request, res: Response) => {
  const ctx = await packageContext(req, res, true);
  if (ctx) await sendPhoto(ctx, req.params.photoId, res);
}));

async function bookingContext(req: Request, res: Response) {
  const ctx = await context(req, res);
  if (!ctx) return null;
  if (!id.safeParse(req.params.bookingId).success) { sendError(res, "not_found"); return null; }
  const { data, error } = await ctx.db.from("rent_buddy_bookings")
    .select("traveler_id,buddy_id,status, package:rent_buddy_packages!inner(id,buddy_id), host:rent_buddy_profiles!inner(user_id)")
    .eq("id", req.params.bookingId).maybeSingle();
  if (error) { sendError(res, "db_error", DB_FAILURE); return null; }
  const pkg = data?.package as unknown as { id: string; buddy_id: string } | null;
  const host = data?.host as unknown as { user_id: string } | null;
  if (!data || !pkg || !host || pkg.buddy_id !== data.buddy_id || !bookingHasTourAccess(data.status) ||
      (ctx.userId !== data.traveler_id && ctx.userId !== host.user_id) ||
      await isBlockedBetween(ctx.db, data.traveler_id, host.user_id)) { sendError(res, "not_found"); return null; }
  const confirmingTraveler = ctx.userId === data.traveler_id && ctx.userId !== host.user_id &&
    (data.status === "in_progress" || data.status === "completed_pending_traveler_confirmation") ? ctx.userId : null;
  return { db: ctx.db, packageId: pkg.id, ownerId: host.user_id, city: null, confirmingTraveler };
}

function viewerTourRoutes(path: string, mode: "preview" | "booking") {
  const scoped = (req: Request, res: Response) => mode === "preview" ? packageContext(req, res, false) : bookingContext(req, res);
  router.get(path, asyncHandler(async (req: Request, res: Response) => {
    const ctx = await scoped(req, res);
    if (!ctx) return;
    const tour = await readTour(ctx.db, ctx.packageId, res);
    if (!tour) return;
    if (mode === "preview") { res.json({ ...tourPreview(tour.stops), revision: tour.revision, city: ctx.city }); return; }
    const useOption = "confirmingTraveler" in ctx && typeof ctx.confirmingTraveler === "string" && tour.stops.length
      ? await offeredTourRevision(ctx.db, String(req.params.bookingId), ctx.confirmingTraveler, tour.revision) : undefined;
    res.json({ revision: tour.revision, ...(useOption ? { useOption } : {}), stops: tour.stops.map(({ photoId, ...stop }) => ({ ...stop, ...(photoId ? { hasPhoto: true } : {}) })) });
  }));
  router.get(path + "/photos/:revision/:index", asyncHandler(async (req: Request, res: Response) => {
    const ctx = await scoped(req, res);
    if (!ctx) return;
    const tour = await readTour(ctx.db, ctx.packageId, res);
    if (!tour) return;
    const slot = String(req.params.index);
    if (String(tour.revision) !== req.params.revision || !/^(0|[1-9][0-9]?)$/.test(slot)) return sendError(res, "not_found");
    const visible = mode === "preview" ? tour.stops.filter(stop => stop.preview).slice(0, 3) : tour.stops;
    await sendPhoto(ctx, visible[Number(slot)]?.photoId, res);
  }));
}

viewerTourRoutes(preview, "preview");
viewerTourRoutes(booked, "booking");
export default router;
