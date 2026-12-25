/**
 * Standalone production server for Expo static builds.
 *
 * Serves the output of build.js (static-build/) with two special routes:
 * - GET / or /manifest with expo-platform header → platform manifest JSON
 * - GET / without expo-platform → landing page HTML
 * - GET /privacy (or /privacy-policy) → the hosted privacy policy (templates/privacy-policy.html)
 * Everything else falls through to static file serving from ./static-build/.
 *
 * Node.js built-ins (http, fs, path), plus `qrcode`, loaded only when /qr-code.png is first asked for.
 */

const http = require("http");
const fs = require("fs");
const path = require("path"); const { visitorLanguage, pageLanguage, say, direction, isolate } = require("./words.js");

const STATIC_ROOT = path.resolve(__dirname, "..", "static-build");
const TEMPLATE_PATH = path.resolve(__dirname, "templates", "landing-page.html");
const PRIVACY_TEMPLATE_PATH = path.resolve(__dirname, "templates", "privacy-policy.html");
const basePath = (process.env.BASE_PATH || "/").replace(/\/+$/, "");

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".map": "application/json",
};

function getAppName() {
  try {
    const appJsonPath = path.resolve(__dirname, "..", "app.json");
    const appJson = JSON.parse(fs.readFileSync(appJsonPath, "utf-8"));
    return appJson.expo?.name || "App Landing Page";
  } catch {
    return "App Landing Page";
  }
}

function serveManifest(platform, res) {
  const manifestPath = path.join(STATIC_ROOT, platform, "manifest.json");

  if (!fs.existsSync(manifestPath)) {
    res.writeHead(404, { "content-type": "application/json" });
    res.end(
      JSON.stringify({ error: `Manifest not found for platform: ${platform}` }),
    );
    return;
  }

  const manifest = fs.readFileSync(manifestPath, "utf-8");
  res.writeHead(200, {
    "content-type": "application/json",
    "expo-protocol-version": "1",
    "expo-sfv-version": "0",
  });
  res.end(manifest);
}

function serveLandingPage(req, res, landingPageTemplate, appName) {
  const forwardedProto = req.headers["x-forwarded-proto"];
  const protocol = forwardedProto || "https";
  const host = req.headers["x-forwarded-host"] || req.headers["host"];
  const baseUrl = `${protocol}://${host}`;
  const assetPrefix = basePath || ""; const language = visitorLanguage(req); // the page's own script and QR are served beside it (serveLandingScript / serveQrCode, at the foot)

  const html = landingPageTemplate.replace(/\{\{(\w+)\}\}/g, (_, key) => escapeHtml(say(language, key))) // words first: what a visitor sends is never read as one
    .replace(/BASE_URL_PLACEHOLDER/g, () => escapeHtml(baseUrl)).replace(/ASSET_PREFIX_PLACEHOLDER/g, () => escapeHtml(assetPrefix))
    .replace(/(IOS|ANDROID)_INSTALL_PLACEHOLDER/g, (_, os) => installBlock(os === "IOS" ? "ios" : "android", language)) // Expo Go cannot run this SDK 54 app: the native build is the install path (installBlock, at the foot)
    .replace(/APP_NAME_PLACEHOLDER/g, () => escapeHtml(appName)).replace(/LANGUAGE_PLACEHOLDER/g, pageLanguage(language)).replace(/DIRECTION_PLACEHOLDER/g, direction(language));

  res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-cache", vary: varyByLanguage(res) });
  res.end(html);
}

// ── /u/<username> share page with server-rendered Open Graph tags ────────────

