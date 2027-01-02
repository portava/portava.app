/**
 * An administrator who is a person of the case is not one of its readers.
 *
 * Owner, 2026-12-18: "Keep safety reports confidential. Only authorized
 * administrators may see the reporter's identity and report contents."
 *
 * An administrator can also be a traveller or a Buddy. What was reported on a
 * booking of their own, about them, or by the other person of that booking, is
 * left out of every administrator's list they open: not shown as hidden, and not
 * counted either, because "one is hidden from you" already tells them that the
 * other person reported something. A colleague sees it and handles it. What they
 * reported themselves they see as any other user does.
 *
 * A failed read THROWS. Without the list of their own bookings nothing can be
 * left out, so the caller answers an error and never the unfiltered list.
 */
import { activeAdministrators } from "./activeAdministrators.js";
import { rowsOf, everyRow, inChunks, unique, chunksOf, UnreadableError } from "./boundedReads.js";
import { OFF_APP_CASE, OFF_APP_WARNING } from "./rentBuddyOffAppCases.js";
import { sendError } from "./http.js";
import { ownerSaysAll, reportsAbout, type Reported } from "./reportedPeople.js"; import { readRestrictionSubject } from "../services/trust/TrustRestrictionService.js";

type Row = Record<string, any>;
export { UnreadableError } from "./boundedReads.js";

/** More ids than this do not fit into one address. An alert list with more is read without them and filtered here (rentBuddySafetyAlerts.ts). */
const MOST = 150;

/** The bookings this person is on, as traveller, as the one who leads the group, or as the Buddy. */
async function bookingsOf(sc: any, userId: string): Promise<{ bookings: Row[]; profiles: string[] }> {
  const profiles = (await everyRow("the administrator's Buddy profiles", () =>
    sc.from("rent_buddy_profiles").select("id, user_id").eq("user_id", userId))).map((p) => p.id as string);
  const on = (narrow: (q: any) => any) => everyRow("the administrator's bookings", () =>
    narrow(sc.from("rent_buddy_bookings").select("id, traveler_id, group_lead_id, buddy_id")));
  const found = (await Promise.all([
    on((q) => q.eq("traveler_id", userId)), on((q) => q.eq("group_lead_id", userId)),
    profiles.length ? on((q) => q.in("buddy_id", profiles)) : [],
  ])).flat();
  const theirs = found.filter((b) => b.traveler_id === userId || b.group_lead_id === userId || profiles.includes(b.buddy_id));
  return { profiles, bookings: [...new Map(theirs.map((b) => [b.id, b])).values()] };
}

/** `rows`: ids of cases that are theirs although their booking is not the one the row names. */
export interface OwnCases { adminId: string; bookings: string[]; rows: string[] }

// Keep each projection visible to the production schema scanner.
function bookingCases(sc: any, table: string) {
  switch (table) {
    case "rent_buddy_disputes": return sc.from("rent_buddy_disputes").select("id, booking_id");
    case "rent_buddy_policy_flags": return sc.from("rent_buddy_policy_flags").select("id, booking_id");
    case "rent_buddy_support_reports": return sc.from("rent_buddy_support_reports").select("id, booking_id");
    case "rent_buddy_safety_events": return sc.from("rent_buddy_safety_events").select("id, booking_id");
    default: throw new UnreadableError(table, "unknown booking case table");
  }
}

/**
 * The off-app cases (lib/rentBuddyOffAppCases.ts) with a message from one of these
 * bookings. A case names the booking it was opened on, and counts and quotes the
 * Buddy's messages on every other booking too.
 */
async function offAppCasesWith(sc: any, bookings: string[]): Promise<string[]> {
  const buddies = unique((await inChunks("the off-app messages on the administrator's bookings", bookings, (chunk) =>
    sc.from("buddy_booking_events").select("id, actor_user_id").eq("event", OFF_APP_WARNING).in("booking_id", chunk))).map((w) => w.actor_user_id));
  return (await inChunks("the off-app cases", buddies, (chunk) =>
    sc.from("rent_buddy_policy_flags").select("id").eq("category", OFF_APP_CASE).in("flagged_user_id", chunk))).map((f) => f.id as string);
}

/**
 * For a number of flags: the rows of `flags` (with `id` and `category`) without the
 * off-app cases that are this administrator's. When that cannot be read, without
 * any off-app case: each may be theirs. `leftOut`: there is one that is not among
 * the rows, in whatever state, so "none is open" is not this administrator's to be
 * told. It is for a check that must not pass then, and not for the answer itself.
 */
export async function withoutOwnOffAppCases(req: any, sc: any, adminId: string, flags: PromiseLike<any>): Promise<any> {
  const read = await flags;
  if (read.error || !(read.data ?? []).some((f: any) => f.category === OFF_APP_CASE)) return read;
  let own: string[] | null = null;
  try { own = await offAppCasesWith(sc, (await bookingsOf(sc, adminId)).bookings.map((b) => b.id as string)); } catch (err) {
    req.log?.error?.({ err, adminId }, "administrator's own off-app cases could not be read: no off-app case is counted");
  }
  const data = read.data.filter((f: any) => f.category !== OFF_APP_CASE || (own !== null && !own.includes(f.id)));
  return { ...read, data, leftOut: data.length < read.data.length };
}

/**
 * The safety alerts that may be about one of these bookings without being stored on
 * it (lib/rentBuddySessionNow.ts): it is noted as plausible too, or the person of that
 * booking pressed while no booking could be read. Such an alert comes from somebody
 * who is on a booking with this administrator. Only the note of the server is read and
 * never what a person wrote; `narrow` picks the alerts the answer is about.
 */
