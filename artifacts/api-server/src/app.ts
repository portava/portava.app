import express, { type Express, type Request, type Response, type NextFunction } from "express";
import cors from "cors";
import helmet from "helmet";
import pinoHttp from "pino-http";
import path from "path";
import fs from "fs";
import { fileURLToPath } from "url";
import { createRequire } from "module";
import * as Sentry from "@sentry/node";
import router from "./routes";
import { createDiscoveryMenuShadow } from "./lib/masterRanking/reader.js";
import { logger, requestLogPath } from "./lib/logger";
import { globalErrorHandler } from "./lib/errorEnvelope";
import { specAliasRewrite } from "./lib/specAliasRewrite"; import { dropCacheStamp } from "./lib/dropCacheStamp"; import { privateByDefault } from "./lib/privateByDefault";
import { BOOT_HRTIME } from "./lib/bootTime";
import { callsWebhookHandler, callsWebhookRawParser } from "./routes/callsWebhook";
import { generationWebhookHandler, generationWebhookRawParser } from "./routes/mediaGenerationWebhook.js";
import { webhookHandler as verificationWebhookHandler, webhookRawParser as verificationWebhookRawParser } from "./routes/verification.js";
import wellKnownShareRouter from "./routes/wellKnownShare.js";
import { telegraphObservability } from "./middlewares/telegraphObservability.js";
import telegraphDiagnosticsRouter from "./routes/telegraphDiagnostics.js";
import { apiShutdown } from "./lib/apiShutdown.js";
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app: Express = express();
if (process.env.EVENT_MENU_RANKING_MODE === "shadow") {
  app.locals.masterRankingShadow = createDiscoveryMenuShadow((comparison, diagnostic) => {
    const summary = comparison.status === "ranked"
      ? { status: "ranked", selected: comparison.menu.result.items.length, rejections: comparison.menu.rejections }
      : { status: comparison.status, reason: comparison.reason };
    logger.info({ ...summary, ...diagnostic }, "Event menu ranking shadow");
  });
}

// ── Security headers ──────────────────────────────────────────────────────────
// Helmet must be the very first middleware so headers are set on every response.
app.use(helmet()); app.use(layoverServiceAuditContext);
app.use(apiShutdown.admit);
// ── CORS allowlist ────────────────────────────────────────────────────────────
// Reads from ALLOWED_ORIGINS (comma-separated).  Requests with no Origin header
// (mobile apps, curl, server-to-server) are always allowed through.
// Document new origins in .env.example.
const _rawOrigins = process.env.ALLOWED_ORIGINS;
const CORS_FALLBACK_ORIGINS = [
  "https://app.travel-buddy.io",
  "https://www.travel-buddy.io", "https://rumazi.com", "https://www.rumazi.com", // rumazi.com: production's live origin (.replit [userenv.production] EXPO_PUBLIC_API_BASE_URL)
  "https://portava.replit.app",
];
const ALLOWED_ORIGINS: string[] = _rawOrigins
  ? _rawOrigins.split(",").map((s) => s.trim()).filter(Boolean)
  : (() => {
      logger.warn(
        { fallbackOrigins: CORS_FALLBACK_ORIGINS },
        "ALLOWED_ORIGINS env var is not set — CORS allowlist is using hardcoded fallback domains. " +
          "Set ALLOWED_ORIGINS in production to avoid silently blocking or allowing wrong origins.",
      );
      return CORS_FALLBACK_ORIGINS;
    })();

// Replit workspace previews (the dev domain, its :port form, and port-mapped
// siblings such as <repl-id>.expo.kirk.replit.dev) are allowed OUTSIDE
// PRODUCTION ONLY (lib/corsOrigins.ts replitDevOriginAllowed). REPLIT_DEV_DOMAIN
// is NOT a dev-only signal: production has it set (measured 2026-08-15,
// docs/security/cors-dev-domain-allowlist-in-production.md), and its parent,
// kirk.replit.dev, hosts other people's Repls. Production means NODE_ENV=production
// or REPLIT_DEPLOYMENT present (lib/corsOrigins.ts isProductionRuntime), the rule
// lib/paymentsMode.ts applies; the deployment's start script sets no NODE_ENV.

