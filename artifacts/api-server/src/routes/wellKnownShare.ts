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
 * from the web origin baked into app.json. The identifiers live in the EAS
 * credential store, not the repo, so they come from deployment env vars:
 *
 *   APPLE_APP_ID_PREFIX   Apple Developer Team ID (e.g. "A1B2C3D4E5"),
 *                         prefixed onto the bundle id to form the AASA appID.
 *   ANDROID_CERT_SHA256   Signing-cert SHA-256 fingerprint(s), colon-separated
 *                         hex; comma-separate multiple certs.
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

import { mayShowCollectedStamps } from "../services/passport/PassportPrivacyGuard.js"; import { visitorLocale, tr, type MessageKey, type ServerLocale } from "../i18n/index.js"; import { htmlLanguage, isRtlLocale } from "../i18n/locale.js";
import { Router } from "express"; import { pictureUrl } from "../lib/previewPicture.js"; import { sharePlace } from "../lib/sharePlace.js"; import { stampName } from "../services/passport/passportTexts.js";
import { asyncHandler } from "../lib/asyncHandler.js";
import { getServiceClient } from "../lib/supabase.js";
import { resolveProfileVisibility } from "../lib/profileVisibility.js"; import { readStampPresenceView } from "../services/passport/stampPresenceView.js";
import { nameVisibleFor } from "../lib/publicIdentity.js"; import { readMemoryPrecisionGate, precisionColumnSelectable, precisionClampApplies } from "../lib/memoryPrecisionGate.js"; import { memoryPlaceLabelsForNonOwner } from "../lib/memoryLocationPrecision.js"; // §10 on the Memory preview (lane R, 2026-10-07)

const router = Router();

// ── App identity (keep in sync with travel-buddy-standalone/app.json) ────────
// serve.js reads these out of app.json at runtime; the api-server deployment
// does not ship that file, so the identifiers are pinned here.
const APP_NAME = "Rumazi";
const IOS_BUNDLE_ID = "com.passporttravelbuddy.app";
const ANDROID_PACKAGE = "com.passporttravelbuddy.app";
const APP_SCHEME = "travelbuddy";
/** Deep-link path prefixes — keep in sync with app.json android.intentFilters. */
const APP_LINK_PATHS = ["/passport", "/passport/*", "/u", "/u/*", "/invite/*", "/stamp/*"];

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