// Legacy accounts created before the 40-char display-name limit may still
// have longer names stored; cap them so they can't bloat share previews.
// Mirrors truncateDisplayName in src/utils/identity.ts.
const DISPLAY_NAME_MAX_LENGTH = 40;
function truncateDisplayName(name, max = DISPLAY_NAME_MAX_LENGTH) {
  const s = String(name);
  if (s.length <= max) return s;
  return s.slice(0, max).trimEnd() + "\u2026";
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Fetch the public profile card from the API server (same host, /api prefix).
 * Returns the parsed JSON or null on any failure. Never throws.
 */
async function fetchProfileCard(baseUrl, username) {
  const apiOrigin = (process.env.API_ORIGIN || baseUrl).replace(/\/$/, "");
  try {
    const resp = await fetch(
      `${apiOrigin}/api/users/${encodeURIComponent(username)}/profile`,
      { signal: AbortSignal.timeout(4000), headers: { accept: "application/json" } },
    );
    if (!resp.ok) return null;
    return await resp.json();
  } catch {
    return null;
  }
}

const STAMP_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Fetch the public stamp preview card (label + artwork) for a
 * /u/<username>?stamp=<id> share link. The API enforces the same visibility
 * rules as the passport preview and 404s for missing/locked/private stamps,
 * so a null return simply means "fall back to the passport preview".
 * Never throws.
 */
async function fetchStampPreview(baseUrl, username, stampId, language) {
  if (!stampId || !STAMP_UUID_RE.test(stampId)) return null;
  const apiOrigin = (process.env.API_ORIGIN || baseUrl).replace(/\/$/, "");
  try {
    const resp = await fetch(
      `${apiOrigin}/api/users/${encodeURIComponent(username)}/stamps/${encodeURIComponent(stampId)}/preview`,
      { signal: AbortSignal.timeout(4000), headers: { accept: "application/json", "accept-language": language } }, // our own stamps have names in every language
    );
    if (!resp.ok) return null;
    const card = await resp.json();
    if (!card || typeof card.label !== "string" || !card.label.trim()) return null;
    return card;
  } catch {
    return null;
  }
}

/**
 * Serve HTML for /u/<username> with Open Graph metadata so chat apps render a
 * rich preview. Private / blocked / unavailable / unknown profiles get generic
 * metadata (no name, no counts) so link previews never leak account state.
 * When a valid ?stamp=<id> is present and publicly visible, the preview shows
 * that stamp's label and artwork instead of the generic passport card.
 */
async function serveProfileSharePage(req, res, username, appName, stampId) {
  const forwardedProto = req.headers["x-forwarded-proto"];
  const protocol = forwardedProto || "https";
  const host = req.headers["x-forwarded-host"] || req.headers["host"];
  const baseUrl = `${protocol}://${host}`;
  const validStampId = stampId && STAMP_UUID_RE.test(stampId) ? stampId : null;
  const pageUrl =
    `${baseUrl}${basePath}/u/${encodeURIComponent(username)}` +
    (validStampId ? `?stamp=${encodeURIComponent(validStampId)}` : "");
  const apiOrigin = (process.env.API_ORIGIN || baseUrl).replace(/\/$/, ""); const language = visitorLanguage(req);

  const [card, stampCard] = await Promise.all([
    fetchProfileCard(baseUrl, username),
    validStampId ? fetchStampPreview(baseUrl, username, validStampId, language) : Promise.resolve(null),
  ]);
  const isPublic =
    card &&
    !card.unavailable &&
    !card.blocked &&
    !card.private &&
    card.visibility !== "private";

  let title = say(language, "passportTitle", { app: appName });
  let description = say(language, "passportDescription");
  let imageUrl = `${apiOrigin}/api/users/${encodeURIComponent(username)}/og-image.png`;

  if (isPublic && stampCard) {
    // Stamp share variant — the API already enforced visibility for the
    // stamp itself; a missing/locked/private stamp yields stampCard=null and
    // falls into the regular passport branch below.
    const name = truncateDisplayName(card.displayName || (card.username ? `@${card.username}` : username));
    const label = String(stampCard.label).slice(0, 80);
    title = say(language, "stampTitle", { stamp: label, app: appName });
    const place = stampCard.city || stampCard.country || null;
    description = place ? say(language, "stampDescriptionIn", { name, stamp: label, place, app: appName }) : say(language, "stampDescription", { name, stamp: label, app: appName });
    imageUrl = `${apiOrigin}/api/users/${encodeURIComponent(username)}/og-image.png?stamp=${encodeURIComponent(validStampId)}`;
  } else if (isPublic) {
    const name = truncateDisplayName(card.displayName || (card.username ? `@${card.username}` : username));
    title = say(language, "profileTitle", { name, app: appName });
    const trips = Number(card.tripCount) || 0;
    const stamps = Number(card.stampCount) || 0;
    const stats = `${say(language, "trips", { count: trips })} · ${say(language, "stamps", { count: stamps })}`;
    description = card.bio ? `${stats} — ${isolate(language, String(card.bio).slice(0, 140))}` : say(language, "onApp", { stats, app: appName });
  } else {
    // Generic image endpoint enforces the same visibility rules server-side,
    // but point at a username-less generic render to avoid cache confusion.
    imageUrl = `${apiOrigin}/api/users/_/og-image.png`;
  } if (language !== "en") imageUrl += `${imageUrl.includes("?") ? "&" : "?"}lang=${language}`; // a chat app fetches the picture without saying a language

  const deepLink =
    `travelbuddy://passport/@${encodeURIComponent(username)}` +
    (validStampId ? `?stamp=${encodeURIComponent(validStampId)}` : "");
  const safeTitle = escapeHtml(title);
  const safeDesc = escapeHtml(description);

  const html = `<!DOCTYPE html>
<html lang="${pageLanguage(language)}" dir="${direction(language)}">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>${safeTitle}</title>
<meta name="description" content="${safeDesc}"/>
<meta property="og:type" content="profile"/>
<meta property="og:site_name" content="${escapeHtml(appName)}"/>
<meta property="og:title" content="${safeTitle}"/>
<meta property="og:description" content="${safeDesc}"/>
<meta property="og:url" content="${escapeHtml(pageUrl)}"/>
<meta property="og:image" content="${escapeHtml(imageUrl)}"/>
<meta property="og:image:width" content="1200"/>
<meta property="og:image:height" content="630"/>
<meta name="twitter:card" content="summary_large_image"/>
<meta name="twitter:title" content="${safeTitle}"/>
<meta name="twitter:description" content="${safeDesc}"/>
<meta name="twitter:image" content="${escapeHtml(imageUrl)}"/>
<style>
  body{margin:0;font-family:Georgia,serif;background:#0E1B31;color:#F5EFE0;display:flex;min-height:100vh;align-items:center;justify-content:center}
  .card{max-width:420px;margin:24px;padding:40px 32px;border:2px solid #C9A227;background:#152642;text-align:center}
  .kicker{letter-spacing:6px;font-size:12px;color:#C9A227;margin-bottom:6px}[dir=rtl] .kicker,:lang(ko) .kicker,:lang(zh) .kicker,:lang(ja) .kicker,:lang(th) .kicker{letter-spacing:0}:lang(ko){word-break:keep-all}
  h1{font-size:26px;margin:10px 0 6px}h1,p{unicode-bidi:plaintext}
  p{opacity:.8;font-size:15px;line-height:1.5}
  a.btn{display:inline-block;margin-top:18px;padding:12px 28px;background:#C9A227;color:#152642;text-decoration:none;font-weight:bold}
</style>
</head>
<body>
<div class="card">
  <div class="kicker">${escapeHtml(say(language, "kicker"))}</div>
  <h1>${safeTitle}</h1>
  <p>${safeDesc}</p>
  <a class="btn" href="${escapeHtml(deepLink)}">${escapeHtml(say(language, "openInApp", { app: appName }))}</a>
</div>
</body>
</html>`;

  // Personalized pages must not linger in CDN/crawler caches: when a profile
  // flips to private, the old name/stats/avatar preview should stop showing
  // quickly. Generic (private/unavailable) pages carry no personal data and
  // can stay cacheable.
  const cacheControl = isPublic
    ? "no-store, no-cache, must-revalidate"
    : "public, max-age=300";
  res.writeHead(200, {
    "content-type": "text/html; charset=utf-8",
    "cache-control": cacheControl, vary: varyByLanguage(res),
  });
  res.end(html);
}

// ── Universal / App Links association files ──────────────────────────────────
//
// Apple and Google verify deep links by fetching these two files over HTTPS
// from the web origin baked into app.json (EXPO_PUBLIC_WEB_ORIGIN). They must
// be served from this server because it owns that origin's root.
//
// Both documents need identifiers that live in the EAS credential store, not
// in the repo, so they are supplied by deployment env vars:
//
//   APPLE_APP_ID_PREFIX   Apple Developer Team ID (e.g. "A1B2C3D4E5"). Prefixed
//                         onto the bundle identifier to form the AASA appID.
//   ANDROID_CERT_SHA256   Upload/signing certificate SHA-256 fingerprint(s),
//                         colon-separated hex. Comma-separate multiple certs
//                         (Play App Signing gives you a distinct one).
//
// When a value is missing we return 503 rather than a syntactically valid file
// with placeholder IDs: a wrong appID/fingerprint makes Apple and Google cache
// a FAILED verification, which is far harder to recover from than a retry.

/** Read an identifier out of app.json; returns null when absent. */
function readAppJson(getter) {
  try {
    const appJson = JSON.parse(
      fs.readFileSync(path.resolve(__dirname, "..", "app.json"), "utf-8"),
    );
    return getter(appJson.expo || {}) || null;
  } catch {
    return null;
  }
}

/** Deep-link path prefixes — keep in sync with app.json android.intentFilters. */
const APP_LINK_PATHS = ["/passport", "/passport/*", "/u", "/u/*", "/invite/*", "/stamp/*"];

function serveAppleAppSiteAssociation(res) {
  const teamId = (process.env.APPLE_APP_ID_PREFIX || "").trim();
  const bundleId = readAppJson((e) => e.ios && e.ios.bundleIdentifier);

  if (!teamId || !bundleId) {
    res.writeHead(503, { "content-type": "application/json" });
    res.end(JSON.stringify({
      error: "not_configured",
      message: "APPLE_APP_ID_PREFIX (Apple Team ID) is not set on this deployment.",
    }));
    return;
  }

  const doc = {
    applinks: {
      // `details` supersedes the legacy `apps` key, which must stay empty.
      apps: [],
      details: [{ appID: `${teamId}.${bundleId}`, paths: APP_LINK_PATHS }],
    },
  };

  // Apple requires application/json even though the path has no extension, and
  // fetches over HTTPS with no redirects. Short cache: the file is tiny and a
  // stale copy blocks link verification after a credential rotation.
  res.writeHead(200, {
    "content-type": "application/json",
    "cache-control": "public, max-age=3600",
  });
  res.end(JSON.stringify(doc));
}

function serveAssetLinks(res) {
  const fingerprints = (process.env.ANDROID_CERT_SHA256 || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const packageName = readAppJson((e) => e.android && e.android.package);

  if (fingerprints.length === 0 || !packageName) {
    res.writeHead(503, { "content-type": "application/json" });
    res.end(JSON.stringify({
      error: "not_configured",
      message: "ANDROID_CERT_SHA256 (signing certificate fingerprint) is not set on this deployment.",
    }));
    return;
  }

  const doc = [{
    relation: ["delegate_permission/common.handle_all_urls"],
    target: {
      namespace: "android_app",
      package_name: packageName,
      sha256_cert_fingerprints: fingerprints,
    },
  }];

  res.writeHead(200, {
    "content-type": "application/json",
    "cache-control": "public, max-age=3600",
  });
  res.end(JSON.stringify(doc));
}

function serveStaticFile(urlPath, res, req) {
  const safePath = path.normalize(urlPath).replace(/^(\.\.(\/|\\|$))+/, "");
  const filePath = path.join(STATIC_ROOT, safePath);

  if (!filePath.startsWith(STATIC_ROOT)) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }

  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    // One line, in the visitor's language (plainAnswer, at the foot).
    plainAnswer(req, res, 404, "notFound");
    return;
  }

  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || "application/octet-stream";
  const content = fs.readFileSync(filePath);
  res.writeHead(200, { "content-type": contentType });
  res.end(content);
}