async function alertsThatMayBeAbout(sc: any, adminId: string, own: { bookings: Row[]; profiles: string[] }, narrow: (query: any) => any): Promise<string[]> {
  const buddies = await inChunks("the Buddies of the administrator's bookings", unique(own.bookings.map((b) => b.buddy_id)).filter((p) => !own.profiles.includes(p)),
    (chunk) => sc.from("rent_buddy_profiles").select("id, user_id").in("id", chunk));
  const people = unique([...own.bookings.flatMap((b) => [b.traveler_id, b.group_lead_id]), ...buddies.map((p) => p.user_id)]).filter((p) => p !== adminId);
  const mine = new Set(own.bookings.map((b) => b.id));
  return (await inChunks("the alerts of people on the administrator's bookings", people, (chunk) => narrow(sc.from("rent_buddy_safety_events").select("id, booking_id, event_type, about:metadata->about").in("event_type", [...NOTED_ON])).in("actor_user_id", chunk)))
    .filter((e) => !mine.has(e.booking_id) && mayBeAbout(e, mine)).map((e) => e.id as string);
}
/** The server writes `about` for these two kinds only. On every other one it can only be what a person sent. */
export const NOTED_ON: readonly string[] = ["feel_unsafe", "emergency_phrase_triggered"];
/** So many other bookings are noted on one alert at most, and read back. */
export const MOST_NOTED = 20;
const noteOf = (alert: Row): Row | null | undefined => (NOTED_ON.includes(alert.event_type) ? alert.about ?? alert.metadata?.about : null);
/** The bookings an alert names beside its own one: those it may be about too, and the one the app had named. */
export function bookingsNoted(alert: Row): string[] {
  const about = noteOf(alert), noted = Array.isArray(about?.others) ? about.others.slice(0, MOST_NOTED).map((o: any) => o?.booking_id) : [];
  return unique([about?.named_booking_id, ...noted]).filter((id) => UUID.test(id));
}
const mayBeAbout = (alert: Row, bookings: Set<string>) => noteOf(alert)?.session === "unreadable" || bookingsNoted(alert).some((id) => bookings.has(id));
/** More of their own cases than one address holds: the caller leaves them out of the rows it read. */
export const tooManyToName = (own: OwnCases): boolean => own.bookings.length + own.rows.length > MOST;

/** What `leaveOutOwnCases` needs for `table`, which has a `booking_id`. For the safety alerts there can be `tooManyToName`: one person can raise any number, and that must never close the list. `narrow`: the alerts that are asked about, by their status or id; without it all of them. */
export async function readOwnCases(sc: any, adminId: string, table: string, narrow: (query: any) => any = (query) => query): Promise<OwnCases> {
  const own = await bookingsOf(sc, adminId);
  let bookings = own.bookings.map((b) => b.id as string);
  const rows = table === "rent_buddy_policy_flags" ? await offAppCasesWith(sc, bookings) : table === "rent_buddy_safety_events" ? await alertsThatMayBeAbout(sc, adminId, own, narrow) : [];
  if (bookings.length + rows.length > MOST) {
    bookings = unique((await inChunks(table, bookings, (chunk) => bookingCases(sc, table).in("booking_id", chunk))).map((r) => r.booking_id));
    if (bookings.length + rows.length > MOST && table !== "rent_buddy_safety_events") throw new UnreadableError(table, `${bookings.length + rows.length} of the administrator's own bookings have rows here: too many to leave out`);
  }
  return { adminId, bookings, rows };
}

/** Adds to a read: not on a booking of this administrator, and not with them in one of the `people` columns. */
export function leaveOutOwnCases<Q>(query: Q, own: OwnCases, people: readonly string[]): Q {
  let q = query as any;
  for (const column of people) q = q.or(`${column}.is.null,${column}.neq.${own.adminId}`); // NULL <> x is not true
  if (own.bookings.length) q = q.or(`booking_id.is.null,booking_id.not.in.(${own.bookings.join(",")})`);
  return leaveOutIds(q, own.rows);
}
export const isOwnCase = (row: Row, own: OwnCases, people: readonly string[]): boolean => isOneOfTheirs(own, people)(row);
/** The same for many rows of somebody with many cases. */
export function isOneOfTheirs(own: OwnCases, people: readonly string[]): (row: Row) => boolean {
  const bookings = new Set(own.bookings), rows = new Set(own.rows);
  return (row) => bookings.has(row.booking_id) || rows.has(row.id) || people.some((column) => row[column] === own.adminId);
}

/** For a list that left out the administrator's own cases: not awaited, never throws. `narrow` picks the rows the list is about. */
export async function logOwnCasesNobodyReads(log: any, sc: any, own: OwnCases, table: string, reporter: string, narrow: (query: any) => any): Promise<void> {
  if (own.bookings.length === 0) return;
  try {
    const cases = await inChunks(table, own.bookings, (chunk) => narrow(bookingCases(sc, table)).in("booking_id", chunk).or(`${reporter}.is.null,${reporter}.neq.${own.adminId}`));
    await logCasesNobodyReads(log, sc, own.adminId, table, cases.map((c) => c.id as string), async (colleague, left) => {
      const theirs = new Set((await bookingsOf(sc, colleague)).bookings.map((b) => b.id));
      return left.filter((id) => theirs.has(cases.find((c) => c.id === id)!.booking_id));
    });
  } catch (err) {
    log?.error?.({ err, adminId: own.adminId, table }, "reports on an administrator's own bookings could not be counted");
  }
}

/** For a route: what to leave out, or null after it answered that this could not be read. */
export async function ownCasesOr500(req: any, res: any, sc: any, adminId: string, table: string, narrow?: (query: any) => any): Promise<OwnCases | null> {
  try {
    return await readOwnCases(sc, adminId, table, narrow);
  } catch (err) { return unreadable(req, res, adminId, table, err); }
}
function unreadable(req: any, res: any, adminId: string, table: string, err: unknown, list = "This list"): null {
  logUnreadable(req, adminId, table, err);
  sendError(res, "db_error", `${list} could not be read. Please try again.`, { exposeDetail: true });
  return null;
}
function logUnreadable(req: any, adminId: string, table: string, err: unknown): null {
  req.log?.error?.({ err: (err as any)?.cause ?? err, adminId, table }, "an administrator's own cases could not be read — the list is refused, because nothing could be left out of it");
  return null;
}

