/**
 * wellKnownShare — deep-link association files + public share landing pages,
 * served directly from the deployed API host.
 *
 * Ported from travel-buddy-standalone/server/serve.js (lines ~60-360) so the
 * production deployment — which runs ONLY the api-server — still satisfies
 * Apple Universal Links / Android App Links verification and renders rich
 * link previews for shared passports.
 *
 * Routes (mounted at the app ROOT, before the /api router — public surface,
 * no auth, no cookies):
 *   GET /.well-known/apple-app-site-association
 *   GET /.well-known/assetlinks.json
 *   GET /u/:username
 *   GET /passport/:username
 *   GET /posts/:id  /trips/:id (and /trip/:id)  /event/:id  /place/:id  /memory/:id  /stamp/:id
 *   GET /gems/:id   /buddy/:id  /shared-moments/:id  /plan/:id
 *
 * Association files
 * ─────────────────
 * Apple and Google verify deep links by fetching these two files over HTTPS
 * from the web origin baked into app.json. Deployment settings identify
 * the signed apps that may handle links:
 *
 *   APPLE_APP_ID_PREFIX   App ID prefix from the signed application-identifier,
 *                         prefixed onto the bundle id to form the AASA appID.
 *   ANDROID_CERT_SHA256   SHA-256 of each installed APK signer, comma separated.
 *                         Check Play App Signing separately from direct APKs.
 *
 * When a value is missing we return 503 rather than a syntactically valid
 * file with placeholder IDs: a wrong appID/fingerprint makes Apple and Google
 * cache a FAILED verification, which is far harder to recover from than a
 * retry.
 *
 * Share pages
 * ───────────
 * Minimal server-rendered OG landing pages. Public profiles get real
 * title/description; private / blocked / unavailable profiles get a generic
 * card (no name, no bio) so link previews never leak account state; unknown
 * handles 404. og:image points at the existing passport OG image endpoint
 * (GET /api/users/:username/og-image.png in routes/passport.ts), which
 * enforces the same visibility rules server-side. All interpolated values are
 * HTML-escaped.
 *
 * The ten entity paths share one handler (see "Entity share landing pages" at
 * the bottom of this file). They differ from the profile pages in one respect:
 * they never 404. An entity id is a UUID, so distinguishing "no such id" from
 * "private" would leak existence; every non-public outcome renders the same
 * generic card at 200 instead.
 */

import { mayShowCollectedStamps } from "../services/passport/PassportPrivacyGuard.js";
import { Router } from "express";
import { asyncHandler } from "../lib/asyncHandler.js";
import { getServiceClient } from "../lib/supabase.js";
import { resolveProfileVisibility } from "../lib/profileVisibility.js"; import { readStampPresenceView } from "../services/passport/stampPresenceView.js";
import { nameVisibleFor } from "../lib/publicIdentity.js"; import { loadAudienceCeilings, rowAtNonOwnerRung } from "../services/memory/memoryVisibilityPolicies.js"; import { readMemoryPrecisionGate, precisionColumnSelectable, precisionClampApplies } from "../lib/memoryPrecisionGate.js"; import { memoryPlaceLabelsForNonOwner } from "../lib/memoryLocationPrecision.js"; // §10 on the Memory preview (lane R, 2026-10-07)

const router = Router();

// ── App identity (keep in sync with travel-buddy-standalone/app.json) ────────
// serve.js reads these out of app.json at runtime; the api-server deployment
// does not ship that file, so the identifiers are pinned here.
const APP_NAME = "Rumazi";
const IOS_BUNDLE_ID = "com.passporttravelbuddy.app";
const ANDROID_PACKAGE = "com.passporttravelbuddy.app";
const APP_SCHEME = "travelbuddy";
/** Deep-link path prefixes — keep in sync with app.json android.intentFilters. */
const APP_LINK_PATHS = [
  "/", "/update-password", "/u/*", "/passport/*", "/invite/*", "/stamp/*", "/posts/*", "/trip/*", "/trips/*",
  "/plan/*", "/event/*", "/place/*", "/memory/*", "/gems/*", "/buddy/*", "/shared-moments/*",
];

/** Shared-cache lifetime for share pages (~5 min). */
const SHARE_PAGE_CACHE = "public, max-age=300";

// ── Helpers ──────────────────────────────────────────────────────────────────

