/**
 * LayoverCrewStore — the persistence half of §14 Layover Crew.
 *
 * census-layover L28 (`layover_crews`) and L29 (`layover_crew_members`) both
 * read "Absent.", and L185/L186/L188 score `LayoverCrewService.join/create/leave`
 * NOT-BUILT with the same one-word reason: "No crew."
 *
 * The CONSTRAINT SOLVER is not absent. `services/airport/LayoverCrewService.ts`
 * already implements §14.1 in full — `sharedReturnBy`, `certifyCrewPlan`,
 * per-branch feasibility, split plans, the location-precision ladder — and it
 * is pure: members arrive as an argument and it imports no Supabase client.
 *
 * This module supplies the members. It does four things and decides nothing:
 * create, join, leave, read. Every judgement about whether a crew's plan works
 * belongs to `certifyCrewPlan` and is made in the route from what this returns.
 *
 * ── EVERY READ REFUSES RATHER THAN RETURNING AN EMPTY CREW ───────────────────
 * Each function returns a discriminated result. None of them returns `[]` for a
 * failed read. This is not defensive style, it is the specific defect
 * census-layover has now found four separate times on this domain (§21.4,
 * §23.1: "an unreadable block list was served as an empty city") — an outage
 * rendering as an honest-looking absence.
 *
 * It is worse for a crew than for a list. "Nobody is in your crew" and "we
 * could not read your crew" produce the same screen, and the traveller who
 * believes the first one walks away from people who are waiting for them.
 *
 * ── WHAT THIS MODULE REFUSES TO DECIDE ───────────────────────────────────────
 * WHO MAY SEE A MEMBER. A crew is a list of people, and membership is only the
 * first of three gates: blocks in both directions, and the sharing preferences
 * and ghost mode that `publishableUserIds` reads, are the other two. That
 * composition already exists in the route layer (`cityPresence`), and this
 * module returns raw membership so the route can apply it. Answering it here
 * would fork the rule. The one place the rule must run INSIDE a write — who
 * may join a crew, given who is already in it — takes it as an argument
 * (`CrewAdmission`, supplied by `LayoverCrewVisibility.blockAdmission`), so the
 * store owns the moment and the route layer still owns the rule.
 *
 * ── STORAGE ──────────────────────────────────────────────────────────────────
 * `layover_crews` and `layover_crew_members`, created by migration 2984.
 *
 * APPLIED, and this line used to say the opposite. Until 2026-09-16 it read
 * "written, NOT applied — see docs/BUILD-BACKLOG.md", which was true when it
 * was written and false afterwards: census-layover §26.1 records 2984 applied
 * to production (`ajrurzioarfkagpuxfnb`) and to CI, each inside `BEGIN … COMMIT`
 * with the file's own postcondition block and a `schema_migration_ledger` row,
 * and both tables re-probed after the fact rather than assumed.
 *
 * Both tables have RLS on and — re-probed in that same pass — ZERO policies and
 * ZERO `anon`/`authenticated` grants. A client reaches nothing, every access
 * here is on the service role, and there is therefore no database-level scope
 * underneath this module: the route layer is the ONLY answer to who may join a
 * crew and who may see a crewmate, not the looser of two. That is what makes
 * `joinCrew`'s city check load-bearing rather than belt-and-braces.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { logger as rootLogger } from "../../lib/logger.js";

const logger = rootLogger.child({ service: "LayoverCrewStore" });

/**
 * NOTE FOR ANYONE TIDYING THIS UP: the `.from(...)` call sites in this file
 * deliberately write the table name as a STRING LITERAL rather than using this
 * constant, and replacing them with the constant would be a regression.
 *
 * `check:write-path-columns` resolves a write/read site only when it can see
 * `.from("<literal>")` in the AST. `.from(CONSTANT)` is a `dynamic table name`
 * blind spot: the check cannot tell which table the payload belongs to, so it
 * cannot diff those columns against the live schema at all — which is the whole
 * failure class it exists to catch (a route writing a column before its
 * migration is applied live). This constant stays exported because the tests
 * import it; the call sites use the literal because that is what makes them
 * checkable.
 */
export const CREW_TABLE = "layover_crews";
export const CREW_MEMBER_TABLE = "layover_crew_members";

/**
 * The largest crew this surface will assemble, independent of a row's own
 * `max_members`. A second, lower ceiling in code is not redundancy: the column
 * bounds what a crew may be created with, and this bounds what one READ will
 * certify, so a row edited out of band cannot make the route fan out into an
 * unbounded number of per-member session reads.
 */
export const CREW_READ_LIMIT = 12;

/** How long a crew lives if nothing closes it. */
export const CREW_TTL_MINUTES = 12 * 60;

