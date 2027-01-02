import { recoverDeletedAccount, recoveryRefusalMessage } from '../services/accountDeletion/AccountRecoveryService.js';
import { Router } from "express";
import { z } from "zod";
import { requireUser, sendError, safeSecretEquals } from "../lib/http";
import { nameVisibilitySet } from "../lib/publicIdentity.js"; import { isExcluded, readBlockExclusions, sendExclusionsUnavailable } from "../lib/exclusionSet.js";
import { getServiceClient } from "../lib/supabase";
import { resolveStoragePath } from "../lib/storagePath.js";
import { readVerifiedAgeSignal } from "../lib/travelerVerification.js";
import { gateAgeFrom } from "../lib/gateAge.js";
import { retranslateForUser } from "../services/messageTranslation";
import { shouldRetranslateOnLanguageChange } from "../lib/retranslateGate";
import { detectAndStoreLanguage, invalidateContentTranslations } from "../services/contentTranslation.js";
import { isFlagEnabled, isKillSwitchEngaged } from "../lib/featureFlags";
import { invalidateCompassHomeCache } from "./compassHome";
import { sniffMedia, processImage, type ProcessedImage, type SniffResult } from "../lib/mediaProcessing";
import { appMediaRef } from "../lib/postSchemas"; import { avatarRefAcceptedFor, AVATAR_REF_REFUSAL } from "../lib/avatarStorageRef.js"; import { isOwnStoredFile, namesAnotherPersonsFile, OTHER_PERSONS_FILE_REFUSAL } from "../lib/mediaPathOwnership.js"; // PRIV-FIX-3: on this line so no cited line moves
import { computeTrustScore } from "../lib/trustScore.js";
import { measureStampsEarned } from "../services/stamps/ContentStampService.js";
import { countUserTrips } from "../domain/trips/services/tripCounts.js"; import { endLiveShares } from "../domain/trips/services/TripCrewSharingStanding.js";
import { validateUsername, suggestUsernameAlternatives } from "../lib/usernameRules.js";

/**
 * Sniff + strip-EXIF/auto-orient an avatar/cover image. Returns the processed
 * buffer + real mime/ext, or a string error message. Avatars/covers previously
 * stored raw client bytes — including embedded GPS EXIF (audit privacy fix).
 */
async function prepareProfileImage(
  rawBody: Buffer,
  maxDim: number,
): Promise<{ img: ProcessedImage } | { error: string }> {
  const sniffed: SniffResult | null = sniffMedia(rawBody);
  if (!sniffed || sniffed.kind !== "image") {
    return { error: "File content is not a supported image (jpeg, png, webp)" };
  }
  try {
    return { img: await processImage(rawBody, sniffed, maxDim) };
  } catch {
    return { error: "Corrupt or undecodable image file" };
  }
}

const router = Router();

const AVATAR_BUCKET = "profile-media";
const ALLOWED_AVATAR_MIME: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};
const MAX_AVATAR_BYTES = 5 * 1024 * 1024; // 5 MB

/** Creates the storage bucket if it doesn't already exist (service-role required). */
async function ensureStorageBucket(sc: ReturnType<typeof getServiceClient>, bucket: string, req: import("express").Request): Promise<void> {
  if (!sc) return;
  const { error } = await sc.storage.createBucket(bucket, { public: true });
  if (error && !error.message.includes("already exists")) {
    req.log.warn({ err: error, bucket }, "Could not ensure storage bucket");
  }
}

const SUPPORTED_LANGUAGE_CODES = new Set([
  'en', 'es', 'fr', 'de', 'ja', 'ko', 'zh', 'zh-TW',
  'pt', 'it', 'ru', 'ar', 'th', 'vi', 'id', 'tl',
  'sv', 'nl', 'pl', 'tr', 'hi',
]);

// Username validity/reserved rules live in one place (lib/usernameRules) so the
// input-assistance gateway's §23 validation reuses the identical rules. Behavior
// here is unchanged — this used to be an inline copy (see the import at the top).

const PROFILE_COLUMNS =
  "id, handle, name, display_name, username, bio, avatar_url, home_city, home_country, current_city, travel_style, interests, verified, verification_status, verified_at, open_to_meet, is_private, passport_visibility, cover_photo_url, username_updated_at, created_at, spoken_languages, default_language, travel_styles, travel_pace, budget_style, travel_group_style, looking_for, comfort_level, availability_tags, planning_style, public_social_links, preferred_language, verification_level, id_verified_at, selfie_verified_at, home_country_verified_at, safety_flags_count, host_verified_at, buddy_verified_at, passport_section_order, passport_tab_order, passport_hidden_sections, date_of_birth, is_official, featured_count";

/**
 * Fallback column list for older DB schemas that may not have the full set of columns
 * in PROFILE_COLUMNS. Must not include sensitive columns (dob_verified,
 * or any internal/admin-only field). Triggered only on error codes 42703 / PGRST204.
 * date_of_birth is fetched for server-side ageGateRequired computation only — it is
 * never returned to the client directly.
 */
const PROFILE_COLUMNS_FALLBACK =
  "id, handle, name, username, bio, avatar_url, home_city, home_country, current_city, travel_style, interests, verified, verification_status, verified_at, open_to_meet, is_private, passport_visibility, username_updated_at, created_at";

/** Compute profile completeness score (0–100) from profile row + stamp/trip presence. */
function computeCompleteness(profile: any, hasStamp: boolean, hasTrip: boolean): { score: number; missing: string[] } {
  const checks: Array<{ key: string; ok: boolean }> = [
    { key: "avatar",      ok: !!profile.avatar_url },
    { key: "displayName", ok: !!(profile.display_name || profile.name) },
    { key: "bio",         ok: !!(profile.bio && (profile.bio as string).trim().length > 0) },
    { key: "homeCountry", ok: !!profile.home_country },
    { key: "languages",   ok: Array.isArray(profile.spoken_languages) && (profile.spoken_languages as unknown[]).length > 0 },
    { key: "interests",   ok: Array.isArray(profile.interests) && (profile.interests as unknown[]).length > 0 },
    { key: "stamp",       ok: hasStamp },
    { key: "trip",        ok: hasTrip },
    { key: "verified",    ok: profile.verified === true },
  ];
  const missing = checks.filter((c) => !c.ok).map((c) => c.key);
  const score   = Math.round((checks.filter((c) => c.ok).length / checks.length) * 100);
  return { score, missing };
}

function mapProfile(r: any) {
  return {
    id: r.id,
    handle: r.handle ?? null,
    name: r.name ?? null,
    displayName: r.display_name ?? r.name ?? null,
    username: r.username ?? null,
    bio: r.bio ?? null,
    avatarUrl: r.avatar_url ?? null,
    homeCity: r.home_city ?? null,
    homeCountry: r.home_country ?? null,
    currentCity: r.current_city ?? null,
    travelStyle: r.travel_style ?? null,
    interests: r.interests ?? [],
    verified: r.verified ?? false,
    verificationStatus: r.verification_status ?? 'unverified',
    verifiedAt: r.verified_at ?? null,
    openToMeet: r.open_to_meet ?? false,
    isPrivate: r.is_private ?? false,
    passportVisibility: r.passport_visibility ?? "public",
    coverPhotoUrl: r.cover_photo_url ?? null,
    usernameUpdatedAt: r.username_updated_at ?? null,
    createdAt: r.created_at ?? null,
    spokenLanguages: r.spoken_languages ?? [],
    defaultLanguage: r.default_language ?? null,
    travelStyles: r.travel_styles ?? [],
    travelPace: r.travel_pace ?? null,
    budgetStyle: r.budget_style ?? null,
    travelGroupStyle: r.travel_group_style ?? [],
    lookingFor: r.looking_for ?? [],
    comfortLevel: r.comfort_level ?? null,
    availabilityTags: r.availability_tags ?? [],
    planningStyle: r.planning_style ?? null,
    publicSocialLinks: r.public_social_links ?? {},
    preferredLanguage: r.preferred_language ?? null,
    passportSectionOrder: r.passport_section_order ?? null,
    passportTabOrder: r.passport_tab_order ?? null,
    passportHiddenSections: r.passport_hidden_sections ?? null,
    verificationLevel: r.verification_level ?? null,
    idVerifiedAt: r.id_verified_at ?? null,
    selfieVerifiedAt: r.selfie_verified_at ?? null,
    homeCountryVerifiedAt: r.home_country_verified_at ?? null,
    safetyFlagsCount: r.safety_flags_count ?? null,
    hostVerifiedAt: r.host_verified_at ?? null,
    buddyVerifiedAt: r.buddy_verified_at ?? null,
    isOfficial: r.is_official ?? false,
    featuredCount: (r.featured_count as number) ?? 0,
  };
}

/* ---------------------------------------------------------------------------
 * POST /profile/ensure — idempotently create a profile row for the authed user
 * ---------------------------------------------------------------------------
 * Uses the service-role key so the insert bypasses RLS. This is necessary for
 * new sign-ups before PostgREST picks up the P-256 JWT key rotation (auth.uid()
 * returns NULL under PostgREST when the key is in ECC P-256 format).
 */
router.post("/profile/ensure", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) {
    sendError(res, "server_not_configured", "Service client not ready");
    return;
  }

  const email: string = req.body?.email ?? '';
  const nameMeta: string | undefined = req.body?.name ?? undefined;
  const handleMeta: string | undefined = req.body?.handle ?? undefined;

  const base = (handleMeta || email.split('@')[0] || 'traveler').replace(/[^a-zA-Z0-9_]/g, '');
  const handle = `${base}_${user.id.slice(0, 4)}`;
  const name = nameMeta || email.split('@')[0] || 'Traveler';

  const { error } = await sc
    .from('profiles')
    .upsert(
      { id: user.id, handle, name, display_name: name },
      { onConflict: 'id', ignoreDuplicates: true },
    );

  if (error) {
    req.log.warn({ err: error }, "profile/ensure upsert failed");
    sendError(res, "db_error", error.message);
    return;
  }

  // Also ensure a location_preferences row exists with safe defaults.
  // NOTE: The table was originally called user_location_privacy and was renamed
  // to location_preferences in migration 0032_location_preferences.sql.
  // Uses ignoreDuplicates so existing preferences are never overwritten.
  // The settings are written out (lib/locationPreferenceWords.ts). Left to the
  // column defaults, a new person would share their approximate place with the
  // trusted circle at once, while the settings page shows that as off until it
  // is chosen; and the page would get a location mode that it has no word for.
  // An existing row stays as it is.
  const { error: locError } = await ensureLocationPreferences(sc, user.id);
  if (locError) {
    // Non-fatal: log but don't block the response. The row will be created
    // on first access to location features.
    req.log.warn({ err: locError }, "profile/ensure location_preferences upsert failed (non-fatal)");
  }

  res.status(200).json({ ok: true });
});

/* ---------------------------------------------------------------------------
 * GET /me/profile/analytics — private owner analytics (7d / 30d views, follower growth)
 * ---------------------------------------------------------------------------
 * Only the profile owner can call this. Never exposes viewer identity.
 */
