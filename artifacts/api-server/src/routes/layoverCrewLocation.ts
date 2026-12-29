/**
 * §14 L4 "temporary location — explicit, scoped, auto-expiring" for a layover
 * crew (census-layover L132, L158, L166, L203, L124, L277).
 *
 *   GET    /api/airport/sessions/:id/crew/location
 *            the viewer's own share, the precise-sharing control, and the live
 *            shares of crewmates they may see (with a proximity bucket when
 *            both share a point)
 *   POST   /api/airport/sessions/:id/crew/location
 *            share where you are with your crew: { label, precision?, purpose?,
 *            expiresAt, lat?, lng? } — Telegraph's scoped share
 *   DELETE /api/airport/sessions/:id/crew/location
 *            stop sharing. NEVER gated by a flag: a switch must not be able to
 *            strand a share its owner wants ended (Locate My Friends' rule)
 *   PUT    /api/airport/sessions/:id/crew/location/precise-control
 *            { enabled } — the SEPARATE control exact sharing needs (L166).
 *            Turning it off ends an exact share at once.
 *
 * A SEPARATE ROUTER, like `routes/layoverSimulate.ts`, for the reason that file
 * gives: `routes/airport.ts` is line-anchored by census citations.
 *
 * ── WHO SEES WHAT (L203) ─────────────────────────────────────────────────────
 * Nothing here is read by a client directly: 3996's tables are service-role
 * only. A crewmate's share reaches a viewer only through
 * `projectCrewLocations` — this crew's share, from a LIVE member, live by every
 * §14.1 terminator (crew end, re-entry, boarding, session end, leaving), not
 * blocked either way, from a sharer whose sharing preferences still publish
 * them — and an unreadable input withholds rather than clears. The viewer must
 * themselves be a live member of the crew (`activeCrewForUser`).
 *
 * ── FLAGS ───────────────────────────────────────────────────────────────────
 * `airport_mode_enabled` (the layover surface) and `layover_crew_location_enabled`
 * (3996, seeded FALSE). With the second OFF, GET answers `available: false`
 * and the writes answer `feature_disabled`; DELETE still runs. Unreadable: 503.
 */
import { Router } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { asyncHandler } from "../lib/asyncHandler.js";
import { requireUser, sendError } from "../lib/http.js";
import { getServiceClient } from "../lib/supabase.js";
import { isFlagEnabled, readFlagState } from "../lib/featureFlags.js";
import { readBlockExclusions } from "../lib/exclusionSet.js";
import { nameVisibilitySet } from "../lib/publicIdentity.js";
import { loadProtectedZones } from "../lib/locateFriendsSession.js";
import {
  LAYOVER_LIVE_SESSION_STATUSES,
  emitLayoverEvent,
  getSession,
  type LayoverSession,
} from "../services/airport/LayoverSessionService.js";
import { publishableUserIds, publishableInGoodStanding } from "../services/airport/LayoverPrivacyGuard.js"; import { insideOwnProtectedPlaces, loadPersonalProtectedZones } from "../lib/mapPersonalProtection.js";
import { activeCrewForUser, crewMembers, layoverIsOver, type CrewRow } from "../services/layover/LayoverCrewStore.js";
import { firstReentrySince } from "../services/layover/LayoverCheckpointStore.js";
import {
  CREW_SHARE_MAX_MINUTES,
  crewLocationViewOf,
  crewShareSignalsFor,
  planCrewLocationShare,
  projectCrewLocations, NOTHING_LEFT_TO_SHARE_FOR,
  type CrewGrantRow,
  type CrewLocationView,
} from "../services/layover/LayoverCrewLocation.js";
import {
  deleteCrewGrants,
  deleteOwnGrants,
  readCrewGrants,
  readPreciseControl,
  readSharerSessions, readStopNotes, writeStopNote, type LocationRead, type StopNote,
  upsertCrewGrant,
  writePreciseControl,
} from "../services/layover/LayoverCrewLocationStore.js";

const router = Router();

const UNREADABLE = "Your crew's locations could not be loaded. Please try again.";

/** The control's body: one boolean, and nothing else. */
export const preciseControlSchema = z.object({ enabled: z.boolean() }).strict();