app.use(
  cors({
    origin: (origin, callback) => {
      // Requests with no Origin (mobile, curl, server) are always permitted.
      if (!origin) return callback(null, true);
      if (ALLOWED_ORIGINS.includes(origin)) return callback(null, true);
      if (replitDevOriginAllowed(origin)) return callback(null, true);
      callback(new Error(`Origin '${origin}' is not allowed by CORS policy`));
    },
    // THE BEARER-ONLY RULE, written down because it is load-bearing.
    //
    // `credentials: true` is harmless only because authentication here is a
    // Bearer token in the Authorization header (lib/http.ts requireUser and
    // optionalUser) and this server sets and reads no cookies at all. A browser
    // never attaches an Authorization header to a cross-origin request by
    // itself, and an allowed origin cannot read a token another origin stored,
    // so an allowed origin gains nothing it did not already hold.
    //
    // Cookie or session authentication removes that. Every origin allowed above
    // (ALLOWED_ORIGINS, the fallback list, the workspace previews outside
    // production) would become a credentialed cross-origin caller, and nothing
    // in this file would change to prompt a re-read. So, BEFORE adding either:
    // re-audit the allowlist, keep the preview rule off in production, and drop
    // `credentials: true` unless a cookie actually needs it. (`cookie-parser` is
    // a declared dependency of this package and is imported nowhere; keep it
    // that way until that audit has happened.) The finding that motivated this:
    // docs/security/cors-dev-domain-allowlist-in-production.md.
    credentials: true, exposedHeaders: ["Server-Timing"], // §17.4 / census-telegraph T239: a browser build may read the server's own share of a request (middlewares/telegraphObservability.ts stampServerTiming)
  }),
);

// ── Cold-start marker: log once on the first request after each process boot ──
let coldStartLogged = false;
function coldStartMiddleware(req: Request, _res: Response, next: NextFunction): void {
  if (!coldStartLogged) {
    coldStartLogged = true;
    const uptimeMs = Number((process.hrtime.bigint() - BOOT_HRTIME) / 1_000_000n);
    logger.info({ event: "cold_start_request", uptimeMs });
  }
  next();
}

