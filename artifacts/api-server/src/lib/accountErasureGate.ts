/**
 * accountErasureGate — once an administrator has started the permanent deletion
 * of an account, that account saves nothing new.
 *
 * ── WHY ──────────────────────────────────────────────────────────────────────
 * A deletion reads its lists and removes its rows one after the other, and the
 * person can still sign in until the last step. A message sent in between stayed
 * for good, because the database only takes the name off it. A photo uploaded in
 * between lost its row and kept its file.
 *
 * ── WHO ──────────────────────────────────────────────────────────────────────
 * The account whose row in user_deletion_requests is `executing` or `failed`.
 * From the claim on it cannot be recovered (4040), and after a failed attempt the
 * next one goes on erasing, so both count, as they do for a booking (4402).
 * `pending` is another matter: that person asked, may still change their mind,
 * and notices nothing here.
 *
 * ── WHAT IT COSTS EVERYBODY ELSE ─────────────────────────────────────────────
 * Nothing. Asking for a deletion sets profiles.account_status to `deactivated`,
 * and a trigger keeps it from becoming `active` again while a request is open
 * (4040, deleted_profile_reactivation_guard). The account-state gate reads that
 * status anyway. So only a write of an account that is not `active` asks about a
 * deletion, and for an active one there is no read, no wait and no new way to
 * fail. Do not move the question into ACCOUNT_STATE_GATE_SELECT: everybody would
 * depend on it, and the relation is one-to-one, which PostgREST answers with an
 * object and not with a list.
 *
 * ── WHERE ────────────────────────────────────────────────────────────────────
 * lib/accountStateGate.ts asks, for requireUser (lib/http.ts),
 * requireUserFromToken and every optional sign-in. Reading (GET, HEAD, OPTIONS)
 * stays as it is. Everything else is refused, also every route added later,
 * unless it is on the list below. A request that needs no sign-in never comes
 * here: a webhook, a phone that removes its push registration with a key.
 *
 * Another server may remember an account as active for 30 seconds
 * (lib/hotPathCache.ts). So a deletion does not start in the first minute after
 * it was asked for (services/accountDeletion/accountClosing.ts).
 *
 * Once the identity is gone there is no request and no profile left to ask about.
 * Another server may still remember the sign-in, and there a write by somebody
 * without a profile asks the sign-in service again (lib/accountStateGate.ts).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Request } from "express";

/** The machine-readable reason and the words of the 403. */
export const ACCOUNT_DELETION_STARTED = "account_deletion_started" as const;
export const ACCOUNT_DELETION_STARTED_MESSAGE = "This account is being deleted, so nothing new can be saved.";

/** From the claim until the identity is gone. 4402 refuses a booking for the same two. */
export const ERASURE_CLAIMED_STATUSES: readonly string[] = Object.freeze(["executing", "failed"]);

export interface ErasureOpenRoute {
  readonly method: "POST" | "PATCH" | "DELETE";
  /** The full path as mounted (`/api/...`). A part like `:id` stands for exactly one part. */
  readonly path: string;
  readonly why: string;
  /** Where the same address carries more than the one thing that stays open. */
  readonly only?: (body: any) => boolean;
}

/**
 * The writes that stay open. Each handler was read before it was listed: what it
 * writes goes with the account, or a step of the deletion removes it, or the entry
 * says what stays and why. A new entry needs the same.
 */