let privacyPolicyHtml = null; // read once, on first request (the file is static and ships with the server)
function servePrivacyPage(req, res) {
  if (privacyPolicyHtml === null) {
    try {
      privacyPolicyHtml = fs.readFileSync(PRIVACY_TEMPLATE_PATH, "utf-8");
    } catch {
      privacyPolicyHtml = "";
    }
  }
  if (!privacyPolicyHtml) {
    // One line, in the visitor's language (plainAnswer, at the foot).
    plainAnswer(req, res, 404, "notFound");
    return;
  }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-cache" });
  res.end(req.method === "HEAD" ? undefined : privacyPolicyHtml);
}

function createRequestHandler(landingPageTemplate, appName, renderQrPng = renderLandingQrPng) {
  return (req, res) => {
  const url = new URL(req.url || "/", `http://${req.headers.host}`);
  let pathname = url.pathname;

  if (basePath && pathname.startsWith(basePath)) {
    pathname = pathname.slice(basePath.length) || "/";
  }

  // Association files must resolve before any basePath/static handling — Apple
  // and Google fetch them at the domain root with no redirects allowed.
  if (req.method === "GET" || req.method === "HEAD") { if (pathname === "/landing-page.js") return serveLandingScript(req, res); if (pathname === "/qr-code.png") return serveQrCode(req, res, renderQrPng); // the landing page's own assets: helmet's CSP allows script-src 'self' only, so no inline script and no CDN QR library
    const wellKnown = url.pathname; // deliberately pre-basePath
    if (wellKnown === "/.well-known/apple-app-site-association") {
      return serveAppleAppSiteAssociation(res);
    }
    if (wellKnown === "/.well-known/assetlinks.json") {
      return serveAssetLinks(res);
    }
  }

  if (pathname === "/" || pathname === "/manifest") {
    const platform = req.headers["expo-platform"];
    if (platform === "ios" || platform === "android") {
      return serveManifest(platform, res);
    }

    if (pathname === "/") {
      return serveLandingPage(req, res, landingPageTemplate, appName);
    }
  }

  // The stores ask for a public privacy policy URL (App Store Connect "Privacy
  // Policy URL", Play Console "Privacy policy"). It lives beside the landing page
  // so the URL sits on the same host as the share pages and association files.
  if (
    (pathname === "/privacy" || pathname === "/privacy/" || pathname === "/privacy-policy") &&
    (req.method === "GET" || req.method === "HEAD")
  ) {
    return servePrivacyPage(req, res);
  }

  let decodedPathname = pathname;
  try {
    decodedPathname = decodeURIComponent(pathname);
  } catch {
    // Malformed percent-encoding — fall through with the raw path (static
    // serving will 404); never let a crafted URL throw in the handler.
  }
  const shareMatch = /^\/u\/(@?[A-Za-z0-9_]{1,64})\/?$/.exec(decodedPathname);
  if (shareMatch && (req.method === "GET" || req.method === "HEAD")) {
    const username = shareMatch[1].replace(/^@/, "").toLowerCase();
    const stampId = url.searchParams.get("stamp");
    serveProfileSharePage(req, res, username, appName, stampId).catch(() => {
      // One line, in the visitor's language (plainAnswer, at the foot).
      plainAnswer(req, res, 500, "serverError");
    });
    return;
  }

  serveStaticFile(pathname, res, req);
  };
}