app.use(
  pinoHttp({
    logger,
    serializers: {
      req(req) {
        return {
          id: req.id,
          method: req.method,
          url: requestLogPath(req.url),
        };
      },
      res(res) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
  }),
);
app.use(coldStartMiddleware);

// LiveKit webhook needs the RAW body for signature verification — must be
// registered BEFORE the global JSON parser consumes it.
app.post("/api/calls/webhook", callsWebhookRawParser, callsWebhookHandler);
app.post("/api/media/generation/webhook/:id", generationWebhookRawParser, generationWebhookHandler);

// Identity-verification webhook: raw body for future real-provider signature verification.
// Registered before the global JSON parser so the raw body is preserved.
app.post("/api/verification/webhook", verificationWebhookRawParser, verificationWebhookHandler); app.post("/api/payments/webhooks/:endpoint", paymentWebhookRawParser, paymentWebhookHandler); // payment-provider webhooks (lane B, 2026-10-05): RAW body for signature verification; import at the foot
app.set("trust proxy", trustProxyFromEnv()); app.use(publicRateLimit()); // sec/public-surface (2026-11-04): req.ip is the CLIENT behind the proxy (lib/clientIp.ts), and every request below is counted per client address (lib/publicRateLimit.ts). AFTER the provider webhooks, so they are never limited; BEFORE the body parsers and every route. On what was a blank line, so every cited line keeps its number; imports at the foot
// ── Body parsers ──────────────────────────────────────────────────────────────
// Explicit 256 kb limit; the Express default is 100 kb but we make it
// intentional and slightly larger to accommodate rich trip/plan payloads.
app.use(express.json({ limit: "256kb" }));
app.use(express.urlencoded({ extended: true, limit: "256kb" }));

// NOTE: bare GET "/" removed — the frontend catch-all (registered after /api
// routes) now serves the landing page.  Health-check callers should use
// GET /api/healthz which goes through the API router.

// ── Deep-link association files + share landing pages ─────────────────────────
// Public, unauthenticated, cookie-free surface served from the app ROOT
// (/.well-known/*, /u/:username, /passport/:username, and the six entity share
// paths /posts /trips /event /place /memory /stamp /:id). Must be mounted
// BEFORE the /api router and before anything auth-related so Apple/Google
// verifiers and link-preview crawlers can always reach it.
app.use(wellKnownShareRouter);

// ── Static assets: category fallback images ───────────────────────────────────
// Served at /fallbacks/<slug>.webp so the categoryFallbackProvider can construct
// absolute URLs from AI_VISUAL_FALLBACK_BASE (or the default in-repo path).
// Files live in artifacts/api-server/public/fallbacks/ at build time.
app.use(
  "/fallbacks",
  express.static(path.join(__dirname, "../public/fallbacks"), {
    maxAge: "7d",
    immutable: false,
  }),
);

app.use(dropCacheStamp); app.use(specAliasRewrite); // the stamp first: no route below may see it

// ── Static assets (generic cover placeholders, etc.) ─────────────────────────
// Served at /api/static/* — registered before the API router so the router
// never sees these paths.  Content-Type is inferred from file extension.
//
// Path resolution: in development __dirname = src/; in production __dirname =
// dist/.  The static/ directory lives at the project root (api-server/static/)
// alongside both src/ and dist/, so we go one level up from __dirname.
app.use("/api/static", express.static(path.join(__dirname, "../static"), {
  maxAge: "7d",
  immutable: false,
}));

// ── Telegraph §28 / §30A.17 observability ─────────────────────────────────────
// Mounted BEFORE the router so it times what the user waits for — routing, body
// parsing, auth and handler — rather than only the handler. It classifies by
// method and path shape, records an outcome and a duration, and carries no
// content: the recorder's signature has no parameter a message body could
// travel in. See src/middlewares/telegraphObservability.ts for why a refusal is
// deliberately not counted as an availability failure.
app.use(telegraphObservability()); app.use("/api", privateByDefault); // below the static files, above every API route: a signed-in answer is not kept unless its route says so

// §30A.17 internal support tooling: admin-gated, purpose-scoped, audit-logged
// delivery and projection diagnostics. Mounted alongside the main router rather
// than inside it so the Telegraph lane owns one file.
app.use("/api", telegraphDiagnosticsRouter);

app.use("/api", router);

// ── Frontend catch-all ────────────────────────────────────────────────────────
// In production the travel-buddy-standalone web server (serve.js) is imported
// directly and used as a catch-all middleware so a single process handles both
// the API and the frontend.  The guard on static-build/ keeps this a no-op in
// development (where the standalone dev server on port 3000 handles these paths).
//
// Path resolution: __dirname in the compiled dist/ is artifacts/api-server/dist/.
// The workspace root is three levels up: dist/ → api-server/ → artifacts/ → root.
// Using __dirname avoids process.cwd() whose value depends on which directory
// pnpm uses as the package root when running `pnpm --filter ... run start`.
const _require = createRequire(import.meta.url);
const _workspaceRoot = path.resolve(__dirname, "../../..");
const _frontendStaticBuildDir = path.join(_workspaceRoot, "travel-buddy-standalone", "static-build");
if (fs.existsSync(_frontendStaticBuildDir)) {
  try {
    const { createRequestHandler } = _require(
      path.join(_workspaceRoot, "travel-buddy-standalone", "server", "serve.js"),
    ) as { createRequestHandler: (template: string, appName: string) => (req: Request, res: Response) => void };
    const _templatePath = path.join(
      _workspaceRoot, "travel-buddy-standalone", "server", "templates", "landing-page.html",
    );
    const _landingPageTemplate = fs.readFileSync(_templatePath, "utf-8");
    const _frontendHandler = createRequestHandler(_landingPageTemplate, "Rumazi");
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    app.use((req: Request, res: Response, _next: NextFunction): void => {
      _frontendHandler(req, res);
    });
    logger.info("Frontend catch-all registered (travel-buddy-standalone/static-build exists)");
  } catch (err) {
    logger.warn({ err }, "Frontend catch-all setup failed — non-API paths will 404");
  }
}
app.use(launchPagesRouter); // a server without static-build/: the front page and the old landing pages are on the launch site (routes/launchPages.ts)
// ── Sentry error handler ──────────────────────────────────────────────────────
// Must be registered AFTER all routes but BEFORE the custom global error handler
// so that Sentry captures the error context (request, user, transaction) before
// the error is consumed and a response is sent.
// setupExpressErrorHandler is a no-op when Sentry was not initialized (no DSN).
Sentry.setupExpressErrorHandler(app);

// ── Global error handler ─────────────────────────────────────────────────────
// Must be the LAST middleware registered (4-argument signature is required by
// Express to recognise it as an error handler).  All unhandled async rejections
// and explicit next(err) calls land here.
//
// The body lives in lib/errorEnvelope.ts so the real function — not a
// hand-copied replica — can be tested, and so the ONE place in the system that
// does not write through `sendError` is the one place that has to stay in step
// with it. It now emits the same FLAT `{ error: "<code>", message }` envelope
// every route emits; see that file for why the nested shape went.
app.use(globalErrorHandler);

export default app;

// ── Payment-provider webhooks (lane B, 2026-10-05) — appended at the foot so every cited line keeps its number ──
// POST /api/payments/webhooks/:endpoint (platform | connect). Registered beside
// the identity webhook, BEFORE the global JSON parser, because the provider's
// signature is over the RAW bytes (services/payments/paymentWebhookSignature.ts).
import { paymentWebhookRawParser, paymentWebhookHandler } from "./routes/rentABuddyPayments.js";

import { layoverServiceAuditContext } from './lib/layoverServiceAudit.js';

// ── Public surface (sec/public-surface, 2026-11-04) — appended at the foot so every cited line keeps its number ──
import { trustProxyFromEnv } from "./lib/clientIp.js";
import { publicRateLimit } from "./lib/publicRateLimit.js";
import { replitDevOriginAllowed } from "./lib/corsOrigins.js";

// ── Launch site (2027-01-01) — appended at the foot so every cited line keeps its number ──
import launchPagesRouter from "./routes/launchPages.js";