/** The columns that name a person of the case. */
export const FLAG_PEOPLE = ["flagged_user_id", "reporter_user_id"] as const;
export const SUPPORT_PEOPLE = ["reporter_id"] as const;

/** The ids of the bookings among `rows` that this administrator is on; null when that is unknown. */
export async function ownBookingIds(req: any, sc: any, adminId: string): Promise<Set<string> | null> {
  try {
    return new Set((await bookingsOf(sc, adminId)).bookings.map((b) => b.id as string));
  } catch (err) {
    req.log?.error?.({ err: (err as any)?.cause ?? err, adminId }, "an administrator's own bookings could not be read — the safety status is left out of every booking");
    return null;
  }
}

/** For a Finance route: the bookings this administrator is on, or null after it answered that they could not be read. */
export async function ownBookingsOr500(req: any, res: any, sc: any, adminId: string): Promise<Set<string> | null> {
  try {
    return new Set((await bookingsOf(sc, adminId)).bookings.map((b) => b.id as string));
  } catch (err) { return unreadable(req, res, adminId, "rent_buddy_bookings", err); }
}

// ── Decisions (owner, 2026-12-22: "Block administrators from all other decisions on their own bookings") ──

const OWN_DECISION = { error: "own_booking", message: "This is about a booking of your own. Another administrator has to decide it. Nothing was changed." };
/** Always true: it answered. */
export function refuseOwnDecision(res: any): true { res.status(403).json(OWN_DECISION); return true; }
/** Always true: it answered. Whose booking it is stays unknown, so nobody decides. */
function undecided(req: any, res: any, adminId: string, table: string, err: unknown, own = "a booking of your own"): true {
  req.log?.error?.({ err: (err as any)?.cause ?? err, adminId, table }, "whether a decision is about an administrator's own booking or Buddy profile could not be read: it is refused");
  sendError(res, "db_error", `Whether this is about ${own} could not be read. Nothing was changed. Please try again.`, { exposeDetail: true });
  return true;
}

/** The one way to write an id that is compared here. PostgreSQL also reads it without hyphens or in braces, and would find a booking that this file did not recognise. */
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
/** For a booking id from an address: true after it answered that this is none. Asked before the id is compared with anything. */
export function refusedAsBookingId(res: any, bookingId: unknown): boolean {
  if (UUID.test(String(bookingId))) return false;
  sendError(res, "invalid_payload", "Invalid booking id");
  return true;
}

/** For a decision about one booking, by the id in its address: true after it answered, because the administrator is on it or that is unknown. */
export async function refusedOwnDecision(req: any, res: any, sc: any, adminId: string, bookingId: unknown): Promise<boolean> {
  return refusedAsBookingId(res, bookingId) || refusedAsOwn(req, res, sc, adminId, bookingId);
}
/** `bookingId` as the database wrote it. */
async function refusedAsOwn(req: any, res: any, sc: any, adminId: string, bookingId: unknown): Promise<boolean> {
  try {
    const own = (await bookingsOf(sc, adminId)).bookings.some((b) => String(b.id).toLowerCase() === String(bookingId).toLowerCase());
    return own && refuseOwnDecision(res);
  } catch (err) { return undecided(req, res, adminId, "rent_buddy_bookings", err); }
}

/** The same for a decision about a row that names a booking. A row that does not exist is the route's own to answer. */
export async function refusedOwnRow(req: any, res: any, sc: any, adminId: string, table: "rent_buddy_reviews" | "rent_buddy_payouts", id: unknown): Promise<boolean> {
  const { data, error } = await (table === "rent_buddy_reviews" ? sc.from("rent_buddy_reviews").select("id, booking_id") : sc.from("rent_buddy_payouts").select("id, booking_id")).eq("id", id).maybeSingle();
  if (error) return undecided(req, res, adminId, table, error);
  return data?.booking_id ? refusedAsOwn(req, res, sc, adminId, data.booking_id) : false;
}

/** The same for a review of the general kind (`reviews`). Only one about a Rent-a-Buddy booking can be about a booking of theirs. */
export async function refusedOwnGeneralReview(req: any, res: any, sc: any, adminId: string, reviewId: string): Promise<boolean> {
  const { data, error } = await sc.from("reviews").select("id, entity_type, entity_id").eq("id", reviewId).maybeSingle();
  if (error) return undecided(req, res, adminId, "reviews", error);
  return data?.entity_type === "rent_buddy_booking" && refusedAsOwn(req, res, sc, adminId, data.entity_id);
}

// ── Decisions about a Buddy (owner, 2026-12-23: "Block administrators from decisions on their own Buddy profile") ──

const OWN_BUDDY = { error: "own_buddy_profile", message: "This is about your own Buddy profile or account. Another administrator has to decide it. Nothing was changed." };
/** One uuid can be written in several ways that PostgreSQL all reads. */
const bareId = (id: unknown) => { const bare = String(id).replace(/[{}-]/g, "").toLowerCase(); return /^[0-9a-f]{32}$/.test(bare) ? bare : String(id); };

/** For a decision about a person of Rent a Buddy, by the account id in its address: true after it answered, because that is the administrator. */
export function refusedOwnAccount(res: any, adminId: string, userId: unknown): boolean {
  if (bareId(userId) !== bareId(adminId)) return false;
  res.status(403).json(OWN_BUDDY);
  return true;
}

