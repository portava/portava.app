import { mayShowCollectedStamps } from "../passport/PassportPrivacyGuard.js";
import { readSharedPostSource } from "../sharedPostSource.js";
import { postMediaStorageRef } from "../../lib/media/postMediaModerationHold.js";
import { decodeObjectReference } from "./objectReference.js"; import { meetupEntry, readMeetupTripPeople } from "../../lib/meetupTripAccess.js";
/**
 * Telegraph §5 — the one share contract, §5.3's revocation, and §606's sixth
 * capability (search behaviour, see `TelegraphShareable` below).
 *
 * Spec:
 *   §5    "All eligible Portava content should be shareable into Telegraph
 *          through one consistent share contract", over five object families
 *          (Social / Travel / Places / Services / Media).
 *   §5.1  interface TelegraphShareable {
 *            getSharePreview(viewerId): Promise<TelegraphShareProjection>
 *            getCurrentState(viewerId): Promise<TelegraphObjectState>
 *            getAvailableActions(viewerId, conversationId): Promise<TelegraphAction[]>
 *            getDeepLink(): string
 *          }
 *   §5.2  the four-layer model: message content / source object / SHARE
 *          PROJECTION (what the recipient is CURRENTLY authorized to see) /
 *          derived enrichment.
 *   §5.3  "If the source becomes deleted, private or unauthorized, the
 *          Telegraph reference must degrade to an unavailable state. Telegraph
 *          is never a backdoor into revoked source content."
 *
 * ── THE DEFECT THIS CLOSES ──────────────────────────────────────────────────
 * Shared cards were FROZEN SNAPSHOTS. `components/DiscoveryCardMessage.tsx`
 * parses the JSON the sender serialised at send time and renders it, with no
 * refetch and no authorization call; `components/PostCardMessage.tsx` has no
 * fetch at all. A place made private, or a post deleted, after sharing still
 * rendered in full inside the thread forever — §5.3 violated, not merely
 * absent (census T46 / T359).
 *
 * The layer that was missing is §5.2's THIRD one. A share projection is not
 * what the sender saw; it is what THIS viewer is authorized to see, NOW. So it
 * is computed per (viewer, object) on every read, and the answer is allowed to
 * be "unavailable".
 *
 * ── FAIL CLOSED, ALWAYS ─────────────────────────────────────────────────────
 * supabase-js resolves on a database error rather than throwing, so an
 * unchecked read turns "we could not tell" into "no such row" — and on this
 * path the permissive reading is the dangerous one. Every read below binds and
 * reads `error`, and an unreadable source resolves to `unavailable` with
 * reason `unknown`. A viewer seeing "unavailable" for a moment is a worse UI
 * and a correct one; the alternative is a backdoor.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { readCanonicalPlaceVisibility } from "../../lib/places/placeGovernance.js";
import { mayDiscloseGemIdentity } from "../hiddenGems/HiddenGemPrivacyGuard.js"; import { gemWithdrawn } from "../hiddenGems/gemWithdrawal.js";
import { canReadMemory } from "../memory/memoryReadPolicy.js"; import { loadAudienceCeilings, rowAtNonOwnerRung } from "../memory/memoryVisibilityPolicies.js"; import { readMemoryPrecisionGate, precisionColumnSelectable, precisionClampApplies } from "../../lib/memoryPrecisionGate.js"; import { memoryPlaceLabelsForNonOwner } from "../../lib/memoryLocationPrecision.js"; // §10 on the Memory card (lane R, 2026-10-07); on this line so no cited line moves
import { sequenceStateEnabled, applySequenceWindow, withinSequenceWindow } from "./sequenceState.js";
import { applyHistoryWindow, historyBoundEnabled, visibleFromOf } from "../groupChatHistoryBound.js"; import { bookingStartText } from "../../server/trips/planItemTimes.js"; import { isUnsettledBooking } from "../../server/trips/bookingAnswer.js"; import { closedToVisitors } from "../../domain/trips/invariants/tripStatus.js"; // the hour without a zone it does not have
import { decideHighlightViewAccess } from "../../routes/highlights.js";
import { checkEventEligibility } from "../../routes/events.js"; import { readEventViewAccess } from "../../lib/eventViewAccess.js"; import { withoutBlockedSeats } from "../../lib/circleSeat.js"; import { eventStartText, writtenText } from "../../lib/eventStartText.js";
import { isFlagEnabled } from "../../lib/featureFlags.js"; import { storageImageOrNull } from "./messageTreeImages.js"; // census-telegraph T446 (B58 TM-1): on this line so no cited line moves
import { absenceDisclosure } from "../../lib/privacy/absenceDisclosure.js"; import { actionsWhileLive } from "./actionLiveness.js"; // census-telegraph T320/T411; on this line so no cited line moves
import { nameVisibilitySet, presentedName, resolveHandle } from "../../lib/publicIdentity.js"; import { readPairDirections } from "../../lib/exclusionSet.js"; // census-telegraph T220; on this line so no cited line moves
import { resolveAccountRestriction } from "../../lib/accountStateGate.js"; import { readStampPresenceView, type StampPresenceRow } from "../passport/stampPresenceView.js"; // census-highlights-memories H4: the STAMP card's place
import {
  readProjectionInputs,
  publicProjectionVerdict,
} from "../highlights/highlightPublicProjection.js";
import {
  readProjectionPolicies,
  resolveLocationDisclosure,
  type ProjectionPolicyRead,
} from "../highlights/highlightProjectionPolicy.js";
import {
  type TelegraphAction,
  type TelegraphObjectType,
  isTelegraphObjectType,
  msgTypeOf,
} from "./vocabulary.js";
import {
  searchBehaviourFor,
  type TelegraphSearchBehaviour,
} from "../../domain/telegraph/contracts/conversationSearch.js";

// ── §5.1 contract ────────────────────────────────────────────────────────────

/** What the recipient is currently allowed to SEE. Never the raw source row. */
export interface TelegraphShareProjection {
  objectType: TelegraphObjectType;
  objectId: string;
  title: string;
  subtitle: string | null;
  imageUrl: string | null;
  media?: { type: "image" | "video"; uri: string; thumbnailUri: string | null }[];
  /**
   * §5.2 — the projection is versioned, so a client can tell a re-resolution
   * apart from the snapshot it replaced. It is the source's own updated_at
   * where the source has one.
   */
  projectionVersion: string | null;
  deepLink: string; /** census-telegraph T265 (wave 5): PLACE only — Discovery's own live intelligence for this place, exactly as Discovery would serve it, and ABSENT whenever Discovery would serve none (its flags off). See placeLiveIntelligence at the file foot. */ liveIntelligence?: PlaceLiveIntelligence;
}

export type UnavailableReason = "deleted" | "private" | "unauthorized" | "not_found" | "unknown";

/** §5.1 `getCurrentState` — the live state of the SOURCE, for this viewer. */
export interface TelegraphObjectState {
  available: boolean;
  /** The source's own status word when available ("active", "published", …). */
  status: string;
  /** Why not, when not. Never null while `available` is false. */
  reason: UnavailableReason | null;
}

/**
 * §5.1, verbatim — plus §606's sixth capability.
 *
 * §606: "Every shareable Portava domain registers preview, authorization,
 * current state, actions, SEARCH BEHAVIOR, and revocation through a Telegraph
 * content capability contract." The first five have been here since this file
 * existed. Search behaviour was registered somewhere else entirely — a map in
 * `domain/telegraph/contracts/conversationSearch.ts` keyed by message subtype
 * rather than by object family — so registering a loader here did NOT register
 * a domain's search behaviour, and no check could see the difference.
 * `getSearchBehaviour` closes that: the sixth capability now answers from the
 * same contract as the other five, and returns `null` rather than a guess for a
 * family that registers none. census-discovery A20.
 */
export interface TelegraphShareable {
  getSharePreview(viewerId: string): Promise<TelegraphShareProjection | null>;
  getCurrentState(viewerId: string): Promise<TelegraphObjectState>;
  getAvailableActions(viewerId: string, conversationId: string): Promise<TelegraphAction[]>;
  getDeepLink(): string;
  getSearchBehaviour(): TelegraphSearchBehaviour | null;
}

const UNAVAILABLE = (reason: UnavailableReason): TelegraphObjectState => ({
  available: false,
  status: reason,
  reason,
});

const AVAILABLE = (status: string): TelegraphObjectState => ({
  available: true,
  status,
  reason: null,
});

// ── deep links ───────────────────────────────────────────────────────────────

/**
 * §5.1 `getDeepLink`. These are the client's real Expo Router paths —
 * `travel-buddy-standalone/app/post/[id].tsx`, `app/trip/[id].tsx`,
 * `app/event/[id].tsx`, `app/place/[id].tsx`, `app/gems/[id].tsx`,
 * `app/memory/[id].tsx`, `app/meetup/[id].tsx`, `app/u/[username].tsx` — so a
 * link that resolves here resolves in the app.
 */
export function deepLinkFor(objectType: TelegraphObjectType, objectId: string): string {
  switch (objectType) {
    case "POST":
      return `/post/${objectId}`;
    case "TRIP":
    case "TRIP_STAGE":
      return `/trip/${objectId}`;
    case "EVENT":
      return `/event/${objectId}`;
    case "MEETUP":
    case "PLAN":
      return `/meetup/${objectId}`;
    case "PLACE":
    case "MAP_PIN":
    case "MEETUP_POINT":
      return `/place/${objectId}`;
    case "HIDDEN_GEM":
      return `/gems/${objectId}`;
    case "MEMORY":
    case "MEMORY_NOTE":
      return `/memory/${objectId}`;
    case "PROFILE":
      return `/u/${objectId}`;
    case "BOOKING":
      return `/(rent-a-buddy)/booking/${objectId}`;
    case "STAMP":
      return `/stamp/${objectId}`;
    case "ROUTE":
      return `/route/${objectId}`;
    case "LAYOVER_PLAN":
      return `/layover/${objectId}`;
    case "MEDIA":
      return `/media-viewer/${objectId}`;
    default:
      return `/`;
  }
}

/**
 * The families whose deep link is the app's ROOT because the client has no
 * screen that takes one — read off `travel-buddy-standalone/app/`, not guessed.
 *
 * This exists so the `default:` arm above is a DECLARED absence instead of a
 * silent one. A family that is shareable and has nowhere to open is a real and
 * acceptable state — the projection, the live state, the actions and the
 * revocation all still work, which is what §5 asks for — but it is not a state
 * anybody should reach by accident. The contract test walks every shareable
 * family and requires that the set of families answering `/` is EXACTLY this
 * one, so adding a loader without a screen fails loudly, and adding the screen
 * without deleting the entry fails too.
 */