type Gate = { sc: SupabaseClient; userId: string; session: LayoverSession };

/** Auth, the layover surface, and the caller's OWN session. Null after replying. */
async function ownedSession<C extends Arrival | undefined = undefined>(req: any, res: any, opts: { surfaceGated: boolean; came?: C }): Promise<(Gate & { came: C }) | null> { // `came` is made by the caller, so before this waits for anything; the login is still asked first
  const auth = await requireUser(req, res);
  if (!auth) return null;
  const sc = getServiceClient() as SupabaseClient | null;
  if (!sc) { sendError(res, "server_not_configured"); return null; }
  if (opts.surfaceGated && !(await isFlagEnabled(sc, "airport_mode_enabled"))) { sayNotOn(res, await readFlagState(sc, "airport_mode_enabled"), () => sendError(res, "feature_disabled")); return null; }
  const read = await getSession(sc, req.params.id, auth.user.id);
  if (!read.ok) { sendError(res, "degraded_unavailable", "Your layover could not be loaded. Please try again."); return null; }
  if (!read.session) { sendError(res, "not_found", "Session not found"); return null; }
  return { sc, userId: auth.user.id, session: read.session, came: opts.came as C };
}

function sessionLive(session: LayoverSession): boolean {
  return (LAYOVER_LIVE_SESSION_STATUSES as readonly string[]).includes(session.status as string);
}

/**
 * The latest a NEW share by this viewer could run to, and what sets that: the longest share, the crew's end, their
 * boarding time, or their departure while no boarding time is known. The app names it before anything is shared, so it
 * has to be the end that `planCrewLocationShare` and `crewShareSignalsFor` use.
 */
function shareEnd(session: LayoverSession, crew: CrewRow, nowMs: number): Pick<ViewBody, "shareEndsBy" | "shareEndsWith"> {
  const limits: Array<[ShareLimit, number]> = [
    ["longest", nowMs + CREW_SHARE_MAX_MINUTES * 60_000],
    session.boardingTime ? ["boarding", Date.parse(session.boardingTime)] : ["departure", Date.parse(session.departureTime)],
    ["crew_ends", Date.parse(crew.expiresAt)],
  ];
  const [first] = limits.filter(([, at]) => Number.isFinite(at)).sort((a, b) => a[1] - b[1]);
  return { shareEndsBy: new Date(first[1]).toISOString(), shareEndsWith: first[0] };
}

type ShareLimit = "longest" | "crew_ends" | "boarding" | "departure";

type ViewBody = {
  crewId: string;
  maxShareMinutes: number;
  shareEndsBy: string; shareEndsWith: ShareLimit; /** Whether "I'm back at the airport" can be reported here, which ends a share. */ endsOnAirportReturn: boolean;
  preciseControl: { enabled: boolean } | null;
  mine: CrewLocationView | null;
  crewmates: Array<CrewLocationView & { handle: string | null; name: string | null }>;
  crewmatesWithheld: string | null;
};

/**
 * Everything one crew member may see of the crew's shares, and the purge of
 * what has ended. `ok: false` only for the reads without which there is no
 * honest answer at all (members, shares, the sharers' sessions).
 */
