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
  | { action: "end" }
  | { action: "request" | "waitlist"; party: number }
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
async function call<T>(path: string, body?: object): Promise<T> {
  const response = await fetchOwnedApi(
    path,
    body ? { method: "POST", body } : {},
  );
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
  outing: RoamOuting,
  key: string,
  command: SeatCommand,
) =>
  call<{ outcome: string }>(`/api/roam/outings/${outing.id}/actions`, {
    ...command,
    key,
    checkpoint: outing.checkpoint,
  });