export const FAMILIES_WITH_NO_CLIENT_SCREEN: readonly TelegraphObjectType[] = [
  "HIGHLIGHT",
  "NEIGHBORHOOD",
  "RESERVATION",
  // BUDDY_SERVICE used to answer `/(rent-a-buddy)/booking/${id}`, which was a
  // real screen for the wrong object: that route takes a BOOKING id and
  // `app/(rent-a-buddy)/buddy/[id].tsx` takes a BUDDY id. A `buddy_services.id`
  // opens neither. The honest answer is the root and a declared absence.
  "BUDDY_SERVICE",
];

/** §5.1 `getAvailableActions`, drawn from §8.1's fourteen. */
export function shareActionsFor(objectType: TelegraphObjectType): TelegraphAction[] {
  switch (objectType) {
    case "PLACE":
    case "HIDDEN_GEM":
    case "MAP_PIN":
    case "NEIGHBORHOOD":
    case "MEETUP_POINT":
      return ["ADD_TO_TRIP", "CREATE_PLAN", "MEET_HERE", "SHARE_PLACE", "DO_THIS_NOW"];
    case "TRIP":
    case "TRIP_STAGE":
      return ["ADD_TO_TRIP", "CREATE_PLAN"];
    case "EVENT":
      return ["JOIN_PLAN", "LEAVE_PLAN", "MEET_HERE"];
    case "MEETUP":
    case "PLAN":
      return ["JOIN_PLAN", "LEAVE_PLAN", "VOTE", "MEET_HERE"];
    case "ROUTE":
      return ["SHARE_ROUTE", "ADD_TO_TRIP"];
    case "BOOKING":
    case "BUDDY_SERVICE":
      return ["MEET_HERE", "SHARE_LOCATION", "CHECK_IN_SAFE"];
    default:
      return [];
  }
}

// ── the registry ─────────────────────────────────────────────────────────────

type Row = Record<string, any>;

interface Loaded {
  /** Internal only. Never include the Gem's canonical location in a card. */
  linkedPlaceId?: string;
  state: TelegraphObjectState;
  projection: TelegraphShareProjection | null;
}

/** What a loader may log through. `req.log` (pino-http) satisfies it. */
export interface ShareLog {
  error: (obj: unknown, msg: string) => void;
}

/**
 * What a loader knows besides the object: where to log, and WHICH THREAD the
 * card is being resolved for. The thread is what D-LAYOVER-SHARE-CREW keys on
 * (see `loadLayoverPlan`); a caller that resolves outside a thread passes none,
 * and a loader that needs one refuses.
 */
export interface ShareLoadContext {
  log?: ShareLog;
  conversationId?: string | null;
}

type Loader = (
  client: SupabaseClient,
  objectId: string,
  viewerId: string,
  ctx: ShareLoadContext,
) => Promise<Loaded>;

/**
 * A block between the viewer and an object's owner, in EITHER direction.
 *
 * Lane R wave-1 delta verification, N1 (2026-10-06): `loadStamp`, `loadEvent`
 * and `loadMedia` read no `blocks` at all and `loadProfile` read one direction,
 * while the object's own read route refuses a block either way —
 * `GET /stamps/:stampId` (isBlocked), `GET /events/:id` (isBlocked, "blocking
 * overrides all other relationships"), `GET /users/:userId` (both directions),
 * `GET /trips/:tripId` (canViewTrip, block first) and the media byte gate
 * (lib/mediaAccess.ts "Blocks, both directions, fail-closed"). A share card is
 * a read of the object, so it takes the same rule.
 *
 * READ FIRST (lane R wave-1 verification of 951bf963a, R1): every loader that
 * takes a block reads it straight after the row is found and BEFORE any state
 * check, as `loadTrip` always did. Read after them, the card's `reason` told a
 * blocked viewer whether the object was live, private or gone — the object's
 * own route answers not_found to them for all of those.
 *
 * Two reads with `.eq` pairs, not one `.or()`: the answer must tell "blocked"
 * from "could not read", which `isBlockedBetween` folds together, and an
 * unreadable `blocks` is `unknown` on this path, never "not blocked". A row
 * with no owner names nobody to be blocked by.
 */
type BlockRead = "clear" | "blocked" | "unreadable";

async function readBlockBetween(client: SupabaseClient, viewerId: string, ownerId: unknown): Promise<BlockRead> {
  if (typeof ownerId !== "string" || ownerId.length === 0 || ownerId === viewerId) return "clear";
  // census-telegraph T220: the shared pair reader issues exactly the two reads this
  // made — `.select("blocker_id").eq().eq().limit(1)`, owner→viewer then viewer→owner —
  // so services/telegraph/coalescedReads.ts still folds every card's pair into ONE
  // `.in().in()` query (T448), and it answers EVERY failure (a returned error, a thrown
  // read, an answer that is not a row list) as unreadable: `unknown` here, never clear.
  const pair = await readPairDirections(client, ownerId, viewerId);
  return !pair.ok ? "unreadable" : pair.aBlockedB || pair.bBlockedA ? "blocked" : "clear";
}

function refusedByBlock(b: Exclude<BlockRead, "clear">): Loaded {
  return { state: UNAVAILABLE(b === "blocked" ? "unauthorized" : "unknown"), projection: null };
}

function proj(
  objectType: TelegraphObjectType,
  objectId: string,
  title: string,
  subtitle: string | null,
  imageUrl: string | null,
  version: string | null,
): TelegraphShareProjection {
  return {
    objectType,
    objectId,
    title,
    subtitle,
    imageUrl: storageImageOrNull(imageUrl), // census-telegraph T446 (B58 TM-1): Portava storage or nothing — a recipient's device never fetches a sender-chosen host
    projectionVersion: version,
    deepLink: deepLinkFor(objectType, objectId),
  };
}

/** Social — a post. Deleted or non-public degrades unless the viewer authored it. */
const loadPost: Loader = async (client, id, viewerId) => {
  try {
    const source = await readSharedPostSource(client, id, viewerId);
    if (!source.available) return { state: UNAVAILABLE(source.reason), projection: null };
    const media = source.media.flatMap(item => {
      const uri = storageImageOrNull(item.uri);
      return uri ? [{type: item.type, uri, thumbnailUri: storageImageOrNull(item.thumbnailUri)}] : [];
    });
    const lead = media[0];
    const poster = lead?.thumbnailUri ?? (lead?.type === "image" ? lead.uri : null);
    const projection = proj("POST", id, source.text.slice(0, 80) || "Post", source.author, poster,
      source.version);
    return { state: AVAILABLE("active"), projection: { ...projection, media } };
  } catch {
    return { state: UNAVAILABLE("unknown"), projection: null };
  }
};

/**
 * Travel — a Trip. Private trips degrade for anyone who is not a member.
 *
 * Lane R N1 sweep (2026-10-06), held to `GET /trips/:tripId`, whose ladder is
 * `canViewTrip` (domain/trips/policies/tripPolicy.ts):
 *   - a block, EITHER way, refuses first — "blocking overrides membership".
 *     This loader read no `blocks`, so a blocked viewer resolved a public trip;
 *   - a non-member is shown the route's PUBLIC PREVIEW (toPrivateTripPreview),
 *     not the member view: the destination city only when
 *     `show_destination_city` is not false, the dates only when
 *     `show_exact_dates` is not false and the §6.3 absence guard
 *     (`trip_absence_guard_enabled`) does not withhold a future start, and the
 *     cover only when `show_header_publicly` is true. This card used to show
 *     all three to anyone a public trip was shared with.
 * A `buddies` trip stays refused here (the route previews it for a mutual
 * follow) — narrower than the route, never wider.
 */
const loadTrip: Loader = async (client, id, viewerId) => {
  const { data, error } = await client
    .from("trips")
    .select(
      "id, owner_id, title, destination_city, start_date, end_date, status, visibility, cover_url, show_destination_city, show_exact_dates, show_header_publicly, updated_at",
    )
    .eq("id", id)
    .maybeSingle();
  if (error) return { state: UNAVAILABLE("unknown"), projection: null };
  if (!data) return { state: UNAVAILABLE("not_found"), projection: null };
  const r = data as Row;
  const block = await readBlockBetween(client, viewerId, r.owner_id);
  if (block !== "clear") return refusedByBlock(block);
  let authorized = r.owner_id === viewerId;
  if (!authorized) {
    // An invitation nobody answered is stored as accepted, with the role
    // `invited`; the record of an ended trip counts while the trip is over. The
    // one membership rule knows both. What it cannot read is unknown.
    const onTrip = await onTripOrUnknown(client, id, viewerId);
    if (onTrip === null) {
      return { state: UNAVAILABLE("unknown"), projection: null };
    }
    authorized = onTrip;
  }
  if (!authorized && (r.visibility !== "public" || closedToVisitors(r as { status?: string | null }))) return { state: UNAVAILABLE("unauthorized"), projection: null }; const shut = authorized ? null : r.owner_id === null ? ABSENT : await closedByAccount(client, viewerId, r.owner_id); if (shut) return shut; // the page of a trip is closed to a visitor with its organizer's account; its crew keeps it
  let city: string | null = (r.destination_city as string | null) ?? null;
  let start: string | null = (r.start_date as string | null) ?? null;
  let cover: string | null = (r.cover_url as string | null) ?? null;
  if (!authorized) {
    const absence = absenceDisclosure(r, Date.now(), await isFlagEnabled(client, "trip_absence_guard_enabled"));
    city = r.show_destination_city !== false ? city : null;
    start = !absence.withholdDates && r.show_exact_dates !== false ? start : null;
    cover = r.show_header_publicly === true ? cover : null;
  }
  return {
    state: AVAILABLE(String(r.status)),
    projection: proj(
      "TRIP",
      id,
      (r.title as string) ?? "Trip",
      [city, start].filter(Boolean).join(" · ") || null,
      cover,
      (r.updated_at as string) ?? null,
    ),
  };
};

/**
 * Travel — an Event. A draft or cancelled event degrades.
 *
 * Lane R N1 sweep (2026-10-06), held to `GET /events/:id`, which refuses in
 * this order: a block either way ("blocking overrides all other
 * relationships"), then `canViewEvent`, then `checkEventEligibility` (a ban,
 * and the age / trust / verified gates). This loader applied none of the three,
 * so a viewer the host blocked, or a minor on an 18+ event, resolved its title,
 * city, start and cover into a card. Each is now applied, on top of this
 * loader's own narrower attendee rule — never wider than either. An
 * eligibility read that could not be performed is `unknown`.
 */