async function crewLocationBody(sc: SupabaseClient, viewerId: string, session: LayoverSession, crew: CrewRow, nowMs: number): Promise<{ ok: true; body: ViewBody } | { ok: false }> {
  const members = await crewMembers(sc, crew.id);
  if (!members.ok || !members.value.some((m) => m.userId === viewerId)) return { ok: false }; // the viewer was just read as a member: a list without them is not whole, and whoever is missing from it would lose their share
  const grants = await readCrewGrants(sc, crew.id);
  if (!grants.ok) return { ok: false };
  const sessions = await readSharerSessions(sc, grants.value.map((g) => g.sessionId));
  if (!sessions.ok) return { ok: false };

  const liveMemberIds = new Set(members.value.map((m) => m.userId));
  const reentry = new Map<string, number | null>(), unchecked = new Set<string>();
  for (const g of grants.value) {
    if (liveMemberIds.has(g.userId)) { const at = await firstReentrySince(sc, g.sessionId, g.grantedAt, nowMs); if (at === "unknown") unchecked.add(g.userId); else reentry.set(g.userId, at); }
  }
  const others = grants.value.map((g) => g.userId).filter((id) => id !== viewerId);
  const blocks = await readBlockExclusions(sc, viewerId, { among: others });
  const publish = await publishableInGoodStanding(sc, others, "chosen"); // census-layover §85 (A5): a location share locates a person
  const atOwnPlace = await insideOwnProtectedPlaces(sc, grants.value.filter((g) => g.userId !== viewerId).map((g) => ({ user_id: g.userId, lat: g.lat, lng: g.lng }))); // a share can be older than the protection; unreadable places withhold like unreadable choices
  const projected = projectCrewLocations({
    viewerId,
    crewId: crew.id,
    grants: grants.value,
    liveMemberIds,
    blocked: blocks.ok ? blocks.ids : null,
    publishable: publish.kind === "read" && atOwnPlace ? new Set(publish.value.allowed.filter((id) => !atOwnPlace.has(id))) : null,
    signalsFor: (g: CrewGrantRow) => crewShareSignalsFor({
      grant: g,
      crew: { status: crew.status, expiresAt: crew.expiresAt },
      sharerSession: sessions.value.get(g.sessionId) ?? null,
      membershipLive: liveMemberIds.has(g.userId),
      reentryAtMs: reentry.get(g.userId) ?? null,
      nowMs,
    }), unchecked: (g) => unchecked.has(g.userId),
    nowMs,
  });

  // Appendix C.8: a share past its scope is not kept. A failed purge is logged
  // by the store; the row is already invisible to every read.
  await Promise.all(projected.ended.map((g) => deleteCrewGrants(sc, crew.id, [g.userId], { grantedAt: g.grantedAt }))); // only the row that was read: the member may have shared again since

  let crewmatesWithheld: string | null = projected.crewmatesWithheld;
  let crewmates: ViewBody["crewmates"] = [];
  if (projected.crewmates.length > 0) {
    const ids = projected.crewmates.map((c) => c.userId);
    const { data: profiles, error } = await sc.from("profiles").select("id, handle, name").in("id", ids);
    if (error || !profiles) {
      crewmatesWithheld = "profiles_unreadable";
    } else {
      const names = await nameVisibilitySet(sc, ids);
      const byId = new Map((profiles as Array<{ id: string; handle: string | null; name: string | null }>).map((p) => [p.id, p]));
      crewmates = projected.crewmates.map((c) => ({
        ...c,
        handle: byId.get(c.userId)?.handle ?? null,
        name: names.has(c.userId) ? (byId.get(c.userId)?.name ?? null) : null,
      }));
    }
  }

  const control = await readPreciseControl(sc, crew.id, viewerId);
  return {
    ok: true,
    body: {
      crewId: crew.id,
      maxShareMinutes: CREW_SHARE_MAX_MINUTES,
      ...shareEnd(session, crew, nowMs), endsOnAirportReturn: (await readFlagState(sc, "layover_decision_persistence_enabled")) === "on",
      preciseControl: control.ok ? { enabled: control.value } : null,
      mine: projected.mine,
      crewmates,
      crewmatesWithheld,
    },
  };
}

router.get("/airport/sessions/:id/crew/location", asyncHandler(async (req, res) => {
  const gate = await ownedSession(req, res, { surfaceGated: true });
  if (!gate) return;
  const { sc, userId, session } = gate;
  if (!(await isFlagEnabled(sc, "layover_crew_location_enabled"))) { sayNotOn(res, await readFlagState(sc, "layover_crew_location_enabled"), () => res.json({ ok: true, available: false })); return; }

  const nowMs = Date.now();
  const crew = await activeCrewForUser(sc, userId, new Date(nowMs).toISOString());
  if (!crew.ok) { sendError(res, "degraded_unavailable", UNREADABLE); return; }
  if (!crew.value || !sessionLive(session) || crew.value.membership.sessionId !== session.id) { res.json({ ok: true, available: true, inCrew: false, maxShareMinutes: CREW_SHARE_MAX_MINUTES }); return; } // census-layover §85 (audit A1): crewmates' shares reach only the LIVE session the crew was joined from

  const view = await crewLocationBody(sc, userId, session, crew.value.crew, nowMs);
  if (!view.ok) { sendError(res, "degraded_unavailable", UNREADABLE); return; }
  res.json({ ok: true, available: true, inCrew: true, acceptsMinutes: true, lateWriteSeconds: LATE_WRITE_SECONDS, ...view.body, mine: view.body.mine && withTimeLeft(view.body.mine), crewmates: view.body.crewmates.map(withTimeLeft) });
}));