export interface CrewRow {
  id: string;
  city: string;
  airportRef: string | null;
  createdBy: string;
  createdSessionId: string;
  title: string;
  meetingPointLabel: string | null;
  status: "open" | "closed" | "disbanded";
  maxMembers: number;
  expiresAt: string;
  createdAt: string;
}

export interface CrewMemberRow {
  crewId: string;
  userId: string;
  sessionId: string;
  role: "owner" | "member";
  joinedAt: string;
}

type Fail = { ok: false; reason: "read_failed" };
export type CrewRead<T> = { ok: true; value: T } | Fail;

const FAILED: Fail = { ok: false, reason: "read_failed" };

function toCrew(r: Record<string, any>): CrewRow {
  return {
    id: r.id,
    city: r.city,
    airportRef: r.airport_ref ?? null,
    createdBy: r.created_by,
    createdSessionId: r.created_session_id,
    title: r.title,
    meetingPointLabel: r.meeting_point_label ?? null,
    status: r.status,
    maxMembers: r.max_members,
    expiresAt: r.expires_at,
    createdAt: r.created_at,
  };
}

function toMember(r: Record<string, any>): CrewMemberRow {
  return {
    crewId: r.crew_id,
    userId: r.user_id,
    sessionId: r.session_id,
    role: r.role,
    joinedAt: r.joined_at,
  };
}

/**
 * Cities are compared lower-cased and trimmed, everywhere, in exactly one
 * place. `cityPresence` does the same normalisation inline; two spellings of
 * one city that compare unequal would silently split a crew's discovery list in
 * half, and the halves would each look like an empty city.
 */
export function canonCity(city: string): string {
  return city.trim().toLowerCase();
}

// ── reads ────────────────────────────────────────────────────────────────────

/**
 * The crew this traveller is currently in, or null when they are in none.
 *
 * `null` means MEASURED ABSENCE and is only ever returned from a successful
 * read; a failed read is `ok: false`.
 */
export async function activeCrewForUser(
  db: SupabaseClient,
  userId: string,
  nowIso: string,
): Promise<CrewRead<{ crew: CrewRow; membership: CrewMemberRow } | null>> {
  const { data: mem, error: memErr } = await db
    .from("layover_crew_members")
    .select("crew_id,user_id,session_id,role,joined_at")
    .eq("user_id", userId)
    .is("left_at", null)
    .limit(CREW_READ_LIMIT);
  if (memErr || !mem) { // supabase-js makes an empty 404 "no error" without data: that is not "in no crew"
    logger.warn("crew membership read failed — refusing rather than reporting no crew");
    return FAILED;
  }
  const memberships = mem.map((r) => toMember(r as Record<string, any>));
  if (memberships.length === 0) return { ok: true, value: null };

  const { data: crews, error: crewErr } = await db
    .from("layover_crews")
    .select("id,city,airport_ref,created_by,created_session_id,title,meeting_point_label,status,max_members,expires_at,created_at")
    .in("id", memberships.map((m) => m.crewId))
    .gt("expires_at", nowIso)
    .neq("status", "disbanded")
    .limit(CREW_READ_LIMIT);
  if (crewErr || !crews) {
    logger.warn("crew read failed — refusing rather than reporting no crew");
    return FAILED;
  }
  const stored = crews.map((r) => toCrew(r as Record<string, any>)), over = await endedLayovers(db, [...memberships.map((m) => m.sessionId), ...stored.map((c) => c.createdSessionId)], Date.parse(nowIso)); if (!over) return FAILED;
  const live = stored.filter((c) => !over.has(c.createdSessionId) && memberships.some((m) => m.crewId === c.id && !over.has(m.sessionId))); // whose own layover is over is in no crew, and a crew ends with its founder's
  if (live.length === 0) return { ok: true, value: null };

  // Newest first. A traveller should be in one crew at a time — `joinCrew` refuses a
  // second — but a stale membership is filtered above rather than treated as impossible.
  live.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  const crew = live[0];
  const membership = memberships.find((m) => m.crewId === crew.id)!;
  return { ok: true, value: { crew, membership } };
}

/**
 * Who is in the crew: whoever has not left it AND is still on their layover.
 *
 * A member whose layover has ended, or whose flight has left, takes no place,
 * is not counted, and does not set the time by which the others have to be
 * back. Their row may still say that they are in: nobody is there to press
 * "leave". A layover that cannot be FOUND is another thing. Its member stays,
 * without a deadline, and the crew's shared one is then unknown.
 */
export async function crewMembers(
  db: SupabaseClient,
  crewId: string,
): Promise<CrewRead<CrewMemberRow[]>> {
  const read = await membersByLayover(db, crewId, Date.now());
  if (!read.ok) return read;
  return { ok: true, value: read.value.here.slice(0, CREW_READ_LIMIT) };
}