router.get("/me/profile/analytics", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not available"); return; }

  const now = Date.now();
  const d7  = new Date(now - 7  * 24 * 60 * 60 * 1000).toISOString();
  const d30 = new Date(now - 30 * 24 * 60 * 60 * 1000).toISOString();

  const [views7Res, views30Res, followers7Res, followers30Res, analyticsStampsEarnedRes, analyticsMilestonesRes] = await Promise.allSettled([
    sc.from("profile_views")
      .select("id", { count: "exact", head: true })
      .eq("target_id", user.id)
      .neq("viewer_id", user.id)
      .gte("viewed_at", d7),
    sc.from("profile_views")
      .select("id", { count: "exact", head: true })
      .eq("target_id", user.id)
      .neq("viewer_id", user.id)
      .gte("viewed_at", d30),
    sc.from("user_follows")
      .select("follower_id", { count: "exact", head: true })
      .eq("following_id", user.id)
      .gte("created_at", d7),
    sc.from("user_follows")
      .select("follower_id", { count: "exact", head: true })
      .eq("following_id", user.id)
      .gte("created_at", d30),
    // Lifetime stamps earned (user_stamps, non-revoked). Fails silently.
    sc.from("user_stamps")
      .select("id", { count: "exact", head: true })
      .eq("user_id", user.id)
      .eq("is_revoked", false),
    // Milestone history (stamp_milestones). Fails silently.
    sc.from("stamp_milestones")
      .select("milestone_level, celebrated_at")
      .eq("user_id", user.id),
  ]);

  // post_impressions_7d: count of impression events logged in post_impressions table.
  // Fails open — returns 0 if the table doesn't exist yet (pre-migration 0070 environments).
  const postImpressionsRes = await sc
    .from("post_impressions")
    .select("id", { count: "exact", head: true })
    .eq("user_id", user.id)
    .gte("created_at", d7)
    .then(
      (r: any) => countOrZero(r, "post_impressions_7d", req.log),
      () => 0,
    );

  // settledCount / settledRows (foot of this file) BIND the `error` an allSettled
  // `fulfilled` hides. Same answers; a failed read is no longer a silent zero.
  const profileViews7d   = settledCount(views7Res,     "profile_views_7d",   req.log);
  const profileViews30d  = settledCount(views30Res,    "profile_views_30d",  req.log);
  const followerDelta7d  = settledCount(followers7Res, "follower_delta_7d",  req.log);
  const followerDelta30d = settledCount(followers30Res, "follower_delta_30d", req.log);
  const analyticsStampsEarned = settledCount(
    analyticsStampsEarnedRes, "analytics_stamps_earned", req.log,
  );
  const analyticsMilestones: Array<{ level: number; celebratedAt: string }> =
    settledRows(analyticsMilestonesRes, "stamp_milestones", req.log).map((m: any) => ({
      level: m.milestone_level as number,
      celebratedAt: m.celebrated_at as string,
    }));

  res.status(200).json({
    profileViews: { sevenDay: profileViews7d, thirtyDay: profileViews30d },
    followerGrowth: { sevenDay: followerDelta7d, thirtyDay: followerDelta30d },
    postImpressions7d: postImpressionsRes,
    stampsEarned: analyticsStampsEarned,
    milestones: analyticsMilestones,
  });
});

/* ---------------------------------------------------------------------------
 * GET /me/profile/viewers — paginated list of users who viewed the caller's
 * profile in the last 7 days. Privacy-filtered: viewers with
 * allow_profile_discovery = false are omitted.
 * ---------------------------------------------------------------------------
 */
router.get("/me/profile/viewers", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const limit = Math.min(Number((req.query as any).limit ?? 50), 100);
  const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1_000).toISOString();

  // Fetch recent profile views, most-recent first, excluding self-views.
  const { data: viewRows, error: viewErr } = await sc
    .from("profile_views")
    .select("viewer_id, viewed_at")
    .eq("target_id", user.id)
    .neq("viewer_id", user.id)
    .gte("viewed_at", since)
    .order("viewed_at", { ascending: false })
    .limit(limit * 3); // over-fetch: dedupe + privacy filter will reduce count
  if (viewErr) { sendError(res, "db_error", viewErr.message); return; }
  if (!viewRows || viewRows.length === 0) { res.json({ viewers: [] }); return; }

  // Deduplicate by viewer_id — keep only the most recent view per user.
  const seen = new Set<string>();
  const unique: any[] = [];
  for (const r of viewRows as any[]) {
    if (!seen.has(r.viewer_id as string)) {
      seen.add(r.viewer_id as string);
      unique.push(r);
      if (unique.length >= limit * 2) break;
    }
  }

  const viewerIds = unique.map((r) => r.viewer_id as string);
  const blocks = await readBlockExclusions(sc, user.id, { among: viewerIds }); if (!blocks.ok) { sendExclusionsUnavailable(req, res, blocks, "GET /me/profile/viewers"); return; } // nobody is named across a block
  const [profilesRes, privacyRes, allowedNames] = await Promise.all([
    sc.from("profiles").select("id, username, full_name, avatar_url, is_official").in("id", viewerIds),
    sc.from("profile_privacy_settings").select("user_id, allow_profile_discovery").in("user_id", viewerIds),
    // Which viewers permit their REAL name to be shown (show_real_name=true).
    // Previously full_name was returned unconditionally, leaking the real names
    // of viewers who never opted in. Fail-closed (an error yields an empty set).
    nameVisibilitySet(sc, viewerIds),
  ]);

  // Fail-closed: an UNREAD privacy table is not "everybody allows discovery".
  // `privacyRes.error` resolves rather than throwing, so an unchecked read left
  // the map empty and `!== false` then listed every discovery-opted-out viewer.
  if (privacyRes.error) {
    req.log.error({ err: privacyRes.error }, "me/profile/viewers: discovery-privacy lookup failed");
    sendError(res, "degraded_unavailable", "Privacy settings could not be read");
    return;
  }
  const profileMap = new Map(((profilesRes.data ?? []) as any[]).map((p) => [p.id as string, p]));
  const privacyMap = new Map(((privacyRes.data ?? []) as any[]).map((p) => [p.user_id as string, p.allow_profile_discovery as boolean]));

  const viewers = unique
    .filter((r) => privacyMap.get(r.viewer_id as string) !== false && !isExcluded(blocks, r.viewer_id as string))
    .slice(0, limit)
    .map((r) => {
      const p = profileMap.get(r.viewer_id as string);
      return {
        userId: r.viewer_id,
        handle: (p as any)?.username ?? null,
        name: allowedNames.has(r.viewer_id as string) ? ((p as any)?.full_name ?? null) : null,
        avatarUrl: (p as any)?.avatar_url ?? null,
        isOfficial: (p as any)?.is_official ?? false,
        viewedAt: r.viewed_at,
      };
    })
    .filter((v) => v.handle !== null);

  res.json({ viewers });
});

/* ---------------------------------------------------------------------------
 * GET /me/profile — full own profile (with completeness score)
 * ---------------------------------------------------------------------------
 */
router.get("/me/profile", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  const sc = getServiceClient();

  let { data, error } = await client
    .from("profiles")
    .select(PROFILE_COLUMNS)
    .eq("id", user.id)
    .maybeSingle();

  if (error && ((error as any).code === "42703" || (error as any).code === "PGRST204")) {
    ({ data, error } = await client
      .from("profiles")
      .select(PROFILE_COLUMNS_FALLBACK)
      .eq("id", user.id)
      .maybeSingle());
  }

  if (error) {
    req.log.error({ err: error }, "Failed to load own profile");
    sendError(res, "db_error", error.message);
    return;
  }
  if (!data) {
    sendError(res, "not_found", "Profile not found");
    return;
  }

  // Completeness + trust + stamp count: parallel queries, still fail-open, but read out below through settledCount (foot of this file) — which BINDS the `error` an allSettled `fulfilled` hides, so a failed count is no longer a silent zero.
  const [stampRes, tripRes, followersRes, followingRes, trustRes, stampsEarnedRes, ageSignalRes] = await Promise.allSettled([
    sc ? sc.from("passport_stamps").select("user_id", { count: "exact", head: true }).eq("user_id", user.id).limit(1) : Promise.resolve({ count: 0 }),
    sc ? countUserTrips(sc, user.id) : Promise.resolve({ count: 0 }),
    sc ? sc.from("user_follows").select("follower_id", { count: "exact", head: true }).eq("following_id", user.id) : Promise.resolve({ count: 0 }),
    sc ? sc.from("user_follows").select("follower_id", { count: "exact", head: true }).eq("follower_id", user.id) : Promise.resolve({ count: 0 }),
    sc ? computeTrustScore(user.id, sc, data as Record<string, any>) : Promise.resolve(null),
    // Stamps Earned: lifetime non-revoked user_stamps + content stamps others
    // placed on this user's posts, keyset-paged so it is exact for
    // high-post-count users. NOT routed through settledCount: this one is shown
    // to the person as a number, so an unreadable half is `stampsEarned: null`
    // plus `stampsEarnedUnavailable: true`, not a silent 0 added into a total.
    measureStampsEarned(sc, user.id),
    // THROUGH THE SEAM (lib/gateAge.ts), and inside the batch that was already
    // being awaited — so `ageGateRequired` costs one more read and not one more
    // round trip. The `profiles` row is already in hand as `data`, which is why
    // this reads only the verification signal and folds the two with the seam's
    // pure function rather than re-reading the profile.
    sc ? readVerifiedAgeSignal(sc, user.id) : Promise.resolve(null),
  ]);
  const hasStamp     = settledCount(stampRes, "passport_stamps", req.log) > 0;
  const tripCount    = settledCount(tripRes, "trip_count", req.log);
  const hasTrip      = tripCount > 0;
  const followersCount = settledCount(followersRes, "followers", req.log);
  const followingCount = settledCount(followingRes, "following", req.log);
  const trustResult  = trustRes.status === "fulfilled" ? trustRes.value : null;
  // STAMPS reflects both passport milestones and content reactions (Roam/Watch
  // stamps placed by others on this user's posts/media) — counted exactly once
  // by measureStampsEarned above, which never rejects.
  const stampsEarned = stampsEarnedRes.status === "fulfilled"
    ? stampsEarnedRes.value
    : { count: null, unavailable: true as const, reason: "rejected" };

  const completeness = computeCompleteness(data, hasStamp, hasTrip);

  // THE FLAG THE CLIENT ACTS ON. It used to be computed from the typed date of
  // birth alone, right here, with its own copy of the arithmetic — so a user
  // whose government document says they are a minor was told by the server that
  // no age gate applied to them, on every profile load.
  //
  // `ageSignal` is null only when there is no service client at all, which is
  // the same "cannot check" state an errored read produces; both fail closed.
  const ageSignal = ageSignalRes.status === "fulfilled" ? ageSignalRes.value : null;
  const ageGate = gateAgeFrom(
    (data as any).date_of_birth as string | null | undefined,
    ageSignal ?? { verifiedMinor: false, verificationUnreadable: true },
  );
  const ageGateRequired = ageGate.state !== "ok" || ageGate.age === null || ageGate.age < 18;
  // The DISTINCT THIRD ANSWER, on the wire. `ageGateRequired: true` alone
  // cannot tell a client "this person is under 18" from "we could not check",
  // and shipping the first when the second is true is a statement about the
  // user that nothing supports.
  const ageVerificationUnavailable = ageGate.state === "unreadable";
  res.status(200).json({
    ...mapProfile(data),
    ageGateRequired,
    ageVerificationUnavailable,
    completeness,
    tripCount,
    followersCount,
    followingCount,
    trustScore: trustResult?.score ?? null,
    trustLabel: trustResult?.label ?? null,
    trustScoreBreakdown: trustResult?.breakdown ?? null,
    stampsEarned: stampsEarned.count, ...(stampsEarned.unavailable ? { stampsEarnedUnavailable: true } : {}),
  });
});

