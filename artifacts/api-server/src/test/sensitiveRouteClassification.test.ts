/**
 * D32-1 — every sensitive route checks the sign-in at once, and none is forgotten.
 *
 * WHAT IS PROVEN HERE, on the routes the server really registers
 *   the rule        a person who signed out is refused by every sensitive route
 *                   and every DELETE on the next request, although this instance
 *                   still remembers the sign-in; an ordinary route answers from
 *                   memory (the control)
 *   the whole app   every route is sensitive, listed below as ordinary with its
 *                   reason, or recorded in fixtures/ordinaryRoutes.json
 *   the list        a route of a sensitive file, one with a telling name, or one
 *                   whose handler changes who can see something, may not only be
 *                   recorded: it is sensitive or has a reason
 *   the routes that ask by themselves really do
 *   the reach       a handler that can come to a stored position or to a Safe
 *                   Return through any chain of calls is sensitive, or listed
 *                   below with what it does there instead of showing it
 *   the edges       HEAD, several paths, no route, calls for help
 *
 * A NEW ROUTE FAILS HERE? If it moves money, shows or changes where a person is
 * or a Safe Return, changes who can see or reach somebody, or removes something,
 * add it to lib/sensitiveRoutes.ts. Otherwise add it to ORDINARY with a reason,
 * or, when nothing about it is near those groups, to the fixture.
 * Answering a request (friend, follow, invitation) and posting something new are
 * ordinary: they change nothing that exists already.
 *
 * NOT PROVEN HERE: two hosted instances after a real sign-out.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *   node --import tsx/esm --test src/test/sensitiveRouteClassification.test.ts
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { appRoutes, routesInSource, routesOf } from "./helpers/appRoutes.js"; // first: it notes where routers are mounted
import { Router } from "express";
import { _setTestClient, _clearTestClient, requireUser } from "../lib/http.js";
import { _markHotPathCacheableForTest } from "../lib/hotPathCache.js";
import { SENSITIVE_ROUTES, isSensitiveRoute } from "../lib/sensitiveRoutes.js";
import composedRouter from "../routes/index.js";
import app from "../app.js";
import { createMediaDubbingRouter } from "../routes/mediaDubbing.js";
import { startRouter, type RouterHarness } from "./telegraphCertificationHarness.js";
import { handlersReaching } from "./helpers/routeReach.js";

/** Every route in these files is classified, whatever it is called. */
const SENSITIVE_FILES = [
  "payments", "rentABuddyPayments", "rentABuddyRefundRequests", "creatorEconomy", "adminCreatorLedger", "adminTrailPayments",
  "rentABuddy", "rentABuddyMarketplace", "rentABuddySpec", "location", "locationPreferences", "locateFriends", "mapPrivacy",
  "mapTravelers", "nearbyReachable", "tripCrewLocation", "layoverCrewLocation", "layoverCurrentPosition", "safeReturn",
  "emergencyContacts", "geofence", "circle", "availability", "availabilitySignal", "tripNearby", "tripPresence", "tripAnchorShares",
  "sensingConsent", "sensingSession", "profile", "personalDataExport", "devices", "keyPackages", "phoneVerification",
  "verification", "blocks", "mutes", "restrict", "closeFriends", "circleAgeSettings", "admin", "trust-admin", "adminDeletionReconciliation",
];

const TELLING = /pay|payout|refund|tip\b|earning|ledger|location|position|live-share|safe-return|safety|presence|check-?in|ghost|privacy|visibility|audience|consent|permission|opt-in|delet|remov|forget|reset|revoke|unsend|block|restrict|mute|suspend|passports|e2ee|public-key|meeting-point|regroup|\bmap\b|crew|nearby|leave|geofence|settings|link-circle|export|coordination|availab|(invite|share)-link|\/tags\b/i;

/** The route or its router passes "current" itself: it needs no row, and a nested path could not have one. */
const ASKS_ITSELF: readonly string[] = [
  "GET /trips/:tripId/continuity",
  "POST /trips/:tripId/continuity/copy",
  "POST /trips/:tripId/continuity/export",
  "POST /trips/:tripId/continuity/handover",
  "GET /compass/feed",
  "GET /compass/feed/section/:section",
  "POST /compass/feedback",
  "GET /compass/frontload",
  "POST /compass/frontload/event",
  "GET /compass/me/active-reward",
  "GET /compass/me/context",
  "GET /compass/places/:id",
  "GET /compass/preload-manifest",
  "GET /compass/settings",
  "GET /compass/settings/event-menu/:surface/consent",
  "GET /compass/trips/:tripId/trail-reviews/:request",
  "GET /compass/why/:recommendationId",
  "POST /events/:id/menu-evidence",
  "POST /me/devices",
  "GET /me/notification-preferences",
  "PUT /me/notification-preferences",
  "GET /me/notifications",
  "POST /me/notifications/:id/dismiss",
  "POST /me/notifications/:id/read",
  "POST /me/notifications/read-all",
  "GET /me/notifications/stream",
  "GET /me/notifications/unread-count",
  "GET /pulse/event-menu/session",
  "POST /pulse/event-menu/session",
  "POST /roam/assistance",
  "POST /roam/calendar",
  "POST /roam/communities/:id",
  "POST /roam/coordination/:id",
  "POST /roam/live-plans",
  "POST /roam/media-search/evidence",
  "POST /roam/outings/:id/actions",
  "POST /roam/outings/:id/group-media",
  "POST /roam/outings/:id/host-invites",
  "POST /roam/outings/:id/recap",
  "POST /roam/outings/:id/receipts/:key/resolve",
  "POST /roam/posts/:id/signals",
  "POST /roam/publications",
  "POST /roam/trip-links/:id",
  "POST /roam/upcoming-plans",
  "POST /roam/venues/:id/entry-bulletin",
  "POST /roam/watch-planning",
  "POST /route-plans/:planId/quote-requests",
  "POST /shared-moments/:id/outings",
  "GET /telegraph/stream",
  "GET /trips/:tripId/leave",
  "POST /trips/:tripId/leave",
  "GET /trips/:tripId/plan/event-menu/group-reviews",
  "POST /trips/:tripId/plan/event-menu/group-reviews",
  "GET /trips/:tripId/plan/event-menu/group-reviews/:reviewId",
  "POST /trips/:tripId/plan/event-menu/group-reviews/:reviewId",
  "GET /trips/:tripId/plan/event-menu/group-reviews/terms",
  "GET /trips/:tripId/plan/event-menu/session",
  "POST /trips/:tripId/plan/event-menu/session",
  "GET /trips/:tripId/plan/whole-trails",
  "POST /trips/:tripId/plan/whole-trails",
  "GET /trips/:tripId/plan/whole-trails/:request",
  "POST /trips/:tripId/plan/whole-trails/:request/allocations",
  "GET /trips/:tripId/plan/whole-trails/:request/fare-payments",
  "POST /trips/:tripId/plan/whole-trails/:request/fare-payments",
  "POST /trips/:tripId/plan/whole-trails/:request/funding",
  "POST /trips/:tripId/plan/whole-trails/:request/responses",
  "GET /trips/:tripId/plan/whole-trails/:request/routines",
  "POST /trips/:tripId/plan/whole-trails/:request/routines",
  "GET /trips/:tripId/plan/whole-trails/:request/service-recovery",
  "POST /trips/:tripId/plan/whole-trails/:request/service-recovery",
  "GET /trips/:tripId/plan/whole-trails/choices",
  "GET /trips/:tripId/plan/whole-trails/fare-instructions",
  "POST /trips/roam/:id/dispatch",
  "POST /v1/discovery/trails/:id/itinerary",
  "GET /v1/discovery/trails/:id/whole-selection",
  "POST /v1/discovery/trails/:id/whole-selection",
];