/**
 * The live members of several crews at once, keyed by crew id.
 *
 * Exists for the BLOCK check on crew discovery (`LayoverCrewVisibility.ts`): a
 * crew may be offered to a traveller only when none of its members is in a
 * block relation with them, so the list cannot be filtered without knowing who
 * is in each crew. One bounded read rather than one per crew.
 *
 * ── A TRUNCATED READ IS A FAILED READ ────────────────────────────────────────
 * `CREW_READ_LIMIT` bounds how many members one crew read certifies, so a page
 * of `crewIds.length × CREW_READ_LIMIT` rows holds every member of every crew
 * the store will ever serve. The read asks for ONE MORE than that. If that row
 * arrives, some crew has more members than any read here can see — a row edited
 * out of band — and the member list is incomplete. Clearing a crew against an
 * incomplete member list is exactly how a blocked member slips through, so the
 * whole read is refused rather than answered from the page that fitted.
 */
export async function liveMembersOfCrews(
  db: SupabaseClient,
  crewIds: readonly string[],
): Promise<CrewRead<Map<string, CrewMemberRow[]>>> {
  const byCrew = new Map<string, CrewMemberRow[]>();
  if (crewIds.length === 0) return { ok: true, value: byCrew };
  const ceiling = crewIds.length * CREW_READ_LIMIT;
  const { data, error } = await db
    .from("layover_crew_members")
    .select("crew_id,user_id,session_id,role,joined_at")
    .in("crew_id", crewIds as string[])
    .is("left_at", null)
    .limit(ceiling + 1);
  if (error) {
    logger.warn({ crews: crewIds.length }, "crew member read failed — refusing rather than clearing crews against nobody");
    return FAILED;
  }
  const rows = (data ?? []).map((r) => toMember(r as Record<string, any>));
  if (rows.length > ceiling) {
    logger.warn({ crews: crewIds.length, rows: rows.length }, "crew member read hit its ceiling — refusing rather than clearing crews against a partial member list");
    return FAILED;
  }
  for (const m of rows) {
    const list = byCrew.get(m.crewId) ?? [];
    list.push(m);
    byCrew.set(m.crewId, list);
  }
  return { ok: true, value: byCrew };
}

/** Open, unexpired crews in one city, excluding any the caller is already in. */
export async function openCrewsInCity(
  db: SupabaseClient,
  city: string,
  nowIso: string,
  limit = 20,
): Promise<CrewRead<CrewRow[]>> {
  const { data, error } = await db
    .from("layover_crews")
    .select("id,city,airport_ref,created_by,created_session_id,title,meeting_point_label,status,max_members,expires_at,created_at")
    .eq("city", canonCity(city))
    .eq("status", "open")
    .gt("expires_at", nowIso)
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) {
    logger.warn({ city }, "open crew read failed — refusing rather than serving an empty city");
    return FAILED;
  }
  const crews = (data ?? []).map((r) => toCrew(r as Record<string, any>)), over = await endedLayovers(db, crews.map((c) => c.createdSessionId), Date.parse(nowIso)); return over ? { ok: true, value: crews.filter((c) => !over.has(c.createdSessionId)) } : FAILED;
}

// ── writes ───────────────────────────────────────────────────────────────────

export type CrewWrite<T> =
  | { ok: true; value: T }
  | {
      ok: false;
      reason:
        | "read_failed"
        | "write_failed"
        | "already_in_a_crew"
        | "crew_full"
        | "crew_unavailable"
        /**
         * The joiner's layover is not in the crew's city. Discovery has always
         * been city-scoped (`openCrewsInCity`); until this reason existed the
         * ACTION behind it was not, so a crew id was enough to join a crew on
         * another continent. See `joinCrew`.
         */
        | "city_mismatch" | /** The caller's own layover has ended, or their flight has left. */ "layover_over"; /** The crew this was stored in all the same: only reading it afterwards failed. */ stored?: string;
    };

export interface CreateCrewInput {
  userId: string;
  sessionId: string;
  city: string;
  airportRef: string | null;
  title: string;
  meetingPointLabel: string | null;
  maxMembers: number;
  /**
   * The crew must not outlive the founder's layover. Passed in rather than
   * computed here because the route already holds the certified record, and
   * a second derivation of "when is this layover over" is the duplicate
   * time-budget logic L6 exists to prevent.
   */
  expiresAt: string;
}

/**
 * Create a crew and put the creator in it as owner. The same request again gets the crew that is there. See `decideCrew`.
 *
 * NOT A TRANSACTION, and the failure is handled rather than hoped away:
 * supabase-js has no client-side transaction, so the crew row lands first and
 * the owner membership second. If the second insert fails the crew is
 * DISBANDED immediately — an ownerless crew is discoverable, joinable, and has
 * no member whose deadline could certify it, which is worse than no crew.
 */
