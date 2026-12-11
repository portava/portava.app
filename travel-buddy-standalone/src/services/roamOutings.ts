import { fetchOwnedApi } from "./ownedApiRequest.ts";

export interface RoamParty {
  requestId: string;
  party: number;
  checkpoint: number;
  deadline: string;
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
  sendDurableRoamAction,
  resolveDurableRoamAction,
} from "./roamRecovery.ts";
import type { MessagingOwnerRequest } from "./observedOwnerSnapshot.ts";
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
      party_review_required:
        "Every named traveler must review the current meeting.",
      review_selection_again: "Refresh to review the current outing.",
      other_commitment: "A traveler already has an overlapping outing.",
      queue_changed:
        "The filings changed. Review the current queue before releasing places.",
      outside_release: "The host release window is closed.",
      offer_unavailable: "This offer is no longer available.",
      already_bound: "You already filed a backup request.",
      invalid_window: "Check the host window against the outing deadlines.",
    };
    throw new Error(
      messages[error] ??
        "The outing changed. Refresh to check the current state.",
    );
  }
  if (!response.ok)
    throw new Error(
      response.status === 403 || response.status === 404
        ? "You no longer have access to this outing."
        : "The outing could not be checked. Refresh before trying again.",
    );
  return (await response.json()) as T;
}
export const listOutings = (id: string) =>
  call<{ outings: RoamOuting[]; eligibleCohosts?: OutingMember[] }>(
    `/api/shared-moments/${id}/outings`,
  );
export const createOuting = (moment: string, id: string, terms: DatedOuting) =>
  call<{ outcome: string }>(`/api/shared-moments/${moment}/outings`, {
    id,
    ...terms,
  });
export const actOnOuting = (
  outing: Pick<RoamOuting, "id" | "checkpoint">,
  command: SeatCommand,
) =>
  sendDurableRoamAction(outing.id, (key, owner) =>
    call<{ outcome: string; party?: number }>(
      `/api/roam/outings/${outing.id}/actions`,
      { ...command, key, checkpoint: outing.checkpoint },
      owner,
    ),
  );
export const resolveRoamAction = (viewer: string, outing: string) =>
  resolveDurableRoamAction(viewer, outing, (key, owner) =>
    call<{ receipt: { outcome: string; party?: number }; current: RoamOuting }>(
      `/api/roam/outings/${outing}/receipts/${key}/resolve`,
      {},
      owner,
    ),
  );

export interface LivePlanCard {
  id: string;
  card: string;
  checkpoint: number;
  party: number;
  activity: string | number;
  place: string;
  meeting: string;
  meetUntil: string;
  remaining: number;
}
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
  call<{ outcome: string }>("/api/roam/publications", {
    id,
    postId,
    allowAvailabilitySort,
    publicMedia,
    placeId,
    activity,
    zone,
    ...terms,
  });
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
  id: string;
  title: string;
  meeting: string;
  checkpoint: number;
  reviewedCheckpoint: number;
  memberCheckpoint: number | null;
  outing: string;
  meetUntil: string;
  booker: string;
  attendees: string[];
  myConsent: boolean;
  consentCount: number;
  currentState: string | null;
  wholePartyApproved: boolean;
  receipt: { outcome: string } | null;
}
export const tripOutingPanel = (trip: string) =>
  call<{ choices: TripOutingChoice[]; links: string[] }>(
    `/api/roam/trips/${trip}`,
  );
export const tripPartyAction = (link: string, command: object) =>
  call<TripPartyReview>(`/api/roam/trip-links/${link}`, command);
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
  call<{ outcome: string }>(`/api/roam/outings/${id}/recap`, {
    intent,
    asset,
    audience,
  });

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

export const watchPlanningChoice = (
  action: "choose" | "clear",
  session: string,
  city: string,
) =>
  call<{ selection: { city: string; expiresAt: number } | null }>(
    "/api/roam/watch-planning",
    { action, session, city },
  );