const ORDINARY: ReadonlyArray<readonly [reason: string, routes: readonly string[]]> = [
  ["Admin work outside the four groups: catalogue, settings, queues, analytics", [
    "GET /admin/circle/reports",
    "GET /admin/compass/safety-filters",
    "POST /admin/compass/users/:userId/remove-boost-eligibility",
    "GET /admin/dev/interaction-test",
    "POST /admin/discovery/:kind/:id/visit-review",
    "GET /admin/events",
    "PATCH /admin/events/:eventId/moderate",
    "GET /admin/events/:eventId/source-review",
    "GET /admin/feature-flags",
    "PATCH /admin/feature-flags/:flag",
    "GET /admin/feature-flags/:flag/history",
    "PATCH /admin/feature-flags/:flag/metadata",
    "POST /admin/featured/accept-permission/:postId",
    "POST /admin/featured/decline-permission/:postId",
    "POST /admin/featured/revoke/:postId",
    "GET /admin/geo-zones",
    "POST /admin/geo-zones",
    "GET /admin/geo-zones/:id",
    "PATCH /admin/geo-zones/:id",
    "POST /admin/geo-zones/import",
    "GET /admin/geofence-settings",
    "PATCH /admin/geofence-settings",
    "POST /admin/hashtags/:slug/block",
    "POST /admin/hashtags/:slug/unblock",
    "GET /admin/health/schema-drift",
    "GET /admin/intel/live-scopes",
    "GET /admin/intel/live-scopes/:scopeKey",
    "POST /admin/intel/live-scopes/promote",
    "POST /admin/intel/live-scopes/withdraw",
    "GET /admin/intel/safety-candidates",
    "POST /admin/intel/safety-candidates/scan",
    "POST /admin/intel/safety-review",
    "GET /admin/moderation/reports",
    "POST /admin/moderation/reports/:id/review",
    "GET /admin/moderation/reports/:reportId/content/:type/:id/removal",
    "POST /admin/rent-a-buddy/services/:serviceId/approve",
    "POST /admin/rent-a-buddy/services/:serviceId/disable",
    "POST /admin/rent-buddy/beta-access/:id/revoke",
    "GET /admin/reports",
    "POST /admin/reports/:id/dismiss",
    "POST /admin/reports/:id/resolve",
    "POST /admin/stamps/:userStampId/revoke",
    "GET /admin/trips",
    "POST /admin/trips/:tripId/hide",
    "POST /admin/trips/:tripId/report-resolve",
    "POST /admin/trips/:tripId/reset-reminder",
    "POST /admin/trips/reconcile-invite-slots",
    "POST /admin/trust/events/:eventId/confirm",
    "POST /admin/trust/events/:eventId/dismiss",
    "GET /admin/trust/events/pending",
    "GET /admin/trust/gaming-flags",
    "POST /admin/trust/gaming-flags/:id/mark-reviewed",
    "GET /admin/trust/maintenance/health",
    "GET /admin/trust/reviews",
    "GET /admin/trust/settings",
    "PUT /admin/trust/settings/:key",
    "GET /admin/trust/users/:userId",
    "GET /admin/users",
    "GET /admin/users/:userId/moderation-summary",
    "GET /admin/users/:userId/summary",
    "GET /telegraph/diagnostics",
    "POST /admin/venues/:id/moderate",
    "PATCH /admin/venues/:id/status",
    "GET /admin/venues/pending",
    "GET /admin/venues/reported",
    "GET /admin/verification/attempt-metrics",
    "POST /admin/visuals/:id/block-entity",
    "GET /rent-a-buddy/admin/analytics",
    "GET /rent-a-buddy/admin/applications",
    "POST /rent-a-buddy/admin/appointment-inventory",
    "GET /rent-a-buddy/admin/appointment-requests",
    "GET /rent-a-buddy/admin/bookings",
    "GET /rent-a-buddy/admin/buddies",
    "POST /rent-a-buddy/admin/buddies/:buddyId/feature",
    "POST /rent-a-buddy/admin/buddies/:buddyId/unfeature",
    "GET /rent-a-buddy/admin/buddies/pending",
    "GET /rent-a-buddy/admin/buddy-reports",
    "GET /rent-a-buddy/admin/category-status",
    "POST /rent-a-buddy/admin/category-status",
    "PATCH /rent-a-buddy/admin/category-status/:category",
    "POST /rent-a-buddy/admin/category-status/:category",
    "GET /rent-a-buddy/admin/city-status",
    "POST /rent-a-buddy/admin/city-status",
    "PATCH /rent-a-buddy/admin/city-status/:city",
    "POST /rent-a-buddy/admin/city-status/:city",
    "POST /rent-a-buddy/admin/kill-switch",
    "GET /rent-a-buddy/admin/launch-controls",
    "POST /rent-a-buddy/admin/launch-controls",
    "PATCH /rent-a-buddy/admin/launch-controls/:controlId",
    "GET /rent-a-buddy/admin/marketplace/analytics",
    "GET /rent-a-buddy/admin/marketplace/cities",
    "POST /rent-a-buddy/admin/packages/:id/approve",
    "POST /rent-a-buddy/admin/packages/:id/disable",
    "GET /rent-a-buddy/admin/pricing/outliers",
    "POST /rent-a-buddy/admin/profiles/:id/city-ambassador",
    "POST /rent-a-buddy/admin/profiles/:id/feature",
    "POST /rent-a-buddy/admin/provider-evidence",
    "POST /rent-a-buddy/admin/restrictions/city-category",
    "GET /rent-a-buddy/admin/review-appeals",
    "POST /rent-a-buddy/admin/review-appeals/:id",
    "GET /rent-a-buddy/admin/reviews",
    "POST /rent-a-buddy/admin/reviews/:id/eligibility-hold",
    "POST /rent-a-buddy/admin/reviews/:reviewId/approve",
    "POST /rent-a-buddy/admin/reviews/:reviewId/reject",
    "GET /rent-a-buddy/admin/risk-review",
    "POST /rent-a-buddy/admin/run-risk-scan",
    "GET /rent-a-buddy/admin/safety/events",
    "PATCH /rent-a-buddy/admin/safety/events/:eventId",
    "GET /rent-a-buddy/admin/safety/events/count",
    "GET /rent-a-buddy/admin/safety/flags",
    "POST /rent-a-buddy/admin/safety/flags/:flagId/confirm",
    "POST /rent-a-buddy/admin/safety/flags/:flagId/dismiss",
    "POST /rent-a-buddy/admin/safety/flags/:flagId/escalate",
    "GET /rent-a-buddy/admin/support/reports",
    "PATCH /rent-a-buddy/admin/support/reports/:reportId",
    "GET /rent-a-buddy/admin/support/templates",
    "POST /rent-a-buddy/admin/turnover-policy",
  ]],
  ["A call for help: it must not gain another way to fail", [
    "POST /circle/contexts/:type/:id/need-help",
    "POST /me/safe-return/sessions/:id/trigger-missed",
    "POST /rent-a-buddy/bookings/:bookingId/check-in",
    "POST /rent-a-buddy/bookings/:bookingId/report",
    "POST /rent-a-buddy/bookings/:bookingId/safety/checkin",
    "POST /rent-a-buddy/bookings/:bookingId/safety/emergency-phrase",
    "POST /rent-a-buddy/bookings/:bookingId/safety/feel-unsafe",
    "POST /rent-a-buddy/bookings/:bookingId/support/report",
    "POST /threads/:threadId/coordination",
  ]],
  ["Stops or delays a Safe Return alarm: a refusal would let a false alarm go out", [
    "POST /me/safe-return/sessions/:id/confirm",
    "POST /me/safe-return/sessions/:id/extend",
  ]],
  ["A signed-out phone removes only its own push registration with the registration-specific removal key (D38-1)", [
    "POST /devices/:id/unregister",
  ]],
  ["Asks at once by itself (proven below)", ASKS_ITSELF],
  ["Gives a consent together with the job, but its router asks before the route is matched, so a row here would do nothing", [
    "POST /media/caption-translations/:assetId",
    "POST /media/captions/:assetId/asr",
  ]],
  ["Hands this browser the sign-in it already has, for media files; every file read checks it again", [
    "POST /media/file/session",
  ]],
  ["Starts a new group; it shows nothing of the conversation it came from", [
    "POST /threads/:threadId/add-people",
  ]],
  ["Flights the members entered themselves, as the trip's plan shows them; nobody's position", [
    "GET /trips/:tripId/arrival-board",
  ]],
  ["Before anybody is signed in", [
    "POST /auth/lookup-username",
    "POST /auth/signup",
    "GET /auth/signup-status",
  ]],
  ["What a trip may cost, noted by its members; no money moves", [
    "GET /trips/:tripId/budget",
    "PUT /trips/:tripId/budget",
    "POST /trips/:tripId/budget/sandbox",
    "GET /trips/:tripId/cost-estimate",
    "POST /trips/:tripId/reservations/:id/compensation",
  ]],
  ["Invites a named person, who still has to accept", [
    "POST /circle-invites",
    "POST /events/:id/invite",
    "POST /meetups/:meetupId/invites",
    "POST /memories/:id/shared-experience/invitations",
    "POST /shared-moments/:id/invites",
    "POST /trips/:tripId/invite",
  ]],
  ["Answers somebody who asked to come in, or keeps the host's list of who comes", [
    "PATCH /events/:id/attendees/:userId/status",
    "POST /events/:id/join-requests/:requestId/approve",
    "PATCH /events/:id/requests/:userId",
    "POST /shared-moments/:id/requests/:userId/respond",
    "POST /trips/:tripId/join-requests/:requestId/approve",
  ]],
  ["A public page outside /api; there is no sign-in", [
    "GET (site) /.well-known/apple-app-site-association",
    "GET (site) /.well-known/assetlinks.json",
    "GET (site) /buddy/:id",
    "GET (site) /event/:id",
    "GET (site) /gems/:id",
    "GET (site) /invite/:token",
    "GET (site) /memory/:id",
    "GET (site) /passport/:username",
    "GET (site) /place/:id",
    "GET (site) /plan/:id",
    "GET (site) /posts/:id",
    "GET (site) /shared-moments/:id",
    "GET (site) /stamp/:id",
    "GET (site) /trips/:id",
    "GET (site) /u/:username",
  ]],
  ["No person's session: an internal key, a signature or an opaque credential decides", [
    "POST /calls/webhook",
    "POST /media/generation/webhook/:id",
    "POST /payments/webhooks/:endpoint",
    "POST /verification/webhook",
    "POST /circle/internal/cleanup-presence",
    "POST /internal/buddy-requests/expire",
    "POST /internal/deletion-requests/execute-due",
    "POST /v1/sensing/revoke",
  ]],
  ["A fixed refusal; nothing is read or written", [
    "POST /rent-a-buddy/bookings/:bookingId/pay-deposit",
    "POST /rent-a-buddy/bookings/:bookingId/pay-full",
    "GET /rent-a-buddy/bookings/:bookingId/refund-eligibility",
    "POST /rent-a-buddy/bookings/:bookingId/reschedule",
  ]],
  ["Gives up only one's own place or request; shows nothing new", [
    "POST /airport/sessions/:id/crew/leave",
    "POST /airport/sessions/:id/discovery/:consentId/decline",
    "POST /calls/:callId/leave",
    "POST /events/:id/leave",
    "POST /rent-a-buddy/bookings/:bookingId/route-change/:changeId/decline",
    "POST /rent-a-buddy/buddies/:buddyId/unfavorite",
    "POST /rent-a-buddy/offers/:offerId/decline",
    "POST /rent-a-buddy/offers/:offerId/withdraw",
    "POST /rent-a-buddy/tag-consents/:consentId/decline",
    "POST /shared-experiences/:experienceId/leave",
    "POST /shared-moments/:id/leave",
    "POST /threads/:threadId/leave",
  ]],
  ["Reads one's own settings, lists or status", [
    "GET /appeals/me/restrictions",
    "GET /circle-age-settings",
    "GET /circle-age-settings/:ownerId",
    "GET /compass/sense/settings",
    "GET /input-assistance/outcome-consent",
    "GET /me/account-status",
    "GET /me/blocker-ids",
    "GET /me/blocks",
    "GET /me/buddy-availability-exceptions",
    "GET /me/buddy-requests",
    "GET /me/buddy-services",
    "GET /me/coordination-sessions",
    "GET /me/crypto-devices",
    "GET /me/devices/:deviceId/key-packages/inventory",
    "GET /me/language-settings",
    "GET /me/memory-narrative-ai-consent",
    "GET /me/memory-visibility-policy",
    "GET /me/message-settings",
    "GET /me/mutes",
    "GET /me/passport/map",
    "GET /me/passport/visibility-preferences",
    "GET /me/phone/status",
    "GET /me/profile",
    "GET /me/profile/analytics",
    "GET /me/profile/viewers",
    "GET /me/restrictions",
    "GET /me/telegraph-chat-settings",
    "GET /media/image-understanding/:postMediaId/consent",
    "GET /rank-events/trail-open/privacy",
    "GET /rent-a-buddy/apply",
    "GET /rent-a-buddy/dashboard/addons",
    "GET /rent-a-buddy/dashboard/availability",
    "GET /rent-a-buddy/dashboard/packages",
    "GET /rent-a-buddy/dashboard/requests",
    "GET /rent-a-buddy/me/availability-settings",
    "GET /rent-a-buddy/me/eligibility",
    "GET /rent-a-buddy/me/matching-requests",
    "GET /rent-a-buddy/me/offers",
    "GET /rent-a-buddy/me/posting-defaults",
    "GET /rent-a-buddy/me/profile",
    "GET /rent-a-buddy/me/profile/checklist",
    "GET /rent-a-buddy/me/requests",
    "GET /rent-a-buddy/me/saved-buddies",
    "GET /rent-a-buddy/me/training-checklist",
    "GET /rent-a-buddy/me/waitlist/v2",
    "GET /rent-a-buddy/saved",
    "GET /rent-a-buddy/waitlist",
    "GET /stories/archive/deleted",
    "GET /trips/:tripId/autopilot/settings",
    "GET /trips/:tripId/plan-permission",
    "GET /users/check-username",
    "GET /users/me/close-friends",
    "GET /v1/intel/consent",
    "GET /v1/sensing/consent",
    "GET /verification/status",
  ]],
  ["Whether one person may see or reach another; no content", [
    "GET /circle/contexts/:type/:id/is-member",
    "GET /users/:userId/block-status",
    "GET /users/:userId/devices",
    "GET /users/:userId/message-permission",
    "GET /users/:userId/mute-status",
    "GET /users/:userId/restrict-status",
  ]],
  ["Public or city-level listing, or a place; nobody's position", [
    "GET /airport/sessions/:id/experiences/plan/map",
    "GET /events/nearby",
    "GET /hidden-gems/nearby",
    "POST /location/reverse-geocode",
    "GET /locations/popular",
    "POST /locations/resolve",
    "POST /map/compass-command",
    "POST /map/observations",
    "POST /map/telemetry",
    "GET /media/map",
    "GET /places/nearby-venue",
    "GET /rent-a-buddy/availability/location",
    "GET /rent-a-buddy/available-now",
    "GET /rent-a-buddy/cities/:city/available",
    "GET /rent-a-buddy/cities/:city/top",
    "GET /rent-a-buddy/launch-status",
    "POST /rent-a-buddy/me/available-now",
    "GET /rent-a-buddy/sections",
    "GET /telegraph/coordination-kinds",
    "GET /trips/:tripId/nearby-places",
    "GET /trips/:tripId/plan/map",
  ]],
  ["What a conversation, trip or group already showed its members; no position", [
    "GET /airport/sessions/:id/crew",
    "GET /airport/sessions/:id/crew/plan",
    "GET /airport/sessions/:id/presence/intents",
    "GET /airport/sessions/:id/safety",
    "GET /calls/group/trip_crew/:contextId",
    "GET /events/:id/safety-summary",
    "GET /reviews/:id/reported-removal-context",
    "GET /threads/:threadId/coordination",
    "GET /threads/:threadId/safety-mode",
  ]],
  ["Mutes for the caller, and who may speak or write inside one conversation", [
    "POST /calls/:callId/participants/:userId/role",
    "PUT /threads/:threadId/controls",
    "POST /calls/:callId/participants/:userId/mute",
    "POST /me/preferences/mute-category",
    "POST /threads/:threadId/moderation/:userId/mute",
    "PATCH /threads/:threadId/mute",
  ]],
  ["A group's own invitations and contributions", [
    "POST /airport/sessions/:id/crew",
    "POST /airport/sessions/:id/crew/:crewId/join",
    "POST /airport/sessions/:id/crew/plan",
    "POST /airport/sessions/:id/discovery/:consentId/accept",
  ]],
  ["The marketplace: search, offers, services and calendars; no money moves", [
    "GET /rent-a-buddy/products/studio",
    "GET /rent-a-buddy/products/studio/catalog",
    "POST /rent-a-buddy/products/studio",
    "GET /rent-a-buddy/products/studio/moderation",
    "POST /rent-a-buddy/products/studio/moderation",
    "GET /rent-a-buddy/products/radar",
    "POST /rent-a-buddy/products/radar",
    "GET /rent-a-buddy/products/insights",
    "GET /rent-a-buddy/products/staffing",
    "POST /rent-a-buddy/products/staffing",
    "GET /rent-a-buddy/products/trip-options",
    "GET /rent-a-buddy/products/gaps",
    "POST /rent-a-buddy/products/gaps",
    "POST /rent-a-buddy/products/gap-feedback",
    "GET /rent-a-buddy/products/gap-outcome",
    "GET /rent-a-buddy/products/trial-report",
    "POST /rent-a-buddy/products/proposal-effort",
    "POST /rent-a-buddy/products/unwanted-contact",
    "GET /rent-a-buddy/products/introductions",
    "GET /rent-a-buddy/products/referral-request",
    "POST /rent-a-buddy/products/referral-request",
    "GET /rent-a-buddy/products/colleagues",
    "POST /rent-a-buddy/products/introductions",
    "GET /buddies",
    "GET /creator-economy/booking-rates",
    "PATCH /me/buddy-availability",
    "PATCH /me/buddy-availability-exceptions",
    "POST /me/buddy-availability-exceptions",
    "PATCH /me/buddy-availability-exceptions/:exceptionId",
    "POST /me/buddy-services",
    "PATCH /me/buddy-services/:serviceId",
    "GET /rent-a-buddy/appointment-criteria",
    "POST /rent-a-buddy/appointment-options",
    "GET /rent-a-buddy/appointments",
    "POST /rent-a-buddy/appointments/later-times",
    "POST /rent-a-buddy/appointments/slot-alert",
    "GET /rent-a-buddy/appointments/slot-alert/:id",
    "GET /rent-a-buddy/appointments/slot-alerts",
    "POST /rent-a-buddy/bookings/:bookingId/agenda",
    "GET /rent-a-buddy/bookings/:bookingId/change-requests",
    "GET /rent-a-buddy/bookings/:bookingId/events",
    "POST /rent-a-buddy/bookings/:bookingId/review",
    "GET /rent-a-buddy/bookings/:bookingId/review-right",
    "POST /rent-a-buddy/bookings/:bookingId/route",
    "POST /rent-a-buddy/bookings/:bookingId/route-change",
    "POST /rent-a-buddy/bookings/:bookingId/route-change/:changeId/approve",
    "GET /rent-a-buddy/bookings/:bookingId/safety-checkins",
    "GET /rent-a-buddy/bookings/:bookingId/safety-events",
    "POST /rent-a-buddy/bookings/:bookingId/start",
    "POST /rent-a-buddy/bookings/:bookingId/stay-connected",
    "POST /rent-a-buddy/bookings/:bookingId/tag-consent",
    "POST /rent-a-buddy/bookings/:bookingId/thread",
    "GET /rent-a-buddy/buddies/:buddyId",
    "GET /rent-a-buddy/buddies/:buddyId/addons",
    "GET /rent-a-buddy/buddies/:buddyId/availability",
    "GET /rent-a-buddy/buddies/:buddyId/availability-exceptions",
    "GET /rent-a-buddy/buddies/:buddyId/blocked-dates",
    "POST /rent-a-buddy/buddies/:buddyId/booking-link-taps",
    "POST /rent-a-buddy/buddies/:buddyId/favorite",
    "GET /rent-a-buddy/buddies/:buddyId/packages",
    "GET /rent-a-buddy/buddies/:buddyId/reviews",
    "POST /rent-a-buddy/buddies/:buddyId/save",
    "GET /rent-a-buddy/buddies/:buddyId/services",
    "GET /rent-a-buddy/by-user/:userId",
    "POST /rent-a-buddy/dashboard/addons",
    "PATCH /rent-a-buddy/dashboard/addons/:addonId",
    "POST /rent-a-buddy/dashboard/availability",
    "PATCH /rent-a-buddy/dashboard/availability/settings",
    "PATCH /rent-a-buddy/dashboard/offer",
    "POST /rent-a-buddy/dashboard/packages",
    "PATCH /rent-a-buddy/dashboard/packages/:packageId",
    "POST /rent-a-buddy/match",
    "POST /rent-a-buddy/match/preferences",
    "POST /rent-a-buddy/me/addons",
    "PATCH /rent-a-buddy/me/addons/:addonId",
    "PATCH /rent-a-buddy/me/availability",
    "PATCH /rent-a-buddy/me/availability-settings",
    "POST /rent-a-buddy/me/packages/v2",
    "PATCH /rent-a-buddy/me/packages/v2/:packageId",
    "POST /rent-a-buddy/me/training-checklist/:itemKey",
    "GET /rent-a-buddy/packages/:packageId",
    "GET /rent-a-buddy/pricing/suggestion",
    "POST /rent-a-buddy/referral-links",
    "POST /rent-a-buddy/requests",
    "GET /rent-a-buddy/requests/:requestId",
    "GET /rent-a-buddy/requests/:requestId/offers",
    "POST /rent-a-buddy/reviews/:reviewId/appeal",
    "POST /rent-a-buddy/saved/:buddyId",
    "POST /rent-a-buddy/search",
    "POST /rent-a-buddy/sources/:kind/publications",
    "POST /rent-a-buddy/tag-consents/:consentId/approve",
    "POST /rent-a-buddy/waitlist",
    "POST /rent-a-buddy/waitlist/v2",
  ]],
  ["Personal preferences; not who can see or reach somebody", [
    "POST /compass/recommendations/:recommendationId/revoke",
    "PATCH /me/language-settings",
    "POST /profile/ensure",
    "PUT /trips/:tripId/autopilot/settings",
  ]],
  ["Counts and prompts without names or places", [
    "GET /circle/compass-suggestions",
  ]],
  ["When somebody has time, by their own setting; no position. Who may see a window is set by PATCH /me/availability-windows/:id", [
    "GET /circles/:circleId/availability",
    "PATCH /circles/:circleId/availability",
    "GET /me/availability",
    "PATCH /me/availability",
    "GET /me/availability-nudges",
    "GET /me/availability-windows",
    "POST /me/availability-windows",
    "GET /me/quick-availability",
    "PATCH /me/quick-availability",
    "GET /trips/:tripId/availability",
    "PATCH /trips/:tripId/availability",
  ]],
  ["Looks at an invitation that is already in hand, or answers it", [
    "GET /events/share-link/:token/preview",
    "GET /trips/invite-link/:token/preview",
    "POST /trips/invite-link/:token/accept",
  ]],
  ["Asks for a tag, or answers one's own", [
    "GET /me/tags/pending",
    "GET /memories/:id/tags",
    "POST /tags",
    "POST /tags/:id/approve",
    "GET /tags/places/:id",
    "GET /tags/suggestions",
  ]],
];