/* ---------------------------------------------------------------------------
 * PATCH /me/profile — update own profile
 * ---------------------------------------------------------------------------
 * User identity always from auth token — never from body.
 */
const patchProfileSchema = z.object({
  displayName: z.string().min(1).max(30).optional(),
  username: z.string().optional(),
  bio: z.string().max(300).nullish(),
  homeCity: z.string().max(100).nullish(),
  homeCountry: z.string().max(100).nullish(),
  currentCity: z.string().max(100).nullish(),
  interests: z.array(z.string().max(50)).max(20).optional(),
  passportVisibility: z.enum(["public", "followers_only", "private"]).optional(),
  avatarUrl: appMediaRef.nullish(),
  avatarImageWidth: z.number().int().positive().nullish(),
  avatarImageHeight: z.number().int().positive().nullish(),
  coverUrl: appMediaRef.nullish(),
  coverImageWidth: z.number().int().positive().nullish(),
  coverImageHeight: z.number().int().positive().nullish(),
  travelStyle: z.string().max(50).nullish(),
  openToMeet: z.boolean().optional(),
  spokenLanguages: z.array(z.string().max(50)).max(20).optional(),
  defaultLanguage: z.string().max(50).nullish(),
  travelStyles: z.array(z.string().max(50)).max(10).optional(),
  travelPace: z.enum(["slow", "balanced", "packed"]).nullish(),
  budgetStyle: z.enum(["budget", "mid-range", "luxury", "flexible"]).nullish(),
  travelGroupStyle: z.array(z.string().max(50)).max(5).optional(),
  lookingFor: z.array(z.string().max(50)).max(10).optional(),
  comfortLevel: z.string().max(50).nullish(),
  availabilityTags: z.array(z.string().max(50)).max(4).optional(),
  planningStyle: z.string().max(50).nullish(),
  publicSocialLinks: z.record(z.string().max(300)).optional(),
  preferredLanguage: z.string().max(20).nullish(),
  dateOfBirth: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "dateOfBirth must be YYYY-MM-DD").nullable().optional(),
  tagPermission: z.enum(['anyone', 'interacted', 'friends_only', 'nobody']).optional(),
  /**
   * Set to true by the onboarding flow after the user completes all steps.
   * Triggers a silent server-side auto-follow of the @Portava account so the
   * new user's Pulse/Roam feed is non-empty from day one.
   */
  onboardingComplete: z.boolean().optional(),
  passportSectionOrder: z
    .array(z.enum(["identity", "stamps", "highlights", "tabs", "dossier"]))
    .length(5)
    .nullable()
    .optional(),
  passportTabOrder: z
    .array(z.enum(["postcards", "memories", "plans", "stamps", "map"]))
    .length(5)
    .nullable()
    .optional(),
  passportHiddenSections: z
    .array(z.enum(["stamps", "highlights", "tabs", "dossier"]))
    .nullable()
    .optional(),
  isPrivate: z.boolean().optional(),
});