export async function createCrew(
  db: SupabaseClient,
  input: CreateCrewInput,
  nowIso: string,
): Promise<CrewWrite<{ crew: CrewRow; members: CrewMemberRow[]; changed: boolean }>> {
  const decided = await decideCrew(db, "layover_crew_create", creationArgs(input)); if (decided) return decided; const existing = await activeCrewForUser(db, input.userId, nowIso);
  if (!existing.ok) return { ok: false, reason: "read_failed" };
  if (existing.value) return sameRequest(existing.value.crew, input) ? await crewAsStored(db, existing.value.crew, false) : { ok: false, reason: "already_in_a_crew" }; if (!(await leaveHiddenCrews(db, input.userId, nowIso)).ok) return { ok: false, reason: "write_failed" };

  const { data: crewData, error: crewErr } = await db
    .from("layover_crews")
    .insert({
      city: canonCity(input.city),
      airport_ref: input.airportRef,
      created_by: input.userId,
      created_session_id: input.sessionId,
      title: input.title,
      meeting_point_label: input.meetingPointLabel,
      status: "open",
      max_members: input.maxMembers,
      expires_at: input.expiresAt,
    })
    .select("id,city,airport_ref,created_by,created_session_id,title,meeting_point_label,status,max_members,expires_at,created_at")
    .maybeSingle();
  if (crewErr || !crewData) {
    logger.warn("crew insert failed");
    return { ok: false, reason: "write_failed" };
  }
  const crew = toCrew(crewData as Record<string, any>);

  const { error: memErr } = await db.from("layover_crew_members").insert({
    crew_id: crew.id,
    user_id: input.userId,
    session_id: input.sessionId,
    role: "owner",
  });
  if (memErr) {
    logger.warn("owner membership insert failed — disbanding the ownerless crew");
    // Best effort, and its failure is logged rather than swallowed: if this
    // also fails the crew is open with no members, which `certifyCrewPlan`
    // reports as `no_members` and therefore infeasible — visible, not silent.
    const { error: undoErr } = await db
      .from("layover_crews")
      .update({ status: "disbanded", updated_at: nowIso })
      .eq("id", crew.id);
    if (undoErr) logger.error("could not disband ownerless crew");
    return { ok: false, reason: "write_failed" };
  }

  return { ok: true, value: { crew, members: [{ crewId: crew.id, userId: input.userId, sessionId: input.sessionId, role: "owner", joinedAt: nowIso }], changed: true } };
}

/**
 * Join an open crew.
 *
 * THE CAPACITY CHECK IS A READ, AND A FAILED READ REFUSES THE JOIN. There is no
 * database-level count constraint (a row count is not something a CHECK can
 * see), so `max_members` is enforced here — which means an unreadable member
 * list is an unenforced capacity limit, and the join must not proceed on one.
 * This is the same rule the stops route already applies to `MAX_STOPS`.
 *
 * The composite primary key (crew_id, user_id) is what makes a double-tapped
 * join a constraint violation rather than a second row; whoever left has such a
 * row too, and `comeBack` takes the mark away. What is held: see `decideCrew`.
 *
 * ── THE CITY IS PART OF THE JOIN, NOT JUST PART OF THE LIST ──────────────────
 * `input.city` is the city the JOINER's layover is in, and a crew in any other
 * city is refused. This is not defensive tidiness; it closes a measured defect.
 * Discovery (`openCrewsInCity`) has always filtered on city and both the GET
 * and the POST-create routes refuse outright when the city is unknown, but the
 * join took a crew id from the URL and asked nothing. Staged against the real
 * router, a traveller at an airport whose city is *not known at all* joined a
 * Taoyuan crew and came back:
 *
 *     "sharedReturnBy": "…T15:42Z", "bindingMemberIds": ["scope-user-b"]
 *
 * — the remote joiner BINDING the shared deadline for everyone actually in
 * Taoyuan, because §14.1's `shared_return_by` is a minimum over all members.
 * The founder was told to be back four hours early by someone who was not
 * there. Membership is also the first of the three gates `crewMemberCards`
 * applies, so an unscoped join is a widening of who gets past it.
 *
 * The check sits directly after the crew row is read, so it applies to a
 * re-join exactly as it applies to a first join: a membership that should never
 * have existed is not re-confirmed by tapping again. Comparison is through
 * `canonCity` on both sides — the stored city is already canonical (`createCrew`
 * writes it that way) and the caller's is not.
 */