module.exports = {
  fetchProfileCard,
  serveProfileSharePage,
  createRequestHandler,
  servePrivacyPage,
  escapeHtml,
  serveAppleAppSiteAssociation,
  serveAssetLinks,
};

// ── Landing page: the supported install path, its script and its QR ──────────
//
// Expo Go cannot open Portava: the App Store's Expo Go runs one SDK (57 on
// 2026-10-22), Portava is SDK 54, and MapLibre needs a native build anyway. So
// the page sends people to the native build instead. Its links come from the
// deployment (committed in .replit [userenv.production]) and only https links
// on the stores and Expo's build pages are accepted, so a typo can never send
// a traveller somewhere else; with no link set, the page says so plainly.

const LANDING_SCRIPT_PATH = path.resolve(__dirname, "templates", "landing-page.js");
const INSTALL_LINKS = {
  ios: { env: "PORTAVA_IOS_INSTALL_URL", hosts: { "testflight.apple.com": "openInTestFlight", "apps.apple.com": "getOnAppStore", "expo.dev": "installIphoneBuild" }, // host → words.js
    pending: "iosPending" },
  android: { env: "PORTAVA_ANDROID_INSTALL_URL", hosts: { "play.google.com": "getOnGooglePlay", "expo.dev": "installAndroidBuild" },
    pending: "androidPending" },
};