router.patch("/me/profile", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  const parsed = patchProfileSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid payload");
    return;
  }
  const p = parsed.data; if (!avatarRefAcceptedFor(p.avatarUrl, user.id)) { sendError(res, "invalid_payload", AVATAR_REF_REFUSAL); return; } // PRIV-FIX-3 (census-telegraph §97): an avatar is drawn by every viewer, so it is the caller's own upload (profile-media/avatars/<uid>/<file>) or nothing — appMediaRef above admits any https host, which made every viewer's device fetch a URL the person chose
  const nowMs = Date.now(); if (namesAnotherPersonsFile(p.coverUrl, user.id)) { sendError(res, "invalid_payload", OTHER_PERSONS_FILE_REFUSAL); return; } // a cover may be any https image or an upload, but not a file whose path names another person

  const row: Record<string, unknown> = {};

  if (p.displayName !== undefined) {
    row.name = p.displayName;
    row.display_name = p.displayName;
  }
  if (p.bio !== undefined) row.bio = p.bio;
  if (p.homeCity !== undefined) row.home_city = p.homeCity;
  if (p.homeCountry !== undefined) row.home_country = p.homeCountry;
  if (p.currentCity !== undefined) row.current_city = p.currentCity;
  if (p.interests !== undefined) row.interests = p.interests;
  if (p.passportVisibility !== undefined) row.passport_visibility = p.passportVisibility;
  if (p.avatarUrl !== undefined) row.avatar_url = p.avatarUrl;
  if (p.avatarImageWidth  !== undefined) row.avatar_image_width  = p.avatarImageWidth;
  if (p.avatarImageHeight !== undefined) row.avatar_image_height = p.avatarImageHeight;
  if (p.travelStyle !== undefined) row.travel_style = p.travelStyle;
  if (p.openToMeet !== undefined) row.open_to_meet = p.openToMeet;
  if (p.spokenLanguages !== undefined) row.spoken_languages = p.spokenLanguages;
  if (p.defaultLanguage !== undefined) row.default_language = p.defaultLanguage;
  if (p.travelStyles !== undefined) row.travel_styles = p.travelStyles;
  if (p.travelPace !== undefined) row.travel_pace = p.travelPace;
  if (p.budgetStyle !== undefined) row.budget_style = p.budgetStyle;
  if (p.travelGroupStyle !== undefined) row.travel_group_style = p.travelGroupStyle;
  if (p.lookingFor !== undefined) row.looking_for = p.lookingFor;
  if (p.comfortLevel !== undefined) row.comfort_level = p.comfortLevel;
  if (p.availabilityTags !== undefined) row.availability_tags = p.availabilityTags;
  if (p.planningStyle !== undefined) row.planning_style = p.planningStyle;
  if (p.publicSocialLinks !== undefined) row.public_social_links = p.publicSocialLinks;
  if (p.coverUrl !== undefined) row.cover_photo_url = p.coverUrl;
  if (p.coverImageWidth  !== undefined) row.cover_image_width  = p.coverImageWidth;
  if (p.coverImageHeight !== undefined) row.cover_image_height = p.coverImageHeight;
  if (p.preferredLanguage !== undefined) {
    if (p.preferredLanguage !== null && !SUPPORTED_LANGUAGE_CODES.has(p.preferredLanguage)) {
      sendError(res, "invalid_payload", `Unsupported language code: "${p.preferredLanguage}". Supported: ${[...SUPPORTED_LANGUAGE_CODES].join(", ")}`);
      return;
    }
    row.preferred_language = p.preferredLanguage ?? null;
  }
  if (p.dateOfBirth !== undefined) {
    if (p.dateOfBirth !== null) {
      const dob = new Date(p.dateOfBirth);
      if (isNaN(dob.getTime())) {
        sendError(res, "invalid_payload", "Invalid dateOfBirth");
        return;
      }
      const now = new Date(nowMs);
      if (dob >= now) {
        sendError(res, "invalid_payload", "dateOfBirth must be in the past");
        return;
      }
      const ageYears = now.getFullYear() - dob.getFullYear() - (
        now.getMonth() < dob.getMonth() || (now.getMonth() === dob.getMonth() && now.getDate() < dob.getDate()) ? 1 : 0
      );
      if (ageYears < 18) {
        res.status(403).json({ error: "forbidden", message: "Users under 18 are not permitted" });
        return;
      }
    }
    row.date_of_birth = p.dateOfBirth;
  }

  if (p.passportSectionOrder !== undefined) {
    if (p.passportSectionOrder !== null) {
      // Must be a permutation of all five section keys (no duplicates).
      if (new Set(p.passportSectionOrder).size !== 5) {
        sendError(res, "invalid_payload", "passportSectionOrder must contain each section exactly once");
        return;
      }
    }
    row.passport_section_order = p.passportSectionOrder;
  }
  if (p.passportTabOrder !== undefined) {
    if (p.passportTabOrder !== null) {
      // Must be a permutation of all five tab keys (no duplicates).
      if (new Set(p.passportTabOrder).size !== 5) {
        sendError(res, "invalid_payload", "passportTabOrder must contain each tab key exactly once");
        return;
      }
    }
    row.passport_tab_order = p.passportTabOrder;
  }
  if (p.passportHiddenSections !== undefined) {
    // Persist null when the array is empty (no sections hidden) to keep the
    // column tidy.  The Zod schema already restricts values to the four
    // hideable section keys, so no additional validation is needed here.
    row.passport_hidden_sections =
      p.passportHiddenSections && p.passportHiddenSections.length > 0
        ? p.passportHiddenSections
        : null;
  }
  if (p.tagPermission !== undefined) row.tag_permission = p.tagPermission;
  if (p.isPrivate !== undefined) row.is_private = p.isPrivate; if (await refusedByRestriction(res, client, user.id, row, req.log)) return; // same line: profile.ts is cited by line

  if (p.username !== undefined) {
    // Invariant: handle is canonical, username mirrors it; both lowercase.
    p.username = p.username.toLowerCase().trim();
    const v = validateUsername(p.username);
    if (!v.valid) {
      sendError(res, "invalid_payload", v.reason ?? "Invalid username");
      return;
    }

    // 30-day cooldown: enforce via username_updated_at.
    //
    // `error` is bound because supabase-js RESOLVES on a database error: an
    // unreadable `profiles` and "this user has never changed their username"
    // both arrive as `data: null`, and the guard below is written so that null
    // means NO COOLDOWN. The restriction therefore disappeared exactly when the
    // table could not be read — an unread restriction rendering as an absent
    // one, which is the whole failure this route's rate limit exists to prevent
    // (a username freed on a change is immediately claimable by anyone).
    const { data: currentProfile, error: currentProfileErr } = await client
      .from("profiles")
      .select("username, username_updated_at")
      .eq("id", user.id)
      .maybeSingle();

    if (currentProfileErr) {
      req.log.error({ err: currentProfileErr, userId: user.id }, "profile PATCH: username cooldown read failed");
      sendError(res, "db_error", "Could not verify your username change eligibility. Please try again.");
      return;
    }

    if (currentProfile?.username_updated_at && currentProfile.username !== p.username) {
      const lastChanged = new Date(currentProfile.username_updated_at);
      const msSince = nowMs - lastChanged.getTime();
      const daysSince = msSince / (1000 * 60 * 60 * 24);
      if (daysSince < 30) {
        const daysLeft = Math.ceil(30 - daysSince);
        sendError(res, "rate_limited", `Username can only be changed once every 30 days. ${daysLeft} day${daysLeft !== 1 ? "s" : ""} remaining.`);
        return;
      }
    }

    // Same shape: an unreadable `profiles` used to read as "nobody has this
    // username". The database backstops the correctness half — the live schema
    // carries `profiles_username_lower_unique`, so the UPDATE below would fail
    // 23505 rather than mint a duplicate — but the user was then handed a raw
    // constraint error instead of "that name is taken", and the 30-day cooldown
    // above had already been skipped by the same failed read. Answer honestly.
    const { data: takenBy, error: takenByErr } = await client
      .from("profiles")
      .select("id")
      .eq("username", p.username)
      .neq("id", user.id)
      .maybeSingle();
    if (takenByErr) {
      req.log.error({ err: takenByErr }, "profile PATCH: username availability read failed");
      sendError(res, "db_error", "Could not check whether that username is available. Please try again.");
      return;
    }
    if (takenBy) {
      sendError(res, "invalid_payload", "Username is already taken");
      return;
    }
    row.username = p.username;
    row.handle = p.username; // invariant: username === handle (handle canonical)
    row.username_updated_at = new Date(nowMs).toISOString();
  }

  // Capture old avatar / cover URLs before the update so we can clean up the
  // storage files after the profile row is successfully committed.  Failure is
  // fail-open: we just skip the old-file cleanup.
  let oldAvatarUrl: string | null = null;
  let oldCoverUrl: string | null = null;
  if (p.avatarUrl !== undefined || p.coverUrl !== undefined) {
    const sc = getServiceClient();
    if (sc) {
      try {
        // RULED FAIL-OPEN, AND THE RULING IS NOW CHECKABLE. `error` was
        // discarded here, and supabase-js RESOLVES on a database error, so an
        // unreadable `profiles` arrived as `cur: null` and this block said
        // "this user had no previous avatar or cover" about a user who had
        // both. The `catch` above could never fire for that class — PostgREST
        // failures arrive through `error`, not as a throw — so the failure was
        // invisible in every direction.
        //
        // The ANSWER deliberately does not move: these two URLs decide only
        // which old storage OBJECT gets deleted after the write commits.
        // Null means "delete nothing", which orphans a file; a guess in the
        // other direction would DELETE THE WRONG OBJECT, and that is
        // unrecoverable. Fail-open is right here and stays. What changes is
        // that the orphan is now reported rather than produced in silence —
        // this is the highest-volume orphan producer in the codebase (see the
        // cleanupOldMedia note below), so a silent one compounds.
        const { data: cur, error: curErr } = await sc
          .from("profiles")
          .select("avatar_url, cover_photo_url")
          .eq("id", user.id)
          .maybeSingle();
        if (curErr) {
          req.log.warn(
            { err: curErr, userId: user.id },
            "profile PATCH: prior avatar/cover unreadable — skipping old-media cleanup, the replaced object will be ORPHANED (not deleted blind)",
          );
        }
        oldAvatarUrl = (cur as any)?.avatar_url ?? null;
        oldCoverUrl = (cur as any)?.cover_photo_url ?? null;
      } catch { /* transport-level only; a PostgREST failure lands in curErr */ }
    }
  }

  if (Object.keys(row).length === 0) {
    sendError(res, "invalid_payload", "At least one field must be provided");
    return;
  }

  // Fire-and-forget: delete old storage files once the profile row is
  // confirmed saved. Shared by both success paths (normal and schema-drift
  // fallback) so replaced avatars/covers never orphan the old file.
  // `savedRow` is the row actually written — a field's old file is only
  // deleted if its column was persisted (the schema-drift fallback strips
  // cover_photo_url, in which case the old cover is still live).
  // This is the highest-volume orphan producer in the codebase: it runs on
  // every avatar or cover change, where the admin delete path runs almost
  // never. It previously searched the old URL for `/object/public/<bucket>/`
  // and `continue`d when that was absent — which is the common case, not the
  // rare one, because the upload endpoints below return a BUCKET-QUALIFIED
  // path (`profile-media/avatars/…`, see `res.json({ url: ... })` in
  // POST /me/avatar/file and /me/cover/file). So the format this server writes
  // was exactly the format this cleanup could not parse, and every replaced
  // avatar left its predecessor behind. Measured 2026-08-09: 20 orphaned
  // objects in profile-media across 6 users, one of them holding 11.
  //
  // FAIL LOUD, adapted to the context. Unlike the admin delete paths this runs
  // in setImmediate AFTER the response is sent, so there is no request to fail
  // and no column left to protect — the profile row is already updated. The
  // equivalent obligation here is that an object we cannot account for is
  // LOGGED with enough detail to find it, never dropped on the floor.
  const cleanupOldMedia = (savedRow: Record<string, unknown>) => {
    setImmediate(() => {
      const sc = getServiceClient();
      if (!sc) return;
      for (const [field, newUrl, oldUrl] of [
        ["avatar_url", "avatar_url" in savedRow ? p.avatarUrl : undefined, oldAvatarUrl],
        ["cover_photo_url", "cover_photo_url" in savedRow ? p.coverUrl : undefined, oldCoverUrl],
      ] as Array<[string, string | undefined, string | null]>) {
        if (newUrl === undefined || !oldUrl || oldUrl === newUrl) continue;

        const ref = resolveStoragePath(oldUrl, AVATAR_BUCKET);
        if (ref.kind === "none") continue;
        if (ref.kind === "external") continue; // seed/CDN URL — no object of ours

        if (ref.kind === "unresolvable") {
          req.log?.error?.(
            { field, userId: user.id, storedLength: ref.value.length },
            "profile media cleanup: cannot derive a storage path from the replaced value — " +
              "object orphaned, needs manual removal",
          );
          continue;
        }

        if (!isOwnStoredFile(AVATAR_BUCKET, ref.path, user.id)) { req.log?.warn?.({ field }, "profile media cleanup: the replaced file does not carry this profile's owner in its path, kept"); continue; } sc.storage // a file belongs to the person its path names
          .from(AVATAR_BUCKET)
          .remove([ref.path])
          .then(
            ({ error }: any) => {
              if (error) {
                req.log?.error?.(
                  { field, userId: user.id, path: ref.path, err: error },
                  "profile media cleanup: storage removal failed — object orphaned",
                );
              }
            },
            (err: unknown) => {
              req.log?.error?.(
                { field, userId: user.id, path: ref.path, err },
                "profile media cleanup: storage removal threw — object orphaned",
              );
            },
          );
      }
    });
  };

  let { data: updated, error: updateError } = await client
    .from("profiles")
    .update(row)
    .eq("id", user.id)
    .select(PROFILE_COLUMNS)
    .single();

  if (updateError && ((updateError as any).code === "42703" || (updateError as any).code === "PGRST204")) {
    // The DB schema is missing one or more newer columns (schema drift).
    // Retry with only the base columns — but never silently drop fields the
    // client explicitly asked to change.
    // Column → client-facing field name, for reporting which requested fields
    // could not be saved by the fallback write.
    const FALLBACK_STRIPPED_COLUMNS: Record<string, string> = {
      display_name: "displayName",
      spoken_languages: "spokenLanguages",
      default_language: "defaultLanguage",
      travel_styles: "travelStyles",
      travel_pace: "travelPace",
      budget_style: "budgetStyle",
      travel_group_style: "travelGroupStyle",
      looking_for: "lookingFor",
      comfort_level: "comfortLevel",
      availability_tags: "availabilityTags",
      planning_style: "planningStyle",
      public_social_links: "publicSocialLinks",
      cover_photo_url: "coverUrl",
      preferred_language: "preferredLanguage",
      passport_section_order: "passportSectionOrder",
      passport_tab_order: "passportTabOrder",
      passport_hidden_sections: "passportHiddenSections",
    };
    const safeRow = { ...row };
    const stripped: string[] = [];
    for (const col of Object.keys(FALLBACK_STRIPPED_COLUMNS)) {
      if (col in safeRow) {
        stripped.push(col);
        delete safeRow[col];
      }
    }
    // Fields the client asked to change that will NOT be persisted by the
    // fallback write. display_name is exempt when the base `name` column is
    // still being written — mapProfile falls back to `name`, so the display
    // name is effectively saved.
    const unsavedFields = stripped
      .filter((col) => !(col === "display_name" && "name" in safeRow))
      .map((col) => FALLBACK_STRIPPED_COLUMNS[col]);

    // passport_section_order / passport_tab_order saves must never silently
    // no-op: if the column is missing from the live schema, surface a real
    // error instead of returning 200 while dropping the user's preference.
    if (stripped.includes("passport_section_order")) {
      req.log.error(
        { code: (updateError as any).code, stripped },
        "PATCH /api/me/profile: passport_section_order column appears to be missing from the profiles table (schema drift) — apply migration 0120. Refusing to silently drop the layout save.",
      );
      sendError(
        res,
        "db_error",
        "Could not save passport layout: the database is missing the passport_section_order column (schema drift). Apply migration 0120_passport_section_order.sql.",
        // Hand-written operator-facing message (names only the drifted column) — safe to expose.
        { exposeDetail: true },
      );
      return;
    }
    if (stripped.includes("passport_tab_order")) {
      req.log.error(
        { code: (updateError as any).code, stripped },
        "PATCH /api/me/profile: passport_tab_order column appears to be missing from the profiles table (schema drift) — apply migration 0143. Refusing to silently drop the tab order save.",
      );
      sendError(
        res,
        "db_error",
        "Could not save tab order: the database is missing the passport_tab_order column (schema drift). Apply migration 0143_passport_tab_order.sql.",
        // Hand-written operator-facing message (names only the drifted column) — safe to expose.
        { exposeDetail: true },
      );
      return;
    }

    if (stripped.length > 0) {
      req.log.warn(
        { code: (updateError as any).code, stripped },
        "PATCH /api/me/profile: retrying update without newer columns due to schema drift — these requested fields will NOT be saved",
      );
    }

    if (Object.keys(safeRow).length === 0) {
      // Everything the client asked to change was stripped — nothing would be
      // saved, so a 200 here would be a lie.
      sendError(
        res,
        "db_error",
        `Could not save profile: the database is missing the required column(s) for every requested field (schema drift). Fields not saved: ${unsavedFields.join(", ")}.`,
        // Hand-written message naming only the client's own requested camelCase fields — safe to expose.
        { exposeDetail: true },
      );
      return;
    }

    ({ data: updated, error: updateError } = await client
      .from("profiles")
      .update(safeRow)
      .eq("id", user.id)
      .select(PROFILE_COLUMNS_FALLBACK)
      .single());

    if (!updateError && unsavedFields.length > 0) {
      // Partial success: base columns saved, but some requested fields were
      // dropped by the fallback. Tell the client exactly which ones.
      cleanupOldMedia(safeRow); if (await restrictionPutBack(res, client, user.id, safeRow, req.log)) return;
      invalidateCompassHomeCache(user.id);
      res.status(200).json({
        ...mapProfile(updated),
        unsavedFields,
        warning: `Some fields could not be saved because the database is missing their columns (schema drift): ${unsavedFields.join(", ")}.`,
      });
      return;
    }
  }

  if (updateError) {
    req.log.error({ err: updateError }, "Failed to update profile");
    if ((updateError as any).code === "23505") {
      sendError(res, "conflict", "Username is already taken");
      return;
    }
    sendError(res, "db_error", updateError.message);
    return;
  }

  // Fire-and-forget re-translation sweep when preferred_language changes.
  if (p.preferredLanguage !== undefined && p.preferredLanguage !== null) {
    const sc = getServiceClient();
    if (sc) {
      // Gated on auto_translate_messages, matching messaging.ts. Ungated, this
      // sent a 200-message provider sweep for users who never enabled message
      // translation. NOTE: unlike messaging.ts this branch has no change
      // detection -- any present value re-fires it, even an unchanged one --
      // because the update has already run here and the prior language is not
      // in scope. Recorded rather than restructured.
      // T344 (sibling of the four `routes/messaging.ts` reads): `error` was
      // DISCARDED here. supabase-js RESOLVES on a database failure, so an
      // unreadable `profiles` arrived as `prefRow: null`, and the gate was
      // handed `autoTranslateMessages: undefined` — which it reads, correctly,
      // as "the preference is unknown, fail closed". THE FALSE SENTENCE is
      // therefore "this user has not enabled message translation", said about a
      // user who has: they change their display language, get a 200, and their
      // existing message translations stay in the OLD language permanently,
      // because this sweep is fire-and-forget and is never retried.
      //
      // NOTE THE DIRECTION, because it is the OPPOSITE of the messaging.ts
      // defect. There the swallow bound `before = null`, the gate read that as
      // A CHANGE, and every failing save billed a ~200-message sweep to a PAID
      // provider. Here the swallow suppresses a sweep the user is entitled to.
      // Same swallow, same module, opposite blast radius — which is exactly why
      // the discrimination belongs at each call site and not inside the gate.
      //
      // THE ANSWER DOES NOT MOVE, on purpose: "could not read the preference"
      // must keep meaning "do not spend", and the profile write above has
      // ALREADY COMMITTED, so turning this into a 503 would tell the client to
      // retry a save that succeeded. What changes is that the loss is reported.
      const { data: prefRow, error: prefErr } = await sc
        .from('profiles')
        .select('auto_translate_messages')
        .eq('id', user.id)
        .single();
      if (prefErr) {
        req.log.warn(
          { err: prefErr, userId: user.id, newLanguage: p.preferredLanguage },
          'profile PATCH: auto_translate_messages unreadable — language saved, NO retranslation sweep fired; a user with auto-translate ON keeps stale translations',
        );
      }
      // `!prefErr` is redundant with the gate's own fail-closed read of an
      // undefined preference, and is written anyway: it states at the CALL SITE
      // that an unread preference is not evidence, so the property survives
      // anyone later giving `autoTranslateMessages` a permissive default.
      if (!prefErr && shouldRetranslateOnLanguageChange({
        newLanguage: p.preferredLanguage,
        autoTranslateMessages: (prefRow as any)?.auto_translate_messages,
      })) {
        retranslateForUser(sc, user.id, p.preferredLanguage, req.log).catch(() => {});
      }
    }
  }

  // Bio language detection — fire-and-forget; bio is stored with entity_type='bio',
  // entity_id=profile.id. Invalidate cached bio translations when bio changes.
  if (p.bio !== undefined) {
    const sc = getServiceClient();
    if (sc) {
      if (p.bio && p.bio.trim()) {
        detectAndStoreLanguage(sc, 'bio', user.id, p.bio, req.log).catch(() => {});
      }
      // Bio changed — purge stale cached translations.
      invalidateContentTranslations(sc, 'bio', user.id).catch(() => {});
    }
  }

  // Fire-and-forget: delete old storage files now that the profile row is confirmed saved.
  cleanupOldMedia(row); if (await restrictionPutBack(res, client, user.id, row, req.log)) return;

  // Profile changes (current city, visibility, interests…) shape Compass Home
  // — evict the cached payload so the next open reflects them immediately.
  invalidateCompassHomeCache(user.id);

  // ── Onboarding auto-follow ───────────────────────────────────────────────
  // When the client signals onboarding completion, silently auto-follow the
  // @Portava account so the new user's Pulse/Roam feed is non-empty from day
  // one.  Wrapped in a fire-and-forget try/catch so any failure here never
  // blocks the profile save response.
  if (p.onboardingComplete === true) {
    setImmediate(async () => {
      try {
        const sc = getServiceClient();
        if (!sc) return;
        // Look up the @portava account id.
        // RULED FAIL-OPEN, AND THE RULING IS NOW CHECKABLE. `error` was
        // discarded, so an unreadable `profiles` produced `null` and this
        // returned — THE FALSE SENTENCE being "there is no @portava account",
        // said about an account that exists. The new user's Pulse/Roam feed is
        // then empty on day one and nothing ever retries. The answer stays
        // (auto-following a row we could not read is not an option), but the
        // two cases get different log lines, because they need different fixes:
        // one is a DB blip, the other means the official account is missing.
        const { data: portavaProfile, error: portavaErr } = await sc
          .from("profiles")
          .select("id")
          .eq("username", "portava")
          .maybeSingle();
        if (portavaErr) {
          req.log.warn(
            { err: portavaErr, userId: user.id },
            "onboarding auto-follow: @portava lookup UNREADABLE (not absent) — new user's feed will start empty",
          );
          return;
        }
        if (!portavaProfile?.id) {
          req.log.warn({ userId: user.id }, "onboarding auto-follow: @portava account not found — new user's feed will start empty");
          return;
        }
        // Idempotent upsert — safe to call multiple times.
        await sc
          .from("user_follows")
          .upsert(
            { follower_id: user.id, following_id: portavaProfile.id },
            { onConflict: "follower_id,following_id", ignoreDuplicates: true },
          );
      } catch (err) {
        req.log.warn({ err }, "onboarding auto-follow @portava failed (non-fatal)");
      }
    });
  }

  res.status(200).json(mapProfile(updated));
});