router.post("/airport/sessions/:id/crew/location", asyncHandler(async (req, res) => { // see lateWriteSeconds and stoppedSince
  const gate = await ownedSession(req, res, { surfaceGated: true, came: arrival() });
  if (!gate) return;
  const { sc, userId, session, came } = gate, before = await readStopNotes(sc, session.id);
  if (!(await isFlagEnabled(sc, "layover_crew_location_enabled"))) { sayNotOn(res, await readFlagState(sc, "layover_crew_location_enabled"), () => sendError(res, "feature_disabled", "Crew location sharing is not switched on.")); return; }
  if (!sessionLive(session)) {
    sendError(res, "conflict", "This layover has ended, so there is nothing to share.", { reason: "layover_ended" }); return;
  }

  const nowMs = Date.now();
  const crew = await activeCrewForUser(sc, userId, new Date(nowMs).toISOString());
  if (!crew.ok) { sendError(res, "degraded_unavailable", UNREADABLE); return; }
  if (!crew.value && layoverIsOver(session, nowMs)) { sendError(res, "conflict", NOTHING_LEFT_TO_SHARE_FOR, { reason: "layover_ending" }); return; } if (!crew.value) { sendError(res, "conflict", "You are not in a crew, so there is nobody to share with.", { reason: "not_in_crew" }); return; }
  if (crew.value.membership.sessionId !== session.id) {
    sendError(res, "conflict", "You joined this crew from another layover. Share from that one.", { reason: "crew_joined_from_another_layover" }); return;
  }

  // A sharer who paused sharing (or switched location off) is not published
  // by any read, so a share they make now would be one nobody may see.
  const self = await publishableUserIds(sc, [userId], "chosen");
  if (self.kind === "degraded") { sendError(res, "degraded_unavailable", "Your sharing settings could not be checked. Please try again."); return; }
  if (!self.value.allowed.includes(userId)) {
    sendError(res, "conflict", "Your location sharing is paused in Settings, so nothing can be shared.", { reason: "sharing_paused" }); return;
  }

  const control = await readPreciseControl(sc, crew.value.crew.id, userId);
  if (!control.ok) { sendError(res, "degraded_unavailable", "Your sharing settings could not be checked. Please try again."); return; }
  const [zones, own] = await Promise.all([loadProtectedZones(sc), loadPersonalProtectedZones(sc, [userId])]); // the places the sharer protected themself count as the general ones do: the name they typed is shared, no point is
  const plan = planCrewLocationShare(req.body, {
    nowMs,
    crewExpiresAt: crew.value.crew.expiresAt,
    sharerBoardingAt: session.boardingTime,
    sharerDepartureAt: session.departureTime,
    preciseControlEnabled: control.value,
    zones: zones && own && [...zones, ...own.get(userId)!],
  });
  if (!plan.ok) {
    sendError(res, plan.status === 400 ? "invalid_payload" : "conflict", plan.message, { exposeDetail: true, reason: plan.reason });
    return;
  }
  const stopped = await stoppedSince(sc, userId, session.id, came, before); if (stopped) { sendError(res, "conflict", STOPPED, { reason: "stopped" }); return; } if (stopped === null) { sendError(res, "degraded_unavailable", STOP_UNREAD); return; }
  const written = await upsertCrewGrant(sc, { crewId: crew.value.crew.id, userId, sessionId: session.id }, plan.grant, came.inTime);
  const since = written.ok || written.reason === "write_unconfirmed" ? await stoppedSince(sc, userId, session.id, came, before) : false; if (!written.ok && since === false) { sendWriteFailure(res, written.reason, "Your location was not shared. Please try again."); return; }
  if (!written.ok || since !== false) { const ended = await deleteCrewGrants(sc, crew.value.crew.id, [userId], { grantedAt: plan.grant.grantedAt }); if (!written.ok || !ended.ok) sendWriteFailure(res, "write_unconfirmed", ""); else if (since) sendError(res, "conflict", STOPPED_AFTER_WRITE, { reason: "stopped" }); else sendError(res, "degraded_unavailable", STOP_UNREAD_AFTER_WRITE); return; }
  // Precision and times only. A label or a coordinate in the audit log would
  // be a second, longer-lived copy of the thing this share is scoped to end.
  await emitLayoverEvent(sc, session.id, userId, "crew_location_shared", {
    crewId: crew.value.crew.id,
    precision: written.value.precision,
    endsAt: written.value.expiresAt,
  });
  res.json({ ok: true, mine: crewLocationViewOf(written.value), endsBecause: plan.endsBecause, downgraded: plan.downgraded });
}));