function escapeHtml(s: unknown): string {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Mirror of truncateDisplayName in the mobile client (40-char cap). */
function truncateDisplayName(name: string, max = 40): string {
  const s = String(name);
  if (s.length <= max) return s;
  return s.slice(0, max).trimEnd() + "…";
}

function requestOrigin(req: any): string {
  return `${req.protocol}://${req.get("host")}`;
}

// ── /.well-known/apple-app-site-association ──────────────────────────────────

export function hasAppleAppIdPrefix(prefix = (process.env.APPLE_APP_ID_PREFIX || "").trim()) {
  return /^[A-Z0-9]{10}$/.test(prefix);
}

router.get("/.well-known/apple-app-site-association", (_req, res) => {
  const prefix = (process.env.APPLE_APP_ID_PREFIX || "").trim();

  if (!hasAppleAppIdPrefix(prefix)) {
    res
      .status(503)
      .set("Cache-Control", "no-store")
      .type("application/json")
      .json({
        error: "not_configured",
        message: "APPLE_APP_ID_PREFIX is missing or invalid.",
      });
    return;
  }

  const doc = {
    applinks: {
      // `details` supersedes the legacy `apps` key, which must stay empty.
      apps: [],
      details: [{ appID: `${prefix}.${IOS_BUNDLE_ID}`, paths: APP_LINK_PATHS }],
    },
  };

  // Apple requires application/json even though the path has no extension.
  // Short cache: the file is tiny and a stale copy blocks link verification
  // after a credential rotation.
  res
    .status(200)
    .set({ "Content-Type": "application/json", "Cache-Control": "public, max-age=3600" })
    .send(JSON.stringify(doc));
});

// ── /.well-known/assetlinks.json ─────────────────────────────────────────────

router.get("/.well-known/assetlinks.json", (_req, res) => {
  const fingerprints = (process.env.ANDROID_CERT_SHA256 || "")
    .split(",")
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean);

  if (!fingerprints.length || fingerprints.some((fp) => !/^(?:[A-F0-9]{2}:){31}[A-F0-9]{2}$/.test(fp))) {
    res
      .status(503)
      .set("Cache-Control", "no-store")
      .type("application/json")
      .json({
        error: "not_configured",
        message: "ANDROID_CERT_SHA256 is missing or invalid.",
      });
    return;
  }

  const doc = [
    {
      relation: ["delegate_permission/common.handle_all_urls"],
      target: {
        namespace: "android_app",
        package_name: ANDROID_PACKAGE,
        sha256_cert_fingerprints: fingerprints,
      },
    },
  ];

  res
    .status(200)
    .set({ "Content-Type": "application/json", "Cache-Control": "public, max-age=3600" })
    .send(JSON.stringify(doc));
});

// ── Share landing pages ──────────────────────────────────────────────────────

interface SharePageData {
  title: string;
  description: string;
  pageUrl: string;
  imageUrl: string;
  deepLink: string;
  /** Generic (private/unavailable) pages are noindex'd. */
  noindex: boolean;
  /** og:type. Profiles are "profile"; every entity page is "website". */
  ogType?: string;
  /** Small caps line above the title, e.g. "PORTAVA · TRIP". */
  kicker?: string;
}

// Temporary bridge for iOS personal-team builds. Keep it same-origin for Helmet's
// script policy. The server already validated and encoded the button destination.
// Never reconstruct an app URL from the page query or store invitation tokens.
const IOS_OPEN_SCRIPT = `(() => {
  if (location.hostname !== "rumazi.com" || window.top !== window || document.visibilityState !== "visible") return;
  const ios = /iPhone|iPad|iPod/i.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  if (!ios) return;
  const nav = performance.getEntriesByType?.("navigation")[0];
  if (nav && nav.type !== "navigate") return;
  const link = document.querySelector("a[data-open-rumazi]");
  if (!link || !link.href.startsWith("travelbuddy://")) return;
  try { location.assign(link.href); } catch {}
})();`;

router.get("/open-rumazi.js", (_req, res) => {
  res.type("application/javascript").set("Cache-Control", "no-store")
    .send(hasAppleAppIdPrefix() ? "" : IOS_OPEN_SCRIPT);
});