export const ERASURE_OPEN_ROUTES: readonly ErasureOpenRoute[] = Object.freeze(([
  // The deletion itself. The database answers each of these that permanent deletion has started, and saves nothing.
  { method: "POST", path: "/api/me/delete-request", why: "asking again is answered with what is already happening; nothing is saved" },
  { method: "DELETE", path: "/api/me/delete-request", why: "taking it back is answered with a plain no; nothing is saved" },
  { method: "POST", path: "/api/me/reactivate", why: "the same answer for an account that was only deactivated before; nothing is saved" },

  // A Safe Return that is running. Its session, its events and its shares go with the account.
  { method: "POST", path: "/api/me/safe-return/sessions/:id/confirm", why: "saying that one is safe; a refusal would alarm the people who wait" },
  { method: "POST", path: "/api/me/safe-return/sessions/:id/cancel", why: "ending a timer; a refusal would alarm the people who wait" },
  { method: "POST", path: "/api/me/safe-return/sessions/:id/extend", why: "more time for a timer that runs; a refusal would raise a false alarm" },
  { method: "POST", path: "/api/me/safe-return/sessions/:id/trigger-missed", why: "a missed check-in has to reach the people it was set for" },
  { method: "POST", path: "/api/me/safe-return/sessions/:id/live-share/stop", why: "nobody may be made to go on showing where they are" },

  // Taking one's own position away from others. These rows go with the account as well.
  { method: "POST", path: "/api/trips/:tripId/crew/live-share/stop", why: "nobody may be made to go on showing where they are" },
  { method: "POST", path: "/api/trips/:tripId/crew/ghost-mode/enable", why: "hides one's position from the crew" },
  { method: "POST", path: "/api/trips/:tripId/nearby/stop", why: "ends being found nearby" },
  { method: "DELETE", path: "/api/airport/sessions/:id/crew/location", why: "takes one's position away from the crew of a layover" },
  { method: "POST", path: "/api/circle/pause-all", why: "hides one's position from every circle" },
  { method: "POST", path: "/api/circle/contexts/:type/:id/pause", why: "hides one's position from one circle" },
  { method: "POST", path: "/api/circle/pause-on-session-end", why: "the app sends it when it is closed, so that nobody seems to be there" },
  { method: "DELETE", path: "/api/locate-friends/sessions/:id/membership", why: "leaves a shared map, and the last position there goes at once. The line about the leaving is taken by the deletion" },
  { method: "PATCH", path: "/api/me/location-preferences", why: "switches sharing off, and nothing else that this address takes",
    only: (body) => onlySwitchesSharingOff(body) },
  { method: "POST", path: "/api/users/:userId/block", why: "keeps somebody away who follows or troubles the person; the block goes with the account" },

  // A call for help is never refused. A message goes with the messages of the account, a notice with the
  // notices about it. A record for the safety team stays, without the name once the account is gone.
  { method: "POST", path: "/api/circle/contexts/:type/:id/need-help", why: "a call for help to the circle" },
  { method: "POST", path: "/api/threads/:threadId/coordination", why: "a call for help in a chat, and nothing else that this address takes",
    only: (body) => body?.kind === "COORDINATION" && body.payload?.state === "NEED_HELP" },
  { method: "POST", path: "/api/threads/:threadId/typed-messages", why: "a safety message in a chat, and no other kind of message",
    only: (body) => body?.kind === "SAFETY" },
  { method: "POST", path: "/api/telegraph/commands", why: "the same call for help, sent as a command, and no other command",
    only: (body) => body?.type === "SET_COORDINATION_STATUS" && body.params?.state === "NEED_HELP" },
  { method: "POST", path: "/api/trips/:tripId/rescue", why: "what to do when one is stranded or in an emergency, and telling the crew. The deletion takes the name out of the history of the trip" },
  { method: "POST", path: "/api/airport/sessions/:id/checkpoints", why: "being back at the airport in time, and no other report. The timer of a layover ends only with it, and a refusal would raise a false alarm. The report goes with the layover",
    only: (body) => body?.type === "AIRPORT_REENTRY" },
  { method: "POST", path: "/api/airport/sessions/:id/return-now", why: "going back to the airport in time, and telling the crew" },
  { method: "POST", path: "/api/rent-a-buddy/safety/alert", why: "a call for help to the safety team. If it names a booking, the database keeps both until somebody decides" },
  { method: "POST", path: "/api/rent-a-buddy/bookings/:bookingId/safety/feel-unsafe", why: "the same call for help, from an older app" },
  { method: "POST", path: "/api/rent-a-buddy/bookings/:bookingId/safety/emergency-phrase", why: "the silent call for help on a booking" },

  // Hanging up. The other person would hear it ring on, or keep an open microphone. A call goes with the
  // account of whoever started it, and the place of the others in it with theirs.
  { method: "POST", path: "/api/calls/:callId/decline", why: "not taking a call, so that it stops ringing for the other person" },
  { method: "POST", path: "/api/calls/:callId/end", why: "ending a call, so that nobody is left talking to it" },
  { method: "POST", path: "/api/calls/:callId/leave", why: "leaving a call that goes on for the others" },

  // Signing out. Both only remove what the server keeps about a device.
  { method: "DELETE", path: "/api/me/devices/:id", why: "part of signing out: this phone gets no more notices" },
  { method: "DELETE", path: "/api/me/crypto-devices/:id", why: "ends the sign-in of a phone that was lost" },

  // Reporting abuse stays open, also for a banned account (OD-TRUST-9).
  { method: "POST", path: "/api/moderation/report", why: "reporting abuse; the report stays and loses the name of who sent it, like every report" },
  { method: "POST", path: "/api/reports", why: "reporting abuse; the report goes with the account. With a context it adds evidence that the database refuses to lose, which would stop the deletion for good",
    only: (body) => body?.context_type == null },

  // Reading that is sent as a POST.
  { method: "POST", path: "/api/media/sign", why: "asks which pictures may be shown, and saves nothing" },
  { method: "POST", path: "/api/rent-a-buddy/search", why: "a search that also works without a sign-in; as nobody they would be shown the people they blocked" },
] satisfies ErasureOpenRoute[]).map((route) => Object.freeze(route)));