// Keep each projection visible to the production schema scanner.
function buddyRow(sc: any, table: BuddyTable) {
  switch (table) {
    case "rent_buddy_profiles": return sc.from("rent_buddy_profiles").select("id, user_id");
    case "rent_buddy_applications": return sc.from("rent_buddy_applications").select("id, user_id");
    case "rent_buddy_packages": return sc.from("rent_buddy_packages").select("id, buddy_id");
    case "buddy_services": return sc.from("buddy_services").select("id, buddy_id");
  }
}
export type BuddyTable = "rent_buddy_profiles" | "rent_buddy_applications" | "rent_buddy_packages" | "buddy_services";

/**
 * The same for a decision about a Buddy profile, an application to be a Buddy, or
 * what a Buddy offers. Compared is whose row the database found, so it does not
 * matter how the id in the address is written. True also after it answered that
 * this could not be read. A row that does not exist, or an id that is none, is the
 * route's own to answer.
 */
export async function refusedOwnBuddy(req: any, res: any, sc: any, adminId: string, table: BuddyTable, id: unknown): Promise<boolean> {
  const { data, error } = await buddyRow(sc, table).eq("id", id).maybeSingle();
  if (error?.code === "22P02") return false; // not a uuid: the route finds nothing with it either
  if (error) return undecided(req, res, adminId, table, error, "your own Buddy profile");
  if (!data) return false;
  return data.buddy_id ? refusedOwnBuddy(req, res, sc, adminId, "rent_buddy_profiles", data.buddy_id) : refusedOwnAccount(res, adminId, data.user_id);
}

/** The same for one decision about many Buddies: true when the administrator is one of them. */
export async function refusedOwnAmong(req: any, res: any, sc: any, adminId: string, buddyIds: readonly unknown[]): Promise<boolean> {
  const { data, error } = await sc.from("rent_buddy_profiles").select("id, user_id").eq("user_id", adminId);
  if (error || !Array.isArray(data)) return undecided(req, res, adminId, "rent_buddy_profiles", error ?? "not a row list", "your own Buddy profile");
  const own = new Set(data.map((p: Row) => bareId(p.id)));
  return buddyIds.some((id) => own.has(bareId(id))) && refusedOwnAccount(res, adminId, adminId);
}

/**
 * For an appeal about a restriction: true when it is the administrator's own and keeps them from hosting, which is what
 * closes their Buddy profile to bookings (owner, 2026-12-23). The row says whose it is, not the request.
 */
export async function refusedOwnHostingRestriction(req: any, res: any, sc: any, adminId: string, restrictionId: string): Promise<boolean> {
  const { data, error } = await readRestrictionSubject(sc, restrictionId);
  if (error) return undecided(req, res, adminId, "trust_restrictions", error, "a restriction of your own");
  return data?.restriction_type === "hosting" && refusedOwnAccount(res, adminId, data.user_id);
}

const OWN_RESTRICTION = { error: "own_restriction", message: "This is a restriction of your own. Another administrator has to lift it. Nothing was changed." };
/** For lifting a restriction directly: true after it answered, because it is the administrator's own, of whatever kind (owner, 2026-12-25). */
export async function refusedOwnRestriction(req: any, res: any, sc: any, adminId: string, restrictionId: string): Promise<boolean> {
  const { data, error } = await readRestrictionSubject(sc, restrictionId);
  if (error) return undecided(req, res, adminId, "trust_restrictions", error, "a restriction of your own");
  if (!data || bareId(data.user_id) !== bareId(adminId)) return false;
  if (data.restriction_type === "hosting") return refusedOwnAccount(res, adminId, data.user_id);
  res.status(403).json(OWN_RESTRICTION);
  return true;
}

// ── Their own trust score (owner, 2026-12-25: block clearing entries and caps on it) ──

const OWN_TRUST = { error: "own_trust", message: "This is about your own trust score. Another administrator has to decide it. Nothing was changed." };
/** For a decision about somebody's trust score: true after it answered, because it is the administrator's own. */
export function refusedOwnTrust(res: any, adminId: string, userId: unknown): boolean {
  if (bareId(userId) !== bareId(adminId)) return false;
  res.status(403).json(OWN_TRUST);
  return true;
}
/** The same by the id of an entry or a flag: the row says whose it is. One that does not exist is the route's own to answer. */
export async function refusedOwnTrustRow(req: any, res: any, sc: any, adminId: string, table: "trust_events" | "trust_reviews", id: string): Promise<boolean> {
  const { data, error } = await (table === "trust_events" ? sc.from("trust_events").select("id, user_id") : sc.from("trust_reviews").select("id, user_id")).eq("id", id).maybeSingle();
  if (error) return undecided(req, res, adminId, table, error, "your own trust score");
  return Boolean(data) && refusedOwnTrust(res, adminId, data.user_id);
}

const OWN_ACCOUNT = { error: "own_account", message: "This is your own account. Another administrator has to restore it. Nothing was changed." };
/** For restoring an account: it also clears what a moderation left on the trust score, with or without a ban to lift. */
export function refusedOwnRestore(res: any, adminId: string, userId: unknown): boolean {
  if (bareId(userId) !== bareId(adminId)) return false;
  res.status(403).json(OWN_ACCOUNT);
  return true;
}

const OWN_CONTENT = {
  posts: { person: "author_id", of: (sc: any) => sc.from("posts").select("id, author_id"), error: "own_post", what: "a post of your own" },
  post_media: { person: "user_id", of: (sc: any) => sc.from("post_media").select("id, user_id"), error: "own_media", what: "a photo or video of your own" },
  hidden_gems: { person: "submitted_by", of: (sc: any) => sc.from("hidden_gems").select("id, submitted_by"), error: "own_gem", what: "a hidden gem of your own" },
};
/** For approving, rejecting, flagging or removing content: true after it answered, because it is the administrator's own, or that could not be read. What does not exist is the route's own to answer. */
export async function refusedOwnContent(req: any, res: any, sc: any, adminId: string, table: keyof typeof OWN_CONTENT, id: string): Promise<boolean> {
  const { person, of, error: code, what } = OWN_CONTENT[table];
  const { data, error } = await of(sc).eq("id", id).maybeSingle();
  if (error) return undecided(req, res, adminId, table, error, what);
  if (!data || bareId(data[person]) !== bareId(adminId)) return false;
  res.status(403).json({ error: code, message: `This is ${what}. Another administrator has to decide it. Nothing was changed.` });
  return true;
}