function buildSharePageHtml(d: SharePageData): string {
  const safeTitle = escapeHtml(d.title);
  const safeDesc = escapeHtml(d.description);
  const safeUrl = escapeHtml(d.pageUrl);
  const safeImage = escapeHtml(d.imageUrl);
  const safeDeepLink = escapeHtml(d.deepLink);
  const robots = d.noindex ? '<meta name="robots" content="noindex, nofollow"/>' : "";
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>${safeTitle}</title>
${hasAppleAppIdPrefix() ? "" : '<script defer src="/open-rumazi.js" referrerpolicy="no-referrer"></script>'}
<meta name="description" content="${safeDesc}"/>
${robots}
<meta property="og:type" content="${escapeHtml(d.ogType ?? "profile")}"/>
<meta property="og:site_name" content="${escapeHtml(APP_NAME)}"/>
<meta property="og:title" content="${safeTitle}"/>
<meta property="og:description" content="${safeDesc}"/>
<meta property="og:url" content="${safeUrl}"/>
<meta property="og:image" content="${safeImage}"/>
<meta property="og:image:width" content="1200"/>
<meta property="og:image:height" content="630"/>
<meta name="twitter:card" content="summary_large_image"/>
<meta name="twitter:title" content="${safeTitle}"/>
<meta name="twitter:description" content="${safeDesc}"/>
<meta name="twitter:image" content="${safeImage}"/>
<style>
  body{margin:0;font-family:Georgia,serif;background:#0E1B31;color:#F5EFE0;display:flex;min-height:100vh;align-items:center;justify-content:center}
  .card{max-width:420px;margin:24px;padding:40px 32px;border:2px solid #C9A227;background:#152642;text-align:center}
  .kicker{letter-spacing:6px;font-size:12px;color:#C9A227;margin-bottom:6px}
  h1{font-size:26px;margin:10px 0 6px}
  p{opacity:.8;font-size:15px;line-height:1.5}
  a.btn{display:inline-block;margin-top:18px;padding:12px 28px;background:#C9A227;color:#152642;text-decoration:none;font-weight:bold}
  .store{font-size:13px;opacity:.6;margin-top:14px}
</style>
</head>
<body>
<div class="card">
  <div class="kicker">${escapeHtml(d.kicker ?? `${APP_NAME.toUpperCase()} · PASSPORT`)}</div>
  ${!d.noindex && !d.ogType ? '<img style="width:100%;height:auto;margin-top:18px" width="1200" height="630" src="' + safeImage + '" alt="Shared Passport artwork"/>' : ""}
  <h1>${safeTitle}</h1>
  <p>${safeDesc}</p>
  <a class="btn" data-open-rumazi href="${safeDeepLink}">Open in ${escapeHtml(APP_NAME)}</a>
  <p class="store">Open this link on a device with ${escapeHtml(APP_NAME)} installed.</p>
</div>
</body>
</html>`;
}

function send404Page(res: any): void {
  res
    .status(404)
    .set({ "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" })
    .send(`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<meta name="robots" content="noindex, nofollow"/>
<title>Not found · ${escapeHtml(APP_NAME)}</title>
<style>
  body{margin:0;font-family:Georgia,serif;background:#0E1B31;color:#F5EFE0;display:flex;min-height:100vh;align-items:center;justify-content:center}
  .card{max-width:420px;margin:24px;padding:40px 32px;border:2px solid #C9A227;background:#152642;text-align:center}
  h1{font-size:26px;margin:10px 0 6px}
  p{opacity:.8;font-size:15px;line-height:1.5}
</style>
</head>
<body>
<div class="card">
  <h1>Traveler not found</h1>
  <p>This passport doesn&#39;t exist, or the link is out of date.</p>
</div>
</body>
</html>`);
}

const shareHandler = asyncHandler(async (req: any, res: any) => {
  // Sanitise the handle the same way routes/passport.ts does.
  const username = String(req.params.username ?? "")
    .replace(/^@/, "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9_]/g, "");
  if (!username) {
    send404Page(res);
    return;
  }

  const sc = getServiceClient();
  if (!sc) {
    res.status(503).type("text").send("Service unavailable");
    return;
  }

  const origin = requestOrigin(req);
  const stampId = queryValue(req.query.stamp, isUuid); const stampQuery = stampId ? `?stamp=${stampId}` : ""; const pageUrl = `${origin}/u/${encodeURIComponent(username)}${stampQuery}`;
  const deepLink = `${APP_SCHEME}://passport/@${encodeURIComponent(username)}${stampQuery}`;

  const { data: profile } = await sc
    .from("profiles")
    .select("id, username, display_name, name, bio, avatar_url, passport_visibility, is_private, account_status")
    .eq("handle", username)
    .maybeSingle();

  if (!profile) {
    send404Page(res);
    return;
  }

  let visibility = "unavailable";
  try {
    // Share pages are rendered for anonymous crawlers — no viewer.
    const result = await resolveProfileVisibility(sc, null, (profile as any).id, profile as any);
    visibility = result.visibility;
  } catch {
    visibility = "unavailable"; // fail closed → generic card
  }

  const isPublic = visibility === "full" || visibility === "followers_only";

  let title = `${APP_NAME} Passport`;
  let description = "A traveler's passport of trips, stamps & postcards.";
  // The OG image endpoint enforces the same visibility rules server-side; for
  // non-public profiles point at a username-less generic render to avoid
  // cache confusion (same trick as serve.js).
  let imageUrl = `${origin}/api/users/_/og-image.png`;

  if (isPublic) {
    // Universal display-name rule: the real name only appears when the
    // profile owner opted in; everyone else is presented as @handle.
    const allowName = await nameVisibleFor(sc, (profile as any).id);
    const handle = ((profile as any).username as string | null) ?? username;
    const realName = ((profile as any).display_name as string | null) ?? ((profile as any).name as string | null);
    const name = truncateDisplayName(allowName && realName ? realName : `@${handle}`);
    title = `${name} · ${APP_NAME} Passport`;
    const bio = (((profile as any).bio as string | null) ?? "").trim();
    description = bio ? bio.slice(0, 200) : `Check out @${handle}'s travel passport on ${APP_NAME}.`;
    imageUrl = `${origin}/api/users/${encodeURIComponent(username)}/og-image.png${stampQuery}`;
  }

  res
    .status(200)
    .set({ "Content-Type": "text/html; charset=utf-8", "Cache-Control": SHARE_PAGE_CACHE })
    .send(
      buildSharePageHtml({
        title,
        description,
        pageUrl,
        imageUrl,
        deepLink,
        noindex: !isPublic,
      }),
    );
});

router.get("/u/:username", shareHandler);
router.get("/passport/:username", shareHandler);

// ── Entity share landing pages ───────────────────────────────────────────────
//
// Before this, every entity share URL the client emits — /posts/:id, /trips/:id,
// /event/:id, /place/:id, /memory/:id, /stamp/:id — 404'd at this origin with no
// SPA fallback. A recipient tapping a shared link got the bare Express 404.
//
// These pages are rendered for an ANONYMOUS crawler. There is no viewer, no
// cookie, no token, so the only thing that can ever be revealed is content that
// is public to the whole internet. Everything else — private, restricted,
// deleted, cancelled, unknown id, malformed id, DB down — collapses to one
// identical generic Portava card at HTTP 200.
//
// Uniform 200 is deliberate. 404-ing an unknown id while 200-ing a private one
// turns this endpoint into an existence oracle: entity ids are UUIDs, so their
// existence *is* the secret. (The profile pages above may 404 because handles
// are a public, enumerable namespace — a different trade-off, made earlier.)
//
// A public stamp can link to its own preview. All other entities use the
// generic brand image, which resolves no profile.

/** Anonymous-visible facts about an entity. Absent ⇒ render the generic card. */
interface ResolvedEntity {
  stampOwner?: string;
  title: string;
  description: string;
}

interface EntitySpec {
  /** Path segment as emitted by the client's share builders (some are plural). */
  webSegment: string;
  /** expo-router segment — the screen that renders this entity (all singular). */
  appSegment: string;
  kicker: string;
  /**
   * Single lookup against the entity's own table. MUST return null unless the
   * row is public to an anonymous viewer. Never throws — the caller treats a
   * throw as "unresolvable" anyway, but keeping it total makes that a backstop
   * rather than the mechanism.
   */
  resolve: (sc: any, id: string) => Promise<ResolvedEntity | null>;
}

/** Collapse whitespace and cap length, for text pulled out of user content. */
function clamp(s: unknown, max: number): string {
  const t = String(s ?? "").replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  return t.slice(0, max).trimEnd() + "…";
}

function isUuid(s: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
}

/** "Lisbon, PT" from the parts that are present; "" when none are. */
function joinPlace(...parts: Array<string | null | undefined>): string {
  return parts.map((p) => (p ?? "").trim()).filter(Boolean).join(", ");
}

const ENTITY_SPECS: EntitySpec[] = [
  {
    // Public iff visibility=public AND status=active AND the delayed-posting
    // state machine has actually published it — the same three-way gate the
    // public feed uses (routes/posts.ts:1139-1141).
    webSegment: "posts",
    appSegment: "post",
    kicker: `${APP_NAME.toUpperCase()} · POST`,
    async resolve(sc, id) {
      const { data } = await sc
        .from("posts")
        .select("content, visibility, status, post_status, deleted_at, author_id")
        .eq("id", id)
        .maybeSingle();
      if (!data) return null;
      if (data.deleted_at) return null;
      if (data.visibility !== "public") return null;
      if (data.status !== "active") return null;
      if (data.post_status !== "published" || !(await filterCurrentPostAuthors(sc, ANYBODY, [data])).length) return null; // nobody is signed in here: a private or closed account shows nothing
      const body = clamp(data.content, 200);
      return {
        title: body ? `${clamp(body, 60)} · ${APP_NAME}` : `Post · ${APP_NAME}`,
        description: body || `A post on ${APP_NAME}.`,
      };
    },
  },
  {
    // draft/cancelled/archived trips are not shareable content even when the
    // owner left visibility=public on them.
    webSegment: "trips",
    appSegment: "trip",
    kicker: `${APP_NAME.toUpperCase()} · TRIP`,
    async resolve(sc, id) {
      const { data } = await sc
        .from("trips")
        .select("title, visibility, status, destination_city, destination_country, show_destination_city, owner_id")
        .eq("id", id)
        .maybeSingle();
      if (!data) return null;
      if (data.visibility !== "public" || await ownerRefused(sc, data.owner_id, "trip link")) return null;
      if (["draft", "cancelled", "archived"].includes(String(data.status))) return null;
      // show_destination_city is the owner's own toggle for revealing where they
      // are going; honour it here rather than routing around it.
      const where = data.show_destination_city === false
        ? ""
        : joinPlace(data.destination_city, data.destination_country);
      return {
        title: `${clamp(data.title, 60) || "Trip"} · ${APP_NAME}`,
        description: where ? `A trip to ${where} on ${APP_NAME}.` : `A trip on ${APP_NAME}.`,
      };
    },
  },
  {
    // A plan is not an entity — :id here is a TRIP id, matching
    // app/plan/[id].tsx, which redirects to /trip/:id?focus=plan. The gate is
    // therefore the trip's gate, character for character: a plan is exactly as
    // visible as the trip that owns it, and nothing about the plan's contents
    // is ever rendered here.
    //
    // The destination is deliberately NOT shown even when the trip page would
    // show it. "Plan for <trip>" is all this card needs, and a plan link is the
    // one most likely to be forwarded beyond the crew it was meant for.
    webSegment: "plan",
    appSegment: "plan",
    kicker: `${APP_NAME.toUpperCase()} · PLAN`,
    async resolve(sc, id) {
      const { data } = await sc
        .from("trips")
        .select("title, visibility, status, owner_id")
        .eq("id", id)
        .maybeSingle();
      if (!data) return null;
      if (data.visibility !== "public" || await ownerRefused(sc, data.owner_id, "plan link")) return null;
      if (["draft", "cancelled", "archived"].includes(String(data.status))) return null;
      const title = clamp(data.title, 60);
      return {
        title: title ? `Plan for ${title} · ${APP_NAME}` : `Trip plan · ${APP_NAME}`,
        description: title
          ? `The day-by-day plan for ${title} on ${APP_NAME}.`
          : `A trip plan on ${APP_NAME}.`,
      };
    },
  },
  {
    webSegment: "event",
    appSegment: "event",
    kicker: `${APP_NAME.toUpperCase()} · EVENT`,
    async resolve(sc, id) {
      const { data } = await sc
        .from("events")
        .select("title, description, visibility, state, city, country, starts_at, age_min, age_max, trust_score_min, verified_only, host_id")
        .eq("id", id)
        .maybeSingle();
      if (!data || data.host_id === null) return null; // without a host it is open to nobody new
      if (data.visibility !== "public" || await ownerRefused(sc, data.host_id, "event link")) return null;
      if (["draft", "cancelled", "archived"].includes(String(data.state))) return null;
      // A preview has no signed-in viewer to check against the host's restrictions.
      if (data.verified_only || data.age_min != null || data.age_max != null || Number(data.trust_score_min) > 0) {
        return {
          title: `Event · ${APP_NAME}`,
          description: `Open ${APP_NAME} to check whether this event is available to your account.`,
        };
      }
      const where = joinPlace(data.city, data.country);
      const blurb = clamp(data.description, 200);
      return {
        title: `${clamp(data.title, 60) || "Event"} · ${APP_NAME}`,
        description: blurb || (where ? `An event in ${where} on ${APP_NAME}.` : `An event on ${APP_NAME}.`),
      };
    },
  },
  {
    // Places are a shared catalog, not user content — the row itself carries no
    // owner and no visibility. Only merged/duplicate rows are withheld, because
    // their id is a dead end (routes/placesCanonical.ts:125).
    webSegment: "place",
    appSegment: "place",
    kicker: `${APP_NAME.toUpperCase()} · PLACE`,
    async resolve(sc, id) {
      const { data } = await sc
        .from("places")
        .select("name, city, country_code, status, merged_into_place_id")
        .eq("id", id)
        .maybeSingle();
      if (!data) return null;
      if (data.status !== "active" || data.merged_into_place_id) return null;
      const where = joinPlace(data.city, data.country_code);
      return {
        title: `${clamp(data.name, 60) || "Place"} · ${APP_NAME}`,
        description: where ? `${where} — on ${APP_NAME}.` : `A place on ${APP_NAME}.`,
      };
    },
  },
  {
    // Mirrors the anonymous arm of canViewMemory (routes/memories.ts:57-68):
    // no viewer ⇒ published + public, everything else is invisible.
    webSegment: "memory",
    appSegment: "memory",
    kicker: `${APP_NAME.toUpperCase()} · MEMORY`,
    async resolve(sc, id) {
      // §10: an anonymous preview publishes the Memory's place words to anyone,
      // so they take the owner's rung through the routes' three-state gate —
      // the column named only when the gate is definitely on, and an UNREADABLE
      // gate clamping (no city, no country), never read as "off". A failed row
      // read is the generic card, as an absent one is.
      const precisionGate = await readMemoryPrecisionGate(sc);
      const { data, error } = precisionColumnSelectable(precisionGate)
        ? await sc.from("memories").select("id, owner_id, title, caption, visibility, state, location_city, location_country, location_precision").eq("id", id).maybeSingle()
        : await sc.from("memories").select("id, owner_id, title, caption, visibility, state, location_city, location_country").eq("id", id).maybeSingle();
      if (error || !data) return null;
      if (data.state !== "published" || data.visibility !== "public") return null;
      if ((await refusedOwners(sc, null, [data.owner_id], undefined, "memory link")).size > 0) return null; // the owner's account
      const place = memoryPlaceLabelsForNonOwner(rowAtNonOwnerRung(data, precisionClampApplies(precisionGate), await loadAudienceCeilings(sc, [data])), true); // never finer than the owner's ceiling for `public` (H33)
      const where = joinPlace(place.city, place.country);
      const name = clamp(data.title, 60) || clamp(data.caption, 60);
      return {
        title: `${name || "Memory"} · ${APP_NAME}`,
        description: clamp(data.caption, 200) || (where ? `A memory from ${where}.` : `A memory on ${APP_NAME}.`),
      };
    },
  },
  {
    // Revoked stamps read as never-earned. friends_only stamps are withheld
    // from an anonymous viewer, same as routes/stamps.ts:593-600.
    webSegment: "stamp",
    appSegment: "stamp",
    kicker: `${APP_NAME.toUpperCase()} · STAMP`,
    async resolve(sc, id) {
      const { data } = await sc
        .from("user_stamps")
        .select("title_override, visibility, is_revoked, city, country, stamp_definition_id, user_id, source_type, source_id, stamp_definitions(slug)")
        .eq("id", id)
        .maybeSingle();
      if (!data) return null;
      if (data.is_revoked) return null;
      if (data.visibility !== "public") return null;

      if (!await mayShowCollectedStamps(sc, data.user_id) || await passportAudience(sc, data.user_id, null) !== "open") return null; // nor out of a passport that is closed to visitors, as GET /stamps/:stampId
      let name = clamp(data.title_override, 60);
      const { data: owner, error: ownerError } = await sc.from("profiles")
        .select("id, handle, passport_visibility, is_private, account_status").eq("id", data.user_id).maybeSingle();
      if (ownerError || !owner) return null;
      const audience = await resolveProfileVisibility(sc, null, data.user_id, owner);
      if (audience.visibility !== "full" || audience.privacySettings?.show_stamps === false) return null;
      if (!name && data.stamp_definition_id) {
        // One extra primary-key lookup, only for stamps already proven public.
        const { data: def } = await sc
          .from("stamp_definitions")
          .select("name")
          .eq("id", data.stamp_definition_id)
          .maybeSingle();
        name = clamp(def?.name, 60);
      }
      const view = await readStampPresenceView(sc, [data as any], undefined, { shownTo: null }); if (!view.presenceClaimHolds(data as any)) return null; const placed = view.place(data as any); const where = joinPlace(placed.city, placed.country); // H4: "a stamp earned in <place>" only with occurrence evidence, and no public page for an unevidenced presence claim (stampPresenceView.ts)
      if (!name) name = where;
      return {
        stampOwner: typeof owner?.handle === "string" && /^[a-z0-9_]+$/i.test(owner.handle) ? owner.handle : undefined,
        title: `${name || "Stamp"} · ${APP_NAME} Passport`,
        description: where
          ? `A passport stamp earned in ${where} on ${APP_NAME}.`
          : `A passport stamp earned on ${APP_NAME}.`,
      };
    },
  },
  {
    // A hidden gem is public only when it has cleared moderation AND is not
    // sensitivity_level='protected'. The coordinate guard is explicit that a
    // protected gem's name and city must never leave the app
    // (services/hiddenGems/HiddenGemPrivacyGuard.ts:12, isGemLlmSafe), so an
    // anonymous OG card is exactly the wrong place to print them. Coordinates
    // never appear on a share card at any sensitivity level.
    webSegment: "gems",
    appSegment: "gems",
    kicker: `${APP_NAME.toUpperCase()} · HIDDEN GEM`,
    async resolve(sc, id) {
      const { data } = await sc
        .from("hidden_gems")
        .select("name, description, city, country, neighborhood, status, visibility, moderation_status, sensitivity_level, merged_into, submitted_by")
        .eq("id", id)
        .maybeSingle();
      if (!data) return null;
      if (data.merged_into) return null;
      if (data.status !== "active") return null;
      if (data.visibility !== "public") return null;
      if (data.moderation_status !== "approved") return null;
      if (data.sensitivity_level === "protected" || (data.submitted_by && await ownerRefused(sc, data.submitted_by, "gem link"))) return null; // whoever is named as its submitter: closed with their account, as in the app
      const where = joinPlace(data.neighborhood, data.city, data.country);
      return {
        title: `${clamp(data.name, 60) || "Hidden gem"} · ${APP_NAME}`,
        description:
          clamp(data.description, 200) ||
          (where ? `A hidden gem in ${where}, on ${APP_NAME}.` : `A hidden gem on ${APP_NAME}.`),
      };
    },
  },
  {
    // Marketplace listing. Withheld unless the buddy is live on all three
    // switches: their own status, the admin one, and the risk hold. The
    // display name goes through nameVisibleFor, the same universal rule the
    // passport page uses — a buddy who has not opted in shows as their city.
    webSegment: "buddy",
    appSegment: "buddy",
    kicker: `${APP_NAME.toUpperCase()} · BUDDY`,
    async resolve(sc, id) {
      const { data } = await sc
        .from("rent_buddy_profiles")
        .select("user_id, display_name, tagline, bio, city, country, status, admin_status, risk_hold")
        .eq("id", id)
        .maybeSingle();
      if (!data) return null;
      if (data.status !== "active") return null;
      if (data.admin_status !== "active") return null;
      if (data.risk_hold === true || !await isFlagEnabled(sc, "rent_buddy_enabled") || await ownerRefused(sc, data.user_id, "buddy link") || !(await withoutLimited(sc, null, [data], () => data.user_id))?.length) return null; // Rent a Buddy is switched off, the account behind the offer, or an administrator

      const where = joinPlace(data.city, data.country);
      let name = "";
      if (data.user_id) {
        const allowName = await nameVisibleFor(sc, data.user_id as string);
        if (allowName) name = clamp(data.display_name, 60);
      }
      return {
        title: `${name || where || "Buddy"} · ${APP_NAME} Buddy`,
        description:
          clamp(data.tagline, 200) ||
          clamp(data.bio, 200) ||
          (where ? `A local buddy in ${where}, on ${APP_NAME}.` : `A local buddy on ${APP_NAME}.`),
      };
    },
  },
  {
    // Shared moments have NO public state. join_policy is only 'invite_only'
    // or 'approval_required', and every read in routes/sharedMoments.ts goes
    // through an accepted shared_moment_memberships row. There is therefore no
    // version of this page that can show a title to an anonymous crawler, and
    // no query worth making — resolve() is unconditionally null.
    //
    // The route still exists, and that is the point: /shared-moments/:id used
    // to 404, so a member who followed a shared link got Express's error page
    // instead of a way into the app. Now they get the generic card and the
    // "Open in Portava" button, and the app resolves the moment with their own
    // credentials.
    webSegment: "shared-moments",
    appSegment: "shared-moments",
    kicker: `${APP_NAME.toUpperCase()} · SHARED MOMENT`,
    async resolve() {
      return null;
    },
  },
];

function makeEntityShareHandler(spec: EntitySpec) {
  return asyncHandler(async (req: any, res: any) => {
    const id = String(req.params.id ?? "");
    const origin = requestOrigin(req);
    // Both links keep the raw id: the web path so the URL round-trips, the deep
    // link so the app can resolve it with the viewer's own credentials — the app
    // may legitimately show what this anonymous page must not.
    const share = spec.webSegment === "event" ? readShareToken(req.query.share) : NO_SHARE; const pageUrl = `${origin}/${spec.webSegment}/${encodeURIComponent(id)}${share.query}`;
    const deepLink = `${APP_SCHEME}://${spec.appSegment}/${encodeURIComponent(id)}${share.query}`;

    let resolved: ResolvedEntity | null = null;
    if (isUuid(id)) {
      try {
        const sc = getServiceClient();
        if (sc) resolved = await spec.resolve(sc, id);
      } catch (e) {
        // Fail closed. A lookup error must not become a 500 — a crawler that
        // gets a 500 may cache the failure and never re-fetch the preview.
        req.log?.warn?.({ err: e, entity: spec.webSegment }, "entity share page: lookup failed");
        resolved = null;
      }
    }

    res
      .status(200)
      .set({ "Content-Type": "text/html; charset=utf-8", "Cache-Control": share.sent ? "private, no-store" : SHARE_PAGE_CACHE })
      .send(
        buildSharePageHtml({
          title: resolved?.title ?? APP_NAME,
          description:
            resolved?.description ??
            `Open this link in ${APP_NAME} to see it. Trips, stamps, events and postcards from travelers around the world.`,
          pageUrl,
          imageUrl: resolved?.stampOwner
            ? `${origin}/api/users/${encodeURIComponent(resolved.stampOwner)}/og-image.png?stamp=${encodeURIComponent(id)}`
            : `${origin}/api/users/_/og-image.png`,
          deepLink,
          noindex: resolved === null || share.sent,
          ogType: "website",
          kicker: resolved ? spec.kicker : APP_NAME.toUpperCase(),
        }),
      );
  });
}

// Registered per segment rather than as one `/:kind(posts|trips|…)/:id` pattern:
// Express 5 runs path-to-regexp v8, which dropped inline regex in route paths.
for (const spec of ENTITY_SPECS) {
  router.get(`/${spec.webSegment}/:id`, makeEntityShareHandler(spec));
}
router.get("/trip/:id", makeEntityShareHandler(ENTITY_SPECS.find((spec) => spec.webSegment === "trips")!)); // the app's own path for a trip: links with it are in people's chats
// ── Trip invite landing page ─────────────────────────────────────────────────
//
// A trip owner's "Share Trip" used to send travelbuddy://invite/<token>, which
// most chat apps do not make tappable and which opens nothing without the app.
// It now sends <origin>/invite/<token>. With the app installed and the link
// verified (APP_LINK_PATHS), the app opens app/invite/[token].tsx directly.
// Otherwise this page answers, with an Open in Portava button that carries
// the same token to the same screen.
//
// The token is a bearer secret for joining the trip, so this page never looks
// it up: no trip name, no destination, no "expired" or "unknown" — every token
// gets the same card, and the page is noindex. The app shows the trip once the
// signed-in viewer opens it.
router.get("/invite/:token", (req: any, res: any) => {
  const token = String(req.params.token ?? "");
  const origin = requestOrigin(req);
  res
    .status(200)
    .set({ "Content-Type": "text/html; charset=utf-8", "Cache-Control": "private, no-store" })
    .send(
      buildSharePageHtml({
        title: `You're invited to a trip · ${APP_NAME}`,
        description: `Open this invite in ${APP_NAME} to see the trip and join it.`,
        pageUrl: `${origin}/invite/${encodeURIComponent(token)}`,
        imageUrl: `${origin}/api/users/_/og-image.png`,
        deepLink: `${APP_SCHEME}://invite/${encodeURIComponent(token)}`,
        noindex: true,
        ogType: "website",
        kicker: `${APP_NAME.toUpperCase()} · TRIP INVITE`,
      }),
    );
});

// ── Event Passport landing page ──────────────────────────────────────────────
//
// `<origin>/passport/event/<token>` is the web form of an event Passport's link
// and QR code. With the app installed the link opens the app (APP_LINK_PATHS has
// /passport/*). Without it, this page answers with the button that opens it.
//
// Like an invite's, the token is a bearer secret. It is never looked up here:
// every token gets the same card, and the app decides who may see the Passport.
router.get("/passport/event/:token", (req: any, res: any) => {
  const token = encodeURIComponent(String(req.params.token ?? ""));
  const origin = requestOrigin(req);
  res
    .status(200)
    .set({ "Content-Type": "text/html; charset=utf-8", "Cache-Control": "private, no-store" })
    .send(
      buildSharePageHtml({
        title: `Event Passport · ${APP_NAME}`,
        description: `Open this Event Passport in ${APP_NAME} to see it.`,
        pageUrl: `${origin}/passport/event/${token}`,
        imageUrl: `${origin}/api/users/_/og-image.png`,
        deepLink: `${APP_SCHEME}://passport/event/${token}`,
        noindex: true,
        ogType: "website",
        kicker: `${APP_NAME.toUpperCase()} · EVENT PASSPORT`,
      }),
    );
});

export default router;

// ── Query values carried into the app button ─────────────────────────────────

/** A single query value that passes `valid`; repeated or malformed values are dropped. */
function queryValue(raw: unknown, valid: (s: string) => boolean): string | null {
  return typeof raw === "string" && valid(raw) ? raw : null;
}

/** `sent`: the request carried a share value, so its page must not be stored or indexed. */
interface ShareToken { sent: boolean; query: string }
const NO_SHARE: ShareToken = { sent: false, query: "" };

/**
 * An event's share token (event_share_links.token: 16 random bytes as hex) is a
 * bearer secret. It only passes through to the app: never looked up, never logged.
 */
function readShareToken(raw: unknown): ShareToken {
  const token = queryValue(raw, (s) => /^[0-9a-f]{32}$/i.test(s));
  return { sent: raw !== undefined, query: token ? `?share=${token}` : "" };
}

/** Whether the account behind a trip, an event, a gem or an offer is gone, closed or cannot be read: then its page is open to no visitor, and a link says nothing. */
async function ownerRefused(sc: any, ownerId: string | null, where: string): Promise<boolean> {
  return !ownerId || (await refusedOwners(sc, null, [ownerId], undefined, where)).size > 0;
}
import { passportAudience } from "../services/passport/PassportAudience.js"; import { refusedOwners } from "../lib/contentOwnerAccounts.js"; import { withoutLimited } from "../lib/buddyOfferAudience.js"; import { isFlagEnabled } from "../lib/featureFlags.js"; import { ANYBODY, filterCurrentPostAuthors } from "../lib/postAuthorAudience.js";
