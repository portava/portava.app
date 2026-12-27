import { messagingOwnerToken } from "./messagingOwnerRequest.ts";
import { fetchOwnedApi, ownedApiEndpoint } from "./ownedApiRequest.ts";

export interface RoamParty {
  requestId: string;
  party: number;
  checkpoint: number;
  deadline: string;
  /** Set while places are held, or were held, after a member withdrew. */
  heldUntil?: string | null;
  state:
    | "checked_in"
    | "pending"
    | "waitlisted"
    | "held"
    | "reconfirm"
    | "approved"
    | "withdrawn"
    | "expired"
    | "ended"
    | "closed";
}
export interface OutingMember {
  id: string;
  handle: string | null;
}
export interface RoamOuting {
  published?: boolean;
  started: boolean;
  allowLate: boolean;
  waitlistEnabled: boolean;
  approvers?: Array<OutingMember & { role: "host" | "cohost" }>;
  id: string;
  meeting: string;
  startsAt: string;
  endsAt: string;
  checkpoint: number;
  capacity: number;
  remaining: number;
  active: boolean;
  open: boolean;
  canRequest: boolean;
  requestUntil: string;
  decisionUntil: string;
  meetUntil: string;
  host: boolean;
  hostId: string;
  cohosts: string[] | null;
  holdSeconds: number;
  reconfirmSeconds: number;
  myRole: "guest" | "host" | "cohost";
  mine: RoamParty | null;
  queue: Array<
    RoamParty & { bookerId: string; bookerHandle: string | null }
  > | null;
}
export interface DatedOuting {
  allowLate: boolean;
  waitlistEnabled: boolean;
  holdSeconds: number;
  reconfirmSeconds: number;
  meeting: string;
  startsAt: string;
  endsAt: string;
  capacity: number;
  requestUntil: string;
  decisionUntil: string;
  meetUntil: string;
  cohosts: string[];
}
export type SeatCommand =
  | { action: "move"; meeting: string; meetUntil: string }
  | { action: "end" | "unpublish" }
  | { action: "request" | "waitlist"; party: number; card?: string }
  | {
      action:
        | "pause"
        | "open"
        | "start"
        | "enable_waitlist"
        | "disable_waitlist";
    }
  | { action: "revoke_cohost"; cohostId: string }
  | {
      action: "approve" | "offer";
      party: number;
      bookerId: string;
      requestId: string;
    }
  | { action: "accept_move" | "withdraw" | "checkin"; requestId: string }
  | {
      action: "resize";
      party: number;
      expectedParty: number;
      requestId: string;
    }
  | { action: "take_offer"; party: number; requestId: string };
import {
  submitReviewed,
  type RoamSubmission,
  sendDurableRoamAction,
  resolveDurableRoamAction,
} from "./roamRecovery.ts";
import type { MessagingOwnerRequest } from "./observedOwnerSnapshot.ts";
type MediaHit = { asset: string; post: string; title: string; score: number };
export const searchRoamMedia = (city: string, query: string) =>
  call<{ direct: MediaHit[]; related: MediaHit[] }>(
    "/api/roam/media-search?city=" +
      encodeURIComponent(city) +
      "&query=" +
      encodeURIComponent(query),
  );