/**
 * May this traveller join a crew whose members are `memberIds`?
 *
 * The RULE is not this module's to hold — "WHO MAY SEE A MEMBER" is the route
 * layer's (see the header), and a crew is a way of putting people in the same
 * place, so the block list is the first question it asks. What this module
 * owns is the MOMENT: `joinCrew` is the only place that knows the members and
 * has not yet written, so the route hands its rule in and the store asks it
 * there. `memberIds` carries the founder and every live member, minus the
 * joiner.
 *
 *   "admit"    nobody in the crew stands in the way.
 *   "refuse"   somebody does. Reported as `crew_unavailable` — the same answer
 *              as a crew that has closed — so a refusal never tells the joiner
 *              that a person in that crew has blocked them, or that they have
 *              blocked somebody in it.
 *   "unknown"  the rule could not be evaluated (an unreadable block list).
 *              Reported as `read_failed`; the join does not happen.
 */
export type CrewAdmission = (memberIds: string[]) => Promise<"admit" | "refuse" | "unknown">;

export async function joinCrew(
  db: SupabaseClient,
  input: { userId: string; sessionId: string; crewId: string; city: string; admit: CrewAdmission },
  nowIso: string,
): Promise<CrewWrite<{ crew: CrewRow; members: CrewMemberRow[]; changed: boolean }>> {
  const existing = await activeCrewForUser(db, input.userId, nowIso);
  if (!existing.ok) return { ok: false, reason: "read_failed" };
  if (existing.value && existing.value.crew.id !== input.crewId) {
    return { ok: false, reason: "already_in_a_crew" };
  }

  const { data: crewData, error: crewErr } = await db
    .from("layover_crews")
    .select("id,city,airport_ref,created_by,created_session_id,title,meeting_point_label,status,max_members,expires_at,created_at")
    .eq("id", input.crewId)
    .eq("status", "open")
    .gt("expires_at", nowIso)
    .maybeSingle();
  if (crewErr) {
    logger.warn("crew read failed on join");
    return { ok: false, reason: "read_failed" };
  }
  if (!crewData) return { ok: false, reason: "crew_unavailable" };
  const crew = toCrew(crewData as Record<string, any>);

  // A crew is a CITY-level thing. Refused BEFORE the capacity read and before
  // any write, so a mismatched join costs one read and leaves nothing behind.
  if (crew.city !== canonCity(input.city)) {
    logger.warn(
      { crewCity: crew.city, joinerCity: canonCity(input.city) },
      "crew join refused — the joiner's layover is in another city",
    );
    return { ok: false, reason: "city_mismatch" };
  }

  const before = await membersByLayover(db, crew.id, Date.now()), over = await endedLayovers(db, [crew.createdSessionId], Date.parse(nowIso));
  if (!before.ok || !over) return { ok: false, reason: "read_failed" }; if (over.has(crew.createdSessionId)) return { ok: false, reason: "crew_unavailable" }; // its founder's layover is over, and so is the crew

  // WHO IS ALREADY HERE decides whether this traveller may be, and it is asked
  // BEFORE the capacity answer and before any write: a refused join must leave
  // nothing behind and must not be distinguishable, by its reason, from a crew
  // that closed. Asked for a re-join too, for the city check's reason — a
  // membership that should not exist is not re-confirmed by tapping again.
  const others = new Set<string>([crew.createdBy, ...before.value.here.map((m) => m.userId), ...before.value.gone.map((m) => m.userId)]);
  others.delete(input.userId);
  const admission = await input.admit([...others]);
  if (admission === "unknown") return { ok: false, reason: "read_failed" };
  if (admission === "refuse") {
    // No user ids in the log line: that two people are in a block relation is
    // not something an operational log needs to carry.
    logger.warn("crew join refused — a member is in a block relation with the joiner");
    return { ok: false, reason: "crew_unavailable" };
  }

  const decided = await decideCrew(db, "layover_crew_join", { p_user: input.userId, p_session: input.sessionId, p_crew: crew.id, p_city: canonCity(input.city) });
  if (decided) return decided;
  const alreadyIn = before.value.here.some((m) => m.userId === input.userId);
  if (!alreadyIn && before.value.here.length >= crew.maxMembers) return { ok: false, reason: "crew_full" };
  let changed = false;
  if (!alreadyIn) {
    if (!(await markGone(db, crew.id, before.value.gone.map((m) => m.userId), nowIso)) || !(await leaveHiddenCrews(db, input.userId, nowIso, crew.id)).ok) return { ok: false, reason: "write_failed" };
    const { error } = await db.from("layover_crew_members").insert({
      crew_id: crew.id,
      user_id: input.userId,
      session_id: input.sessionId,
      role: "member",
    });
    // 23505: there is a row. The same tap came twice, or they had left and are back.
    const back = (error as { code?: string } | null)?.code === "23505" ? await comeBack(db, { crewId: crew.id, userId: input.userId, sessionId: input.sessionId }, nowIso) : error ? null : true;
    if (back === null) {
      logger.warn("crew member insert failed"); return { ok: false, reason: "write_failed" };
    }
    changed = back;
  }

  const after = await crewMembers(db, crew.id);
  if (!after.ok) return { ok: false, reason: "read_failed", ...(changed ? { stored: crew.id } : {}) };
  return { ok: true, value: { crew, members: after.value, changed } };
}

