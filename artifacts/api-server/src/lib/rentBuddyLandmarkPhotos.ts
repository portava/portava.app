import sharp from "sharp";
import { getServiceClient } from "./supabase.js";
import { boundedServiceFetch } from "./boundedServiceFetch.js";
import { logger } from "./logger.js";
import { verifyUploadedBytes } from "./mediaPipeline.js";

export const photoBucket = "rent-buddy-landmarks";
export const photoTable = "rent_buddy_landmark_photos";
export const photoByteLimit = 262144;
export type PhotoReceipt = { id: string; owner_id: string; package_id: string };
export const photoPath = (p: PhotoReceipt) => `${p.owner_id}/${p.package_id}/${p.id}.jpg`;

type BucketSettings = { id: string; public: boolean; file_size_limit?: number | null; allowed_mime_types?: string[] | null };
type BucketError = { message: string; status?: string | number; statusCode?: string | number };

interface PhotoStorage {
  getBucket(id: string): Promise<{ data: BucketSettings | null; error: BucketError | null }>;
  createBucket(id: string, options: { public: boolean; fileSizeLimit: number; allowedMimeTypes: string[] }): Promise<{ error: BucketError | null }>;
}

export async function ensurePrivatePhotoBucket(storage: PhotoStorage): Promise<boolean> {
  const read = await storage.getBucket(photoBucket);
  const matches = (bucket: typeof read.data) => bucket?.id === photoBucket && bucket.public === false
    && bucket.file_size_limit === photoByteLimit && bucket.allowed_mime_types?.length === 1
    && bucket.allowed_mime_types[0] === "image/jpeg";
  if (read.data) return matches(read.data);
  const missing = read.error && ("status" in read.error && Number(read.error.status) === 404 ||
    "statusCode" in read.error && Number(read.error.statusCode) === 404 || /^bucket not found$/i.test(read.error.message));
  if (!missing) return false;
  const created = await storage.createBucket(photoBucket, { public: false, allowedMimeTypes: ["image/jpeg"], fileSizeLimit: photoByteLimit });
  if (!created.error) return true;
  // Two hosts may have made the first upload together. An unrelated error
  // or name collision may succeed here only if the exact safe bucket exists.
  return matches((await storage.getBucket(photoBucket)).data);
}

export async function prepareLandmarkPhoto(input: Buffer): Promise<Buffer> {
  if (!verifyUploadedBytes(input, "image").ok) throw new Error("Choose a supported photo.");
  // libvips reads the header and enforces this limit before allocating decoded pixels.
  const image = sharp(input, { limitInputPixels: 50_000_000, failOn: "error" });
  const buffer = await image.rotate().resize({ width: 860, height: 660, fit: "inside", withoutEnlargement: true })
    .flatten({ background: "white" }).jpeg({ quality: 78, mozjpeg: true }).toBuffer();
  if (buffer.length > photoByteLimit) throw new Error("Choose a smaller photo.");
  return buffer;
}

export async function sweepExpiredTourPhotos(db = getServiceClient(boundedServiceFetch())) {
  if (!db) throw new Error("Landmark photo storage is unavailable");
  const cutoff = new Date().toISOString();
  const { data, error } = await db.from(photoTable).select("id").lte("expires_at", cutoff).order("expires_at").limit(100);
  if (error) { if (error.code === "PGRST205" || error.code === "42P01") return { status: "schema_pending" as const, removed: 0 }; throw error; }
  if (!data?.length) return { status: "ready" as const, removed: 0 };
  // Recheck expiry under row lock. Retries include previous claims if Storage was unavailable.
  const claim = await db.from(photoTable).update({ removing: true }).in("id", data.map(r => r.id))
    .lte("expires_at", cutoff).select("id,owner_id,package_id");
  if (claim.error) throw claim.error;
  if (!claim.data?.length) return { status: "ready" as const, removed: 0 };
  const removed = await db.storage.from(photoBucket).remove(claim.data.map(photoPath));
  if (removed.error) throw removed.error;
  const receipts = await db.from(photoTable).delete().in("id", claim.data.map(r => r.id)).eq("removing", true);
  if (receipts.error) throw receipts.error;
  return { status: "ready" as const, removed: claim.data.length };
}

const cleanup = {
  lastAttemptAt: null as string | null, lastSuccessAt: null as string | null,
  consecutiveFailures: 0, schemaPending: false, removed: 0,
};
export const getTourPhotoCleanupStatus = () => ({ ...cleanup });

export async function runTourPhotoCleanupTick(db = getServiceClient(boundedServiceFetch())) {
  cleanup.lastAttemptAt = new Date().toISOString();
  try {
    const result = await sweepExpiredTourPhotos(db);
    cleanup.schemaPending = result.status === "schema_pending";
    cleanup.consecutiveFailures = 0;
    cleanup.removed = result.removed;
    if (!cleanup.schemaPending) cleanup.lastSuccessAt = new Date().toISOString();
  } catch (err) {
    cleanup.schemaPending = false; cleanup.consecutiveFailures++;
    logger.warn({ err }, "Landmark photo cleanup failed");
  }
  return getTourPhotoCleanupStatus();
}

let timer: ReturnType<typeof setTimeout> | null = null;
export function startTourPhotoCleanup() {
  if (timer) return;
  const tick = async () => {
    await runTourPhotoCleanupTick();
    timer = setTimeout(tick, 60 * 60_000);
    timer.unref();
  };
  timer = setTimeout(tick, 120_000);
  timer.unref();
}