/** For changing somebody's beta access, by the id of the row: true when it is the administrator's own. */
export async function refusedOwnBetaAccess(req: any, res: any, sc: any, adminId: string, accessId: string): Promise<boolean> {
  const { data, error } = await sc.from("rent_buddy_beta_access").select("id, user_id").eq("id", accessId).maybeSingle();
  if (error?.code === "22P02") return false; // not a uuid: the route finds nothing with it either
  if (error) return undecided(req, res, adminId, "rent_buddy_beta_access", error, "your own beta access");
  return Boolean(data) && refusedOwnAccount(res, adminId, data.user_id);
}

/** What of the money is this administrator's: the payments of their bookings, whom those pay, and their own account, which can owe something without a booking. */
export interface OwnMoney { bookings: Set<string>; payments: Set<string>; paid: Set<string>; self: Set<string> }
/** For a decision about money: null after it answered that this could not be read. */
export async function ownMoneyOr500(req: any, res: any, sc: any, adminId: string): Promise<OwnMoney | null> {
  try {
    const [{ bookings }, accounts] = await Promise.all([bookingsOf(sc, adminId), everyRow("the administrator's payment account", () => sc.from("payment_parties").select("id, profile_id").eq("profile_id", adminId))]);
    const rows = await inChunks("the payments of the administrator's bookings", bookings.map((b) => b.id as string), (chunk) =>
      sc.from("rent_buddy_booking_payments").select("id, booking_id, recipient_party_id").in("booking_id", chunk));
    const ids = (values: unknown[]) => new Set(unique(values).map((v) => v.toLowerCase()));
    return { bookings: ids(bookings.map((b) => b.id)), payments: ids(rows.map((p) => p.id)), paid: ids(rows.map((p) => p.recipient_party_id)),
      self: ids(accounts.filter((a) => a.profile_id === adminId).map((a) => a.id)) };
  } catch (err) { undecided(req, res, adminId, "rent_buddy_booking_payments", err); return null; }
}

/**
 * The payments that a payout was planned with before its plan was taken back (4394). They are not in its list any more, and
 * settling it can put them there again. The service client requires the 4394 receipt.
 * Missing history cannot establish that an administrator is independent.
 */
export async function carriedPayments(sc: any, payoutId: string): Promise<string[]> {
  const what = "the payments that the payout was planned with";
  const rows = await rowsOf(what, sc.from("rent_buddy_monthly_payouts").select("id, carried_payment_ids").eq("id", payoutId));
  const ids = rows[0]?.carried_payment_ids;
  if (rows.length !== 1 || !Array.isArray(ids) || !ids.every(id => typeof id === "string" && UUID.test(id))) {
    throw new UnreadableError(what, "missing or invalid payout history");
  }
  return ids;
}

/**
 * For a Finance route about one booking: true after it answered. A booking of the
 * administrator's own answers 404 whether or not Finance has a case on it, because
 * only then does the answer not say that there is one (owner, 2026-12-18: the other
 * person must not be able to tell that a safety button was used).
 */
export async function refusedAsOwnBooking(req: any, res: any, sc: any, adminId: string, bookingId: unknown): Promise<boolean> {
  const own = await ownBookingsOr500(req, res, sc, adminId);
  if (!own) return true;
  if (!own.has(String(bookingId).toLowerCase())) return false;
  sendError(res, "not_found", "No settlement case was found for this booking.");
  return true;
}

/** Is there another active administrator than this one? Throws when that cannot be read. */
export async function anotherAdministrator(sc: any, adminId: string): Promise<boolean> {
  return (await activeAdministrators(sc)).active.some((id) => id !== adminId);
}
/**
 * For the Finance list. Says the same whether or not a case was left out of it: a
 * line that appears only with a case would tell this administrator, who may read the
 * log, that somebody held money on their booking. Not awaited, never throws.
 */
export async function logIfOnlyAdministrator(log: any, sc: any, adminId: string, own: ReadonlySet<string>): Promise<void> {
  if (own.size === 0) return;
  try {
    if (await anotherAdministrator(sc, adminId)) return;
    log?.error?.({ adminId }, "the Finance list was opened by the ONLY active administrator, who has bookings of their own: a case on one of those is never shown to them, and nobody else could decide it");
  } catch (err) {
    log?.error?.({ err, adminId }, "the Finance list was opened, and it could not be read whether another administrator exists for the cases it leaves out");
  }
}

// ── Reports about people and content (`reports` and `moderation_reports`) ─────

const REPORTS = {
  reports: { type: "target_type", id: "target_id", owner: null },
  moderation_reports: { type: "subject_type", id: "subject_id", owner: "subject_user_id" },
} as const;
export type ReportTable = keyof typeof REPORTS;

/** Picks the reports a route is about; several are joined. */
type Narrow = ((query: any) => any) | Array<(query: any) => any>;
/** `ids`: reports of which nobody can say whether they are about the reader. `tolerant`: those whose content could not be read count as such too, instead of failing the list; not for a chat. */
interface Unknown { ids: Set<string>; tolerant?: boolean }

/**
 * The ids, among the reports `narrow` selects, that this administrator may not
 * see: about them, their content or a chat they are or were in (lib/reportedPeople.ts),
 * or from the other person on a booking of theirs. Throws when that cannot be read.
 */