const loadEvent: Loader = async (client, id, viewerId) => {
  const { data, error } = await client
    .from("events")
    .select(
      "id, host_id, title, city, starts_at, state, visibility, cover_url, circle_id, trip_id, age_min, age_max, trust_score_min, verified_only, updated_at, location_lat, location_lng",
    )
    .eq("id", id)
    .maybeSingle();
  if (error) return { state: UNAVAILABLE("unknown"), projection: null };
  if (!data) return { state: UNAVAILABLE("not_found"), projection: null };
  const r = data as Row;
  // The block FIRST, before any state check (R1; see readBlockBetween).
  {
    const block = await readBlockBetween(client, viewerId, r.host_id);
    if (block !== "clear") return refusedByBlock(block);
  }
  const mine = r.host_id === viewerId;
  // `event_state` is draft|open|full|waitlist|started|completed|cancelled|archived
  // (baseline/20260819_baseline_structure.sql:173). Three of those are not a
  // live event for anyone but the host.
  if (!mine && (r.state === "draft" || r.state === "cancelled" || r.state === "archived")) {
    return { state: UNAVAILABLE("deleted"), projection: null };
  }
  if (!mine && r.visibility !== "public") {
    const { data: att, error: aErr } = await client
      .from("event_attendees")
      .select("user_id")
      .eq("event_id", id)
      .eq("user_id", viewerId)
      .maybeSingle();
    if (aErr) return { state: UNAVAILABLE("unknown"), projection: null };
    if (!att) return { state: UNAVAILABLE("private"), projection: null };
  }
  if (!mine) {
    const access = await readEventViewAccess(client, r as unknown as Parameters<typeof readEventViewAccess>[1], viewerId); if (access !== "allowed") return { state: UNAVAILABLE(access === "unavailable" ? "unknown" : r.visibility === "public" && r.state !== "draft" ? "unauthorized" : "private"), projection: null };
    const eligible = await checkEventEligibility(client, r, viewerId);
    if (!eligible.ok) {
      return { state: UNAVAILABLE(eligible.unavailable === true ? "unknown" : "unauthorized"), projection: null };
    }
  }
  return {
    state: AVAILABLE(String(r.state)),
    projection: proj(
      "EVENT",
      id,
      (r.title as string) ?? "Event",
      [r.city, eventStartText(r)].filter(Boolean).join(" · ") || null,
      (r.cover_url as string) ?? null,
      (r.updated_at as string) ?? null,
    ),
  };
};

/** Travel — a meetup. Whoever may open GET /meetups/:id, and nobody else: both ask lib/meetupTripAccess.ts. */
const loadMeetup: Loader = async (client, id, viewerId) => {
  const { data, error } = await client
    .from("meetups")
    .select("id, creator_id, title, location_name, starts_at, status, visibility, updated_at, trip_id, circle_owner_id")
    .eq("id", id)
    .maybeSingle();
  if (error) return { state: UNAVAILABLE("unknown"), projection: null };
  if (!data) return { state: UNAVAILABLE("not_found"), projection: null };
  const r = data as Row;
  // A cancelled one is not 'deleted': whoever may open it reads that it was called off. It is not sent on any more (maySendOn).
  // The viewer's own seat on the trip decides first, then what opens the meetup to
  // them: having created it, managing it now that its creator is gone, an invite,
  // or its visibility. Every one of these reads folds with those of the page's other
  // cards (coalescedReads.ts). An invite alone used to be asked for here, so an
  // organizer who took a meetup over, and the crew of one that is open to the whole
  // trip, were shown "can't be shown" for a meetup they could open.
  const people = await readMeetupTripPeople(client, [r.trip_id as string | null], [viewerId]);
  const entry = await meetupEntry(client, r as unknown as Parameters<typeof meetupEntry>[1], viewerId, people);
  if (entry !== "open") {
    const reason = entry === "unread" ? "unknown" : "unauthorized";
    return { state: UNAVAILABLE(reason), projection: null };
  }
  return {
    state: AVAILABLE(String(r.status)),
    projection: proj(
      "MEETUP",
      id,
      (r.title as string) ?? "Meetup",
      [r.status === "cancelled" ? "Cancelled" : null, r.location_name, writtenText(r.starts_at)].filter(Boolean).join(" · ") || null,
      null,
      (r.updated_at as string) ?? null,
    ),
  };
};

/** Places — a canonical place. Public by nature; a merged/duplicate row degrades. */
const loadPlace: Loader = async (client, id) => withPlaceLiveIntelligence(client, id, await loadPlaceRow(client, id)); const loadPlaceRow = async (client: SupabaseClient, id: string): Promise<Loaded> => { // T265 (wave 5): the row read is unchanged; the live layer is added at the file foot
  const { data, error } = await client
    .from("places")
    .select("id, name, city, neighborhood, primary_category, status, updated_at")
    .eq("id", id)
    .maybeSingle();
  if (error) return { state: UNAVAILABLE("unknown"), projection: null };
  if (!data) return { state: UNAVAILABLE("not_found"), projection: null };
  const r = data as Row;
  if (r.status === "duplicate" || r.status === "moved") {
    return { state: UNAVAILABLE("deleted"), projection: null };
  }
  return {
    state: AVAILABLE(String(r.status)),
    projection: proj(
      "PLACE",
      id,
      (r.name as string) ?? "Place",
      [r.neighborhood, r.city].filter(Boolean).join(", ") || null,
      null,
      (r.updated_at as string) ?? null,
    ),
  };
};

/** Places — a Hidden Gem. Only an APPROVED, unmerged gem is shareable. Any other answers like one that does not exist: why it is closed would say that it is there. */
const loadHiddenGem: Loader = async (client, id, viewerId) => {
  const { data, error } = await client
    .from("hidden_gems")
    .select("id, name, city, neighborhood, category, status, sensitivity_level, visibility, moderation_status, submitted_by, merged_into, canonical_place_id, updated_at")
    .eq("id", id)
    .maybeSingle();
  if (error) return { state: UNAVAILABLE("unknown"), projection: null };
  if (!data) return { state: UNAVAILABLE("not_found"), projection: null };
  const r = data as Row; const block = await readBlockBetween(client, viewerId, r.submitted_by);
  if (block !== "clear" || r.merged_into || gemWithdrawn(r as any)) return { state: UNAVAILABLE(block === "unreadable" ? "unknown" : "not_found"), projection: null }; const shut = await closedByAccount(client, viewerId, r.submitted_by); if (shut) return shut;
  // `hidden_gem_status` is pending|active|hidden|merged
  // (baseline/20260819_baseline_structure.sql:237). Only `active` is a gem
  // anyone may be handed; `hidden` is a moderation state and `pending` is not
  // yet a gem at all.
  //
  // STATUS IS HALF THE POLICY, AND THIS USED TO BE THE ONLY HALF CHECKED.
  // `sensitivity_level` was already SELECTed above and then never read, so a
  // `protected` / `reveal_after_save` / `reveal_after_acceptance` gem — whose
  // whole point is that its existence and place are earned, or never given —
  // was shareable into a thread by name, neighbourhood and city, with a
  // /gems/:id deep link. RLS does not cover this: the route reads
  // `const { client } = await requireUser(...)`, which looks user-scoped and is
  // not — lib/http.ts's requireUser verifies the bearer token and returns
  // getServiceClient(), so the identity is the caller's and the privileges are
  // the service role's. mayDiscloseGemIdentity IS migration 0043's
  // `hidden_gems_public_read` written as a predicate, for exactly this case.
  //
  // The viewer passed is `null`, NOT viewerId, and that is deliberate. The
  // predicate's owner bypass answers "may THIS VIEWER be told the gem exists",
  // and for the submitter that is yes. But a share does not disclose to the
  // sharer — it discloses to everyone else in the thread, none of whom has
  // earned a reveal_after_save gem or may ever see a protected one. So the
  // bypass is kept out of this surface on purpose.
  if (!mayDiscloseGemIdentity(
        { status: r.status as string, sensitivity_level: r.sensitivity_level as any, visibility: r.visibility as any, submitted_by: null },
        null)) {
    return { state: UNAVAILABLE("not_found"), projection: null };
  }
  if (r.canonical_place_id != null && typeof r.canonical_place_id !== "string")
    return { state: UNAVAILABLE("unknown"), projection: null };
  return {
    linkedPlaceId: r.canonical_place_id ?? undefined,
    state: AVAILABLE(String(r.status)),
    projection: proj(
      "HIDDEN_GEM",
      id,
      (r.name as string) ?? "Hidden gem",
      [r.neighborhood, r.city].filter(Boolean).join(", ") || null,
      null,
      (r.updated_at as string) ?? null,
    ),
  };
};

/**
 * Social — a Memory. The visibility ladder is `memories.visibility` plus the
 * explicit allow/deny arrays, and this loader is deliberately CONSERVATIVE: it
 * grants only `public`, an explicit `allowed_user_ids` entry, or ownership.
 * `friends_only` / `trip_crew` / `circle_only` need a relationship read owned
 * by the Memories surface, and guessing at it here is exactly the backdoor
 * §5.3 forbids — so they degrade to `private` rather than being approximated.
 */
const MEMORY_CARD_COLUMNS =
  "id, owner_id, title, caption, visibility, allowed_user_ids, hidden_user_ids, state, location_city, updated_at";
// A plain literal, not a template over the list above: check:write-path-columns
// resolves only literals and same-file string consts.
const MEMORY_CARD_COLUMNS_WITH_PRECISION =
  "id, owner_id, title, caption, visibility, allowed_user_ids, hidden_user_ids, state, location_city, location_precision, updated_at";