/** Handlers that write a visibility field, and why they stay ordinary. */
const WRITES_VISIBILITY: Readonly<Record<string, string>> = {
  "POST /posts": "a new post, with the audience its author chose",
  "POST /trips/:tripId/documents": "a new document",
  "POST /trips/:tripId/notes": "a new note",
  "POST /trips/:tripId/plan/items": "a new plan item",
  "POST /trips": "a new trip",
  "POST /events": "a new event",
  "POST /events/drafts/:draftId/publish": "a new event, from its draft",
  "POST /meetups": "a new meetup",
  "POST /meetups/:meetupId/add-to-trip-plan": "a new plan item",
  "POST /places/:placeId/add-to-trip-plan": "a new plan item",
  "POST /highlights": "a new highlight",
  "POST /stories/:id/save-to-highlight": "a new highlight",
  "POST /reviews": "a new review",
  "POST /postcards/:id/media/:mediaId/complete": "media of a new postcard",
  "POST /posts/:postId/destinations": "a new Memory, Highlight or profile post, with the audience its author chose",
  "POST /compass/proposals/:proposalId/confirm": "a new item the person just confirmed",
  "POST /me/passport/suggestions/:id/accept": "a new stamp from a suggestion",
  "POST /threads/:threadId/messages": "an admin-only moderation record beside the message",
  "PATCH /admin/portava/posts/:id": "official content, not a person's",
  "PATCH /admin/stamps/definitions/:id": "the catalogue's default, not a person's stamp",
};