router.delete("/airport/sessions/:id/crew/location", asyncHandler(async (req, res) => {
  // No flag gate on purpose — see the header.
  const gate = await ownedSession(req, res, { surfaceGated: false, came: arrival() });
  if (!gate) return;
  const { sc, userId, session, came } = gate;
  noteStop(userId, session.id, came.order); await writeStopNote(sc, userId, session.id, AbortSignal.timeout(NOTE_LIMIT_MS)); const stopped = await deleteOwnGrants(sc, userId, session.id); // in this order: see stoppedSince
  if (!stopped.ok) { sendWriteFailure(res, stopped.reason, "Your location could not be un-shared. Please try again.", "Rumazi could not confirm that sharing stopped, so you may still be sharing. Please press Stop again."); return; }
  if (stopped.value > 0) await emitLayoverEvent(sc, session.id, userId, "crew_location_stopped", { count: stopped.value });
  res.json({ ok: true, stopped: stopped.value });
}));

router.put("/airport/sessions/:id/crew/location/precise-control", asyncHandler(async (req, res) => {
  const gate = await ownedSession(req, res, { surfaceGated: true, came: arrival() });
  if (!gate) return;
  const { sc, userId, came } = gate;
  if (!(await isFlagEnabled(sc, "layover_crew_location_enabled"))) { sayNotOn(res, await readFlagState(sc, "layover_crew_location_enabled"), () => sendError(res, "feature_disabled", "Crew location sharing is not switched on.")); return; }
  const parsed = preciseControlSchema.safeParse(req.body ?? {});
  if (!parsed.success) { sendError(res, "invalid_payload", "enabled (boolean) is required, and nothing else", { exposeDetail: true }); return; }

  const nowMs = Date.now();
  const crew = await activeCrewForUser(sc, userId, new Date(nowMs).toISOString());
  if (!crew.ok) { sendError(res, "degraded_unavailable", UNREADABLE); return; }
  if (!crew.value || crew.value.membership.sessionId !== gate.session.id || !sessionLive(gate.session)) { sendError(res, "conflict", "You are not in a crew on this layover.", { reason: "not_in_crew" }); return; } // census-layover §85 (audit A1): the same one rule as the share and the read

  const written = await writePreciseControl(sc, crew.value.crew.id, userId, parsed.data.enabled, new Date(nowMs).toISOString(), came.inTime);
  if (!written.ok) { sendWriteFailure(res, written.reason, "Your setting was not saved. Please try again."); return; }
  if (!parsed.data.enabled) {
    // Off means off now: an exact share does not run out its clock after the
    // traveller withdrew the permission it was made under. (3996's trigger does
    // the same at the database; this does not rely on it.)
    const ended = await deleteCrewGrants(sc, crew.value.crew.id, [userId], { precision: "exact" });
    if (!ended.ok) { sendWriteFailure(res, ended.reason, "Exact sharing is off, but your exact share could not be ended. Please stop sharing.", "Exact sharing is off, but Rumazi could not confirm that your exact share has ended. Please stop sharing."); return; }
  }
  res.json({ ok: true, preciseControl: { enabled: written.value } });
}));

/** Says how long a share still runs, counted when the answer leaves: the reader's own clock may be wrong. */
function withTimeLeft<T extends { endsAt: string }>(share: T): T & { secondsRemaining: number } {
  return { ...share, secondsRemaining: Math.max(0, Math.floor((Date.parse(share.endsAt) - Date.now()) / 1000)) };
}

