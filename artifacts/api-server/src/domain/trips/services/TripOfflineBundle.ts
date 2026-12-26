/**
 * Trips spec §18.1 — the signed / versioned offline bundle (census-trips
 * TR334; §18.1's "stale / live-unavailable must be visible", TR342, on the
 * wire).
 *
 * "The mobile client stores a signed/versioned offline bundle containing
 * next commitments, active plan, selected route, meeting points, critical
 * addresses, cached map tiles where permitted, and the most recent
 * certified context."
 *
 * WHAT THIS FILE IS. The bundle's shape, its canonical bytes, the HMAC over
 * them, the verification, and the staleness rule. The route assembles the
 * contents from the tables it can read and signs with the server's secret;
 * the client stores what it is given and hands it back on reconnect, when
 * the same rule says whether it is still believable.
 *
 *   versioned   `bundleSchemaVersion` (this file's) and `sourceTripVersion`
 *               (the aggregate version the contents were read at, §18.4).
 *   signed      HMAC-SHA256 over the canonical JSON of everything but the
 *               signature, keyed by TRIP_OFFLINE_BUNDLE_SECRET (SESSION_SECRET
 *               as the fallback the tree's other HMACs use). A bundle a
 *               client edited — a moved commitment, a changed address — fails
 *               verification and is treated as no bundle at all.
 *   stale       past `expiresAt`, or `sourceTripVersion` behind the trip's
 *               current version: TRIP_OFFLINE_BUNDLE_STALE, stated with which.
 *               Stale is not invalid — a stale bundle is still the last
 *               certified context — but a renderer must say so (§18.1).
 *
 * What it does NOT carry, stated: the selected route (§19 route chains are
 * route_plans, a separate system — TR437), cached map tiles (a client
 * permission the server does not hold), and stored meeting points (§14.3
 * computes them on demand). Each is an empty, named field rather than an
 * omission a renderer would read as "none".
 *
 * PURE.
 */
import { createHmac, timingSafeEqual } from "node:crypto"; import { canBegin, nextShown, type ItemTime } from "./PlanItemTime.js"; import { layoversAmong } from "../policies/layoverInPlan.js"; import { currentLayover, type StoredPlanRow } from "./TripOperationalPhase.js";

export const OFFLINE_BUNDLE_SCHEMA_VERSION = 1;
export const OFFLINE_BUNDLE_TTL_MS = 24 * 60 * 60 * 1000;
const SIGNING_CONTEXT = "trip-offline-bundle/v1";

export interface BundleCommitment {
  id: string; type: string; title: string | null;
  startsAt: string | null; requiredArrivalAt: string | null; placeName: string | null;
}
export interface BundlePlan {
  id: string; title: string; status: string; dayDate: string | null;
  startsAt: string | null; endsAt: string | null; locationName: string | null; /** Beside somebody else's private plan alone: may the viewer finish it or clear it away (mayChangeOthersPlans)? */ mayChange?: boolean;
}
export interface BundleAddress {
  /** "reservation" | "commitment" | "plan" */
  kind: string; id: string; title: string; address: string; at: string | null;
}

/** §18.1 "selected route" — §62's route chain, the trip's own plan in order (census-trips TR337). */
export interface BundleRouteStop { planItemId: string; title: string | null; startsAt: string | null; endsAt: string | null; locationName: string | null }
export interface BundleRouteHop {
  from: string; to: string; departAt: string | null;
  /** The free-flow LOWER BOUND and the bound under the departure assumption (§60), minutes; null: unknown. */
  boundMinutes: number | null; expectedMinutes: number | null; unknownReason: string | null;
  arrivalAtBound: string | null; expectedArrivalAt: string | null; band: string | null;
}
export interface BundleRoute {
  /** The §21.2 decision the chain was read as; explain it at GET /trips/:id/decisions/:decisionId/explain. */
  decisionId: string;
  stops: BundleRouteStop[]; hops: BundleRouteHop[]; partySize: number;
  unplaced: Array<{ planItemId: string; reason: string }>;
  disclosure: string;
}
/** §18.1 "the most recent certified context" — the §7.3 windows as the engine last certified them (census-trips TR341). */
export interface BundleFreeWindow {
  id: string; beginsAt: string; endsAt: string; durationMinutes: number;
  /** §7.3: HIGH confidence with no unknown term — never true on this tree, routed or not: a Routes API answer is MEDIUM (census-trips §82). */
  certified: boolean; confidence: string; participants: string[];
  afterCommitmentId: string | null; beforeCommitmentId: string | null; reservedMinutes: number | null;
}