/* ---------------------------------------------------------------------------
 * GET /users/check-username — check username availability
 * ---------------------------------------------------------------------------
 */
router.get("/users/check-username", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  const username = String(req.query.username ?? "").toLowerCase().trim();
  if (!username) {
    res.status(200).json({ available: false, reason: "Username is required" });
    return;
  }

  // §23: "Username unavailable → immediate non-blocking state PLUS alternatives".
  // The state was here; the alternatives were not, so the field said "taken" and
  // the user guessed the next handle one round trip at a time. The candidates
  // come from `lib/usernameRules` — the same module this handler already uses for
  // validity and reserved names — so the assistance gateway's §23 lane and this
  // endpoint can never offer different handles. `null` back means the registry
  // was UNREADABLE: the key is then OMITTED rather than sent empty, because "no
  // alternatives" and "I could not look" are different answers.
  const offerAlternatives = async () => {
    const alts = await suggestUsernameAlternatives(client, username, 3);
    return alts && alts.length > 0 ? { alternatives: alts } : {};
  };

  const v = validateUsername(username);
  if (!v.valid) {
    res.status(200).json({ available: false, reason: v.reason, ...(await offerAlternatives()) });
    return;
  }

  // supabase-js RESOLVES on a database error, so an unreadable `profiles` used
  // to fall through to `{ available: true }` — telling the caller a username is
  // free when it may be taken. That is a wrong statement they will act on: the
  // PATCH that follows is subject to a 30-day cooldown, so a name accepted here
  // and rejected there costs them a month. "I could not check" is a different
  // answer from "it is available" and it must be said out loud.
  const { data, error } = await client
    .from("profiles")
    .select("id")
    .eq("username", username)
    .neq("id", user.id)
    .maybeSingle();

  if (error) {
    req.log.error({ err: error }, "check-username: availability read failed");
    sendError(res, "db_error", "Could not check that username right now. Please try again.");
    return;
  }

  if (data) {
    res.status(200).json({
      available: false,
      reason: "Username is already taken",
      ...(await offerAlternatives()),
    });
    return;
  }
  res.status(200).json({ available: true });
});

/* ---------------------------------------------------------------------------
 * POST /me/avatar/upload — upload avatar image
 * ---------------------------------------------------------------------------
 * Accepts raw binary body, Content-Type = MIME. ≤5 MB. jpeg/png/webp only.
 * Uploads to profile-media bucket at avatars/{userId}/{uuid}.{ext}.
 * Returns { url }. Does NOT update avatar_url on the profile row —
 * caller must follow up with PATCH /me/profile { avatarUrl }.
 */
router.post(
  "/me/avatar/upload",
  (req, res, next) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => { (req as any).rawBody = Buffer.concat(chunks); next(); });
    req.on("error", next);
  },
  async (req, res) => {
    const auth = await requireUser(req, res);
    if (!auth) return;
    const { user } = auth;

    const sc = getServiceClient();
    if (!sc) { sendError(res, "server_not_configured", "Service client not available"); return; }

    // Emergency stop: disable_media_uploads — fail-CLOSED on DB error
    if (await isKillSwitchEngaged(sc, 'disable_media_uploads')) {
      sendError(res, 'feature_disabled', 'Media uploads are temporarily disabled');
      return;
    }

    const mimeType = (req.headers["content-type"] ?? "").split(";")[0].trim();
    const ext = ALLOWED_AVATAR_MIME[mimeType];
    if (!ext) {
      sendError(res, "invalid_payload", `Unsupported avatar type: ${mimeType}. Use jpeg, png, or webp.`);
      return;
    }
    const rawBody: Buffer = (req as any).rawBody;
    if (!rawBody || rawBody.length === 0) {
      sendError(res, "invalid_payload", "Empty file body");
      return;
    }
    if (rawBody.length > MAX_AVATAR_BYTES) {
      sendError(res, "invalid_payload", `Avatar too large (${Math.round(rawBody.length / 1024 / 1024)}MB; max 5MB)`);
      return;
    }

    // Strip EXIF/GPS + auto-orient + cap dimensions (audit privacy fix).
    const prepped = await prepareProfileImage(rawBody, 1024);
    if ("error" in prepped) { sendError(res, "invalid_payload", prepped.error); return; }

    await ensureStorageBucket(sc, AVATAR_BUCKET, req);

    const { randomUUID } = await import("crypto");
    const uuid = randomUUID();
    const path = `avatars/${user.id}/${uuid}.${prepped.img.ext}`;

    const { error } = await sc.storage
      .from(AVATAR_BUCKET)
      .upload(path, prepped.img.buffer, { contentType: prepped.img.mime, upsert: true });

    if (error) {
      req.log.error({ err: error, path }, "Avatar upload failed");
      sendError(res, "db_error", `Upload failed: ${error.message}`);
      return;
    }

    res.status(201).json({ url: `${AVATAR_BUCKET}/${path}`, path, width: prepped.img.width, height: prepped.img.height });
  },
);

/* ---------------------------------------------------------------------------
 * POST /me/cover/upload — upload cover photo image
 * ---------------------------------------------------------------------------
 * Accepts raw binary body, Content-Type = MIME. ≤10 MB. jpeg/png/webp only.
 * Uploads to profile-media bucket at covers/{userId}/{uuid}.{ext}: the cover that
 * the profile shows stays until the new one is saved. Returns { url }.
 * Does NOT update cover_photo_url on the profile row —
 * caller must follow up with PATCH /me/profile { coverUrl }.
 */
const MAX_COVER_BYTES = 10 * 1024 * 1024; // 10 MB