const loadMemory: Loader = async (client, id, viewerId) => {
  // §10: the card's city is a publication of the Memory's location, so it takes
  // the owner's rung through the routes' three-state gate. The column is named
  // only when the gate is definitely on (it exists only where 2338 is applied);
  // an unreadable gate is not "off" — it clamps (lib/memoryPrecisionGate.ts).
  const precisionGate = await readMemoryPrecisionGate(client);
  const { data, error } = precisionColumnSelectable(precisionGate)
    ? await client.from("memories").select(MEMORY_CARD_COLUMNS_WITH_PRECISION).eq("id", id).maybeSingle()
    : await client.from("memories").select(MEMORY_CARD_COLUMNS).eq("id", id).maybeSingle();
  if (error) return { state: UNAVAILABLE("unknown"), projection: null };
  if (!data) return { state: UNAVAILABLE("not_found"), projection: null };
  const r = data as Row;
  // The block FIRST, before any state check (R1; see readBlockBetween).
  {
    const block = await readBlockBetween(client, viewerId, r.owner_id);
    if (block !== "clear") return refusedByBlock(block);
  }
  if (r.state !== "published") return { state: UNAVAILABLE("deleted"), projection: null };
  const hidden = Array.isArray(r.hidden_user_ids) ? (r.hidden_user_ids as string[]) : [];
  if (hidden.includes(viewerId)) return { state: UNAVAILABLE("unauthorized"), projection: null };
  const allowed = Array.isArray(r.allowed_user_ids) ? (r.allowed_user_ids as string[]) : [];
  const mine = r.owner_id === viewerId;
  const visible = mine || r.visibility === "public" || allowed.includes(viewerId);
  if (!visible) return { state: UNAVAILABLE("private"), projection: null };
  // A BLOCK OUTRANKS "public", in BOTH directions (read first, above; lead ruling on lane R's
  // wave-1 verification, F1, 2026-10-06). This used to read the owner->viewer
  // direction only, matching `loadProfile`; §23's predicate
  // (`services/memory/memoryReadPolicy.ts` isBlocked) and the Memory routes
  // refuse either direction, and a share card is a read of the Memory, so it
  // takes the stricter rule. Narrowing a share is not the product decision the
  // old comment declined to make — widening one would be. Fail-closed: an
  // unreadable `blocks` is "unknown", never "not blocked".
  if (!mine) {
    // AND the §23 ladder itself. The grant above is this file's conservative
    // reading (public, an explicit allow-list entry, or ownership); it read
    // `allowed_user_ids` under ANY visibility, so an `only_me` Memory with a
    // stale allow-list entry served its title and city here while
    // `canReadMemory` refused it. Both must now say yes — never wider than
    // either.
    if (!(await canReadMemory(client, r, viewerId, "single"))) {
      return { state: UNAVAILABLE("private"), projection: null };
    }
  }
  // The owner sees their own city; anyone else the city GET /memories/:id would
  // serve them — none at the owner's 'country' or 'hidden' rung, none when the
  // gate or the row's label cannot be read (lib/memoryLocationPrecision.ts).
  const city = mine
    ? ((r.location_city as string) ?? null)
    : memoryPlaceLabelsForNonOwner(rowAtNonOwnerRung(r, precisionClampApplies(precisionGate), await loadAudienceCeilings(client, [r])), true).city; // never finer than the owner's ceiling for the Memory's audience (H33)
  return {
    state: AVAILABLE(String(r.state)),
    projection: proj(
      "MEMORY",
      id,
      (r.title as string) ?? (r.caption as string) ?? "Memory",
      city,
      null,
      (r.updated_at as string) ?? null,
    ),
  };
};

/**
 * Social — a profile. A banned, suspended or deleted account degrades.
 *
 * Lane R wave-1 delta verification, N1 (2026-10-06), held to
 * `GET /users/:userId` (routes/follows.ts):
 *   - BLOCKS, BOTH DIRECTIONS. This loader read owner -> viewer only, so a
 *     viewer who had blocked the owner still resolved the card. The route
 *     refuses either direction, and an unreadable `blocks` is `unknown` here as
 *     it is a 503 there;
 *   - THE NAME RULE (lib/publicIdentity.ts: "a hidden name must never leave the
 *     API in any response that describes another user"). The card's title was
 *     `profiles.name` — the REAL name — whatever `show_real_name` said, and
 *     `profile_privacy_settings` was never read. The title is now
 *     `presentedName` over the viewer's allow-set: the name only for the owner
 *     or a subject who opted in, otherwise the @handle. The handle stays;
 *   - A MODERATION RESTRICTION (`user_account_states`, through the gate's own
 *     read) degrades the card as the route degrades the passport; an
 *     unreadable restriction is `unknown`;
 *   - A PRIVATE profile (`is_private` or `passport_visibility = 'private'`)
 *     carries no avatar to a non-owner — the route's locked preview has none.
 *     The route shows it to an accepted friend; this card does not, which is
 *     narrower, never wider.
 */
const loadProfile: Loader = async (client, id, viewerId) => {
  const { data, error } = await client
    .from("profiles")
    .select("id, handle, name, avatar_url, account_status, is_private, passport_visibility, updated_at")
    .eq("id", id)
    .maybeSingle();
  if (error) return { state: UNAVAILABLE("unknown"), projection: null };
  if (!data) return { state: UNAVAILABLE("not_found"), projection: null };
  const r = data as Row;
  // The block FIRST, before any state check (R1; see readBlockBetween).
  {
    const block = await readBlockBetween(client, viewerId, r.id);
    if (block !== "clear") return refusedByBlock(block);
  }
  const status = (r.account_status as string) ?? "active";
  if (status !== "active") return { state: UNAVAILABLE("deleted"), projection: null };
  const own = r.id === viewerId;
  if (!own) {
    const restriction = await resolveAccountRestriction(client, String(r.id));
    if (restriction.state === "unavailable") return { state: UNAVAILABLE("unknown"), projection: null };
    if (restriction.restriction.kind !== "none") return { state: UNAVAILABLE("deleted"), projection: null };
  }
  const allowed = own || (await nameVisibilitySet(client, [String(r.id)])).has(String(r.id));
  const name = presentedName(r, allowed);
  const handle = resolveHandle(r);
  const isPrivate = r.is_private === true || r.passport_visibility === "private";
  return {
    state: AVAILABLE(status),
    projection: proj(
      "PROFILE",
      id,
      name ?? (handle ? `@${handle}` : "Traveler"),
      name !== null && handle ? `@${handle}` : null,
      own || !isPrivate ? ((r.avatar_url as string) ?? null) : null,
      (r.updated_at as string) ?? null,
    ),
  };
};

/** Services — a Rent-a-Buddy booking; only its two parties may see it. */
const loadBooking: Loader = async (client, id, viewerId) => {
  const { data, error } = await client
    .from("rent_buddy_bookings")
    .select("id, buddy_id, traveler_id, city, category, booking_date, status, updated_at")
    .eq("id", id)
    .maybeSingle();
  if (error) return { state: UNAVAILABLE("unknown"), projection: null };
  if (!data) return { state: UNAVAILABLE("not_found"), projection: null };
  const r = data as Row;
  if (r.traveler_id !== viewerId) { // `buddy_id` names the offer that was booked, not the person: hence the read of whose offer it is
    const mine = await ownsOffer(client, r.buddy_id, viewerId); if (mine !== true) return { state: UNAVAILABLE(mine === null ? "unknown" : "unauthorized"), projection: null };
  }
  return {
    state: AVAILABLE(String(r.status)),
    projection: proj(
      "BOOKING",
      id,
      `${r.category ?? "Buddy"} in ${r.city ?? "town"}`,
      (r.booking_date as string) ?? null,
      null,
      (r.updated_at as string) ?? null,
    ),
  };
};

/**
 * Social — a Highlight.
 *
 * A Highlight is the one shareable family with a BUILT-IN end: `expires_at` is
 * NOT NULL on the table. So §5.3's "deleted, private or unauthorized" has a
 * fourth road here — an object that becomes unavailable because time passed,
 * with nothing written and nobody acting. A card that kept rendering it would
 * be a backdoor into content the author chose to make temporary, which is the
 * same defect as the frozen card and arrives on its own.
 *
 * An unparseable `expires_at` is UNKNOWN, not "not expired": "we cannot tell
 * when this ends" must not resolve to "it never does".
 *
 * `highlights.visibility` is public | travelers_nearby | circle_only |
 * trip_only | private. Only `public` and ownership are granted here, for the
 * reason `loadMemory` states: the other three need a relationship read owned by
 * another surface, and approximating it here is the backdoor §5.3 forbids.
 */
const loadHighlight: Loader = async (client, id, viewerId, ctx) => {
  const { data, error } = await client
    .from("highlights")
    .select(
      "id, owner_id, caption, location_name, location_city, visibility, expires_at, deleted_at, archived_at, media_url, media_type, updated_at",
    )
    .eq("id", id)
    .maybeSingle();
  if (error) return { state: UNAVAILABLE("unknown"), projection: null };
  if (!data) return { state: UNAVAILABLE("not_found"), projection: null };
  const r = data as Row;
  // The block FIRST, before any state check (R1; see readBlockBetween).
  {
    const block = await readBlockBetween(client, viewerId, r.owner_id);
    if (block !== "clear") return refusedByBlock(block);
  }
  if (r.deleted_at || r.archived_at) return { state: UNAVAILABLE("deleted"), projection: null };
  const expiresAt = r.expires_at === null ? Infinity : Date.parse(String(r.expires_at ?? "")); // census H98: NULL is a §4 PERMANENT Highlight (2975's CHECK admits NULL only with lifetime_class PERMANENT) — no end, never expires out of a card; an UNPARSEABLE non-null value stays `unknown`
  if (!Number.isFinite(expiresAt) && expiresAt !== Infinity) return { state: UNAVAILABLE("unknown"), projection: null };
  if (expiresAt <= Date.now()) return { state: UNAVAILABLE("deleted"), projection: null };
  const mine = r.owner_id === viewerId;
  if (!mine && r.visibility !== "public") return { state: UNAVAILABLE("private"), projection: null };
  // THE SAME GATE AS THE SINGLE-HIGHLIGHT ROUTES (lane R wave-1 verification,
  // F1). This card is a read of the Highlight on a sibling door — any active
  // thread member may ask for any id — and it never read `blocks` at all, while
  // `publicProjectionVerdict` below states that its caller "has ALREADY applied
  // blocks". A viewer the owner blocked, or who blocked the owner, resolved the
  // caption and media URL into a chat card by id. `decideHighlightViewAccess`
  // is the verdict `resolveViewAccess` gives; its `reason` keeps this file's
  // §5.3 states honest: a block is `unauthorized`, a read we could not make is
  // `unknown`, never a share.
  // A `withheld` refusal (a §10/§11 owner decision) is left to the verdict
  // just below, which already tells an unreadable control table (`unknown`)
  // from a real refusal (`private`); every other rung answers here.
  if (!mine) {
    const access = await decideHighlightViewAccess(client, viewerId, id, ctx.log);
    if (!access.ok && access.reason !== "withheld") {
      const state =
        access.reason === "unreadable" || access.reason === "blocks_unreadable" || access.reason === "owner_unreadable" ? "unknown"
        : access.reason === "blocked" ? "unauthorized"
        : access.reason === "missing" || access.reason === "owner_inactive" ? "not_found" // a closed account is not named, and "removed" would be untrue of a suspension that ends
        : "private";
      return { state: UNAVAILABLE(state), projection: null };
    }
  }
  // §10/§11 — dropping a Highlight into a thread is `public_projection`, the
  // destination KEEP_PRIVATE_FOREVER and a refused SHARE consent are declared
  // to reach. A control we cannot read is `unknown`, not a share: the owner's
  // refusal may be sitting in the row we failed to load.
  let policies: ProjectionPolicyRead;
  if (!mine) {
    const inputs = await readProjectionInputs(client, [r.owner_id as string], [id]);
    const verdict = publicProjectionVerdict({ id, owner_id: r.owner_id as string }, viewerId, "public_projection", inputs);
    if (!verdict.allow) {
      return { state: UNAVAILABLE(verdict.kind === "unreadable" ? "unknown" : "private"), projection: null };
    }
    policies = inputs.policies;
  } else {
    policies = await readProjectionPolicies(client, [id]);
  }
  // §10 — "Publishing location must never exceed the owner's selected
  // precision", and a thread is publishing: the card's subtitle used to carry
  // `location_name` verbatim past a CITY rung. Same clamp as the three
  // Highlight reads in routes/highlights.ts, owner's own share included —
  // the recipients are the audience, not the sharer. Unreadable ⇒ HIDDEN.
  const stored = policies.state === "ready" ? policies.byHighlightId.get(id)?.location_precision ?? null : null;
  const loc = resolveLocationDisclosure(
    { location_name: r.location_name as string | null, location_city: r.location_city as string | null, location_country: null },
    stored,
    policies,
  );
  return {
    state: AVAILABLE("live"),
    projection: proj(
      "HIGHLIGHT",
      id,
      (r.caption as string) || "Highlight",
      [loc.location_name, loc.location_city].filter(Boolean).join(", ") || null,
      (r.media_url as string) ?? null,
      (r.updated_at as string) ?? null,
    ),
  };
};