export interface TripOfflineBundle {
  /** Signed audience. Historical copies may predate this binding. */
  viewerId?: string;
  bundleSchemaVersion: number;
  tripId: string;
  /** §18.4: the aggregate version the contents were read at. */
  sourceTripVersion: number;
  generatedAt: string;
  expiresAt: string;
  contents: {
    nextCommitments: BundleCommitment[];
    /** The layover this person is in, else the in-progress plan, else the next confirmed one, else null. Never somebody else's layover. */
    activePlan: BundlePlan | null;
    plans: BundlePlan[];
    /** §62's route chain when the operational gate is on and the chain could be read; else null, and `notCarried.selectedRoute` says why. */
    selectedRoute: BundleRoute | null;
    /** §10.4 / §18.1 (2794): the open meeting checkpoints, so a crew can still regroup offline. */
    meetingPoints: BundleMeetingPoint[];
    criticalAddresses: BundleAddress[];
    certifiedContext: {
      sourceTripVersion: number; certifiedAt: string; reading: string;
      /** The §7.3 windows as last certified, with the §21.2 decision they were read as; null when not read, and `windowsReading` says why. */
      freeWindows: BundleFreeWindow[] | null; windowsDecisionId: string | null; windowsReading: string;
    };
  };
  /** What the bundle does not carry, named. */
  notCarried: { selectedRoute: string; meetingPoints: string; mapTiles: string; /** Only when it could not be read what of the plan was shared with this viewer: the copy is not complete. */ plans?: string; /** The same of the bookings. */ reservations?: string; /** There are bookings that this viewer is not shown; refreshing adds none. */ moreReservations?: string };
}

export interface SignedTripOfflineBundle {
  bundle: TripOfflineBundle;
  /** hex HMAC-SHA256 over canonicalBundleJson(bundle). */
  signature: string;
  algorithm: "hmac-sha256";
}

/** Sorted-key JSON, so the same bundle always has the same bytes. */
export function canonicalBundleJson(value: unknown): string {
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") {
      const o = v as Record<string, unknown>;
      return Object.fromEntries(Object.keys(o).sort().map((k) => [k, walk(o[k])]));
    }
    return v;
  };
  return JSON.stringify(walk(value));
}

export function bundleSigningSecret(env: NodeJS.ProcessEnv = process.env): string | null {
  const s = env.TRIP_OFFLINE_BUNDLE_SECRET ?? env.SESSION_SECRET;
  return typeof s === "string" && s.length >= 16 ? s : null;
}

export function signOfflineBundle(bundle: TripOfflineBundle, secret: string): SignedTripOfflineBundle {
  const signature = createHmac("sha256", secret).update(`${SIGNING_CONTEXT}|${canonicalBundleJson(bundle)}`).digest("hex");
  return { bundle, signature, algorithm: "hmac-sha256" };
}

/** Constant-time; false for a malformed signature rather than a throw. */
export function verifyOfflineBundle(bundle: TripOfflineBundle, signature: unknown, secret: string): boolean {
  if (typeof signature !== "string" || !/^[0-9a-f]{64}$/.test(signature)) return false;
  const expected = signOfflineBundle(bundle, secret).signature;
  return timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(signature, "hex"));
}