/**
 * Leave a crew. The owner leaving DISBANDS it. `changed` is false when another request had done it just before.
 *
 * Disbanding rather than promoting a new owner is deliberate: the crew's
 * `created_session_id` and `expires_at` are the founder's, so a crew that
 * outlives its founder is certified against a layover that has ended. Handing
 * it to someone else would need a re-derivation of both from the new owner's
 * session, which is a decision about whose deadline binds — and §14.1 is
 * explicit that the shared deadline is a minimum over everyone, not a property
 * of whoever happens to hold the crew.
 */
export async function leaveCrew(
  db: SupabaseClient,
  input: { userId: string; crewId: string; /** The joining that is ended: whoever has left and joined again meanwhile stays. */ joinedAt: string },
  nowIso: string,
): Promise<CrewWrite<{ disbanded: boolean; changed: boolean }>> {
  const { data: memData, error: memErr } = await db
    .from("layover_crew_members")
    .select("crew_id,user_id,session_id,role,joined_at")
    .eq("crew_id", input.crewId)
    .eq("user_id", input.userId)
    .is("left_at", null)
    .maybeSingle();
  if (memErr) {
    logger.warn("crew membership read failed on leave");
    return { ok: false, reason: "read_failed" };
  }
  if (!memData || toMember(memData as Record<string, any>).joinedAt !== input.joinedAt) return { ok: false, reason: "crew_unavailable" };
  const disbanded = toMember(memData as Record<string, any>).role === "owner";

  // The crew is closed FIRST and the founder's row is marked after that. The other way round, a close that failed left a
  // crew that was open for ever and that its founder could not reach any more.
  if (disbanded) {
    const { error: disbandErr } = await db
      .from("layover_crews")
      .update({ status: "disbanded", updated_at: nowIso })
      .eq("id", input.crewId)
      .neq("status", "disbanded");
    if (disbandErr) {
      // Nothing has happened yet: the same tap again starts from here.
      logger.error("crew could not be disbanded");
      return { ok: false, reason: "write_failed" };
    }
  }

  const { data: marked, error: leaveErr } = await db
    .from("layover_crew_members")
    .update({ left_at: nowIso })
    .eq("crew_id", input.crewId)
    .eq("user_id", input.userId)
    .eq("joined_at", input.joinedAt)
    .is("left_at", null)
    .select("user_id");
  if (leaveErr && !disbanded) {
    logger.warn("crew leave failed");
    return { ok: false, reason: "write_failed" };
  }
  // A closed crew has no members for any reader, so a founder whose row could not be marked is out all the same.
  if (leaveErr) logger.warn("crew disbanded, but its founder's row could not be marked");
  return { ok: true, value: { disbanded, changed: !!leaveErr || (marked ?? []).length > 0 } };
}

// ── who is still on their layover, and the one decision about a crew ─────────

const LAYOVER_IS_OVER = ["completed", "cancelled", "expired"];

/** Has this layover ended, or its flight left? A time that cannot be read does not end one. */
export function layoverIsOver(session: { status: unknown; departureTime: unknown }, nowMs: number): boolean {
  return LAYOVER_IS_OVER.includes(String(session.status)) || Date.parse(String(session.departureTime)) <= nowMs;
}

/** Of these layovers, those that are over. A layover that is not there is not one of them: whoever counts on it finds out. `null` when they could not be read. */
async function endedLayovers(db: SupabaseClient, sessionIds: string[], nowMs: number): Promise<Set<string> | null> {
  const ids = [...new Set(sessionIds)];
  if (ids.length === 0) return new Set();
  const { data, error } = await db.from("layover_sessions").select("id,status,departure_time").in("id", ids);
  if (error || !data) {
    logger.warn("layovers of a crew unreadable — refusing rather than guessing who is still there");
    return null;
  }
  return new Set((data as Array<Record<string, any>>).filter((s) => layoverIsOver({ status: s.status, departureTime: s.departure_time }, nowMs)).map((s) => String(s.id)));
}