router.post(
  "/me/cover/upload",
  (req, res, next) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => { (req as any).rawBody = Buffer.concat(chunks); next(); });
    req.on("error", next);
  },
  async (req, res) => {
    const auth = await requireUser(req, res);
    if (!auth) return;
    const { user } = auth;

    const sc = getServiceClient();
    if (!sc) { sendError(res, "server_not_configured", "Service client not available"); return; }

    // Emergency stop: disable_media_uploads — fail-CLOSED on DB error
    if (await isKillSwitchEngaged(sc, 'disable_media_uploads')) {
      sendError(res, 'feature_disabled', 'Media uploads are temporarily disabled');
      return;
    }

    const mimeType = (req.headers["content-type"] ?? "").split(";")[0].trim();
    const ext = ALLOWED_AVATAR_MIME[mimeType];
    if (!ext) {
      sendError(res, "invalid_payload", `Unsupported cover type: ${mimeType}. Use jpeg, png, or webp.`);
      return;
    }
    const rawBody: Buffer = (req as any).rawBody;
    if (!rawBody || rawBody.length === 0) {
      sendError(res, "invalid_payload", "Empty file body");
      return;
    }
    if (rawBody.length > MAX_COVER_BYTES) {
      sendError(res, "invalid_payload", `Cover too large (${Math.round(rawBody.length / 1024 / 1024)}MB; max 10MB)`);
      return;
    }

    // Strip EXIF/GPS + auto-orient + cap dimensions (audit privacy fix).
    const prepped = await prepareProfileImage(rawBody, 2048);
    if ("error" in prepped) { sendError(res, "invalid_payload", prepped.error); return; }

    await ensureStorageBucket(sc, AVATAR_BUCKET, req);

    const path = `covers/${user.id}/${globalThis.crypto.randomUUID()}.${prepped.img.ext}`;

    const { error } = await sc.storage
      .from(AVATAR_BUCKET)
      .upload(path, prepped.img.buffer, { contentType: prepped.img.mime, upsert: true });

    if (error) {
      req.log.error({ err: error, path }, "Cover upload failed");
      sendError(res, "db_error", `Upload failed: ${error.message}`);
      return;
    }

    res.status(201).json({ url: `${AVATAR_BUCKET}/${path}`, path, width: prepped.img.width, height: prepped.img.height });
  },
);

/* ---------------------------------------------------------------------------
 * DELETE /me/avatar/file — purge an orphaned avatar upload
 * ---------------------------------------------------------------------------
 * Called by the mobile client when the avatar upload succeeded but the
 * subsequent PATCH /me/profile call failed, leaving the new file orphaned in
 * storage.  Path must be scoped to the authenticated user's own directory. A file that the profile shows is kept (409).
 * Returns 204 regardless of whether the file existed.
 */
router.delete("/me/avatar/file", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not available"); return; }

  const path = req.body?.path;
  if (typeof path !== "string" || !path.startsWith(`avatars/${user.id}/`) || !isExactObjectPath(AVATAR_BUCKET, path)) {
    sendError(res, "invalid_payload", "Invalid or unauthorised path");
    return;
  } if (await keepsShownPicture(res, sc, user.id, "avatar_url", path)) return;

  try {
    await sc.storage.from(AVATAR_BUCKET).remove([path]);
  } catch { /* best-effort: storage may already be gone */ }

  res.status(204).end();
});

/* ---------------------------------------------------------------------------
 * DELETE /me/cover/file — purge an orphaned cover upload
 * ---------------------------------------------------------------------------
 * Same contract as DELETE /me/avatar/file but for cover photos stored at
 * covers/{userId}/{uuid}.{ext}.
 */
router.delete("/me/cover/file", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not available"); return; }

  const path = req.body?.path;
  if (typeof path !== "string" || !path.startsWith(`covers/${user.id}/`) || !isExactObjectPath(AVATAR_BUCKET, path)) {
    sendError(res, "invalid_payload", "Invalid or unauthorised path");
    return;
  } if (await keepsShownPicture(res, sc, user.id, "cover_photo_url", path)) return;

  try {
    await sc.storage.from(AVATAR_BUCKET).remove([path]);
  } catch { /* best-effort */ }

  res.status(204).end();
});

// ── PUT /api/me/push-token ────────────────────────────────────────────────────
// Stores the device's Expo push token so the server can send push notifications.

router.put("/me/push-token", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { client, user } = ctx;

  const { token } = req.body ?? {};
  if (typeof token !== "string" || !token.startsWith("ExponentPushToken[")) {
    sendError(res, "invalid_payload", "token must be a valid ExponentPushToken");
    return;
  }

  const { error } = await client
    .from("profiles")
    .update({ expo_push_token: token })
    .eq("id", user.id);

  if (error) {
    req.log.error({ err: error }, "push-token: db update failed");
    sendError(res, "db_error", error.message);
    return;
  }

  res.json({ ok: true });
});

/* ---------------------------------------------------------------------------
 * GET /me/account-status — lightweight account health check
 * ---------------------------------------------------------------------------
 * Returns accountStatus ("active" | "deactivated" | "pending_deletion") and,
 * the server-calculated owner recovery deadline. No automatic purge is scheduled.
 * Uses the service client so the read bypasses RLS reliably.
 */
router.get("/me/account-status", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not available"); return; }

  const { data, error } = await sc.rpc('account_recovery_status', { p_user: user.id });
  if (error) {
    req.log.error({ err: error }, 'account-status: recovery status lookup failed');
    sendError(res, 'db_error', 'Could not load account status'); return;
  }
  if (data === null) { sendError(res, 'not_found', 'Profile not found'); return; }
  const parsed = z.object({
    accountStatus: z.enum(['active', 'deactivated', 'pending_deletion', 'deleted']),
    deletionScheduledAt: z.null(),
    selfRecoverableUntil: z.string().datetime({ offset: true }).nullable(),
    reactivateUntil: z.string().datetime({ offset: true }).nullable(),
  }).safeParse(data);
  if (!parsed.success) { sendError(res, 'upstream_error', 'Could not verify account recovery status'); return; }
  res.status(200).json(parsed.data);
});

/* ---------------------------------------------------------------------------
 * POST /me/reactivate — re-activate a self-deactivated account
 * ---------------------------------------------------------------------------
 * Only works when account was self-deactivated (state = 'deactivated').
 * Admin-suspended or admin-banned accounts cannot self-reactivate.
 */
router.post("/me/reactivate", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not available"); return; }

  const { data: deletion, error: deletionError } = await sc.from('user_deletion_requests').select('status, recovery_generation').eq('user_id', user.id).maybeSingle();
  if (deletionError) { sendError(res, 'upstream_error', 'Could not verify profile recovery eligibility.'); return; }
  if (deletion && ['pending', 'executing', 'failed'].includes(deletion.status)) {
    const recovery = await recoverDeletedAccount(sc, { actorId: user.id, userId: user.id, generation: deletion.recovery_generation, reason: 'Owner requested profile reactivation' });
    if (recovery.kind === 'unavailable') { sendError(res, 'upstream_error', 'Recovery could not be confirmed.'); return; }
    if (recovery.kind === 'refused') { sendError(res, 'conflict', recoveryRefusalMessage(recovery.reason)); return; }
    res.json({ reactivated: recovery.accountStatus === 'active', accountStatus: recovery.accountStatus }); return;
  }

  const { data, error } = await sc.rpc('reactivate_self_deactivated_account', { p_user: user.id });
  if (error || !data || typeof data !== 'object') { sendError(res, 'upstream_error', 'Reactivation could not be confirmed.'); return; }
  if (data.ok !== true) { sendError(res, data.error === 'profile_unavailable' ? 'not_found' : data.error === 'recovery_forbidden' ? 'forbidden' : 'conflict', recoveryRefusalMessage(String(data.error))); return; }
  res.json({ reactivated: true, alreadyReactivated: data.alreadyReactivated === true });
});

/* ---------------------------------------------------------------------------
 * POST /me/deactivate — temporarily deactivate the caller's account
 * ---------------------------------------------------------------------------
 * Sets user_account_states to 'deactivated' and flags discovery off.
 */
router.post("/me/deactivate", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not available"); return; }

  const { data, error } = await sc.rpc('set_account_self_deactivation', { p_user: user.id });
  if (error || !data || typeof data !== 'object') { sendError(res, 'upstream_error', 'Deactivation could not be confirmed.'); return; }
  if (data.ok !== true) { sendError(res, 'conflict', recoveryRefusalMessage(String(data.error))); return; } await endLiveShares(sc, { userId: user.id }, "account_deactivated");
  res.status(200).json({ deactivated: true, reactivateUntil: data.reactivateUntil });
});

/* ---------------------------------------------------------------------------
 * POST /me/delete-request — hide account with owner/admin recovery
 * ---------------------------------------------------------------------------
 * Creates a durable deletion request and hides the account. Owners can recover
 * for 90 days; admins can recover until explicit permanent deletion.
 */
router.post("/me/delete-request", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not available"); return; }

  const { data, error } = await sc.rpc('request_recoverable_account_deletion', { p_user: user.id });
  if (error || !data || typeof data !== 'object') { sendError(res, 'upstream_error', 'Account deletion is unavailable. Nothing has been confirmed.'); return; }
  if (data.ok !== true) { sendError(res, 'conflict', recoveryRefusalMessage(String(data.error))); return; } await endLiveShares(sc, { userId: user.id }, "account_deletion_requested");
  res.status(200).json({ deletionScheduled: true, scheduledAt: null, recoveryGeneration: data.generation, selfRecoverableUntil: data.selfRecoverableUntil });
});

/* ---------------------------------------------------------------------------
 * GET /me/delete-request — check whether a pending deletion request exists
 * ---------------------------------------------------------------------------
 * Returns { pending: true, scheduledAt } if a pending request exists,
 * or { pending: false, scheduledAt: null } otherwise.
 */
router.get("/me/delete-request", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not available"); return; }

  const { data, error } = await sc
    .from("user_deletion_requests")
    .select("status, scheduled_at, requested_at, recovery_generation, recovery_verified, execution_started_at")
    .eq("user_id", user.id)
    .maybeSingle();

  if (error) {
    req.log.error({ err: error }, "delete-request GET: failed to query");
    sendError(res, "db_error", error.message);
    return;
  }

  const pending = ["pending", "executing", "failed"].includes((data as any)?.status);
  res.status(200).json({
    pending,
    scheduledAt: null,
    recoveryGeneration: pending ? (data as any).recovery_generation : null,
    selfRecoverableUntil: pending && (data as any).recovery_verified && !(data as any).execution_started_at
      ? new Date(Date.parse((data as any).requested_at) + 90 * 86400000).toISOString() : null,
  });
});

/* ---------------------------------------------------------------------------
 * DELETE /me/delete-request — cancel a pending account deletion
 * ---------------------------------------------------------------------------
 * Sets user_deletion_requests.status = 'cancelled', cancelled_at = now().
 * Restores profiles.account_status = 'active' and
 * user_account_states.state = 'active'.
 * Returns { cancelled: true }.
 */
router.delete("/me/delete-request", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not available"); return; }

  const { data: request, error } = await sc.from('user_deletion_requests').select('recovery_generation').eq('user_id', user.id).maybeSingle();
  if (error) { sendError(res, 'upstream_error', 'Recovery is unavailable. Please try again.'); return; }
  if (!request) { sendError(res, 'not_found', 'No deletion request found'); return; }
  const result = await recoverDeletedAccount(sc, { actorId: user.id, userId: user.id, generation: request.recovery_generation, reason: 'Owner requested profile recovery' });
  if (result.kind === 'unavailable') { sendError(res, 'upstream_error', 'Recovery could not be confirmed. Refresh before retrying.'); return; }
  if (result.kind === 'refused') { sendError(res, 'conflict', recoveryRefusalMessage(result.reason)); return; }
  res.status(200).json({ cancelled: true, accountStatus: result.accountStatus, alreadyRecovered: result.alreadyRecovered });
});