/**
 * Social — a Stamp.
 *
 * Two reads, because the earned row and the thing it was earned for are two
 * tables: `user_stamps` is the award, `stamp_definitions` is the name and the
 * artwork. The second read is bound and checked like the first — an unreadable
 * definition is `unknown`, not an untitled stamp.
 *
 * A stamp can be REVOKED (`is_revoked`), which is §5.3's case exactly: the
 * award was taken back and the card must stop rendering it. `display_on_passport
 * = false` is the owner having hidden it from their own passport, so it is not
 * something a third party may be handed either.
 */
const loadStamp: Loader = async (client, id, viewerId) => {
  const { data, error } = await client
    .from("user_stamps")
    .select(
      "id, user_id, stamp_definition_id, title_override, city, country, visibility, display_on_passport, is_revoked, earned_at, source_type, source_id, stamp_definitions(slug)",
    )
    .eq("id", id)
    .maybeSingle();
  if (error) return { state: UNAVAILABLE("unknown"), projection: null };
  if (!data) return { state: UNAVAILABLE("not_found"), projection: null };
  const r = data as Row;
  // The block FIRST, before any state check (R1; see readBlockBetween).
  {
    const block = await readBlockBetween(client, viewerId, r.user_id);
    if (block !== "clear") return refusedByBlock(block);
  }
  if (r.is_revoked === true) return { state: UNAVAILABLE("deleted"), projection: null }; const shut = await closedByAccount(client, viewerId, r.user_id); if (shut) return shut;
  const mine = r.user_id === viewerId;
  if (!mine && (r.visibility !== "public" || r.display_on_passport === false || !await mayShowCollectedStamps(client, r.user_id))) {
    return { state: UNAVAILABLE("private"), projection: null };
  } const presence = await readStampPresenceView(client, [r as StampPresenceRow], undefined, { shownTo: viewerId }); { const v = presence.verdict(r as StampPresenceRow); if (v === "unverifiable") return { state: UNAVAILABLE("unknown"), projection: null }; if (!presence.presenceClaimHolds(r as StampPresenceRow)) return { state: UNAVAILABLE("not_found"), projection: null }; } const place = presence.place(r as StampPresenceRow & { city?: unknown; country?: unknown }); // census-highlights-memories H4 (wave 5): a presence stamp — its name claims an occurrence — reaches a conversation only with its own source's evidence, and a place only then; unreadable evidence is `unknown`, never shown
  // A block, EITHER way, refuses (read first, above) — `GET /stamps/:stampId` answers not_found on
  // `isBlocked` (bidirectional, fail-closed). Lane R N1, 2026-10-06: this
  // loader read no `blocks`, so a blocked viewer resolved the stamp's title,
  // city, country and artwork by id.
  let title = (r.title_override as string) ?? null;
  let icon: string | null = null;
  if (r.stamp_definition_id) {
    const { data: def, error: dErr } = await client
      .from("stamp_definitions")
      .select("id, name, icon_url, universal_artwork_url")
      .eq("id", r.stamp_definition_id)
      .maybeSingle();
    if (dErr) return { state: UNAVAILABLE("unknown"), projection: null };
    const d = (def ?? null) as Row | null;
    if (d) {
      title = title ?? ((d.name as string) ?? null);
      icon = ((d.icon_url as string) ?? (d.universal_artwork_url as string)) ?? null;
    }
  }
  return {
    state: AVAILABLE("earned"),
    projection: proj(
      "STAMP",
      id,
      title ?? "Stamp",
      [place.city, place.country].filter(Boolean).join(", ") || null, // H4: the evidenced place, or none
      icon,
      (r.earned_at as string) ?? null,
    ),
  };
};

/**
 * Places — a neighborhood.
 *
 * `neighborhood_areas` is DERIVED public reference data: a name, a city, a
 * centre and confidence scores computed from OSM or a grid. It has no owner, no
 * visibility column and nothing private in it, so there is no authorization
 * read to do and none is invented. §11's census said NEIGHBORHOOD "deliberately
 * has no loader ... rather than pretending"; the thing it refused to pretend
 * about was an authorization model, and this family genuinely has none to get
 * wrong.
 *
 * What it CAN be wrong about is precision, so `confidence` travels in the
 * subtitle rather than being dropped: a `low`-confidence grid cell and a `high`
 * confidence OSM polygon are different claims about the same shape.
 */
const loadNeighborhood: Loader = async (client, id) => {
  const { data, error } = await client
    .from("neighborhood_areas")
    .select("id, name, city_name, country, confidence, source, computed_at")
    .eq("id", id)
    .maybeSingle();
  if (error) return { state: UNAVAILABLE("unknown"), projection: null };
  if (!data) return { state: UNAVAILABLE("not_found"), projection: null };
  const r = data as Row;
  return {
    state: AVAILABLE(String(r.confidence ?? "low")),
    projection: proj(
      "NEIGHBORHOOD",
      id,
      (r.name as string) ?? "Neighborhood",
      [r.city_name, r.country].filter(Boolean).join(", ") || null,
      null,
      (r.computed_at as string) ?? null,
    ),
  };
};

/**
 * Travel — a route plan.
 *
 * A DRAFT route is not a route anyone else has been shown, so it degrades for
 * everybody but its owner; a cancelled one degrades for everybody. Membership
 * is `route_plan_members`, which is the table the route surface itself uses —
 * a trip or circle id on the row is NOT taken as membership, because being on
 * the trip a route was planned for is not the same as having been added to the
 * route. It is, though, REQUIRED as well: `GET /route-plans/:id` admits a
 * non-owner only as an accepted member of the plan's trip (see below).
 */
const loadRoute: Loader = async (client, id, viewerId) => {
  const { data, error } = await client
    .from("route_plans")
    .select("id, owner_user_id, trip_id, title, route_style, status, is_approximated, updated_at")
    .eq("id", id)
    .maybeSingle();
  if (error) return { state: UNAVAILABLE("unknown"), projection: null };
  if (!data) return { state: UNAVAILABLE("not_found"), projection: null };
  const r = data as Row;
  if (r.status === "cancelled") return { state: UNAVAILABLE("deleted"), projection: null };
  const mine = r.owner_user_id === viewerId;
  if (!mine) {
    if (r.status === "draft") return { state: UNAVAILABLE("private"), projection: null };
    // `GET /route-plans/:id` admits a non-owner ONLY as an accepted member of
    // the plan's trip, and refuses outright a plan with no trip ("Not the route
    // owner"). Lane R N1 sweep, 2026-10-06: this loader took a
    // `route_plan_members` row alone, so a plan with no trip — or a member who
    // has left the trip — resolved here while the route refused it. Both are
    // required now; never wider than either.
    if (!r.trip_id) return { state: UNAVAILABLE("unauthorized"), projection: null };
    // Who is on the trip is the rule of loadTrip above: neither an invitation
    // that nobody answered nor the record of a trip that goes on again is a
    // place on it.
    const crew = await onTripOrUnknown(client, String(r.trip_id), viewerId);
    if (crew === null) {
      return { state: UNAVAILABLE("unknown"), projection: null };
    }
    if (!crew) return { state: UNAVAILABLE("unauthorized"), projection: null };
    const { data: member, error: mErr } = await client
      .from("route_plan_members")
      .select("user_id")
      .eq("route_plan_id", id)
      .eq("user_id", viewerId)
      .maybeSingle();
    if (mErr) return { state: UNAVAILABLE("unknown"), projection: null };
    if (!member) return { state: UNAVAILABLE("unauthorized"), projection: null };
  }
  return {
    state: AVAILABLE(String(r.status)),
    projection: proj(
      "ROUTE",
      id,
      (r.title as string) ?? "Route",
      [r.route_style, r.is_approximated === true ? "approximate" : null].filter(Boolean).join(" · ") || null,
      null,
      (r.updated_at as string) ?? null,
    ),
  };
};

/**
 * Travel — §5's "reservation-safe derivative", and the SAFE is the whole point.
 *
 * `trip_reservations` holds three things that must never leave the person who
 * pasted them: `confirmation_ref` (a booking reference is a credential — it is
 * what an airline's "manage my booking" page authenticates on), `raw_text` (the
 * pasted confirmation email, entire) and `extraction` (the model's read of it,
 * which contains whatever the email did). A DERIVATIVE is what is left when
 * those are gone: what kind of thing it is, what it is called, when, and where.
 *
 * Those three columns are not in the `select` and are not in the projection,
 * and the test asserts the absence against a fixture row that HAS them — so a
 * later "just add the ref, it's useful" edit fails rather than shipping.
 */