/**
 * An app gives up on a change after fifteen seconds, but the request goes on here. So that the app can know when the
 * change cannot be saved any more, a write is not sent to the database after `WRITE_LIMIT_MS`, and `lateWriteSeconds`
 * names that limit plus ten seconds for a write that was sent just before it: the database's own limit for one
 * statement is eight. It is longer than the app waits, so nobody who still waits is turned away by it.
 */
const WRITE_LIMIT_MS = 20_000;
const LATE_WRITE_SECONDS = WRITE_LIMIT_MS / 1000 + 10;
const NOT_CONFIRMED = "Rumazi could not confirm this, so it may or may not have been saved. Check it before you try again.";

/** `write_unconfirmed` tells the app to read again and to keep its Stop. An older app shows only the text. */
function sendWriteFailure(res: any, reason: string, refused: string, unconfirmed = NOT_CONFIRMED): void {
  if (reason === "write_unconfirmed") sendError(res, "degraded_unavailable", unconfirmed, { reason });
  else sendError(res, "degraded_unavailable", refused);
}

/**
 * A Stop also ends a share request that is still being worked on, here or on another instance. The Stop is noted, in
 * this process and in the database, before it deletes; a share looks for a new note before and after it writes. So a
 * share that is saved before the delete is removed by it, and one that is saved after it finds the note and removes
 * itself. An instance whose clock is behind the database's can also refuse a new share made shortly after a Stop.
 *
 * What this does not reach: a request that arrives after the Stop, or whose first look came after the note on an
 * instance whose clock is ahead of the database's; a share that the database saves after its answer was lost, for then the
 * look and the removal can come before it; and a share on another instance when the note could not be written or that
 * instance stopped before its last look. The app therefore says after a Stop that an unanswered request may still arrive.
 */
let arrivals = 0; interface Arrival { order: number; at: number; inTime: AbortSignal }
const stops = new Map<string, { arrived: number; at: number }>(); const arrival = (): Arrival => ({ order: ++arrivals, at: Date.now(), inTime: AbortSignal.timeout(WRITE_LIMIT_MS) });
/** Only about this one request: an earlier share may still run when the Stop could not delete it. */
const STOPPED = "You pressed Stop after this, so this request to share was not carried out.";
const STOPPED_AFTER_WRITE = "You pressed Stop after this, so the share from this request was ended.";
const STOP_UNREAD = "Rumazi could not check whether you pressed Stop, so your location was not shared. Please try again.";
const STOP_UNREAD_AFTER_WRITE = "Rumazi could not check whether you pressed Stop, so this share was ended. Please try again.";
/** The note must not keep the delete waiting: after this the Stop goes on without it. */
const NOTE_LIMIT_MS = 3_000;

function noteStop(userId: string, sessionId: string, arrived: number): void {
  const now = performance.now();
  for (const [key, stop] of stops) if (now - stop.at > LATE_WRITE_SECONDS * 1000) stops.delete(key); // no older share is still written
  const key = `${userId} ${sessionId}`;
  stops.set(key, { arrived: Math.max(arrived, stops.get(key)?.arrived ?? 0), at: now });
}
/** Null: it could not be checked. `before`: the notes that were there when the share request was first looked at. */
async function stoppedSince(
  sc: SupabaseClient, userId: string, sessionId: string, came: { order: number; at: number }, before: LocationRead<StopNote[]>,
): Promise<boolean | null> {
  if ((stops.get(`${userId} ${sessionId}`)?.arrived ?? 0) > came.order) return true;
  if (!before.ok) return null;
  const now = await readStopNotes(sc, sessionId);
  return now.ok ? now.value.some((n) => Date.parse(n.at) > came.at || !before.value.some((b) => b.id === n.id)) : null;
}

/**
 * For a flag that did not read as on. "Off" is said only when it was read: an app that is told so stops showing the
 * feature, although a share may still run. A flag that could not be read is no answer, so the app asks again.
 */
function sayNotOn(res: any, state: "on" | "off" | "unknown", off: () => void): void {
  if (state === "off") off();
  else sendError(res, "degraded_unavailable", "Rumazi could not check whether crew locations are switched on, so nothing was changed. Please try again.");
}

export default router;