router.get("/.well-known/apple-app-site-association", (_req, res) => {
  const teamId = (process.env.APPLE_APP_ID_PREFIX || "").trim();

  if (!teamId) {
    res
      .status(503)
      .type("application/json")
      .json({
        error: "not_configured",
        message: "APPLE_APP_ID_PREFIX (Apple Team ID) is not set on this deployment.",
      });
    return;
  }

  const doc = {
    applinks: {
      // `details` supersedes the legacy `apps` key, which must stay empty.
      apps: [],
      details: [{ appID: `${teamId}.${IOS_BUNDLE_ID}`, paths: APP_LINK_PATHS }],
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
    .map((s) => s.trim())
    .filter(Boolean);

  if (fingerprints.length === 0) {
    res
      .status(503)
      .type("application/json")
      .json({
        error: "not_configured",
        message: "ANDROID_CERT_SHA256 (signing certificate fingerprint) is not set on this deployment.",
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
  title: string; /** Of the visitor (visitorLocale). */ locale: ServerLocale;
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

function buildSharePageHtml(d: SharePageData): string {
  const safeTitle = escapeHtml(d.title);
  const safeDesc = escapeHtml(d.description);
  const safeUrl = escapeHtml(d.pageUrl);
  const safeImage = escapeHtml(pictureUrl(d.imageUrl, d.locale));
  const safeDeepLink = escapeHtml(d.deepLink);
  const say = (key: MessageKey) => escapeHtml(tr(d.locale, key)); const robots = d.noindex ? '<meta name="robots" content="noindex, nofollow"/>' : "";
  return `<!DOCTYPE html>
<html lang="${htmlLanguage(d.locale)}" dir="${isRtlLocale(d.locale) ? "rtl" : "ltr"}">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>${safeTitle}</title>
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
  .kicker{letter-spacing:6px;font-size:12px;color:#C9A227;margin-bottom:6px}[dir=rtl] .kicker,:lang(ko) .kicker,:lang(zh) .kicker,:lang(ja) .kicker,:lang(th) .kicker{letter-spacing:0}body:lang(ko),body:lang(zh),body:lang(ja),body:lang(th){font-family:system-ui,sans-serif}body:lang(ko){word-break:keep-all}body:lang(ja){line-break:strict}:lang(ja) h1{line-height:1.4}:lang(th) h1{line-height:1.5}:lang(ja) p,:lang(th) p{line-height:1.7}
  h1{font-size:26px;margin:10px 0 6px}h1,p{unicode-bidi:plaintext}
  p{opacity:.8;font-size:15px;line-height:1.5}
  a.btn{display:inline-block;margin-top:18px;padding:12px 28px;background:#C9A227;color:#152642;text-decoration:none;font-weight:bold}
  .store{font-size:13px;opacity:.6;margin-top:14px}
</style>
</head>
<body>
<div class="card">
  <div class="kicker">${d.kicker === undefined ? say("sharePages.passportKicker") : escapeHtml(d.kicker)}</div>
  <h1>${safeTitle}</h1>
  <p>${safeDesc}</p>
  <a class="btn" href="${safeDeepLink}">${say("sharePages.openInApp")}</a>
  <p class="store">${say("sharePages.getApp")}</p>
</div>
</body>
</html>`;
}

function send404Page(req: any, res: any): void { const locale = visitorLocale(req);
  res.vary("Accept-Language")
    .status(404)
    .set({ "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" })
    .send(`<!DOCTYPE html>
<html lang="${htmlLanguage(locale)}" dir="${isRtlLocale(locale) ? "rtl" : "ltr"}">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<meta name="robots" content="noindex, nofollow"/>
<title>${escapeHtml(tr(locale, "sharePages.notFoundTitle"))}</title>
<style>
  body{margin:0;font-family:Georgia,serif;background:#0E1B31;color:#F5EFE0;display:flex;min-height:100vh;align-items:center;justify-content:center}
  .card{max-width:420px;margin:24px;padding:40px 32px;border:2px solid #C9A227;background:#152642;text-align:center}
  h1{font-size:26px;margin:10px 0 6px}
  p{opacity:.8;font-size:15px;line-height:1.5}
</style>
</head>
<body>
<div class="card">
  <h1>${escapeHtml(tr(locale, "sharePages.notFound"))}</h1>
  <p>${escapeHtml(tr(locale, "sharePages.notFoundAbout"))}</p>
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
    send404Page(req, res);
    return;
  }

  const sc = getServiceClient();
  if (!sc) {
    res.vary("Accept-Language").status(503).type("text").send(tr(visitorLocale(req), "sharePages.unavailable"));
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
    send404Page(req, res);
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

  const locale = visitorLocale(req); let title = tr(locale, "sharePages.passport");
  let description = tr(locale, "sharePages.passportAbout");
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
    title = tr(locale, "sharePages.passportOf", { name });
    const bio = (((profile as any).bio as string | null) ?? "").trim();
    description = bio ? bio.slice(0, 200) : tr(locale, "sharePages.passportOfAbout", { handle: `@${handle}` });
    imageUrl = `${origin}/api/users/${encodeURIComponent(username)}/og-image.png`;
  }

  res.vary("Accept-Language")
    .status(200)
    .set({ "Content-Type": "text/html; charset=utf-8", "Cache-Control": SHARE_PAGE_CACHE })
    .send(
      buildSharePageHtml({
        title, locale,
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
// og:image is the same generic branded render for every entity. Per-entity OG
// images are explicitly out of scope; /api/users/_/og-image.png resolves no
// profile and so returns renderOgPng(null), the brand card, cached 600s. Its words are in the page's language (pictureUrl).

/** Anonymous-visible facts about an entity. Absent ⇒ render the generic card. */
interface ResolvedEntity {
  title: string;
  description: string;
}

interface EntitySpec {
  /** Path segment as emitted by the client's share builders (some are plural). */
  webSegment: string;
  /** expo-router segment — the screen that renders this entity (all singular). */
  appSegment: string;
  kicker: MessageKey;
  /**
   * Single lookup against the entity's own table. MUST return null unless the
   * row is public to an anonymous viewer. Never throws — the caller treats a
   * throw as "unresolvable" anyway, but keeping it total makes that a backstop
   * rather than the mechanism.
   */
  resolve: (sc: any, id: string, locale: ServerLocale) => Promise<ResolvedEntity | null>;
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

// Where something is, "Lisbon, PT" from the parts that are present and "" when
// none are, comes from sharePlace() (lib/sharePlace.ts), as in og.ts. There the
// country is the first argument, and the last part of the text: it alone is
// translated.

const ENTITY_SPECS: EntitySpec[] = [
  {
    // Public iff visibility=public AND status=active AND the delayed-posting
    // state machine has actually published it — the same three-way gate the
    // public feed uses (routes/posts.ts:1139-1141).
    webSegment: "posts",
    appSegment: "post",
    kicker: "sharePages.postKicker",
    async resolve(sc, id, locale) {
      const { data } = await sc
        .from("posts")
        .select("content, visibility, status, post_status, deleted_at")
        .eq("id", id)
        .maybeSingle();
      if (!data) return null;
      if (data.deleted_at) return null;
      if (data.visibility !== "public") return null;
      if (data.status !== "active") return null;
      if (data.post_status !== "published") return null;
      const body = clamp(data.content, 200);
      return {
        title: `${clamp(body, 60) || tr(locale, "sharePages.post")} · ${APP_NAME}`,
        description: body || tr(locale, "sharePages.postAbout"),
      };
    },
  },
  {
    // draft/cancelled/archived trips are not shareable content even when the
    // owner left visibility=public on them.
    webSegment: "trips",
    appSegment: "trip",
    kicker: "sharePages.tripKicker",
    async resolve(sc, id, locale) {
      const { data } = await sc
        .from("trips")
        .select("title, visibility, status, destination_city, destination_country, show_destination_city")
        .eq("id", id)
        .maybeSingle();
      if (!data) return null;
      if (data.visibility !== "public") return null;
      if (["draft", "cancelled", "archived"].includes(String(data.status))) return null;
      // show_destination_city is the owner's own toggle for revealing where they
      // are going; honour it here rather than routing around it.
      const where = data.show_destination_city === false
        ? ""
        : sharePlace(locale, data.destination_country, data.destination_city);
      return {
        title: `${clamp(data.title, 60) || tr(locale, "sharePages.trip")} · ${APP_NAME}`,
        description: where ? tr(locale, "sharePages.tripTo", { place: where }) : tr(locale, "sharePages.tripAbout"),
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
    kicker: "sharePages.planKicker",
    async resolve(sc, id, locale) {
      const { data } = await sc
        .from("trips")
        .select("title, visibility, status")
        .eq("id", id)
        .maybeSingle();
      if (!data) return null;
      if (data.visibility !== "public") return null;
      if (["draft", "cancelled", "archived"].includes(String(data.status))) return null;
      const title = clamp(data.title, 60);
      return {
        title: title ? tr(locale, "sharePages.planFor", { trip: title }) : tr(locale, "sharePages.plan"),
        description: title
          ? tr(locale, "sharePages.planForAbout", { trip: title })
          : tr(locale, "sharePages.planAbout"),
      };
    },
  },
  {
    webSegment: "event",
    appSegment: "event",
    kicker: "sharePages.eventKicker",
    async resolve(sc, id, locale) {
      const { data } = await sc
        .from("events")
        .select("title, description, visibility, state, city, country, starts_at, host_id")
        .eq("id", id)
        .maybeSingle();
      if (!data || data.host_id === null) return null; // without a host it is open to nobody new
      if (data.visibility !== "public") return null;
      if (["draft", "cancelled", "archived"].includes(String(data.state))) return null;
      const where = sharePlace(locale, data.country, data.city);
      const blurb = clamp(data.description, 200);
      return {
        title: `${clamp(data.title, 60) || tr(locale, "sharePages.event")} · ${APP_NAME}`,
        description: blurb || (where ? tr(locale, "sharePages.eventIn", { place: where }) : tr(locale, "sharePages.eventAbout")),
      };
    },
  },
  {
    // Places are a shared catalog, not user content — the row itself carries no
    // owner and no visibility. Only merged/duplicate rows are withheld, because
    // their id is a dead end (routes/placesCanonical.ts:125).
    webSegment: "place",
    appSegment: "place",
    kicker: "sharePages.placeKicker",
    async resolve(sc, id, locale) {
      const { data } = await sc
        .from("places")
        .select("name, city, country_code, status, merged_into_place_id")
        .eq("id", id)
        .maybeSingle();
      if (!data) return null;
      if (data.status !== "active" || data.merged_into_place_id) return null;
      const where = sharePlace(locale, data.country_code, data.city);
      return {
        title: `${clamp(data.name, 60) || tr(locale, "sharePages.place")} · ${APP_NAME}`,
        description: where ? tr(locale, "sharePages.placeIn", { place: where }) : tr(locale, "sharePages.placeAbout"),
      };
    },
  },
  {
    // Mirrors the anonymous arm of canViewMemory (routes/memories.ts:57-68):
    // no viewer ⇒ published + public, everything else is invisible.
    webSegment: "memory",
    appSegment: "memory",
    kicker: "sharePages.memoryKicker",
    async resolve(sc, id, locale) {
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
      const place = memoryPlaceLabelsForNonOwner(data, precisionClampApplies(precisionGate));
      const where = sharePlace(locale, place.country, place.city);
      const name = clamp(data.title, 60) || clamp(data.caption, 60);
      return {
        title: `${name || tr(locale, "sharePages.memory")} · ${APP_NAME}`,
        description: clamp(data.caption, 200) || (where ? tr(locale, "sharePages.memoryFrom", { place: where }) : tr(locale, "sharePages.memoryAbout")),
      };
    },
  },
  {
    // Revoked stamps read as never-earned. friends_only stamps are withheld
    // from an anonymous viewer, same as routes/stamps.ts:593-600.
    webSegment: "stamp",
    appSegment: "stamp",
    kicker: "sharePages.stampKicker",
    async resolve(sc, id, locale) {
      const { data } = await sc
        .from("user_stamps")
        .select("title_override, visibility, is_revoked, city, country, stamp_definition_id, user_id, source_type, source_id, stamp_definitions(slug)")
        .eq("id", id)
        .maybeSingle();
      if (!data) return null;
      if (data.is_revoked) return null;
      if (data.visibility !== "public") return null;

      if (!await mayShowCollectedStamps(sc, data.user_id)) return null;
      let name = clamp(data.title_override, 60);
      if (!name && data.stamp_definition_id) {
        // One extra primary-key lookup, only for stamps already proven public.
        const { data: def } = await sc
          .from("stamp_definitions")
          .select("name, slug")
          .eq("id", data.stamp_definition_id)
          .maybeSingle();
        name = clamp(def?.name && stampName(locale, def.slug, def.name), 60);
      }
      const view = await readStampPresenceView(sc, [data as any]); if (!view.presenceClaimHolds(data as any)) return null; const placed = view.place(data as any); const where = sharePlace(locale, placed.country, placed.city); // H4: "a stamp earned in <place>" only with occurrence evidence, and no public page for an unevidenced presence claim (stampPresenceView.ts)
      if (!name) name = where;
      return {
        title: tr(locale, "sharePages.stampOf", { stamp: name || tr(locale, "sharePages.stamp") }),
        description: where
          ? tr(locale, "sharePages.stampIn", { place: where })
          : tr(locale, "sharePages.stampAbout"),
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
    kicker: "sharePages.gemKicker",
    async resolve(sc, id, locale) {
      const { data } = await sc
        .from("hidden_gems")
        .select("name, description, city, country, neighborhood, status, visibility, moderation_status, sensitivity_level, merged_into")
        .eq("id", id)
        .maybeSingle();
      if (!data) return null;
      if (data.merged_into) return null;
      if (data.status !== "active") return null;
      if (data.visibility !== "public") return null;
      if (data.moderation_status !== "approved") return null;
      if (data.sensitivity_level === "protected") return null;
      const where = sharePlace(locale, data.country, data.neighborhood, data.city);
      return {
        title: `${clamp(data.name, 60) || tr(locale, "sharePages.gem")} · ${APP_NAME}`,
        description:
          clamp(data.description, 200) ||
          (where ? tr(locale, "sharePages.gemIn", { place: where }) : tr(locale, "sharePages.gemAbout")),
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
    kicker: "sharePages.buddyKicker",
    async resolve(sc, id, locale) {
      const { data } = await sc
        .from("rent_buddy_profiles")
        .select("user_id, display_name, tagline, bio, city, country, status, admin_status, risk_hold")
        .eq("id", id)
        .maybeSingle();
      if (!data) return null;
      if (data.status !== "active") return null;
      if (data.admin_status !== "active") return null;
      if (data.risk_hold === true) return null;

      const where = sharePlace(locale, data.country, data.city);
      let name = "";
      if (data.user_id) {
        const allowName = await nameVisibleFor(sc, data.user_id as string);
        if (allowName) name = clamp(data.display_name, 60);
      }
      return {
        title: tr(locale, "sharePages.buddyOf", { name: name || where || tr(locale, "sharePages.buddy") }),
        description:
          clamp(data.tagline, 200) ||
          clamp(data.bio, 200) ||
          (where ? tr(locale, "sharePages.buddyIn", { place: where }) : tr(locale, "sharePages.buddyAbout")),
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
    kicker: "sharePages.momentKicker",
    async resolve() {
      return null;
    },
  },
];

function makeEntityShareHandler(spec: EntitySpec) {
  return asyncHandler(async (req: any, res: any) => {
    const id = String(req.params.id ?? "");
    const origin = requestOrigin(req); const locale = visitorLocale(req);
    // Both links keep the raw id: the web path so the URL round-trips, the deep
    // link so the app can resolve it with the viewer's own credentials — the app
    // may legitimately show what this anonymous page must not.
    const share = spec.webSegment === "event" ? readShareToken(req.query.share) : NO_SHARE; const pageUrl = `${origin}/${spec.webSegment}/${encodeURIComponent(id)}${share.query}`;
    const deepLink = `${APP_SCHEME}://${spec.appSegment}/${encodeURIComponent(id)}${share.query}`;

    let resolved: ResolvedEntity | null = null;
    if (isUuid(id)) {
      try {
        const sc = getServiceClient();
        if (sc) resolved = await spec.resolve(sc, id, locale);
      } catch (e) {
        // Fail closed. A lookup error must not become a 500 — a crawler that
        // gets a 500 may cache the failure and never re-fetch the preview.
        req.log?.warn?.({ err: e, entity: spec.webSegment }, "entity share page: lookup failed");
        resolved = null;
      }
    }

    res.vary("Accept-Language")
      .status(200)
      .set({ "Content-Type": "text/html; charset=utf-8", "Cache-Control": share.sent ? "private, no-store" : SHARE_PAGE_CACHE })
      .send(
        buildSharePageHtml({
          title: resolved?.title ?? APP_NAME, locale,
          description:
            resolved?.description ??
            tr(locale, "sharePages.anything"),
          pageUrl,
          imageUrl: `${origin}/api/users/_/og-image.png`,
          deepLink,
          noindex: resolved === null || share.sent,
          ogType: "website",
          kicker: resolved ? tr(locale, spec.kicker) : APP_NAME.toUpperCase(),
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
  const origin = requestOrigin(req); const locale = visitorLocale(req);
  res.vary("Accept-Language")
    .status(200)
    .set({ "Content-Type": "text/html; charset=utf-8", "Cache-Control": "private, no-store" })
    .send(
      buildSharePageHtml({
        title: tr(locale, "sharePages.invite"), locale,
        description: tr(locale, "sharePages.inviteAbout"),
        pageUrl: `${origin}/invite/${encodeURIComponent(token)}`,
        imageUrl: `${origin}/api/users/_/og-image.png`,
        deepLink: `${APP_SCHEME}://invite/${encodeURIComponent(token)}`,
        noindex: true,
        ogType: "website",
        kicker: tr(locale, "sharePages.inviteKicker"),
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

import { refusedOwners } from "../lib/contentOwnerAccounts.js";