export interface BundleStaleness {
  stale: boolean;
  reasonCode: "TRIP_OFFLINE_BUNDLE_STALE" | null;
  /** "expired" | "version_behind" | null */
  because: "expired" | "version_behind" | null;
  detail: string;
}

export function bundleStaleness(
  bundle: Pick<TripOfflineBundle, "sourceTripVersion" | "generatedAt" | "expiresAt">,
  now: number,
  currentTripVersion: number | null,
): BundleStaleness {
  const expires = Date.parse(bundle.expiresAt);
  if (!Number.isFinite(expires) || now > expires) {
    return { stale: true, reasonCode: "TRIP_OFFLINE_BUNDLE_STALE", because: "expired", detail: `the bundle expired at ${bundle.expiresAt}; it is the last certified context, not the current one` };
  }
  if (currentTripVersion !== null && bundle.sourceTripVersion < currentTripVersion) {
    return { stale: true, reasonCode: "TRIP_OFFLINE_BUNDLE_STALE", because: "version_behind", detail: `the bundle was read at trip version ${bundle.sourceTripVersion} and the trip is at ${currentTripVersion}; something changed while the client was away` };
  }
  return { stale: false, reasonCode: null, because: null, detail: `the bundle is current: read at version ${bundle.sourceTripVersion}, valid until ${bundle.expiresAt}` };
}

export interface BundleInputs {
  tripId: string;
  sourceTripVersion: number;
  commitments: readonly BundleCommitment[];
  plans: readonly BundlePlan[]; /** What was shared with the viewer could not all be read. */ plansUnread?: boolean;
  reservations: ReadonlyArray<{ id: string; title: string; locationName: string | null; startsAt: string | null }>; /** Bookings of others that are left out (openBookings). */ bookingsNotShown?: "more" | "unchecked" | null; /** What the hours of the plans mean, by id. It chooses what is next and is not in the bundle. */ planTimes?: ReadonlyMap<string, ItemTime>; /** For whom the copy is, and the plan as stored: whose a layover is (policies/layoverInPlan.ts) `plans` no longer say. Neither is in the bundle. */ viewerId?: string; storedPlans?: readonly StoredPlanRow[];
  /** 2794: open meeting checkpoints, read under the operational gate; omitted when the gate is off. */
  meetingPoints?: readonly BundleMeetingPoint[];
  /** §62's route chain, read under the operational gate; null with `routeReading` saying why when not. */
  selectedRoute?: BundleRoute | null;
  routeReading?: string;
  /** The §7.3 windows, read under the operational gate; null with `windowsReading` saying why when not. */
  freeWindows?: readonly BundleFreeWindow[] | null;
  windowsDecisionId?: string | null;
  windowsReading?: string;
}

export interface BundleMeetingPoint {
  id: string;
  label: string;
  lat: number;
  lng: number;
  meetAt: string | null;
  purpose: "regroup" | "planned" | "safety";
  /** The viewer's own arrival state at this checkpoint, when they are expected. */
  myArrivalState: string | null;
}