/** Where somebody is or was, and Safe Return. */
const POSITIONS = ["circle_presence", "circle_checkins", "trip_crew_location_sessions", "trip_crew_location_events",
  "layover_crew_location_grants", "user_locations", "location_sessions", "location_snapshots", "user_location_state",
  "locate_friends_positions", "trip_meeting_checkpoints", "trip_meeting_checkpoint_participants"];
const SAFE_RETURN = ["safe_return_sessions", "safe_return_live_shares", "safe_return_events"];

/** Functions that name one of these tables and give nobody a position or a Safe Return. */
const SHOWS_NOTHING: Readonly<Record<string, string>> = {
  "sources.ts:PRESENCE_SOURCES": "a list of table names",
  "sources.ts:PRESENCE_SOURCE_CONTRACTS": "a list of table names",
  "schemaDriftCheck.ts:CRITICAL_COLUMNS": "a list of table names",
  "pushRetryQueue.ts:PushRetryQueue": "decides whether a push that failed may still be sent, and to its own reader",
  "CompassProfileService.ts:buildProfile": "whether the caller's own Safe Return is on, to rank suggestions",
  "conversationCapabilityPolicy.ts:resolveConversationCapabilities": "how precisely the caller shares, not where they are",
  "PresenceVerifier.ts:verifyPresence": "compares the caller's report with their own last positions",
  "GeoZoneService.ts:checkNearPrivateStay": "keeps a private stay out of the caller's new post",
  "TripImpactState.ts:loadImpactState": "which plans a change would disturb",
};