export async function reportsKeptFrom(sc: any, adminId: string, table: ReportTable, narrow: Narrow = (q) => q, unknown: Unknown = { ids: new Set() }): Promise<string[]> {
  const { type, id, owner } = REPORTS[table];
  const read = async (extra: (q: any) => any) => (await Promise.all([narrow].flat().map((pick) => everyRow("the reports", () =>
    extra(pick(table === "reports"
      ? sc.from("reports").select("id, reporter_id, target_type, target_id")
      : sc.from("moderation_reports").select("id, reporter_id, subject_type, subject_id, subject_user_id, thread_id"))))))).flat();

  const { bookings, profiles } = await bookingsOf(sc, adminId);
  const kept = new Set<string>();
  const perType = new Map<string, Reported[]>();
  for (const r of await read((q) => q.neq(type, "place"))) { // a place belongs to nobody
    const stored = owner ? r[owner] : null;
    if (stored === adminId) kept.add(r.id);
    else if (!stored || !ownerSaysAll(r[type])) perType.set(r[type], [...(perType.get(r[type]) ?? []), { report: r.id, thing: String(r[id]).toLowerCase(), thread: r.thread_id }]);
  }
  await Promise.all([...perType].map(async ([kind, reported]) => {
    try {
      const about = await reportsAbout(sc, adminId, profiles, kind, reported, bookings.map((b) => b.id as string));
      for (const r of about.mine) kept.add(r);
      for (const r of about.unknown) unknown.ids.add(r);
    } catch (err) {
      if (!unknown.tolerant || kind === "thread" || kind === "message") throw err; // whoever is in the chat would learn that it was reported
      for (const r of reported) unknown.ids.add(r.report);
    }
  }));

  const buddies = await inChunks("the Buddies of the administrator's bookings", unique(bookings.map((b) => b.buddy_id)).filter((p) => !profiles.includes(p)),
    (chunk) => sc.from("rent_buddy_profiles").select("id, user_id").in("id", chunk));
  const others = unique([...bookings.flatMap((b) => [b.traveler_id, b.group_lead_id]), ...buddies.map((p) => p.user_id)]).filter((p) => p !== adminId);
  for (const chunk of chunksOf(others)) {
    for (const r of await read((q) => q.in("reporter_id", chunk))) if (chunk.includes(r.reporter_id)) kept.add(r.id);
  }
  return [...kept];
}

/** The reports to leave out of a list, and how to look again after it was read. */
export interface KeptReports { ids: string[]; unknown: Set<string>; late: (shown: string[]) => Promise<string[]>; log: any }
/** Two clocks: the report is stamped by the database. */
const CLOCKS_MS = 5 * 60_000;

/** For a route: what to leave out, or null after it answered that this could not be read. `list` is the name of the list in that answer. */
export async function keptReportsOr500(req: any, res: any, sc: any, adminId: string, table: ReportTable, narrow?: Narrow, opts: { list?: string; tolerant?: boolean } = {}): Promise<KeptReports | null> {
  return await keptReports(req, sc, adminId, table, narrow, opts.tolerant, (err) => unreadable(req, res, adminId, table, err, opts.list));
}
/** The same without an answer: `readWithoutKept(null, …)` is the failed read that the route then names. */
export async function keptReports(req: any, sc: any, adminId: string, table: ReportTable, narrow: Narrow = (q) => q, tolerant = false, failed = (err: unknown) => logUnreadable(req, adminId, table, err)): Promise<KeptReports | null> {
  const since = new Date(Date.now() - CLOCKS_MS).toISOString();
  const unknown: Unknown = { ids: new Set(), tolerant };
  try {
    const ids = await reportsKeptFrom(sc, adminId, table, narrow, unknown);
    if (ids.length) void logReportsNobodyReads(req.log, sc, adminId, table, ids);
    const recent = [narrow].flat().map((pick) => (q: any) => pick(q).gte("created_at", since));
    const late = (shown: string[]) => reportsKeptFrom(sc, adminId, table, [...recent, ...byIds(shown)], unknown);
    return { ids, unknown: unknown.ids, late, log: req.log };
  } catch (err) { return failed(err); }
}
const byIds = (ids: string[]) => chunksOf(ids).map((chunk) => (q: any) => q.in("id", chunk));

/** What a row of a report says about who sent it and in which words. */
const WHO_AND_WHAT = ["reporter_id", "reason_detail", "details", "notes", "moderation_notes", "image_url"];
/**
 * A report nobody can place may be about the reader. It stays in the list, so that
 * somebody can close it, but without who sent it and what they wrote. A list that
 * does not name the reporter is about one reporter: there the row is left out.
 */
function withoutUnknown(rows: any, { unknown, log }: KeptReports): any {
  if (!Array.isArray(rows) || unknown.size === 0) return rows;
  const ids = rows.map((r: Row) => r.id).filter((id) => unknown.has(id));
  if (ids.length) log?.error?.({ ids: ids.slice(0, 20), reports: ids.length }, "nobody can say whom these reports are about: they were shown without who sent them and what they wrote, or left out of the reporter's record");
  return rows.filter((r: Row) => !unknown.has(r.id) || "reporter_id" in r)
    .map((r: Row) => unknown.has(r.id) ? { ...r, ...Object.fromEntries(WHO_AND_WHAT.filter((k) => k in r).map((k) => [k, null])), ownerUnknown: true } : r);
}

/** The page of a list, for when there is more to leave out than one address holds. */
interface Page { from: number; limit: number }
const PART = 500;
/** Reads the whole list part by part and leaves out here what `leftOut` picks, until the page is full. `read` is a fresh or repeatable read in the order of the list. */
async function readInParts(read: () => any, page: Page, leftOut: (row: Row) => boolean): Promise<{ data: Row[] | null; error: any; count: number | null }> {
  const found: Row[] = [];
  let count: number | null = null;
  for (let at = 0; ; at += PART) {
    const part = await read().range(at, at + PART - 1);
    if (part.error || !Array.isArray(part.data)) return { data: null, error: part.error ?? { message: "not a row list" }, count: null };
    if (at === 0) count = part.count ?? null;
    found.push(...part.data.filter((row: Row) => !leftOut(row)));
    const end = part.data.length < PART || (count !== null && at + PART >= count);
    if (end || found.length >= page.from + page.limit) return { data: found.slice(page.from, page.from + page.limit), error: null, count };
  }
}