const loadReservation: Loader = async (client, id, viewerId) => {
  const { data, error } = await client
    .from("trip_reservations")
    .select("id, trip_id, user_id, type, title, starts_at, ends_at, location_name, status, updated_at")
    .eq("id", id)
    .maybeSingle();
  if (error) return { state: UNAVAILABLE("unknown"), projection: null };
  if (!data) return { state: UNAVAILABLE("not_found"), projection: null };
  const r = data as Row;
  // The block FIRST, before any state check (R1; see readBlockBetween).
  {
    const block = await readBlockBetween(client, viewerId, r.user_id);
    if (block !== "clear") return refusedByBlock(block);
  }
  if (r.status === "dismissed" && r.user_id === viewerId) return { state: UNAVAILABLE("deleted"), projection: null };
  if (r.user_id !== viewerId) { if (isUnsettledBooking(r)) return { state: UNAVAILABLE("not_found"), projection: null }; // the others were never told of it
    // The grant below is trip crew, and the trip's own ladder refuses a block
    // before it looks at crew (canViewTrip): read first, above. Lane R N1 sweep.
    // Who is on the trip is the rule of loadTrip above: neither an invitation
    // that nobody answered nor the record of a trip that goes on again is a
    // place on it.
    const crew = r.trip_id ? await onTripOrUnknown(client, String(r.trip_id), viewerId) : false;
    if (crew === null) {
      return { state: UNAVAILABLE("unknown"), projection: null };
    }
    if (!crew) {
      return { state: UNAVAILABLE("unauthorized"), projection: null };
    }
  }
  return {
    state: AVAILABLE(String(r.status)),
    projection: proj(
      "RESERVATION",
      id,
      (r.title as string) ?? "Reservation",
      [r.type, r.location_name, r.starts_at && await bookingStartText(client, String(r.trip_id), id)].filter(Boolean).join(" · ") || null,
      null,
      (r.updated_at as string) ?? null,
    ),
  };
};

/**
 * Travel — a layover plan.
 *
 * `layover_sessions` is the plan and `layover_plan_stops` hangs off it. A
 * layover is over when it is over: `expired` and `completed` are not states a
 * card should keep offering, and `cancelled` is a deletion.
 *
 * WHO MAY SEE ONE — lead ruling D-LAYOVER-SHARE-CREW (2026-10-07). The card
 * resolves for its traveller, and for anyone else ONLY when the traveller has
 * shared that layover into the thread the card is being read in: the thread
 * holds a live PORTAVA_OBJECT message, authored by the traveller, that
 * references this layover id. Trip-crew membership alone never grants it.
 * This loader used to grant every accepted member of the session's trip,
 * while every layover session read route (and the table's RLS) is owner-only,
 * so a trip-mate could resolve another member's layover city and times by id
 * through any thread. A shared card stays readable to the people it was shared
 * with; the by-id lookup is closed for everyone else. A block still refuses,
 * and an unreadable message read is `unknown`.
 */
const loadLayoverPlan: Loader = async (client, id, viewerId, ctx) => {
  const { data, error } = await client
    .from("layover_sessions")
    .select(
      "id, user_id, trip_id, manual_airport_name, manual_city, manual_iata, arrival_time, departure_time, status, updated_at",
    )
    .eq("id", id)
    .maybeSingle();
  if (error) return { state: UNAVAILABLE("unknown"), projection: null };
  if (!data) return { state: UNAVAILABLE("not_found"), projection: null };
  const r = data as Row;
  // The block FIRST, before any state check (R1; see readBlockBetween).
  {
    const block = await readBlockBetween(client, viewerId, r.user_id);
    if (block !== "clear") return refusedByBlock(block);
  }
  // `completed` too, as the header says (verifier minor 1): DELETE
  // /airport/sessions/:id writes it for a traveller who boarded, and ending a
  // layover that way must revoke its card as cancelling does.
  if (r.status === "cancelled" || r.status === "expired" || r.status === "completed") {
    return { state: UNAVAILABLE("deleted"), projection: null };
  }
  if (r.user_id !== viewerId) {
    const shared = await ownerSharedIntoThread(client, ctx.conversationId ?? null, r.user_id, viewerId, "LAYOVER_PLAN", id);
    if (shared === "unreadable") return { state: UNAVAILABLE("unknown"), projection: null };
    if (shared !== "shared") return { state: UNAVAILABLE("private"), projection: null }; const shut = await closedByAccount(client, viewerId, r.user_id); if (shut) return shut;
  }
  const where = (r.manual_city as string) ?? (r.manual_airport_name as string) ?? (r.manual_iata as string) ?? null;
  return {
    state: AVAILABLE(String(r.status)),
    projection: proj(
      "LAYOVER_PLAN",
      id,
      where ? `Layover in ${where}` : "Layover",
      [r.arrival_time, r.departure_time].filter(Boolean).join(" → ") || null,
      null,
      (r.updated_at as string) ?? null,
    ),
  };
};

const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Has `ownerId` shared this object into `conversationId` IN A MESSAGE THE
 * VIEWER MAY READ? A live (not deleted) PORTAVA_OBJECT message in that thread,
 * sent by the owner, whose parsed body names exactly this (type, id). The
 * `like` narrows the read; the parse decides. No thread, or an id that is not
 * a UUID, is "not shared" — never a guess. A failed read is `unreadable`,
 * never "not shared" and never "shared".
 *
 * THE VIEWER'S HISTORY BOUND (lead ruling on the 951bf963a verification, R2:
 * "shared into the thread" means a message THIS viewer may read). Under
 * `telegraph_history_bound_enabled`, GET /threads/:id/messages bounds a member
 * to messages at or after their membership's `visible_from_at` (§14.3). This
 * read takes the same bound through the same helpers
 * (services/groupChatHistoryBound.ts), so a member admitted after the owner's
 * share — who cannot read that message — does not resolve the card by id.
 * Trip return windows still apply when general history bounds are off.
 */
async function ownerSharedIntoThread(
  client: SupabaseClient,
  conversationId: string | null,
  ownerId: unknown,
  viewerId: string,
  objectType: TelegraphObjectType,
  objectId: string,
): Promise<"shared" | "not_shared" | "unreadable"> {
  if (!conversationId || typeof ownerId !== "string" || !UUID_SHAPE.test(objectId)) return "not_shared";
  const [boundOn, sequenceOn] = await Promise.all([historyBoundEnabled(client), sequenceStateEnabled(client)]);
  const members = client.from("message_thread_members");
  const member = sequenceOn
    ? members.select(boundOn
      ? "thread_id, user_id, visible_from_at, visible_from_sequence, visible_until_sequence"
      : "thread_id, user_id, trip_return_from_at, visible_from_sequence, visible_until_sequence")
    : members.select(boundOn ? "thread_id, user_id, visible_from_at" : "thread_id, user_id, trip_return_from_at");
  const { data: membership, error: mErr } = await withoutBlockedSeats(client, { threadId: conversationId, userId: viewerId }, member
    .eq("thread_id", conversationId)
    .eq("user_id", viewerId)
    .is("left_at", null)
    .maybeSingle());
  if (mErr) return "unreadable";
  if (!membership) return "not_shared";
  const visibleFrom = visibleFromOf(membership, boundOn);
  const query = client
    .from("messages")
    .select(sequenceOn ? "id, body, content_ref, sequence" : "id, body, content_ref")
    .eq("thread_id", conversationId)
    .eq("sender_id", ownerId)
    .eq("msg_type", msgTypeOf("PORTAVA_OBJECT"))
    .eq("subtype", objectType.toLowerCase())
    .is("deleted_at", null)
    .like("body", `%${objectId}%`);
  // Newest first (verifier minor 8): the 20 read are the owner's latest shares of
  // this kind in this thread, so older decoys cannot crowd out a recent share.
  // Still fail-closed: a share older than 20 such messages is "not shared".
  const windowed = sequenceOn ? applySequenceWindow(query, membership as any, viewerId) : query;
  const { data, error } = await applyHistoryWindow(windowed, visibleFrom, viewerId)
    .order("created_at", { ascending: false })
    .limit(20);
  if (error) return "unreadable";
  for (const m of (data ?? []) as Row[]) {
    if (sequenceOn && !withinSequenceWindow({ sender_id: ownerId, sequence: m.sequence }, membership as any, viewerId)) continue;
    const body = parsePortavaObjectRow(m);
    if (body && body.objectType === objectType && body.objectId === objectId) return "shared";
  }
  return "not_shared";
}

/**
 * Media — §5's fifth family, and the one that had no loader at all.
 *
 * `media_assets.visibility` defaults to `inherit`, which means "whatever the
 * object this asset hangs off says". This loader cannot resolve that — the
 * parent could be a post, a memory, a highlight or a message, each with its own
 * ladder — so `inherit` degrades to `private` for anybody but the owner. That
 * is the conservative direction and it is deliberate: the permissive reading of
 * "inherit" is a backdoor into whatever the parent was hiding.
 *
 * Moderation is a second gate. A `rejected` asset is gone; a `flagged` or
 * `pending` one is under review and is not something a third party may be
 * handed while that is true, even if it is public.
 */