/** The people of a crew who have not left it: those who are still on their layover, and those whose layover is over. */
async function membersByLayover(db: SupabaseClient, crewId: string, nowMs: number): Promise<CrewRead<{ here: CrewMemberRow[]; gone: CrewMemberRow[] }>> {
  const { data, error } = await db
    .from("layover_crew_members")
    .select("crew_id,user_id,session_id,role,joined_at")
    .eq("crew_id", crewId)
    .is("left_at", null)
    .order("joined_at", { ascending: true })
    .limit(CREW_READ_LIMIT * 2);
  if (error) {
    logger.warn("crew member read failed — refusing rather than serving an empty crew");
    return FAILED;
  }
  const rows = (data ?? []).map((r) => toMember(r as Record<string, any>)), over = await endedLayovers(db, rows.map((m) => m.sessionId), nowMs);
  return over ? { ok: true, value: { here: rows.filter((m) => !over.has(m.sessionId)), gone: rows.filter((m) => over.has(m.sessionId)) } } : FAILED;
}

type CrewDecision = CrewWrite<{ crew: CrewRow; members: CrewMemberRow[]; changed: boolean }>;
const REFUSED_BY_STORE = ["already_in_a_crew", "crew_full", "crew_unavailable", "city_mismatch", "layover_over"] as const;

/** The request to form a crew, as 4478's function takes it. */
function creationArgs(input: CreateCrewInput): Record<string, unknown> {
  return {
    p_user: input.userId, p_session: input.sessionId, p_city: canonCity(input.city), p_airport_ref: input.airportRef, p_title: input.title,
    p_meeting_point: input.meetingPointLabel, p_max_members: input.maxMembers, p_expires_at: input.expiresAt,
  };
}

/**
 * Asks 4478, which decides and writes in one transaction with the traveller and the crew held: two people cannot take the
 * last place, nobody joins a crew that is just being closed, and nobody is in two crews. `null` on a database without its
 * functions: the caller then looks and writes by itself, as before.
 */
async function decideCrew(db: SupabaseClient, fn: "layover_crew_create" | "layover_crew_join", args: Record<string, unknown>): Promise<CrewDecision | null> {
  const { data, error } = await db.rpc(fn, args);
  if (error) {
    if (["PGRST202", "42883"].includes(String((error as { code?: string }).code))) return null;
    logger.warn({ code: (error as { code?: string }).code }, "crew decision failed");
    return { ok: false, reason: "write_failed" };
  }
  const answer = (data ?? {}) as { result?: string; changed?: boolean; crew?: Record<string, any> };
  if (answer.result === "ok" && answer.crew) return await crewAsStored(db, toCrew(answer.crew), answer.changed === true);
  return { ok: false, reason: REFUSED_BY_STORE.find((r) => r === answer.result) ?? "write_failed" };
}

/** The crew with the people who are in it now. */
async function crewAsStored(db: SupabaseClient, crew: CrewRow, changed: boolean): Promise<CrewDecision> {
  const members = await crewMembers(db, crew.id);
  return members.ok ? { ok: true, value: { crew, members: members.value, changed } } : { ok: false, reason: "read_failed", ...(changed ? { stored: crew.id } : {}) };
}

/** Is this the crew that this very request has made before? */
function sameRequest(crew: CrewRow, input: CreateCrewInput): boolean {
  return crew.createdBy === input.userId && crew.createdSessionId === input.sessionId && crew.title === input.title
    && crew.meetingPointLabel === input.meetingPointLabel && crew.maxMembers === input.maxMembers;
}

/** Without 4478: members whose layover is over give up their places, so that what they left in the crew goes with them. */
async function markGone(db: SupabaseClient, crewId: string, userIds: string[], nowIso: string): Promise<boolean> {
  if (userIds.length === 0) return true;
  const { error } = await db.from("layover_crew_members").update({ left_at: nowIso }).eq("crew_id", crewId).in("user_id", userIds).is("left_at", null);
  if (error) logger.warn("members whose layover is over could not be marked as gone");
  return !error;
}

/** Without 4478: joins again after leaving. False when the row says already that they are in; null when it failed. */
async function comeBack(db: SupabaseClient, who: { crewId: string; userId: string; sessionId: string }, nowIso: string): Promise<boolean | null> {
  const { data, error } = await db.from("layover_crew_members").update({ left_at: null, session_id: who.sessionId, joined_at: nowIso })
    .eq("crew_id", who.crewId).eq("user_id", who.userId).not("left_at", "is", null).select("user_id");
  if (error) logger.warn("crew member could not be taken back");
  return error ? null : (data ?? []).length > 0;
}

export type MarkedIn = { crew_id: string; role: string; joined_at: string };

/**
 * The crews this traveller is marked in at this moment, or only `crewId`. Leave reads them before anything else and leaves
 * no others: a crew that is formed or joined while that request is on its way is a newer decision. The rows themselves say
 * which is newer; a comparison of times would depend on two clocks and on when the other request was stored.
 */