/** Handlers that come to one of these tables and stay ordinary. The ones in ORDINARY have their reason there. */
const REACHES: Readonly<Record<string, string>> = {
  "POST /airport/sessions/:id/return-now": "goes back to the airport and tells the crew: it must not gain another way to fail",
  "POST /airport/sessions/:id/checkpoints": "arriving closes the Safe Return: a refusal would let a false alarm go out",
  "POST /trips/:tripId/complete": "ends the trip, and with it the sharing",
  "GET /trips/:tripId/closeout": "ends the sharing of a trip that is over",
  "GET /compass/recommendations": "ideas; the health of the trip only holds some of them back",
  "GET /trips/:tripId/lifecycle": "the stage of the whole trip; names nobody",
  "GET /threads/:threadId/telegraph/suggestions": "ideas for the group; the trip's health only filters them",
  "POST /threads/:threadId/telegraph/suggestions": "ideas for the group; the trip's health only filters them",
  "POST /threads/:threadId/telegraph/suggestions/:suggestionId/add-to-plan": "a new plan item from an idea",
  "POST /threads/:threadId/telegraph/suggestions/:suggestionId/create-meetup": "a new meetup from an idea",
  "POST /threads/:threadId/telegraph/suggestions/:suggestionId/start-poll": "a new poll from an idea",
  "GET /trips/:tripId/passport-projection": "countries, cities and stamps of the trip; the meeting points are not shown",
  "GET /admin/compass/dashboard": "how many people per city; names nobody",
  "POST /compass/live/start": "the caller's own city, for ideas",
  "POST /compass/live/check": "the caller's own city, for ideas",
  "GET /discovery": "the caller's own city, for ideas",
  "POST /telegraph/recommend": "the caller's own city, for ideas",
};