const loadMedia: Loader = async (client, id, viewerId) => {
  const { data, error } = await client
    .from("media_assets")
    .select(
      "id, owner_user_id, caption, alt_text, media_type, storage_bucket, storage_path, thumbnail_url, public_url, visibility, moderation_status, processing_status, deleted_at, updated_at",
    )
    .eq("id", id)
    .maybeSingle();
  if (error) return { state: UNAVAILABLE("unknown"), projection: null };
  if (!data) return { state: UNAVAILABLE("not_found"), projection: null };
  const r = data as Row;
  // The block FIRST, before any state check (R1; see readBlockBetween).
  {
    const block = await readBlockBetween(client, viewerId, r.owner_user_id);
    if (block !== "clear") return refusedByBlock(block);
  }
  if (r.deleted_at || r.moderation_status === "rejected" || r.moderation_status === "removed" || r.moderation_status === "owner_deleted") return { state: UNAVAILABLE("deleted"), projection: null };
  const processing = String(r.processing_status ?? "");
  if (processing === "removed" || processing === "expired" || processing === "rejected" || processing === "failed") {
    return { state: UNAVAILABLE("deleted"), projection: null };
  }
  const mine = r.owner_user_id === viewerId;
  if (!mine) {
    if (r.visibility !== "public") return { state: UNAVAILABLE("private"), projection: null };
    if (r.moderation_status !== "approved" && r.moderation_status !== "active") return { state: UNAVAILABLE("unauthorized"), projection: null }; const shut = await closedByAccount(client, viewerId, r.owner_user_id); if (shut) return shut; // §36 'active' = legacy 'approved' (census-media §20)
    // A block, EITHER way, refuses (read first, above) — the byte gate (lib/mediaAccess.ts, "2.
    // Blocks, both directions, fail-closed") already refuses the bytes, and
    // the card carried the caption and the thumbnail URL past it. Lane R N1.
  }
  if (processing !== "ready") return { state: UNAVAILABLE("unknown"), projection: null };
  // Return durable object references so the recipient must hydrate bytes through
  // the media permission gate. Never relay a signed token supplied by the row.
  const stored = (raw: unknown) => {
    const safe = typeof raw === "string" && storageImageOrNull(raw);
    if (!safe) return null;
    const ref = postMediaStorageRef(safe);
    return ref.kind === "object" && ref.bucket === "post-media" ? `${ref.bucket}/${ref.path}` : null;
  };
  const original = stored(r.storage_path && r.storage_bucket ? `${r.storage_bucket}/${r.storage_path}` : r.public_url);
  const type = r.media_type === "video" ? "video" : r.media_type === "image" || r.media_type === "photo" ? "image" : null;
  const thumbnail = stored(r.thumbnail_url);
  const author = await client.from("profiles").select("handle, account_status").eq("id", r.owner_user_id).maybeSingle();
  const handle = !author.error && author.data?.account_status === "active" && typeof author.data.handle === "string" ? `@${author.data.handle}` : null;
  const projection = proj("MEDIA", id, (r.caption as string) || (r.alt_text as string) || (type === "video" ? "Video" : "Photo"),
    handle, thumbnail ?? (type === "image" ? original : null), (r.updated_at as string) ?? null);
  return { state: AVAILABLE(String(r.media_type ?? "image")), projection: { ...projection,
    media: original && type ? [{type, uri: original, thumbnailUri: thumbnail}] : [] } };
};

/**
 * Services — a Buddy's advertised service.
 *
 * BUDDY_SERVICE was in the registry pointing at `loadBooking`, which reads
 * `rent_buddy_bookings`. A service id is not a booking id, so `isShareable`
 * answered true and every actual BUDDY_SERVICE reference then resolved
 * `not_found` — a family that looked registered and could not be shared. The
 * two are genuinely different objects: a booking is an agreement between two
 * named people, a service is a marketplace LISTING anyone may be shown.
 *
 * Which is why the authorization is different too. A listing is public once it
 * is both `approved` (an admin act) and `is_active` (the buddy's own switch) —
 * and a listing that has lost either is exactly §5.3's case: the card in the
 * thread must stop offering it. So must one whose OFFER is not open to this viewer: `buddy_id` names the offer, not the
 * person, and offerAudience answers for it, as on the Buddy's page: not live, a closed account, or a block between the two. Whoever once booked the Buddy, and staff, may open that page even then: they keep the card, which says "closed" and offers no action (actionLiveness.ts). While Rent a Buddy is switched off no service is offered to anybody. */
const loadBuddyService: Loader = async (client, id, viewerId) => {
  const { data, error } = await client
    .from("buddy_services")
    .select("id, buddy_id, category, title, description, hourly_rate_usd, is_active, approved, updated_at")
    .eq("id", id)
    .maybeSingle();
  if (error) return { state: UNAVAILABLE("unknown"), projection: null };
  if (!data) return { state: UNAVAILABLE("not_found"), projection: null };
  const r = data as Row, market = await isFlagEnabled(client, "rent_buddy_enabled"), asked = await offerAudience(client, String(r.buddy_id), viewerId), audience = asked === "anybody" && !market ? "closed" : asked; if (audience === "closed" || audience === "unavailable") return { state: UNAVAILABLE(audience === "closed" ? "not_found" : "unknown"), projection: null };
  const mine = audience === "buddy", { data: offer, error: unread } = audience === "anybody" ? { data: null, error: null } : await client.from("rent_buddy_profiles").select(`id, user_id, ${OFFER_STATE_COLUMNS}`).eq("id", String(r.buddy_id)).maybeSingle();
  if (unread) return { state: UNAVAILABLE("unknown"), projection: null };
  // The Buddy reads "closed" too when a report stopped the offer. For a guest or staff a live offer is closed by the account, unless that could not be read.
  const live = isLiveOffer(offer as Row | null), closed = mine ? !live || !market : audience !== "anybody";
  if (closed && live && (await refusedOwners(client, viewerId, [String((offer as unknown as Row).user_id)], undefined, "shared card")).get(String((offer as unknown as Row).user_id)) === "owner_unreadable") return { state: UNAVAILABLE("unknown"), projection: null };
  if (!mine) {
    if (r.approved !== true) return { state: UNAVAILABLE("unauthorized"), projection: null };
    if (r.is_active !== true) return { state: UNAVAILABLE("deleted"), projection: null };
  }
  const rate = r.hourly_rate_usd == null ? null : `$${r.hourly_rate_usd}/hr`;
  return {
    state: AVAILABLE(closed ? "closed" : r.is_active === true ? "active" : "paused"),
    projection: proj(
      "BUDDY_SERVICE",
      id,
      (r.title as string) ?? "Buddy service",
      (closed ? ["Not available now", r.category] : [r.category, rate]).filter(Boolean).join(" · ") || null, // the app draws the words, not the status
      null,
      (r.updated_at as string) ?? null,
    ),
  };
};

/**
 * The registry. A type absent from here is NOT shareable, and
 * `resolveShareProjection` says so with `not_found` rather than inventing a
 * card — an unknown family must not silently become a live reference.
 */
const LOADERS: Partial<Record<TelegraphObjectType, Loader>> = {
  POST: loadPost,
  TRIP: loadTrip,
  TRIP_STAGE: loadTrip,
  EVENT: loadEvent,
  MEETUP: loadMeetup,
  PLAN: loadMeetup,
  PLACE: loadPlace,
  MAP_PIN: loadPlace,
  MEETUP_POINT: loadPlace,
  HIDDEN_GEM: loadHiddenGem,
  MEMORY: loadMemory,
  MEMORY_NOTE: loadMemory,
  PROFILE: loadProfile,
  HIGHLIGHT: loadHighlight,
  STAMP: loadStamp,
  NEIGHBORHOOD: loadNeighborhood,
  ROUTE: loadRoute,
  RESERVATION: loadReservation,
  LAYOVER_PLAN: loadLayoverPlan,
  MEDIA: loadMedia,
  BOOKING: loadBooking,
  BUDDY_SERVICE: loadBuddyService,
};

/** Which object families §5 can carry today. Read by the route and by tests. */
export const SHAREABLE_OBJECT_TYPES = Object.keys(LOADERS) as TelegraphObjectType[];

export function isShareable(objectType: unknown): objectType is TelegraphObjectType {
  return isTelegraphObjectType(objectType) && objectType in LOADERS;
}

/**
 * §5.1's interface, instantiated for one (type, id). Returns null for a family
 * with no loader — the caller must not pretend the object exists.
 */
export function shareableFor(
  client: SupabaseClient,
  objectType: TelegraphObjectType,
  objectId: string,
  conversationActions: TelegraphAction[] = shareActionsFor(objectType),
  ctx: ShareLoadContext = {},
): TelegraphShareable | null {
  return shareableForRead(client, objectType, objectId, conversationActions, ctx, null);
}

// Only a single projection assembled below may share its source read across
// state, preview and actions. Public references can be retained across reads,
// grant changes and viewers, so they always obtain a fresh source decision.
function shareableForRead(
  client: SupabaseClient,
  objectType: TelegraphObjectType,
  objectId: string,
  conversationActions: TelegraphAction[],
  ctx: ShareLoadContext,
  projectionViewer: string | null,
): TelegraphShareable | null {
  const loader = LOADERS[objectType];
  if (!loader) return null;
  let cache: Promise<Loaded> | null = null;
  const load = (viewerId: string) => {
    if (projectionViewer === null || projectionViewer !== viewerId)
      return loader(client, objectId, viewerId, ctx);
    return cache ??= loader(client, objectId, viewerId, ctx);
  };
  // A shareable can outlive its initial read. A cached place preview is never
  // an authorization answer; moderation is checked again on each capability.
  const current = async (viewerId: string): Promise<Loaded> => {
    const gem = objectType === "HIDDEN_GEM" ? await load(viewerId) : null;
    const placeId = ["PLACE", "MAP_PIN", "MEETUP_POINT"].includes(objectType)
      ? objectId : gem?.linkedPlaceId;
    if (placeId !== undefined) {
      const visibility = await readCanonicalPlaceVisibility(client, [placeId]);
      if (!visibility.ok) return { state: UNAVAILABLE("unknown"), projection: null };
      if (!visibility.visibleIds.has(placeId)) return { state: UNAVAILABLE("not_found"), projection: null };
    }
    return gem ?? load(viewerId);
  };
  return {
    async getSharePreview(viewerId) {
      const r = await current(viewerId);
      return r.state.available ? r.projection : null;
    },
    async getCurrentState(viewerId) {
      const r = await current(viewerId);
      return r.state;
    },
    async getAvailableActions(viewerId, _conversationId) {
      const r = await current(viewerId);
      return r.state.available ? actionsWhileLive(objectType, r.state.status, conversationActions) : []; // T320/T411: the object's CURRENT status narrows what it offers
    },
    getDeepLink() {
      return deepLinkFor(objectType, objectId);
    },
    getSearchBehaviour() {
      return searchBehaviourFor(objectType);
    },
  };
}

/**
 * §606's sixth capability for a family, without instantiating a shareable.
 * `resolveShareProjections` and the search path both need it per FAMILY, not
 * per object, and building a loader closure to ask a static question would
 * invite someone to cache the answer on the object.
 */
export function searchBehaviourForObjectType(objectType: TelegraphObjectType): TelegraphSearchBehaviour | null {
  return searchBehaviourFor(objectType);
}

// ── §5.2 layer three: the resolved reference ─────────────────────────────────

export interface ShareRef {
  objectType: TelegraphObjectType;
  objectId: string;
  /** The message this reference was carried by, when there is one. */
  messageId?: string;
}