/** The configured install link for `os`, or null when it is unset or not an https link on an allowed host. */
function installLink(os, language = "en") {
  const spec = INSTALL_LINKS[os];
  const raw = (process.env[spec.env] || "").trim();
  if (!raw) return null;
  try {
    const u = new URL(raw);
    return u.protocol === "https:" && !u.username && !u.password && Object.hasOwn(spec.hosts, u.hostname) ? { href: u.href, label: say(language, spec.hosts[u.hostname]) } : null;
  } catch {
    return null;
  }
}

function installBlock(os, language) {
  const link = installLink(os, language);
  if (!link) return `<p class="install-pending">${escapeHtml(say(language, INSTALL_LINKS[os].pending))}</p>`;
  return `<a class="store-button primary" href="${escapeHtml(link.href)}" rel="noopener">${escapeHtml(link.label)}</a>`;
}

function serveLandingScript(req, res) {
  const script = fs.readFileSync(LANDING_SCRIPT_PATH);
  res.writeHead(200, { "content-type": "application/javascript; charset=utf-8", "cache-control": "public, max-age=300", "x-content-type-options": "nosniff" });
  res.end(req.method === "HEAD" ? undefined : script);
}

/** The QR opens THIS page on a phone (which then shows that phone's install path) — never an exps:// Expo Go link. */
function serveQrCode(req, res, renderQrPng) {
  const host = req.headers["x-forwarded-host"] || req.headers["host"];
  if (typeof renderQrPng !== "function" || !host) {
    res.writeHead(503, { "cache-control": "no-store" });
    res.end("QR code unavailable");
    return;
  }
  Promise.resolve()
    .then(() => renderQrPng(`https://${host}${basePath}/`))
    .then((png) => {
      res.writeHead(200, { "content-type": "image/png", "cache-control": "no-store", "x-content-type-options": "nosniff" });
      res.end(req.method === "HEAD" ? undefined : png);
    })
    .catch(() => {
      res.writeHead(500, { "cache-control": "no-store" });
      res.end("QR code unavailable");
    });
}