/** The server answered and did not carry out the request. `nothingStored`: it holds no result under the key either. */
class RoamRefusal extends Error { nothingStored = false; }
/** A change was sent but no usable answer came back. It may have taken effect. */
export class RoamResultUnknown extends Error {
  constructor() {
    super("The result is not known. Check the current state before trying again.");
  }
}
async function changing<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (err) {
    throw err instanceof RoamRefusal ? err : new RoamResultUnknown();
  }
}
async function call<T>(
  path: string,
  body?: object,
  owner?: MessagingOwnerRequest,
): Promise<T> {
  const response = await fetchOwnedApi(
    path,
    body ? { method: "POST", body, owner } : { owner },
  );
  if (response.status === 409) {
    const { error } = await response.json();
    const messages: Record<string, string> = {
      asset_unavailable:
        "The upload is awaiting media approval or is unavailable. Retry the saved contribution after approval.",
      party_review_required:
        "Every named traveler must review the current meeting.",
      review_selection_again: "Refresh to review the current outing.",
      coordinator_changed:
        "The coordinator changed before your approval arrived. Review the outing again, then confirm.",
      other_commitment: "A traveler already has an overlapping outing.",
      queue_changed:
        "The filings changed. Review the current queue before releasing places.",
      outside_release: "The host release window is closed.",
      offer_unavailable: "This offer is no longer available.",
      already_bound: "You already filed a backup request.",
      invalid_window: "Check the host window against the outing deadlines.",
      outing_busy: "Somebody else is using this outing right now. Nothing was changed. Try again in a moment.",
    };
    throw Object.assign(new RoamRefusal(
      messages[error] ??
        "The outing changed. Refresh to check the current state.",
    ), { nothingStored: error === "outing_busy" });
  }
  if (response.status === 403 || response.status === 404)
    throw new RoamRefusal("You no longer have access to this outing.");
  if (!response.ok) {
    // A server error or a timeout can follow a change that was already saved.
    const refused = response.status < 500 && response.status !== 408;
    throw new (refused ? RoamRefusal : Error)(
      "The outing could not be checked. Refresh before trying again.",
    );
  }
  return (await response.json()) as T;
}
export const openOutingDetail = (id: string, owner: MessagingOwnerRequest) =>
  call<RoamOuting>(`/api/roam/outings/${encodeURIComponent(id)}?planningOpen=1`, undefined, owner);

export const listOutings = (id: string) =>
  call<{ outings: RoamOuting[]; eligibleCohosts?: OutingMember[] }>(
    `/api/shared-moments/${id}/outings`,
  );
function sendSubmission(s: RoamSubmission, owner: MessagingOwnerRequest) {
  const path =
    s.kind === "publish"
      ? "/api/roam/publications"
      : s.kind === "schedule"
        ? `/api/shared-moments/${encodeURIComponent(s.parent)}/outings`
        : `/api/roam/outings/${encodeURIComponent(s.parent)}/${s.kind === "group" ? "group-media" : "recap"}`;
  return call<{ outcome: string }>(path, s.body, owner);
}
export const retryRoamSubmission = (viewer: string, s: RoamSubmission) =>
  submitReviewed(s, true, sendSubmission, viewer);
export const createOuting = (moment: string, id: string, terms: DatedOuting) =>
  submitReviewed(
    { kind: "schedule", parent: moment, body: { id, ...terms } },
    false,
    sendSubmission,
  );
export const actOnOuting = (
  outing: Pick<RoamOuting, "id" | "checkpoint">,
  command: SeatCommand,
) =>
  sendDurableRoamAction(outing.id, (key, owner) =>
    changing(
      call<{ outcome: string; party?: number }>(
        `/api/roam/outings/${outing.id}/actions`,
        { ...command, key, checkpoint: outing.checkpoint },
        owner,
      ),
    ),
  );
/** `current` is null when the viewer may no longer see the outing. */
export const resolveRoamAction = (viewer: string, outing: string) =>
  resolveDurableRoamAction(viewer, outing, (key, owner) =>
    call<{
      receipt: { outcome: string; party?: number };
      current: RoamOuting | null;
    }>(
      `/api/roam/outings/${outing}/receipts/${key}/resolve`,
      {},
      owner,
    ),
  );

export interface LivePlanCard {
  upcoming?: boolean;
  waitlist?: boolean;
  startsAt?: string;
  id: string;
  card: string;
  checkpoint: number;
  party: number;
  activity: string | number;
  place: string;
  meeting: string;
  meetUntil: string;
  requestUntil: string;
  remaining: number;
}
export const openUpcomingPlans = (city: string, party: number, placeId?: string) =>
  call<{ cards: LivePlanCard[] }>("/api/roam/upcoming-plans", {
    opened: true, city, party, placeId,
  });
export const openLivePlans = (
  city: string,
  party: number,
  placeId?: string,
  preferAvailable = false,
) =>
  call<{ cards: LivePlanCard[] }>("/api/roam/live-plans", {
    opened: true,
    preferAvailable,
    city,
    party,
    placeId,
  });