export type ResolvedShare =
  | {
      objectType: TelegraphObjectType;
      objectId: string;
      messageId: string | null;
      available: true;
      status: string;
      projection: TelegraphShareProjection;
      actions: TelegraphAction[];
      deepLink: string;
    }
  | {
      objectType: TelegraphObjectType;
      objectId: string;
      messageId: string | null;
      available: false;
      status: string;
      reason: UnavailableReason;
      /** NOTHING from the source is carried on an unavailable reference. */
      projection: null;
      actions: [];
      deepLink: string;
    };

/**
 * §5.3, in one function. Resolve a batch of references FOR THIS VIEWER, right
 * now. An unavailable reference carries no title, no image and no actions —
 * degrading to "unavailable" while still shipping the sender's cached title
 * would be the backdoor with extra steps.
 */
export async function resolveShareProjections(
  client: SupabaseClient,
  viewerId: string,
  conversationId: string,
  refs: ShareRef[],
  log?: ShareLog,
): Promise<ResolvedShare[]> {
  const out: ResolvedShare[] = [];
  for (const ref of refs) {
    const deepLink = deepLinkFor(ref.objectType, ref.objectId);
    const shareable = shareableForRead(client, ref.objectType, ref.objectId,
      shareActionsFor(ref.objectType), { log, conversationId }, viewerId);
    if (!shareable) {
      out.push({
        objectType: ref.objectType,
        objectId: ref.objectId,
        messageId: ref.messageId ?? null,
        available: false,
        status: "not_found",
        reason: "not_found",
        projection: null,
        actions: [],
        deepLink,
      });
      continue;
    }
    const state = await shareable.getCurrentState(viewerId);
    if (!state.available) {
      out.push({
        objectType: ref.objectType,
        objectId: ref.objectId,
        messageId: ref.messageId ?? null,
        available: false,
        status: state.status,
        reason: state.reason ?? "unknown",
        projection: null,
        actions: [],
        deepLink,
      });
      continue;
    }
    const projection = await shareable.getSharePreview(viewerId);
    const actions = await shareable.getAvailableActions(viewerId, conversationId);
    if (!projection) {
      out.push({
        objectType: ref.objectType,
        objectId: ref.objectId,
        messageId: ref.messageId ?? null,
        available: false,
        status: state.status,
        reason: "unknown",
        projection: null,
        actions: [],
        deepLink,
      });
      continue;
    }
    out.push({
      objectType: ref.objectType,
      objectId: ref.objectId,
      messageId: ref.messageId ?? null,
      available: true,
      status: state.status,
      projection,
      actions,
      deepLink,
    });
  }
  return out;
}

// ── the message envelope §6.2 calls PORTAVA_OBJECT ───────────────────────────

/**
 * The body a PORTAVA_OBJECT message carries. It is a REFERENCE plus a
 * send-time caption — deliberately NOT a copy of the object, because a copy is
 * what made the old cards un-revocable. The renderer resolves the reference;
 * the only thing it may render without resolving is `caption`, which the
 * sender wrote.
 */
export interface PortavaObjectBody {
  kind: "PORTAVA_OBJECT";
  objectType: TelegraphObjectType;
  objectId: string;
  caption: string | null;
  /** The contract version of this envelope, so a reader can refuse a future one. */
  shareProjectionVersion: "1";
}

export const SHARE_PROJECTION_VERSION = "1" as const;

export function buildPortavaObjectBody(
  objectType: TelegraphObjectType,
  objectId: string,
  caption?: string | null,
): PortavaObjectBody {
  return {
    kind: "PORTAVA_OBJECT",
    objectType,
    objectId,
    caption: caption && caption.trim().length > 0 ? caption.trim().slice(0, 500) : null,
    shareProjectionVersion: SHARE_PROJECTION_VERSION,
  };
}

/** Parse a stored body back into a reference. Anything malformed is null. */
export function parsePortavaObjectBody(body: unknown): PortavaObjectBody | null {
  let parsed: any = body;
  if (typeof body === "string") {
    try {
      parsed = JSON.parse(body);
    } catch {
      return null;
    }
  }
  if (!parsed || typeof parsed !== "object") return null;
  if (parsed.kind !== "PORTAVA_OBJECT") return null;
  if (parsed.shareProjectionVersion !== SHARE_PROJECTION_VERSION) return null;
  if (!isShareable(parsed.objectType)) return null;
  if (typeof parsed.objectId !== "string" || parsed.objectId.length === 0) return null;
  return {
    kind: "PORTAVA_OBJECT",
    objectType: parsed.objectType,
    objectId: parsed.objectId,
    caption: typeof parsed.caption === "string" ? parsed.caption : null,
    shareProjectionVersion: SHARE_PROJECTION_VERSION,
  };
}

// ── census-telegraph T265 (wave 5) — §20 Places: "current intelligence" ─────
//
// The Telegraph place card re-resolved the place's current name, neighbourhood
// and status (T46), not Discovery's live intelligence. This adds exactly what
// Discovery puts on its own wire for a place — the grounded why-now from
// lib/discoveryLiveRank, in the live claims' own vocabulary, and how long it
// stays valid — through Discovery's own functions, so the card cannot say
// anything Discovery would not:
//
//   - FLAGS. Discovery serves why-now only through its candidate projection
//     (`discovery_candidate_projection_enabled`) over a live grade
//     (`discovery_live_rank_enabled`, 2850, seeded FALSE), behind the intel
//     live-label gates (lib/liveClaimRead.liveLabelsServable). Any of them off
//     ⇒ no `liveIntelligence` at all: the projection is byte-for-byte what it
//     was.
//   - LABELS. `whyNowOf` / `whyNowValidForMsOf` (lib/discoveryCandidate) copy
//     the grade's reasons and compose none: null when nothing was observed,
//     when the gates refused the look, or when the read failed — never an empty
//     endorsement. The grade reads only lib/discoveryLiveRankRead's
//     RANK_CLAIM_TYPES, none of which lib/intelContracts rules "never" for a
//     live label (pinned by test), and a place the grade DEMOTES as unsafe
//     carries the safety reading alone (Sensing §7) — the ranker's own rule.
//   - NEVER A FAILURE. A thrown or refused read leaves the projection as it
//     was; the place card never fails because the live layer did.
export interface PlaceLiveIntelligence {
  /** Discovery's grounded reasons, in the live claims' vocabulary; null when nothing observed backs one. */
  readonly whyNow: string[] | null;
  /** ms from this read until the earliest claim behind `whyNow` expires; null with `whyNow`. */
  readonly whyNowValidForMs: number | null;
}

/** Discovery's live intelligence for one canonical place, or null whenever Discovery would serve none. */
export async function placeLiveIntelligence(sc: SupabaseClient, placeId: string, nowMs: number = Date.now()): Promise<PlaceLiveIntelligence | null> {
  if (!(await candidateProjectionEnabled(sc))) return null;
  const graded = await withDiscoveryLiveRank(sc, [{ id: placeId, canonicalPlaceId: placeId, distanceKm: null }], { nowMs });
  if (!graded.applied) return null;
  const ctx = { liveRankById: graded.byId };
  return { whyNow: whyNowOf(placeId, ctx), whyNowValidForMs: whyNowValidForMsOf(placeId, ctx, nowMs) };
}

async function withPlaceLiveIntelligence(client: SupabaseClient, id: string, loaded: Loaded): Promise<Loaded> {
  if (!loaded.state.available || !loaded.projection) return loaded;
  let live: PlaceLiveIntelligence | null = null;
  try { live = await placeLiveIntelligence(client, id); } catch { live = null; }
  return live ? { ...loaded, projection: { ...loaded.projection, liveIntelligence: live } } : loaded;
}

// Imported at the foot so the cited lines above do not move (census-telegraph T265, wave 5).
import { candidateProjectionEnabled, whyNowOf, whyNowValidForMsOf } from "../../lib/discoveryCandidate.js";
import { withDiscoveryLiveRank } from "../../lib/discoveryLiveRankRead.js";

/** New rows carry a canonical pointer. Old rows remain readable; contradictory
 * or future pointers must not authorize a different source from the body. */
export function parsePortavaObjectRow(row: { body?: unknown; content_ref?: unknown }): PortavaObjectBody | null {
  const body = parsePortavaObjectBody(row.body);
  if (row.content_ref == null) return body;
  const ref = decodeObjectReference(row.content_ref);
  return body && ref && ref.objectType === body.objectType && ref.objectId === body.objectId ? body : null;
}

/**
 * May this object still be sent to somebody: shared, forwarded, or carried into a
 * new group? What the viewer cannot open, never. A cancelled meetup stays readable
 * where it was shared, but is not offered to anybody new; nor is a Buddy's service
 * whose offer is closed, which a stranger could not open.
 */
export function maySendOn(objectType: TelegraphObjectType, state: TelegraphObjectState): boolean {
  return state.available && !((objectType === "MEETUP" || objectType === "PLAN") && state.status === "cancelled") && !(objectType === "BUDDY_SERVICE" && state.status === "closed");
}

import { isAcceptedTripMember } from "../../lib/http.js";

/** Whether the viewer has a place on the trip now. Null: it could not be read. */
async function onTripOrUnknown(client: SupabaseClient, tripId: string, viewerId: string): Promise<boolean | null> {
  try { return await isAcceptedTripMember(client, tripId, viewerId); } catch { return null; }
}

import { isLiveOffer, OFFER_STATE_COLUMNS, offerAudience } from "../../lib/buddyOfferAudience.js";
import { refusedOwners } from "../../lib/contentOwnerAccounts.js";

const ABSENT: Loaded = { state: UNAVAILABLE("not_found"), projection: null };

/**
 * What a card answers when the account of its owner closes what they shared (lib/contentOwnerAccounts.ts), or null. It
 * is not named and not called "deleted", which would be untrue of a suspension that ends. Never about the viewer's own.
 */
async function closedByAccount(client: SupabaseClient, viewerId: string, ownerId: unknown): Promise<Loaded | null> {
  if (typeof ownerId !== "string" || !ownerId) return null;
  const why = (await refusedOwners(client, viewerId, [ownerId], undefined, "shared card")).get(ownerId);
  return !why ? null : why === "owner_unreadable" ? { state: UNAVAILABLE("unknown"), projection: null } : ABSENT;
}

/** Whether this Buddy offer (a row of `rent_buddy_profiles`) is the viewer's own. Null: it could not be read. */
async function ownsOffer(client: SupabaseClient, offerId: unknown, viewerId: string): Promise<boolean | null> {
  if (typeof offerId !== "string" || !offerId) return false;
  const { data, error } = await client.from("rent_buddy_profiles").select("id, user_id").eq("id", offerId).maybeSingle();
  return error ? null : (data as Row | null)?.user_id === viewerId;
}