export function buildOfflineBundle(input: BundleInputs, now: number, ttlMs: number = OFFLINE_BUNDLE_TTL_MS): TripOfflineBundle {
  const nowIso = new Date(now).toISOString();
  const ms = (s: string | null) => (s ? Date.parse(s) : NaN);
  const upcoming = (s: string | null) => Number.isFinite(ms(s)) && ms(s) >= now;
  const nextCommitments = [...input.commitments]
    .filter((c) => upcoming(c.requiredArrivalAt ?? c.startsAt))
    .sort((a, b) => ms(a.requiredArrivalAt ?? a.startsAt) - ms(b.requiredArrivalAt ?? b.startsAt))
    .slice(0, 10);
  const plans = [...input.plans].filter((p) => p.status !== "cancelled");
  const stored = input.storedPlans ?? [], viewer = input.viewerId ?? "", layovers = layoversAmong(stored, viewer), layover = currentLayover(stored, viewer, now); const timed = plans.map((plan) => ({ plan, starts_at: plan.startsAt, plan_time: layovers.has(plan.id) ? undefined : input.planTimes?.get(plan.id) })); // the times of a layover are true instants, as stored
  const inProgress = plans.find((p) => p.id === layover?.id) ?? plans.find((p) => p.status === "in_progress" && !layovers.has(p.id)) ?? null;
  // By the exact start where that is known, else by the shown hour. A layover that is somebody else's, or over, is not what comes next.
  const nextConfirmed = nextShown(timed.filter(({ plan }) => plan.status === "confirmed" && layovers.get(plan.id) !== false), now)?.plan ?? null;
  const criticalAddresses: BundleAddress[] = [
    ...input.reservations.filter((r) => r.locationName).map((r) => ({ kind: "reservation", id: r.id, title: r.title, address: r.locationName as string, at: r.startsAt })),
    ...nextCommitments.filter((c) => c.placeName).map((c) => ({ kind: "commitment", id: c.id, title: c.title ?? c.type, address: c.placeName as string, at: c.requiredArrivalAt ?? c.startsAt })),
    ...timed.filter((t) => t.plan.locationName && layovers.get(t.plan.id) !== false && (canBegin(t)?.latest ?? -Infinity) >= now).map(({ plan: p }) => ({ kind: "plan", id: p.id, title: p.title, address: p.locationName as string, at: p.startsAt })),
  ];
  return {
    bundleSchemaVersion: OFFLINE_BUNDLE_SCHEMA_VERSION,
    tripId: input.tripId,
    sourceTripVersion: input.sourceTripVersion,
    generatedAt: nowIso,
    expiresAt: new Date(now + ttlMs).toISOString(),
    contents: {
      nextCommitments,
      activePlan: inProgress ?? nextConfirmed,
      plans,
      selectedRoute: input.selectedRoute ?? null,
      meetingPoints: [...(input.meetingPoints ?? [])],
      criticalAddresses,
      certifiedContext: {
        sourceTripVersion: input.sourceTripVersion, certifiedAt: nowIso,
        reading: `read at trip version ${input.sourceTripVersion} on ${nowIso}; stale after ${new Date(now + ttlMs).toISOString()} or once the trip moves past that version`,
        freeWindows: input.freeWindows ? [...input.freeWindows] : null,
        windowsDecisionId: input.windowsDecisionId ?? null,
        windowsReading: input.freeWindows
          ? `${input.freeWindows.length} §7.3 window(s) as the engine certified them at version ${input.sourceTripVersion}; ${input.freeWindows.filter((w) => w.certified).length} certified (HIGH confidence, no unknown term)${input.windowsReading ? `; ${input.windowsReading}` : ""}`
          : (input.windowsReading ?? "not read"),
      },
    },
    notCarried: {
      selectedRoute: input.selectedRoute
        ? `carried: §62's route chain — ${input.selectedRoute.stops.length} placed plan item(s) in order and ${input.selectedRoute.hops.length} hop(s) with the travel bound and the departure assumption between them; a route_plans row is not a trip's route (TR437)`
        : (input.routeReading ?? "not read"),
      meetingPoints: (input.meetingPoints ?? []).length > 0
        ? "carried: the open meeting checkpoints (2794); §14.3 candidates not yet agreed are computed on demand and are not"
        : "no open meeting checkpoint that you are told of (2794); §14.3 computes candidates on demand and none is stored until the crew agrees one",
      mapTiles: "a client permission the server does not hold", ...(input.plansUnread ? { plans: "what was shared with you could not all be checked, so a plan may be missing or be shown only as \"Private plan\"" } : {}),
      ...(input.bookingsNotShown === "unchecked" ? { reservations: "the bookings of the others could not be checked, so an address may be missing" } : input.bookingsNotShown ? { moreReservations: "There are more bookings on this trip that are not shown to you." } : {}),
    },
  };
}