export const myLivePlans = () =>
  call<{ outings: RoamOuting[] }>("/api/roam/my-live-plans");
export interface RoamWithdrawal {
  kind: "consent" | "request";
  id: string;
  outing: string;
  checkpoint: number;
  startsAt: string;
}
export async function myRoamWithdrawals(): Promise<{ items: RoamWithdrawal[] }> {
  const response = await fetchOwnedApi("/api/roam/my-withdrawals");
  // A server without this route, or with outings switched off, has nothing to list.
  if (response.status === 404) return { items: [] };
  if (!response.ok)
    throw new Error("The withdrawals could not be checked. Try again.");
  const { items } = (await response.json()) as { items?: unknown };
  if (!Array.isArray(items))
    throw new Error("The withdrawals could not be checked. Try again.");
  return { items: items as RoamWithdrawal[] };
}
export const publishLivePlan = (
  id: string,
  postId: string,
  placeId: string,
  activity: string,
  zone: string,
  terms: DatedOuting,
  allowAvailabilitySort = false,
  publicMedia = false,
) =>
  submitReviewed(
    {
      kind: "publish",
      parent: postId,
      body: {
        id,
        postId,
        allowAvailabilitySort,
        publicMedia,
        placeId,
        activity,
        zone,
        ...terms,
      },
    },
    false,
    sendSubmission,
  );
export interface TripOutingChoice {
  stop: string;
  title: string;
  version: number;
  outing: string;
  activity: string | number;
  meeting: string;
  checkpoint: number;
  starts_at: string;
  ends_at: string;
}
export interface TripPartyReview {
  stop?: string;
  coordinatorState?: "queued" | "submitted" | "fenced" | "needs_review" | null;
  id: string;
  title: string;
  meeting: string;
  checkpoint: number;
  reviewedCheckpoint: number;
  memberCheckpoint: number | null;
  memberDeadline?: string | null;
  heldUntil?: string | null;
  /** The viewer has no current approval but is still counted in the party. */
  stillCounted?: boolean;
  outing: string;
  meetUntil: string;
  booker: string;
  attendees: string[];
  /** Who can request places for this group now. Null: nobody can. Absent: the server does not say. */
  coordinator?: { id: string; handle: string | null; expiresAt: string } | null;
  /** Names the coordinator arrangement the viewer was shown. Goes back with their approval. */
  approvalCycle?: string | null;
  /** The viewer had approved, and a coordinator change ended that approval. */
  approvalEndedAt?: string | null;
  myConsent: boolean;
  consentCount: number;
  currentState: string | null;
  wholePartyApproved: boolean;
  receipt: { outcome: string } | null;
}
export const tripOutingPanel = (trip: string) =>
  call<{ choices: TripOutingChoice[]; links: string[]; /** Restarted reviews that the viewer has not approved now; the viewer may never have approved them. Absent on an older server. */ approveAgain?: string[] }>(
    `/api/roam/trips/${trip}`,
  );
export const tripPartyAction = (link: string, command: { action: string; [field: string]: unknown }) => {
  const answer = call<TripPartyReview>(`/api/roam/trip-links/${link}`, command);
  return command.action === "read" ? answer : changing(answer);
};
export type AssistanceLane = "early" | "last";
export interface RecoveryCard {
  token: string;
  outing: string;
  meeting: string;
  party: number;
  checkpoint: number;
  expires: string;
}
export interface CapacityDenial {
  source: string;
  denial: string;
  venue: string;
  party: number;
  meeting: string;
}
export interface AssistanceGrant {
  id: string;
  lane: AssistanceLane;
  releaseAt: string;
  cutoff: string;
  released: boolean;
}
export const assistance = <T>(body: object) =>
  call<T>("/api/roam/assistance", body);

export interface PublicationSource {
  id: string;
  venue: string;
  place: string;
  title: string | null;
  assets: { id: string; kind: string }[];
}
export const ownedRoamSources = (id?: string) =>
  call<{ sources: PublicationSource[] }>(
    "/api/roam/publication-sources" +
      (id ? "?post=" + encodeURIComponent(id) : ""),
  );