/* ---------------------------------------------------------------------------
 * POST /internal/deletion-requests/execute-due — retired worker endpoint
 * ---------------------------------------------------------------------------
 * Existing cron callers receive a terminal response without accessing data.
 *
 * Auth: X-Internal-Secret header must match INTERNAL_API_SECRET — the same
 * fail-closed pattern as routes/notifications.ts requireInternalSecret. When
 * the env var is unset the endpoint is disabled (503).
 *
 * Retired: an internal secret authenticates the caller but does not authorize
 * permanent deletion. Kept as an explicit 410 response for existing cron jobs.
 */
function requireInternalSecret(req: any, res: any): boolean {
  const secret = process.env.INTERNAL_API_SECRET;
  if (!secret) {
    res.status(503).json({
      error: "misconfigured",
      message: "INTERNAL_API_SECRET is not set; internal endpoints are disabled",
    });
    return false;
  }
  const provided = req.headers["x-internal-secret"];
  if (!safeSecretEquals(provided, secret)) {
    res.status(401).json({ error: "unauthorized", message: "Missing or invalid internal secret" });
    return false;
  }
  return true;
}

router.post("/internal/deletion-requests/execute-due", async (req, res) => {
  if (!requireInternalSecret(req, res)) return;
  res.status(410).json({ ok: false, skipped: true, error: 'admin_permanent_deletion_required',
    message: 'Automatic account deletion has been retired. An admin must explicitly authorize permanent deletion.' });
});

/* ---------------------------------------------------------------------------
 * GET /me/privacy — fetch caller's privacy settings
 * ---------------------------------------------------------------------------
 * Returns the profile_privacy_settings row (its visibility as it is in force: visibilityInForce), or defaults if none exists yet.
 */
const PRIVACY_DEFAULTS = {
  profile_visibility: "public",
  // Universal display-name rule: real names are OPT-IN. Default off means
  // every user reference across the app shows @handle only.
  show_real_name: false,
  show_current_city: true,
  show_home_country: true,
  show_visited_places: true,
  show_upcoming_trips: true,
  show_past_trips: true,
  show_posts: true,
  show_stamps: true,
  show_friends: true,
  show_followers: true,
  allow_messages_from: "everyone",
  allow_friend_requests: true,
  allow_follow: true,
  allow_tagging: true,
  allow_profile_discovery: true,
  delayed_posting_default: false,
  precise_location_visible: false,
} as const;

/**
 * Fetch the show_profile_picture_publicly flag from the profiles table.
 * Defaults to true (public) when the row or column is absent.
 */
async function fetchShowProfilePicPublicly(
  sc: ReturnType<typeof getServiceClient>,
  userId: string,
  log?: { warn: (o: unknown, m: string) => void },
): Promise<boolean> {
  if (!sc) return true;
  // supabase-js RESOLVES on a database error, so `error` has to be bound for the
  // failure to be distinguishable from "no row / column absent". This value is
  // an ECHO of the caller's OWN setting back to the caller — it gates nothing on
  // this path — so `true` stays the documented default rather than failing the
  // request, but the failure is no longer invisible.
  const { data, error } = await sc
    .from("profiles")
    .select("show_profile_picture_publicly")
    .eq("id", userId)
    .maybeSingle();
  if (error) {
    log?.warn({ err: error, userId }, "privacy: show_profile_picture_publicly unreadable — echoing the default (true)");
    return true;
  }
  if (data && typeof data.show_profile_picture_publicly === "boolean") {
    return data.show_profile_picture_publicly;
  }
  return true;
}

router.get("/me/privacy", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not available"); return; }

  const { data, error } = await sc
    .from("profile_privacy_settings")
    .select("*")
    .eq("user_id", user.id)
    .maybeSingle();

  if (error) {
    if ((error as any).code === "42P01" || (error as any).code === "PGRST205") {
      const showPicPublicly = await fetchShowProfilePicPublicly(sc, user.id, req.log);
      res.status(200).json({ ...PRIVACY_DEFAULTS, user_id: user.id, show_profile_picture_publicly: showPicPublicly });
      return;
    }
    req.log.error({ err: error }, "privacy/get: query failed");
    sendError(res, "db_error", error.message);
    return;
  }

  const showPicPublicly = await fetchShowProfilePicPublicly(sc, user.id, req.log);

  if (!data) {
    // Nothing chosen yet: the defaults are the answer, and nothing is written.
    //
    // This used to write PRIVACY_DEFAULTS as the person's row, behind the
    // answer. A choice that was saved between the read above and that write was
    // replaced by the open defaults, although PATCH had answered that it was
    // saved. So was a restriction set by an administrator (routes/admin.ts),
    // or by the closing of the account (migration 4040).
    //
    // Nothing needs the row to be here: PATCH makes it when something is
    // chosen, and the rest then gets the same values from the column defaults.
    res.status(200).json({ ...PRIVACY_DEFAULTS, user_id: user.id, show_profile_picture_publicly: showPicPublicly });
    return;
  }
  const shown = await visibilityInForce(sc, user.id, data, req.log);
  if (!shown) sendError(res, "db_error", "Could not check who can see your profile. Please try again."); else res.status(200).json({ ...shown, show_profile_picture_publicly: showPicPublicly });
});

/* ---------------------------------------------------------------------------
 * PATCH /me/privacy — update privacy settings
 * ---------------------------------------------------------------------------
 * Upserts profile_privacy_settings and syncs profile_visibility to
 * user_privacy_settings so the interactionPermissions engine stays consistent.
 */
const patchPrivacySchema = z.object({
  profile_visibility: z.enum(["public", "followers_only", "private"]).optional(),
  show_real_name: z.boolean().optional(),
  show_current_city: z.boolean().optional(),
  show_home_country: z.boolean().optional(),
  show_visited_places: z.boolean().optional(),
  show_upcoming_trips: z.boolean().optional(),
  show_past_trips: z.boolean().optional(),
  show_posts: z.boolean().optional(),
  show_stamps: z.boolean().optional(),
  show_friends: z.boolean().optional(),
  show_followers: z.boolean().optional(),
  allow_messages_from: z.enum(["everyone", "friends", "followers", "nobody"]).optional(),
  allow_friend_requests: z.boolean().optional(),
  allow_follow: z.boolean().optional(),
  allow_tagging: z.boolean().optional(),
  allow_profile_discovery: z.boolean().optional(),
  delayed_posting_default: z.boolean().optional(),
  precise_location_visible: z.boolean().optional(),
  show_profile_picture_publicly: z.boolean().optional(),
});

router.patch("/me/privacy", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const parsed = patchPrivacySchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid payload");
    return;
  }
  if (Object.keys(parsed.data).length === 0) {
    sendError(res, "invalid_payload", "At least one field must be provided");
    return;
  }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not available"); return; }

  const now = new Date().toISOString();

  // ONLY THE FIELDS THAT WERE SENT ARE WRITTEN.
  //
  // This used to put the patch over the row it had read and write every column
  // back. Whatever was saved between that read and that write was undone: the
  // person's own choice from another phone, a restriction set by an
  // administrator, an account that was closing. Two saves at once could leave
  // the row public and discoverable while `profiles.is_private` said private.
  //
  // On a conflict the database updates the named columns only. A person without
  // a row gets the column defaults for the rest. They are the same as
  // PRIVACY_DEFAULTS; settingsSavedTogether.test.ts compares the two.
  //
  // The read stays as a check. supabase-js RESOLVES its errors, and a read that
  // failed once counted as "no row yet", so that the open defaults were written
  // over every restriction the person had set. Settings that cannot be read are
  // not written either: the person is told, and nothing changes.
  const { error: existingErr } = await sc
    .from("profile_privacy_settings")
    .select("user_id")
    .eq("user_id", user.id)
    .maybeSingle();

  if (existingErr && (existingErr as any).code !== "42P01" && (existingErr as any).code !== "PGRST205") {
    // 42P01/PGRST205 = the table itself is absent (a legitimate pre-migration
    // deploy state that GET /me/privacy already handles by serving defaults);
    // anything else means the row may exist and we cannot see it.
    req.log.error({ err: existingErr, userId: user.id }, "privacy/patch: could not read existing settings");
    sendError(res, "db_error", "Could not load your current privacy settings. Please try again.");
    return;
  }

  // show_profile_picture_publicly lives on `profiles`, not `profile_privacy_settings`.
  // Extract it before building the upsert row so it never reaches the wrong table.
  const { show_profile_picture_publicly: showPicPublicly, ...privacyFields } = parsed.data; if (await refusedByRestriction(res, sc, user.id, privacyFields, req.log)) return;

  const patchedRow = {
    ...privacyFields,
    user_id: user.id,
    updated_at: now,
  };

  // The answer is the whole row, as it is stored after this write.
  const { data, error } = await sc
    .from("profile_privacy_settings")
    .upsert(patchedRow, { onConflict: "user_id" })
    .select("*")
    .single();

  if (error) {
    req.log.error({ err: error }, "privacy/patch: update failed");
    sendError(res, "db_error", error.message);
    return;
  }

  // Sync show_profile_picture_publicly to the profiles table when the caller changed it.
  // Column added by migration 20260808_header_image_privacy.sql.
  // Fire-and-forget: a failure here is non-fatal — the caller still gets a 200.
  // Each of these used `.then(undefined, cb)`, whose callback is a REJECTION
  // handler. supabase-js RESOLVES on a database error, so those callbacks never
  // ran: the two that "logged a warning" logged nothing for the failure that
  // actually happens, and the third logged nothing at all. Read the resolved
  // `{ error }` instead.
  if (showPicPublicly !== undefined) {
    void sc.from("profiles")
      .update({ show_profile_picture_publicly: showPicPublicly, updated_at: now })
      .eq("id", user.id)
      .then(
        ({ error: e }: any) => {
          if (e) req.log.warn({ err: e }, "privacy/patch: failed to sync show_profile_picture_publicly to profiles");
        },
        (err: unknown) => req.log.warn({ err }, "privacy/patch: show_profile_picture_publicly sync rejected"),
      );
  }
  if (await restrictionPutBack(res, sc, user.id, privacyFields, req.log)) return;
  // Keep user_privacy_settings.profile_visibility in sync
  if (parsed.data.profile_visibility !== undefined) {
    // Both copies are written from the setting that is stored by now, not from this request: a newer choice may have come
    // in between, and a late "public" must not open a profile that is private.
    // Keep profiles.is_private in sync so discovery/search exclusion is applied
    // immediately. This one is AWAITED AND CHECKED, unlike its sibling
    // above: `profiles.is_private` is the column discovery and search actually
    // exclude on, so a user who sets their profile to private and is answered
    // 200 while this write silently fails stays fully exposed in exactly the
    // surfaces they just asked to leave. A false assurance about a privacy
    // setting is worse than an error the caller can retry.
    const { error: isPrivateErr, visibility } = await copyProfileVisibility(sc, user.id, parsed.data.profile_visibility, now, req.log);

    if (isPrivateErr) {
      req.log.error(
        { err: isPrivateErr, userId: user.id },
        "privacy/patch: failed to sync is_private to profiles — discovery/search exclusion NOT applied",
      );
      sendError(res, "db_error", "Your visibility setting could not be applied everywhere. Please try again.");
      return;
    }
    (data as any).profile_visibility = visibility; // what is true now
  }

  invalidateCompassHomeCache(user.id);
  const shown = await visibilityInForce(sc, user.id, data, req.log) ?? { ...data, profile_visibility: undefined }; // saved, but not known to be private: the answer leaves that out
  // Determine the effective show_profile_picture_publicly value for the response.
  // If the caller just changed it, use that value directly; otherwise fetch from profiles.
  const effectiveShowPicPublicly = showPicPublicly !== undefined
    ? showPicPublicly
    : await fetchShowProfilePicPublicly(sc, user.id, req.log);

  res.status(200).json({ ...shown, show_profile_picture_publicly: effectiveShowPicPublicly });
});