function renderLandingQrPng(data) {
  return require("qrcode").toBuffer(data, { errorCorrectionLevel: "H", margin: 2, width: 400 });
}

module.exports.installLink = installLink;

/** A shared cache has to keep one page for each language. What another part of the server has set stays. */
function varyByLanguage(res) {
  const before = typeof res.getHeader === "function" ? res.getHeader("vary") : undefined;
  return before ? `${before}, Accept-Language` : "Accept-Language";
}

if (require.main === module) {
  const landingPageTemplate = fs.readFileSync(TEMPLATE_PATH, "utf-8");
  const appName = getAppName();
  const server = http.createServer(createRequestHandler(landingPageTemplate, appName));

  const port = parseInt(process.env.PORT || "20682", 10);
  const loopback = process.argv.includes("--loopback");
  server.listen(port, loopback ? "127.0.0.1" : "0.0.0.0", () => {
    const boundPort = server.address().port;
    if (loopback && process.send) process.send({ port: boundPort });
    console.log(`Serving static Expo build on port ${boundPort}`);
  });
}

/** An address that leads nowhere, in one line and in the language of whoever has typed it. */
function plainAnswer(req, res, status, key) {
  const language = visitorLanguage(req);
  res.writeHead(status, { "content-type": "text/plain; charset=utf-8", vary: varyByLanguage(res) });
  res.end(say(language, key));
}