const strict: string[] = Object.values(SENSITIVE_ROUTES).flat();
const ordinary = ORDINARY.flatMap(([, routes]) => routes);

/** Ordinary, and not each reviewed: its "about" says so. */
const recorded: string[] = JSON.parse(fs.readFileSync(new URL("./fixtures/ordinaryRoutes.json", import.meta.url), "utf8")).routes;

const running = appRoutes(app);
/** Routes of routers that exist only while a request is handled. */
const hidden = routesInSource().filter(({ key }) => !running.some((r) => r.named === key)).map(({ key }) => ({ key, named: key, relative: false }));
const all = [...running, ...hidden];
const keys = new Set(all.map((r) => r.key));
const address = (key: string) => key.slice(key.indexOf("/"));
const unclassified = (found: Iterable<string>) =>
  [...new Set(found)].filter((key) => !key.startsWith("DELETE ") && !strict.includes(key) && !ordinary.includes(key));

describe("D32-1 — the list is complete", () => {
  it("keeps member locations, invitation links and authority changes on current sign-in", () => {
    for (const key of [
      "GET /threads/:threadId/conversation-header",
      "GET /trips/:tripId/meeting-checkpoints",
      "POST /trips/:tripId/meeting-checkpoints/:checkpointId/close",
      "GET /trips/:tripId/offline-bundle",
      "PATCH /me/availability-windows/:id",
      "POST /trips/:tripId/invite-link",
      "GET /trips/:tripId/invite-links",
      "PATCH /appeals/:id",
      "POST /appeals/:id/restoration/retry",
      "POST /events/:id/cohosts",
    ]) assert.ok(strict.includes(key), key);
  });
  it("every route of a sensitive file is classified", async () => {
    const missing: string[] = [];
    for (const file of SENSITIVE_FILES) {
      const found = routesOf((await import(`../routes/${file}.js`)).default).map((r) => r.key);
      assert.ok(found.length > 0, `${file} registers nothing`);
      missing.push(...unclassified(found).map((key) => `${file}: ${key}`));
    }
    assert.deepEqual(missing, []);
  });

  it("every route with a telling name is classified, wherever it is", () => {
    assert.ok(all.length > 1900, `only ${all.length} routes found`);
    assert.deepEqual(unclassified([...keys].filter((key) => TELLING.test(address(key)))), []);
  });

  it("every handler that writes a visibility field is sensitive, or listed with a reason", () => {
    const missing: string[] = [];
    let seen = 0;
    for (const file of fs.readdirSync(new URL("../routes", import.meta.url)).filter((name) => name.endsWith(".ts"))) {
      const source = fs.readFileSync(new URL(`../routes/${file}`, import.meta.url), "utf8");
      const starts = [...source.matchAll(/outer\.(get|post|put|patch|delete)\(\s*["'`]([^"'`]+)["'`]/g)];
      starts.forEach((match, i) => {
        if (match[1] === "get" || match[1] === "delete") return;
        const body = source.slice(match.index, starts[i + 1]?.index);
        if (!/\b(patch|updates?)\.(visibility|audience|is_private|privacy_scope)\s*=|\b(insert|update|upsert)\(\{[^}]*\b(visibility|is_private|privacy_scope):/.test(body)) return;
        seen += 1;
        const key = `${match[1]!.toUpperCase()} ${match[2]}`;
        if (!strict.includes(key) && !ordinary.includes(key) && !WRITES_VISIBILITY[key]) missing.push(`${file}: ${key}`);
      });
    }
    assert.ok(seen >= 10, `only ${seen} handlers found: the scan is broken`);
    assert.deepEqual(missing, []);
  });

  it("every handler that can come to a position or a Safe Return is sensitive, or listed with a reason", () => {
    const { handlers, reached } = handlersReaching(["routes", "server"], new Set([...POSITIONS, ...SAFE_RETURN]), new Set(Object.keys(SHOWS_NOTHING)));
    assert.ok(handlers > 1900, `only ${handlers} handlers found: the scan is broken`);
    // CONTROL: straight, through two modules, through a registry of tools, and by a dynamic import.
    for (const key of ["GET /pulse/live", "GET /trips/:tripId/pulse", "POST /compass/ask", "DELETE /trips/:tripId/members/:userId"])
      assert.ok(reached.some((r) => r.key === key), `the scan does not see ${key}`);
    // The source gives a nested route by its own path; every address with that path must be classified.
    const at = (named: string) => all.filter((r) => r.named === named).map((r) => r.key);
    assert.deepEqual(reached.filter((r) => !at(r.key).length).map((r) => `${r.file}: ${r.key}`), [], "every handler is in the app");
    assert.deepEqual(reached.flatMap((r) => unclassified(at(r.key)).filter((key) => !REACHES[key]).map((key) => `${r.file}: ${key} (${r.via.join(" > ")})`)), []);
    const seen = new Set(reached.flatMap((r) => at(r.key)));
    assert.deepEqual(Object.keys(REACHES).filter((key) => !seen.has(key)), [], "no exception is stale");
  });

  /** Written down somewhere, with a reason or without one. */
  const decided = new Set([...strict, ...ordinary, ...Object.keys(WRITES_VISIBILITY), ...Object.keys(REACHES), ...recorded]);
  const undecided = (found: Iterable<string>) => [...new Set(found)].filter((key) => !key.startsWith("DELETE ") && !decided.has(key)).sort();
  const question = (missing: readonly string[]) => `${missing.length} route(s) nobody has decided about:\n\n`
    + missing.map((key) => `    ${JSON.stringify(key)},\n`).join("")
    + "\nDoes it show or change location, money, account, deletion or somebody's access? Then it belongs in lib/sensitiveRoutes.ts."
    + "\nIf not, copy the line to ORDINARY in this file, under a reason, or in its sorted place to test/fixtures/ordinaryRoutes.json.\n";

  it("every route of the running app is sensitive, ordinary with a reason, or recorded as ordinary", () => {
    assert.ok(running.length > 2000, `only ${running.length} routes found`);
    const missing = undecided(keys);
    assert.equal(missing.length, 0, question(missing));
  });

  it("the enumeration sees what is mounted in app.ts, nested, behind a function and outside /api (control)", () => {
    for (const key of ["POST /payments/webhooks/:endpoint", "GET /telegraph/diagnostics", "POST /trips/:tripId/leave", "GET /rent-a-buddy/products/insights",
      "POST /trips/:tripId/plan/whole-trails/:request/fare-payments", "GET /media/:assetId/dubbing/audio", "GET (site) /u/:username"]) assert.ok(keys.has(key), key);
    assert.ok(hidden.length > 0 && hidden.length < 20, `${hidden.length} routes only in the source`);
  });

  it("a new route fails with the line to add and the question to answer (control)", () => {
    const nested = Router().get("/new-thing", () => {}).delete("/new-thing", () => {});
    const invented = Router().use("/api", Router().use("/trips/:tripId/nested", nested));
    const missing = undecided(appRoutes({ router: invented }).map((r) => r.key));
    assert.deepEqual(missing, ["GET /trips/:tripId/nested/new-thing"], "a DELETE is decided by rule");
    assert.match(question(missing), /\n {4}"GET \/trips\/:tripId\/nested\/new-thing",\n[^]*location, money, account, deletion or somebody's access\?/);
  });

  it("the recorded list is sorted, has no route that is gone, and none that is decided elsewhere", () => {
    assert.deepEqual(recorded, [...new Set(recorded)].sort());
    assert.deepEqual(recorded.filter((key) => !keys.has(key)), []);
    assert.deepEqual(recorded.filter((key) => key.startsWith("DELETE ") || strict.includes(key) || ordinary.includes(key) || WRITES_VISIBILITY[key] || REACHES[key]), []);
  });

  it("no entry is stale, doubled, or without a reason", () => {
    assert.deepEqual([...strict, ...ordinary, ...Object.keys(WRITES_VISIBILITY)].filter((key) => !keys.has(key)), []);
    assert.equal(new Set([...strict, ...ordinary]).size, strict.length + ordinary.length);
    for (const [reason] of ORDINARY) assert.ok(reason.length > 10);
    assert.deepEqual(strict.filter((key) => key.startsWith("DELETE ")), [], "DELETE is sensitive by rule");
  });

  it("a route of a nested router is never matched by its relative path: another router could have the same one", () => {
    const relative = all.filter((r) => r.relative);
    assert.ok(relative.length > 0);
    assert.deepEqual(strict.filter((key) => relative.some((r) => r.named === key || r.key === key)), [], "neither the path nor the address of a nested route can be a row");
  });

  it("the nets catch an invented route (control)", () => {
    const invented = Router();
    invented.post("/x/live-share", () => {});
    invented.get("/x/safety", () => {});
    assert.deepEqual(unclassified(routesOf(invented).map((r) => r.key)), ["POST /x/live-share", "GET /x/safety"]);
    assert.ok(["/x/live-share", "/x/safety", "/trips/:tripId/leave"].every((path) => TELLING.test(path)));
  });
});

describe("isSensitiveRoute", () => {
  const ask = (method: string, path: unknown, body?: unknown) => isSensitiveRoute({ method, body, ...(path === undefined ? {} : { route: { path } }) });
  it("HEAD follows GET, one of several paths is enough, and nothing matches without a route", () => {
    assert.equal(ask("HEAD", "/payments/me/entries"), true);
    assert.equal(ask("GET", ["/x", "/payments/me/entries"]), true);
    assert.equal(ask("GET", undefined), false);
    assert.equal(ask("GET", "constructor"), false);
    assert.equal(isSensitiveRoute(undefined), false);
  });
  it("every DELETE is sensitive, also one nobody listed", () => assert.equal(ask("DELETE", "/something/new"), true));
  it("a call for help is ordinary, the other messages of the same route are not", () => {
    assert.equal(ask("POST", "/threads/:threadId/typed-messages", { kind: "SAFETY" }), false);
    assert.equal(ask("POST", "/threads/:threadId/typed-messages", { kind: "LOCATION" }), true);
    assert.equal(ask("POST", "/telegraph/commands", { type: "SET_COORDINATION_STATUS" }), false);
    assert.equal(ask("POST", "/telegraph/commands", { type: "SHARE_LOCATION" }), true);
    assert.equal(ask("POST", "/me/safe-return/sessions", { kind: "SAFETY" }), true);
  });
});

describe("D32-1 — signing out takes effect on the next request", () => {
  const USER = "11111111-1111-4111-8111-111111111111";
  const token = `x.${Buffer.from(JSON.stringify({ sub: USER, exp: Math.floor(Date.now() / 1000) + 3600 })).toString("base64url")}.x`;
  const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
  let signedIn = true, asked = 0;
  const client: any = {
    auth: { getUser: async () => { asked += 1; return signedIn ? { data: { user: { id: USER, app_metadata: {} } }, error: null }
      : { data: { user: null }, error: { name: "AuthApiError", message: "Session not found", status: 403, code: "session_not_found" } }; } },
    // Every feature is on and no stop is engaged: some routes ask that before the sign-in.
    from: () => { let flag = ""; const q: any = new Proxy({}, { get: (_t, name) => name === "then"
      ? (done: any) => done({ data: null, error: null })
      : name === "maybeSingle" || name === "single"
        ? async () => ({ data: { id: USER, account_status: "active", user_account_states: [], enabled: !/disable|stop|kill/.test(flag) }, error: null })
        : (column: string, value: unknown) => { if (name === "eq" && column === "flag") flag = String(value); return q; } }); return q; },
    rpc: async () => ({ data: null, error: null }),
  };
  let api: RouterHarness;
  before(async () => { _markHotPathCacheableForTest(client); api = await startRouter(composedRouter); });
  after(async () => { _clearTestClient(); await api.close(); });

  /** Signed in and remembered on this instance, then signed out elsewhere. */
  async function afterSignOut(key: string, base = api.base) {
    const [method, path] = key.split(" ") as [string, string];
    signedIn = true; _setTestClient(client, true);
    assert.ok(await requireUser({ headers, method: "GET", log: { error() {} } } as any, {} as any));
    signedIn = false; asked = 0;
    const url = path.replace(/\{[^}]*\}/g, "").replace(/:\w+/g, "22222222-2222-4222-8222-222222222222");
    const upload = path.endsWith("/upload") ? { "content-type": "image/png" } : {}; // these read the raw body before the sign-in
    const reply = await fetch(base + url, { method, headers: { ...headers, ...upload }, ...(method === "GET" ? {} : { body: "{}" }), signal: AbortSignal.timeout(2000) })
      .then(async (r) => { await r.text(); return r.status; }, () => 0); // 0: no answer
    return { status: reply, asked };
  }

  /** These two never reach an account here. Anything else that does not ask is a hole. */
  const NO_ACCOUNT: Readonly<Record<string, number>> = {
    "DELETE /media/file/session": 403, // clears this browser's media cookie, for a request of our own origin only
    "POST /v1/sensing/session": 503, // refuses before any identity while no sensing key is configured
    "POST /media/:assetId/dubbing": 503, // refuses before any identity while no engine is configured; with one: the next case
  };

  it("every sensitive route and every DELETE refuses", async () => {
    const wrong: string[] = [];
    const checked = [...strict, ...all.filter((r) => !r.relative && r.key.startsWith("DELETE ")).map((r) => r.key)];
    for (const key of checked) {
      const got = await afterSignOut(key);
      if (NO_ACCOUNT[key] ? got.status !== NO_ACCOUNT[key] : got.status !== 401 || got.asked < 1) wrong.push(`${key}: ${got.status}, asked ${got.asked}`);
    }
    assert.ok(checked.length > 480, String(checked.length));
    assert.deepEqual(wrong, []);
  });

  it("the consent to dubbing refuses too, once an engine is configured", async () => {
    const authenticate = async (req: any, res: any) => (await requireUser(req, res))?.user.id ?? null;
    const dubbing = await startRouter(createMediaDubbingRouter({ enabled: async () => true, authenticate } as any));
    try {
      assert.deepEqual(await afterSignOut("POST /media/:assetId/dubbing", dubbing.base), { status: 401, asked: 1 });
      assert.equal((await afterSignOut("GET /media/:assetId/dubbing", dubbing.base)).asked, 0, "reading the state stays ordinary");
    } finally { await dubbing.close(); }
  });

  it("every route that asks by itself refuses", async () => {
    const wrong: string[] = [];
    for (const key of ASKS_ITSELF) {
      const got = await afterSignOut(key);
      if (got.status !== 401 || got.asked < 1) wrong.push(`${key}: ${got.status}, asked ${got.asked}`);
    }
    assert.deepEqual(wrong, []);
  });

  it("CONTROL: an ordinary route still answers from memory within its 30 seconds", async () => {
    const got = await afterSignOut("GET /me/blocks");
    assert.equal(got.asked, 0);
    assert.notEqual(got.status, 401);
  });
});