/**
 * COUNTER READS — the ruling for every `count` and every list this file reports
 * out of a `Promise.allSettled` batch, written once instead of eleven times.
 *
 * ── THE DEFECT CLASS ────────────────────────────────────────────────────────
 * supabase-js RESOLVES on a database error. A failed `{ count: "exact" }` read
 * arrives as `{ count: null, error }` and a failed list read as
 * `{ data: null, error }` — and `allSettled` reports both as `fulfilled`,
 * because the promise did fulfil. Every counter on this file's two read paths
 * then ran the result through `count ?? 0` / `data ?? []` with `error` NEVER
 * BOUND, so "your profile views could not be read" and "you had no profile
 * views" were the same number on the wire, and "your milestones could not be
 * read" and "you have celebrated no milestones" were the same empty list.
 *
 * ── RULED HARMLESS, AND WHY THAT IS A RULING AND NOT A SHRUG ────────────────
 * Every number and list routed through here is REPORTED, never ACTED ON: none
 * gates a permission, none authorises a write, none is persisted, and none is
 * read back by the server. `hasStamp` / `hasTrip` feed computeCompleteness,
 * whose output is a progress percentage shown to the profile's OWN OWNER; an
 * unreadable counter understates it, which grants nothing and takes nothing
 * away. So the zero STAYS: turning these into a refusal would take down
 * GET /me/profile — the app's primary read, which has already successfully
 * loaded the profile row by this point — because an analytics table blipped.
 * That trade is the wrong way round.
 *
 * ── WHAT ACTUALLY CHANGES ───────────────────────────────────────────────────
 * The failure stops being INVISIBLE. `error` is bound here rather than
 * discarded, so the ruling above is checkable at one point rather than
 * re-derived at each call site, and an operator sees which read failed instead
 * of a user's honest-looking zero.
 *
 * `countUserTrips` is the case that shows why binding matters even when the
 * answer does not move: it already returns `{ count: null, unavailable: true,
 * reason }` — the domain layer went to the trouble of distinguishing the third
 * state — and this route discarded the discrimination one line later.
 */
function settledCount(
  r: PromiseSettledResult<any>,
  label: string,
  log?: { warn?: (o: unknown, m: string) => void },
): number {
  if (r.status !== "fulfilled") {
    log?.warn?.({ label, err: r.reason }, "profile counter read REJECTED — reporting 0");
    return 0;
  }
  return countOrZero(r.value, label, log);
}

/** The settled-value half, shared with the one counter that is awaited directly. */
function countOrZero(
  v: any,
  label: string,
  log?: { warn?: (o: unknown, m: string) => void },
): number {
  if (v?.error) {
    log?.warn?.({ label, err: v.error }, "profile counter UNREADABLE — reporting 0 (ruling: settledCount)");
    return 0;
  }
  // countUserTrips' own third state, which this route used to discard.
  if (v?.unavailable === true) {
    log?.warn?.({ label, reason: v.reason }, "profile counter UNAVAILABLE — reporting 0 (ruling: settledCount)");
    return 0;
  }
  return (v?.count as number | null) ?? 0;
}

/** The list half of the same ruling: an unreadable table is not an empty one. */
function settledRows(
  r: PromiseSettledResult<any>,
  label: string,
  log?: { warn?: (o: unknown, m: string) => void },
): any[] {
  if (r.status !== "fulfilled") {
    log?.warn?.({ label, err: r.reason }, "profile list read REJECTED — reporting []");
    return [];
  }
  if (r.value?.error) {
    log?.warn?.({ label, err: r.value.error }, "profile list UNREADABLE — reporting [] (ruling: settledCount)");
    return [];
  }
  return (r.value?.data as any[] | null) ?? [];
}

export default router;

import { isExactObjectPath } from "../lib/mediaUrl.js"; import { ensureLocationPreferences } from '../lib/locationPreferenceWords.js';

/**
 * Writes profiles.is_private and user_privacy_settings from the stored setting, in one step of the database (4484). Without
 * that step: write, look at the stored setting again, and repeat until it is the one that was written. routes/admin.ts uses it too.
 */
export async function copyProfileVisibility(sc: any, userId: string, chosen: string, now: string, log: any): Promise<{ error: any; visibility: string }> {
  const held = await callDecision(sc, "copy_profile_visibility", { p_user_id: userId });
  if (typeof held?.data === "string") return { error: null, visibility: held.data };
  let visibility = chosen;
  for (let round = 0; round < 5; round += 1) {
    const { error } = await sc.from("profiles").update({ is_private: visibility === "private", updated_at: now }).eq("id", userId);
    if (error) return { error, visibility };
    // user_privacy_settings encodes "followers_only" as null (falsy private)
    const { error: olderErr } = await sc.from("user_privacy_settings")
      .upsert({ user_id: userId, profile_visibility: visibility === "followers_only" ? null : visibility, updated_at: now }, { onConflict: "user_id" });
    if (olderErr) log.warn({ err: olderErr }, "privacy/patch: failed to sync user_privacy_settings.profile_visibility");
    const { data: stored, error: storedErr } = await sc.from("profile_privacy_settings").select("profile_visibility").eq("user_id", userId).maybeSingle();
    if (storedErr || typeof stored?.profile_visibility !== "string" || stored.profile_visibility === visibility) break;
    visibility = stored.profile_visibility;
  }
  return { error: null, visibility };
}

/** Answers, and says true, when the file is the picture the profile shows, or when that cannot be read: it is kept then. */
async function keepsShownPicture(res: any, sc: any, userId: string, column: "avatar_url" | "cover_photo_url", path: string): Promise<boolean> {
  const { data, error } = await sc.from("profiles").select("avatar_url, cover_photo_url").eq("id", userId).maybeSingle();
  if (error) { sendError(res, "db_error", error.message); return true; }
  const shown = resolveStoragePath(data?.[column], AVATAR_BUCKET);
  if (!("path" in shown) || shown.path !== path) return false;
  sendError(res, "conflict", "Your profile is using this picture, so it was kept.");
  return true;
}
import { callDecision } from "../lib/decisionFunction.js"; import { heldAgainst, refusedByRestriction, sendRestricted } from "../lib/profileRestrictions.js";

/**
 * After a save that was allowed when it began. An administrator may have set a restriction since, and the save may have
 * written over it: then it is put back, with its copies. True: that has been answered.
 */
async function restrictionPutBack(res: any, sc: any, userId: string, saved: Record<string, unknown>, log: any): Promise<boolean> {
  const held = await heldAgainst(sc, userId, saved, log);
  if (!held || Object.keys(held).length === 0) return false;
  const now = new Date().toISOString();
  const { is_private, bio, profile_visibility, allow_profile_discovery, allow_messages_from, show_posts } = held;
  // A restriction can arrive during a save. Only restore fields it actually holds.
  let failed: unknown = null;
  if (bio !== undefined) ({ error: failed } = await sc.from("profiles").update({ bio: null, updated_at: now }).eq("id", userId));
  const restoreSettings = [profile_visibility, allow_profile_discovery, allow_messages_from, show_posts].some(value => value !== undefined);
  if (!failed && restoreSettings) ({ error: failed } = await sc.from("profile_privacy_settings").upsert({
    user_id: userId,
    ...(profile_visibility !== undefined ? { profile_visibility } : {}),
    ...(allow_profile_discovery !== undefined ? { allow_profile_discovery } : {}),
    ...(allow_messages_from !== undefined ? { allow_messages_from } : {}),
    ...(show_posts !== undefined ? { show_posts } : {}),
    updated_at: now,
  }, { onConflict: "user_id" }));
  if (!failed && is_private) ({ error: failed } = await copyProfileVisibility(sc, userId, "private", now, log));
  if (failed) {
    log.error({ err: failed, userId, columns: Object.keys(held) }, "a save undid an administrator's restriction, and it could not be put back");
    sendError(res, "db_error", "Your change could not be saved. Please try again.");
  } else sendRestricted(res, held);
  return true;
}

/**
 * The stored settings as they may be shown to the person: never with a stricter visibility than the one in force.
 *
 * profiles.is_private is what search and discovery read, and it is a copy. When PATCH has stored "private" and the copy
 * failed, the stored word alone would tell the person that they are hidden while search still finds them. The more open of
 * the two is the answer then, and profile_visibility_not_applied_everywhere is true. "Private" that search does not follow is
 * shown as "public": is_private says no more than "not private", and search shows such a profile to everybody.
 *
 * It only reads. Putting the copy right from here could undo a newer choice: PATCH /me/profile sets is_private by itself,
 * and without 4484 a copy is several steps that another save can come between. The person sees that the choice did not reach
 * everything, and choosing again copies it.
 *
 * The two are read one after the other, so a newer choice can arrive in between. When they differ the settings are read
 * again: a setting that has changed since is compared anew, and only one that stands is called not applied.
 * null: "private" is stored, and whether it is in force could not be read. That is not for the caller to guess.
 */
async function visibilityInForce(sc: any, userId: string, row: any, log: any): Promise<any> {
  for (let round = 0; ; round += 1) {
    const { data: profile, error } = await sc.from("profiles").select("is_private").eq("id", userId).maybeSingle();
    if (error) {
      log.error({ err: error, userId }, "privacy: is_private unreadable, so nobody knows whether the stored visibility is applied");
      return row.profile_visibility === "private" ? null : row;
    }
    // Without a profile there is nothing that search could show.
    if (!profile || (profile.is_private === true) === (row.profile_visibility === "private")) return { ...row, profile_visibility_not_applied_everywhere: false };
    const { data: now, error: nowErr } = await sc.from("profile_privacy_settings").select("*").eq("user_id", userId).maybeSingle();
    if (nowErr) log.warn({ err: nowErr, userId }, "privacy: the settings could not be read again; the first answer is used");
    const newer = !!now && now.profile_visibility !== row.profile_visibility;
    row = now ?? row;
    if (newer && round < 4) continue;
    log.warn({ userId, stored: row.profile_visibility, isPrivate: profile.is_private }, "privacy: the stored visibility is not applied everywhere");
    return { ...row, profile_visibility: row.profile_visibility === "private" ? "public" : row.profile_visibility, profile_visibility_not_applied_everywhere: true };
  }
}