/**
 * Reads a list without them. A report can be filed, or move into the list, between
 * the reading of what to leave out and the reading of the list. So this looks again
 * afterwards, and reads the list again without what is new. Answers as a read does;
 * what could not be checked is an error, and never the list. `page` is the part of
 * the list that `read` asks for: anybody can report an administrator often enough
 * that the ids no longer fit into one address, and that must not close the list.
 */
export async function readWithoutKept(kept: KeptReports | null, read: (ids: string[]) => any, page: Page): Promise<{ data: any; error: any; count?: any }> {
  if (!kept) return { data: null, error: { message: "which of these reports concern the administrator could not be read" }, count: null };
  try {
    let { ids } = kept;
    for (let turn = 0; turn < 4; turn++) {
      let answer: { data: any; error: any; count?: any };
      if (ids.length <= MOST) answer = await read(ids);
      else {
        const out = new Set(ids);
        answer = await readInParts(() => read([]), page, (row) => out.has(row.id));
        if (typeof answer.count === "number") answer.count = Math.max(answer.count - ids.length, page.from + (answer.data?.length ?? 0));
      }
      if (answer.error) return answer;
      const late = (await kept.late(unique((Array.isArray(answer.data) ? answer.data : []).map((r: Row) => r.id)))).filter((id) => !ids.includes(id));
      if (late.length === 0) return kept.unknown.size ? { ...answer, data: withoutUnknown(answer.data, kept) } : answer;
      ids = [...ids, ...late];
    }
    throw new Error("new reports to leave out appeared each time the list was read");
  } catch (err) {
    kept.log?.error?.({ err: (err as any)?.cause ?? err }, "it could not be read whether a report in this list concerns the administrator who opened it — the list is refused");
    return { data: null, error: { message: "Which of these reports concern you could not be read. Please try again." }, count: null };
  }
}
export function leaveOutIds<Q>(query: Q, ids: readonly string[]): Q {
  return ids.length ? (query as any).not("id", "in", `(${ids.join(",")})`) : query;
}

/**
 * Something was left out of this administrator's list. Cases that no other active
 * administrator can read either (there is none, or each is a person of the case: in
 * a large group all of them can be) stay hidden, and only the log can say so.
 * `stillHidden` answers which of `cases` are hidden from a colleague too. Never throws.
 */
async function logCasesNobodyReads(log: any, sc: any, adminId: string, table: string, cases: string[], stillHidden: (colleague: string, cases: string[]) => Promise<string[]>): Promise<void> {
  if (cases.length === 0) return;
  try {
    let left = cases;
    for (const colleague of (await activeAdministrators(sc)).active.filter((id) => id !== adminId)) {
      if (left.length === 0) return;
      const hidden = new Set(await stillHidden(colleague, left));
      left = left.filter((id) => hidden.has(id));
    }
    if (left.length) log?.error?.({ adminId, table, leftOut: left.length, ids: left.slice(0, 20) }, "reports were left out of this administrator's list, and there is NO OTHER active administrator who can read them");
  } catch (err) {
    log?.error?.({ err, adminId, table, leftOut: cases.length }, "reports were left out of this administrator's list, and it could not be read whether another administrator exists");
  }
}
const logReportsNobodyReads = (log: any, sc: any, adminId: string, table: ReportTable, ids: string[]) =>
  logCasesNobodyReads(log, sc, adminId, table, ids, (colleague, left) => reportsKeptFrom(sc, colleague, table, byIds(left)));

/** For a route that acts on one report: true after it answered, because for this administrator the report does not exist, or that is unknown. `missing` is the sentence the route has for a report that does not exist: another one would say that there is one. */
export async function refusedAsOwnReport(req: any, res: any, sc: any, adminId: string, table: ReportTable, reportId: unknown, missing = "Report not found"): Promise<boolean> {
  try {
    const kept = await reportsKeptFrom(sc, adminId, table, (q) => q.eq("id", reportId));
    if (!kept.includes(String(reportId).toLowerCase())) return false;
    sendError(res, "not_found", missing);
  } catch (err) {
    req.log?.error?.({ err: (err as any)?.cause ?? err, adminId, table, reportId }, "it could not be read whether a report concerns this administrator — the step is refused");
    sendError(res, "degraded_unavailable", "This report could not be read right now, so nothing was changed. Please try again.");
  }
  return true;
}

/**
 * For the list of sent notices: leaves out those that told colleagues about an
 * alert on one of this administrator's own bookings, or about an off-app case that
 * is theirs. Null after it answered that this could not be read.
 */