export const readRoamRecap = (id: string) =>
  call<{
    items: {
      id: string;
      post: string;
      asset: string;
      kind: string;
      audience: string;
    }[];
    canAttach: boolean;
    publicAllowed: boolean;
  }>(`/api/roam/outings/${id}/recap`);
export const attachRoamMedia = (
  id: string,
  intent: string,
  asset: string,
  audience: string,
) =>
  submitReviewed(
    { kind: "attach", parent: id, body: { intent, asset, audience } },
    false,
    sendSubmission,
  );

export interface CoordinatorProposal {
  scope: string;
  principal: string;
  handle: string | null;
  expiresAt: string;
  meeting: string;
  checkpoint: number;
  attendees: string[];
}
export const reviewTripCoordinator = (id: string) =>
  call<CoordinatorProposal>(`/api/roam/coordination/${id}`, {
    action: "proposal",
  });
export const delegateTripOuting = (
  id: string,
  checkpoint: number,
  scope: string | null,
) =>
  call<{ delegated: boolean }>(
    `/api/roam/coordination/${id}`,
    scope
      ? { action: "delegate", checkpoint, scope }
      : { action: "undelegate" },
  );

export const recapsForPost = (id: string) =>
  call<{
    outings: {
      id: string;
      activity: string | number;
      startsAt: string;
      endsAt: string;
    }[];
  }>(`/api/roam/posts/${id}/recaps`);

export const watchTrips = () =>
  call<{ trips: { id: string; city: string; title: string }[] }>(
    "/api/roam/watch-trips",
  );
export const watchPlanningChoice = (
  action: "choose" | "clear",
  session: string,
  city: string,
  trip?: string,
) =>
  call<{
    selection: { city: string; trip?: string | null; expiresAt: number } | null;
  }>("/api/roam/watch-planning", { action, session, city, trip });

export const dispatchTripRoam = (
  id: string,
  checkpoint: number,
  scope: string,
) =>
  call<{ operation: string; state: string }>(`/api/trips/roam/${id}/dispatch`, {
    checkpoint,
    scope,
  });

export const attachGroupUpload = (
  parent: string,
  intent: string,
  path: string,
  viewer: string,
) =>
  submitReviewed(
    { kind: "group", parent, body: { action: "attach", intent, path } },
    false,
    sendSubmission,
    viewer,
  );
export const groupUploads = (id: string) =>
  call<{
    uploadEnabled: boolean;
    items: { kind: string; path: string; created_at: string }[];
  }>(`/api/roam/outings/${id}/group-media`, { action: "uploads" });
export const groupRecap = (id: string) =>
  call<{ items: { id: string; kind: string; receivedAt: string }[] }>(
    `/api/roam/outings/${id}/group-media`,
    { action: "list" },
  );
export async function viewGroupUpload(
  id: string,
  link: string,
  owner: MessagingOwnerRequest,
) {
  const token = await messagingOwnerToken(owner);
  if (!token || !owner.isCurrent())
    throw Error("Sign in again to view this contribution.");
  return {
    uri: ownedApiEndpoint(
      `/api/roam/outings/${encodeURIComponent(id)}/group-media/${encodeURIComponent(link)}`,
    ).href,
    headers: { Authorization: "Bearer " + token },
  };
}
export const findRoamVenues = (q: string, city?: string) =>
  call<{ places: { id: string; name: string; city: string }[] }>(
    "/api/roam/venues?q=" +
      encodeURIComponent(q) +
      (city ? "&city=" + encodeURIComponent(city) : ""),
  );
export const cohostInvites = () =>
  call<{
    invites: {
      id: string;
      outing: string;
      checkpoint: number;
      meeting: string;
      handle: string;
      mine: boolean;
    }[];
  }>("/api/roam/host-invites");
export const updateCohost = (
  outing: string,
  terms: {
    id: string;
    checkpoint: number;
    action: "invite" | "accept" | "close";
    handle?: string;
  },
) => call<{ state: string }>(`/api/roam/outings/${outing}/host-invites`, terms);
export const compassRoamOutings = () =>
  call<{
    outings: {
      id: string;
      meeting: string;
      startsAt: string;
      state: string;
      checkpoint: number;
      acceptedCheckpoint: number;
    }[];
  }>("/api/compass/roam-outings");