/** Calls for help that save more than an account may once its deletion has started. They are
 * refused to that account. Somebody who only asked for a deletion has them, and if nobody can
 * read which of the two it is, they are served: a call for help must not gain a new way to
 * fail (lib/sensitiveRoutes.ts). */
export const HELP_UNLESS_STARTED: readonly string[] = Object.freeze([
  "/api/rent-a-buddy/bookings/:bookingId/check-in",
  "/api/rent-a-buddy/bookings/:bookingId/report",
  "/api/rent-a-buddy/bookings/:bookingId/safety/checkin",
  "/api/rent-a-buddy/bookings/:bookingId/support/report",
  "/api/trips/:tripId/regroup",
]);

const READS: ReadonlySet<string> = new Set(["GET", "HEAD", "OPTIONS"]);

/** Paused, or off altogether. With any other field, or one that switches something on, it is a new setting. */
function onlySwitchesSharingOff(body: any): boolean {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return false;
  const sent = Object.entries(body);
  return sent.length > 0 && sent.every(([field, value]) => (field === "sharingPaused" && value === true) || (field === "locationMode" && value === "off"));
}

const patternOf = (path: string) => new RegExp(`^${path.split("/").map((part) => (part.startsWith(":") ? "[^/]+" : part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))).join("/")}$`);
const PATTERNS = ERASURE_OPEN_ROUTES.map((route) => ({ route, pattern: patternOf(route.path) }));
const HELP_PATTERNS = HELP_UNLESS_STARTED.map(patternOf);

type Asked = Pick<Request, "method" | "originalUrl" | "url" | "baseUrl" | "body">;

/** The path that picks the handler, without its query: an alias was rewritten by now (lib/specAliasRewrite.ts). */
function pathOf(req: Partial<Asked>): string {
  const raw = String((typeof req.baseUrl === "string" ? req.baseUrl + (req.url ?? "") : req.originalUrl ?? req.url) ?? "").split("?")[0] ?? "";
  return raw.length > 1 ? raw.replace(/\/+$/, "") : raw;
}

/** The entry of the list that keeps this request open, or undefined. */
export function erasureOpenRoute(req: Partial<Asked>): ErasureOpenRoute | undefined {
  const method = String(req.method ?? "").toUpperCase(), path = pathOf(req);
  return PATTERNS.find(({ route, pattern }) => route.method === method && pattern.test(path) && (!route.only || route.only(req.body)))?.route;
}

/** Whether this is a call for help that only a deletion which has certainly started refuses. */
export const helpUnlessStarted = (req: Partial<Asked> | undefined): boolean =>
  !!req && String(req.method ?? "").toUpperCase() === "POST" && HELP_PATTERNS.some((pattern) => pattern.test(pathOf(req)));

/** Whether this request only reads. One without a method counts as a write. */
export const readsOnly = (req: Partial<Asked>): boolean => READS.has(String(req.method ?? "").toUpperCase());

/** Whether the deletion has to be asked about for this request. Never for an active account, never for reading. */
export function asksAboutErasure(req: Partial<Asked> | undefined, accountStatus: string): boolean {
  return accountStatus !== "active" && !!req && !readsOnly(req) && !erasureOpenRoute(req);
}

/** `claimed`: permanent deletion has started. `free`: it has not. `unread`: nobody knows, so nothing is saved. */
export type ErasureClaim = "claimed" | "free" | "unread";

/** One row by its unique key. supabase-js resolves with `{ error }` when a read fails, so that is the failure path. */
export async function readErasureClaim(client: SupabaseClient, userId: string): Promise<ErasureClaim> {
  try {
    const { data, error } = await client.from("user_deletion_requests").select("status").eq("user_id", userId).maybeSingle();
    if (error || data === undefined) return "unread";
    if (data === null) return "free";
    const status: unknown = data.status;
    if (typeof status !== "string") return "unread";
    return ERASURE_CLAIMED_STATUSES.includes(status) ? "claimed" : "free";
  } catch {
    return "unread";
  }
}

/**
 * For what is done in somebody's name without a request of theirs: a job, or work
 * that goes on after the answer was sent. True once permanent deletion has started,
 * and when that cannot be read. `accountStatus` is what the caller has read anyway;
 * for an active account nothing more is asked.
 */
export async function erasureStarted(client: SupabaseClient, userId: string, accountStatus: string | null | undefined): Promise<boolean> {
  return (accountStatus ?? "active") !== "active" && await readErasureClaim(client, userId) !== "free";
}

/** The same for a caller that has read nothing yet, right before it saves something that no foreign key looks after. False for an account that is gone. */
export async function mayStillSaveFor(client: SupabaseClient, userId: string): Promise<boolean> {
  try {
    const { data, error } = await client.from("profiles").select("account_status").eq("id", userId).maybeSingle();
    return !error && !!data && !await erasureStarted(client, userId, data.account_status);
  } catch {
    return false;
  }
}