export async function leaveOutOwnAlertNotices<Q>(req: any, res: any, sc: any, adminId: string, query: Q, page: Page, narrow: (query: any) => any): Promise<{ query: Q } | null> {
  try {
    const { bookings, rows } = await readOwnCases(sc, adminId, "rent_buddy_safety_events");
    const alerts = await inChunks("the alerts on the administrator's bookings", bookings, (chunk) => sc.from("rent_buddy_safety_events").select("id").in("booking_id", chunk));
    const flags = await readOwnCases(sc, adminId, "rent_buddy_policy_flags");
    const cases = [...flags.rows, ...(await Promise.all([
      everyRow("the off-app cases about the administrator", () => sc.from("rent_buddy_policy_flags").select("id").eq("category", OFF_APP_CASE).eq("flagged_user_id", adminId)),
      inChunks("the off-app cases on the administrator's bookings", flags.bookings, (chunk) => sc.from("rent_buddy_policy_flags").select("id").eq("category", OFF_APP_CASE).in("booking_id", chunk)),
    ])).flat().map((f) => f.id)];
    const noticesAbout = async (source: string, ids: string[]) => (await inChunks("the notices about these cases", unique(ids), (chunk) =>
      sc.from("notifications").select("id").eq("source_type", source).in("source_id", chunk))).map((n) => n.id);
    const notices = unique([...await noticesAbout("rent_buddy_safety_event", [...alerts.map((a) => a.id), ...rows]), ...await noticesAbout("rent_buddy_policy_flag", cases)]);
    if (notices.length > MOST) { // every alert has one for each administrator
      const out = new Set(notices);
      const answer = await readInParts(() => query, page, (row) => out.has(row.notification_id));
      for (const chunk of answer.error ? [] : chunksOf(notices)) {
        const { count, error } = await narrow(sc.from("notification_delivery_attempts").select("id", { count: "exact", head: true })).in("notification_id", chunk);
        if (error || typeof count !== "number") throw new UnreadableError("the number of notices", error ?? "no count");
        answer.count = answer.count === null ? null : answer.count - count;
      }
      return { query: answer as Q };
    }
    return { query: notices.length ? (query as any).or(`notification_id.is.null,notification_id.not.in.(${notices.join(",")})`) : query };
  } catch (err) { return unreadable(req, res, adminId, "notifications", err); }
}

// ── The record of an account (`moderation_actions` and what hangs on it) ──────

/**
 * The measures an administrator may read about their OWN account. A list of what
 * is shown and not of what is hidden: the route that closes a report writes the
 * administrator's own words as `action_type`, so an answer can have any name.
 */
const MEASURES = [
  "warn", "message_limit", "invite_limit", "hosting_limit", "discovery_hidden", "rent_a_buddy_frozen", "booking_frozen", "temporary_suspension", "permanent_ban",
  "bio_restricted", "messaging_restricted", "visibility_restricted", "posts_hidden", "profile_restrictions_lifted", "content_removed", "event_removed", "circle_removed",
  "event_hide", "event_cancel", "event_remove", "event_restore", "event_feature", "event_unfeature", "event_warn_host", "trip_hidden", "trip_reminder_reset",
  "verify", "unverify", "account_restored", "deactivated_profile_reactivated", "deleted_profile_recovered",
].flatMap((name) => [name, `${name}_not_applied`]);
/** The one measure that the routes for a report write themselves (hide-content). */
const MEASURE_WITHIN_A_REPORT = "content_removed";
const SHOWN = 50;

/** What is left of a row that may show THAT something is in force and not why, or by whom. */
const WHY_AND_WHO = ["reason", "performed_by", "set_by", "reasonCode", "sourceEventId", "source_event_id"];
const withoutReason = (row: Row): Row => ({ ...row, ...Object.fromEntries(WHY_AND_WHO.filter((key) => key in row).map((key) => [key, null])) });

/**
 * `moderation_actions` of one account, for an administrator's screen: the newest
 * 50, in the `{ data, error }` form the dossier routes check. About the reader
 * themselves only the measures, without reason or name. About another account, what
 * closed a report that is kept from the reader is left out, and a measure that
 * cites such a report loses its reason.
 */
export async function readAccountActions(sc: any, adminId: string, userId: string): Promise<{ data: Row[] | null; error: unknown }> {
  const own = userId === adminId;
  const read = sc.from("moderation_actions").select("id, action_type, reason, performed_by, created_at, metadata").eq("target_user_id", userId);
  const { data, error } = await (own ? read.in("action_type", MEASURES) : read).order("created_at", { ascending: false }).limit(own ? 4 * SHOWN : SHOWN);
  if (error || !Array.isArray(data)) return { data: null, error: error ?? { message: "moderation_actions answered no list" } };
  const legacy = (row: Row) => row.metadata?.report_table === "reports";
  const shown = ({ metadata: _, ...row }: Row) => row;
  if (own) return { data: data.filter((row: Row) => MEASURES.includes(row.action_type) && (!legacy(row) || row.action_type === MEASURE_WITHIN_A_REPORT)).slice(0, SHOWN).map((row: Row) => withoutReason(shown(row))), error: null };
  try {
    const cited = (table: ReportTable) => unique(data.filter((row: Row) => legacy(row) === (table === "reports")).map((row: Row) => row.metadata?.report_id));
    const kept = new Set((await Promise.all((["reports", "moderation_reports"] as const).map(async (table) => {
      const unknown = { ids: new Set<string>() };
      return [...await reportsKeptFrom(sc, adminId, table, byIds(cited(table)), unknown), ...unknown.ids];
    }))).flat());
    return { data: data.filter((row: Row) => !kept.has(row.metadata?.report_id) || MEASURES.includes(row.action_type)).map((row: Row) => kept.has(row.metadata?.report_id) ? withoutReason(shown(row)) : shown(row)), error: null };
  } catch (err) { return { data: null, error: { message: err instanceof Error ? err.message : String(err) } }; }
}

/** The other rows of an account that carry a reason (account states, restrictions): without it when the account is the reader's own. */
export function reasonsFor(adminId: string, userId: string, rows: Row[] | null | undefined): any[] {
  return userId === adminId ? (rows ?? []).map(withoutReason) : rows ?? [];
}

/** A row of the trust ledger that says that a report about its person was handled. A policy flag is what a report becomes. */
const saysReport = (row: Row) => row.source_type === "moderation" || /report|flag/i.test(`${row.event_type ?? ""} ${row.review_type ?? ""} ${JSON.stringify(row.metadata ?? {})}`);
/** The trust ledger of the reader's own account: without what came from a report. */
export function ownTrustRows<T extends Row>(adminId: string, userId: string, rows: T[] | null | undefined): T[] {
  return userId === adminId ? (rows ?? []).filter((row) => !saysReport(row)).map((row) => withoutReason(row) as T) : rows ?? [];
}