export async function markedCrews(db: SupabaseClient, userId: string, crewId: string | null = null): Promise<CrewRead<MarkedIn[]>> {
  const mine = db.from("layover_crew_members").select("crew_id,role,joined_at").eq("user_id", userId).is("left_at", null);
  const { data, error } = await (crewId ? mine.eq("crew_id", crewId) : mine);
  if (error || !data) { logger.warn("crews of a traveller unreadable — not told as left"); return FAILED; }
  return { ok: true, value: data as MarkedIn[] };
}

/**
 * Out of every running crew this traveller is still marked in, apart from `except`: those that no reader shows, because a
 * stored departure time has passed. That time may be corrected, and then the crew would be back with them and what they
 * shared in it. As in `leaveCrew`, a crew they founded is closed first. With `asked`, only those. Returns the crews that
 * this call has left; another one may have done it just before.
 */
export async function leaveHiddenCrews(db: SupabaseClient, userId: string, nowIso: string, except: string | null = null, asked: MarkedIn[] | null = null): Promise<CrewWrite<Array<{ crewId: string; disbanded: boolean }>>> {
  const read: CrewRead<MarkedIn[]> = asked ? { ok: true, value: asked } : await markedCrews(db, userId);
  if (!read.ok) return read;
  const marked = read.value.filter((m) => m.crew_id !== except);
  if (marked.length === 0) return { ok: true, value: [] };
  const { data: crews, error: crewsErr } = await db.from("layover_crews").select("id").in("id", marked.map((m) => m.crew_id)).neq("status", "disbanded").gt("expires_at", nowIso);
  if (crewsErr || !crews) { logger.warn("crews of a traveller unreadable — not told as left"); return { ok: false, reason: "read_failed" }; }
  const running = marked.filter((m) => (crews as Array<{ id: string }>).some((c) => c.id === m.crew_id));
  if (running.length === 0) return { ok: true, value: [] };
  const own = running.filter((m) => m.role === "owner").map((m) => m.crew_id);
  const { error: closeErr } = own.length === 0 ? { error: null } : await db.from("layover_crews").update({ status: "disbanded", updated_at: nowIso }).in("id", own).neq("status", "disbanded");
  const { data: left, error: leaveErr } = closeErr ? { data: null, error: closeErr } : await db.from("layover_crew_members").update({ left_at: nowIso }).eq("user_id", userId).in("crew_id", running.map((m) => m.crew_id)).in("joined_at", running.map((m) => m.joined_at)).is("left_at", null).select("crew_id");
  if (leaveErr) { logger.warn("a crew that is not shown could not be left"); return { ok: false, reason: "write_failed" }; }
  const mine = new Set(((left ?? []) as Array<{ crew_id: string }>).map((m) => m.crew_id));
  return { ok: true, value: running.filter((m) => mine.has(m.crew_id)).map((m) => ({ crewId: m.crew_id, disbanded: m.role === "owner" })) };
}

/**
 * Leave was asked for and there is no crew to leave: the same tap again, or the layover or the crew was over anyway. Tells
 * whether the crew that was meant, or else the one this traveller has left last on this layover, was their own, as the first
 * answer did. `null` = unreadable.
 */
export async function ownedLastCrew(db: SupabaseClient, input: { userId: string; sessionId: string; crewId: string | null }): Promise<boolean | null> {
  const mine = db.from("layover_crew_members").select("role,joined_at").eq("user_id", input.userId);
  const { data, error } = await (input.crewId ? mine.eq("crew_id", input.crewId) : mine.eq("session_id", input.sessionId))
    .order("left_at", { ascending: false, nullsFirst: false }).order("joined_at", { ascending: false }).limit(1);
  if (error) { logger.warn("last crew membership unreadable"); return null; }
  return ((data ?? []) as Array<{ role?: unknown }>)[0]?.role === "owner";
}

/**
 * A layover has just been ended: the crew its traveller founded with it closes, and they leave the crew they joined from it.
 * The readers above say the same without these marks, so a write that fails here is noted and never fails the ending.
 */
export async function leaveCrewsOfEndedLayover(db: SupabaseClient, input: { userId: string; sessionId: string }, nowIso: string): Promise<void> {
  const { error: crewErr } = await db.from("layover_crews").update({ status: "disbanded", updated_at: nowIso })
    .eq("created_session_id", input.sessionId).eq("created_by", input.userId).neq("status", "disbanded");
  const { error: memErr } = await db.from("layover_crew_members").update({ left_at: nowIso })
    .eq("session_id", input.sessionId).eq("user_id", input.userId).is("left_at", null);
  if (crewErr || memErr) logger.warn("a layover ended, but its crew rows could not be marked");
}
