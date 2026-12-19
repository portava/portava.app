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
import { SIMPLE_OWNER_COLUMNS } from "./contentOwner.js";
import { sendError } from "./http.js";

type Row = Record<string, any>;
export class UnreadableError extends Error {
  constructor(readonly what: string, readonly cause: unknown) { super(`${what} could not be read`); }
}

const PAGE = 500;
const CHUNK = 100;
/** More ids than this do not fit into one address. */
const MOST = 150;

/** Every row of a read that selects `id`, however many there are. */
async function everyRow(what: string, read: () => any): Promise<Row[]> {
  const out: Row[] = [];
  for (let last: string | null = null; ;) {
    const query: any = last === null ? read() : read().gt("id", last);
    const { data, error }: { data: any; error: unknown } = await query.order("id").limit(PAGE);
    if (error || !Array.isArray(data)) throw new UnreadableError(what, error ?? "not a row list");
    out.push(...data);
    if (data.length < PAGE) return out;
    last = data.at(-1).id;
  }
}
async function inChunks(what: string, ids: string[], read: (chunk: string[]) => any): Promise<Row[]> {
  const out: Row[] = [];
  for (let n = 0; n < ids.length; n += CHUNK) out.push(...await everyRow(what, () => read(ids.slice(n, n + CHUNK))));
  return out;
}
const unique = (values: unknown[]) => [...new Set(values.filter((v): v is string => typeof v === "string" && v !== ""))];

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

export interface OwnCases { adminId: string; bookings: string[] }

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

function contentOwners(sc: any, table: string, column: string) {
  switch (table + "." + column) {
    case "posts.author_id": return sc.from("posts").select("id, author_id");
    case "post_media.user_id": return sc.from("post_media").select("id, user_id");
    case "posts_comments.user_id": return sc.from("posts_comments").select("id, user_id");
    case "messages.sender_id": return sc.from("messages").select("id, sender_id");
    case "message_threads.created_by": return sc.from("message_threads").select("id, created_by");
    case "trips.owner_id": return sc.from("trips").select("id, owner_id");
    case "events.host_id": return sc.from("events").select("id, host_id");
    case "reviews.reviewer_id": return sc.from("reviews").select("id, reviewer_id");
    case "media_assets.owner_user_id": return sc.from("media_assets").select("id, owner_user_id");
    case "hidden_gems.submitted_by": return sc.from("hidden_gems").select("id, submitted_by");
    default: throw new UnreadableError(table, "unknown content ownership column");
  }
}

/** What `leaveOutOwnCases` needs for `table`, which has a `booking_id`. */
export async function readOwnCases(sc: any, adminId: string, table: string): Promise<OwnCases> {
  let bookings = (await bookingsOf(sc, adminId)).bookings.map((b) => b.id as string);
  if (bookings.length > MOST) {
    bookings = unique((await inChunks(table, bookings, (chunk) => bookingCases(sc, table).in("booking_id", chunk))).map((r) => r.booking_id));
    if (bookings.length > MOST) throw new UnreadableError(table, `${bookings.length} of the administrator's own bookings have rows here: too many to leave out`);
  }
  return { adminId, bookings };
}

/** Adds to a read: not on a booking of this administrator, and not with them in one of the `people` columns. */
export function leaveOutOwnCases<Q>(query: Q, own: OwnCases, people: readonly string[]): Q {
  let q = query as any;
  for (const column of people) q = q.or(`${column}.is.null,${column}.neq.${own.adminId}`); // NULL <> x is not true
  if (own.bookings.length) q = q.or(`booking_id.is.null,booking_id.not.in.(${own.bookings.join(",")})`);
  return q;
}
export function isOwnCase(row: Row, own: OwnCases, people: readonly string[]): boolean {
  return own.bookings.includes(row.booking_id) || people.some((column) => row[column] === own.adminId);
}

/** For a list that left out the administrator's own cases: not awaited, never throws. `narrow` picks the rows the list is about. */
export async function logOwnCasesNobodyReads(log: any, sc: any, own: OwnCases, table: string, reporter: string, narrow: (query: any) => any): Promise<void> {
  if (own.bookings.length === 0) return;
  try {
    const { count, error } = await narrow(sc.from(table).select("id", { count: "exact", head: true }))
      .in("booking_id", own.bookings).or(`${reporter}.is.null,${reporter}.neq.${own.adminId}`);
    if (error) throw error;
    await logIfNobodyElse(log, sc, own.adminId, table, count ?? 0);
  } catch (err) {
    log?.error?.({ err, adminId: own.adminId, table }, "reports on an administrator's own bookings could not be counted");
  }
}

/** For a route: what to leave out, or null after it answered that this could not be read. */
export async function ownCasesOr500(req: any, res: any, sc: any, adminId: string, table: string): Promise<OwnCases | null> {
  try {
    return await readOwnCases(sc, adminId, table);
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

/**
 * The ids, among the reports `narrow` selects, that this administrator may not
 * see: about them or their content, or from the other person on a booking of
 * theirs. `reports` names the content and not its owner, so the owner is looked up.
 * When the content cannot be read this throws, or, with `ownerUnknown`, names there
 * the reports whose owner is unknown: the caller must not show who reported or what.
 */
export async function reportsKeptFrom(sc: any, adminId: string, table: ReportTable, narrow: Narrow = (q) => q, ownerUnknown?: Set<string>): Promise<string[]> {
  const { type, id, owner } = REPORTS[table];
  const read = async (extra: (q: any) => any) => (await Promise.all([narrow].flat().map((pick) => everyRow("the reports", () =>
    extra(pick(table === "reports"
      ? sc.from("reports").select("id, reporter_id, target_type, target_id")
      : sc.from("moderation_reports").select("id, reporter_id, subject_type, subject_id, subject_user_id"))))))).flat();

  const { bookings, profiles } = await bookingsOf(sc, adminId);
  const kept = new Set<string>();
  const perType = new Map<string, Row[]>();
  const owned = (q: any) => q.neq(type, "place"); // a place belongs to nobody
  for (const r of owner ? [...await read((q) => q.eq(owner, adminId)), ...await read((q) => owned(q.is(owner, null)))] : await read(owned)) {
    if (owner && r[owner] === adminId) kept.add(r.id);
    else if (r[type] === "user" || r[type] === "profile") { if (r[id] === adminId) kept.add(r.id); }
    else if (r[type] === "buddy_listing") { if (r[id] === adminId || profiles.includes(r[id])) kept.add(r.id); }
    else if (Object.hasOwn(SIMPLE_OWNER_COLUMNS, r[type])) perType.set(r[type], [...(perType.get(r[type]) ?? []), r]);
  }
  await Promise.all([...perType].map(async ([contentType, rows]) => {
    const [contentTable, ownerColumn] = SIMPLE_OWNER_COLUMNS[contentType]!;
    const found = await inChunks(`the reported content (${contentTable})`, unique(rows.map((r) => r[id])), (chunk) =>
      contentOwners(sc, contentTable, ownerColumn).eq(ownerColumn, adminId).in("id", chunk)).catch((err) => {
      if (!ownerUnknown) throw err;
      for (const r of rows) ownerUnknown.add(r.id);
      return [] as Row[];
    });
    const mine = new Set(found.filter((c) => c[ownerColumn] === adminId).map((c) => c.id));
    for (const r of rows) if (mine.has(r[id])) kept.add(r.id);
  }));

  const buddies = await inChunks("the Buddies of the administrator's bookings", unique(bookings.map((b) => b.buddy_id)).filter((p) => !profiles.includes(p)),
    (chunk) => sc.from("rent_buddy_profiles").select("id, user_id").in("id", chunk));
  const others = unique([...bookings.flatMap((b) => [b.traveler_id, b.group_lead_id]), ...buddies.map((p) => p.user_id)]).filter((p) => p !== adminId);
  for (let n = 0; n < others.length; n += CHUNK) {
    const chunk = others.slice(n, n + CHUNK);
    for (const r of await read((q) => q.in("reporter_id", chunk))) if (chunk.includes(r.reporter_id)) kept.add(r.id);
  }
  return [...kept];
}

/** The reports to leave out of a list, and how to look again after it was read. */
export interface KeptReports { ids: string[]; late: (shown: string[]) => Promise<string[]>; log: any }
/** Two clocks: the report is stamped by the database. */
const CLOCKS_MS = 5 * 60_000;
const notTooMany = (table: string, ids: string[]) => {
  if (ids.length > MOST) throw new UnreadableError(table, `${ids.length} reports have to be left out: too many for one read`);
  return ids;
};

/** For a route: what to leave out, or null after it answered that this could not be read. `list` is the name of the list in that answer. */
export async function keptReportsOr500(req: any, res: any, sc: any, adminId: string, table: ReportTable, narrow?: Narrow, ownerUnknown?: Set<string>, list?: string): Promise<KeptReports | null> {
  return await keptReports(req, sc, adminId, table, narrow, ownerUnknown, (err) => unreadable(req, res, adminId, table, err, list));
}
/** The same without an answer: `readWithoutKept(null, …)` is the failed read that the route then names. */
export async function keptReports(req: any, sc: any, adminId: string, table: ReportTable, narrow: Narrow = (q) => q, ownerUnknown?: Set<string>, failed = (err: unknown) => logUnreadable(req, adminId, table, err)): Promise<KeptReports | null> {
  const since = new Date(Date.now() - CLOCKS_MS).toISOString();
  try {
    const ids = notTooMany(table, await reportsKeptFrom(sc, adminId, table, narrow, ownerUnknown));
    if (ids.length) void logIfNobodyElse(req.log, sc, adminId, table, ids.length);
    const recent = [narrow].flat().map((pick) => (q: any) => pick(q).gte("created_at", since));
    const late = (shown: string[]) => reportsKeptFrom(sc, adminId, table, shown.length ? [...recent, (q) => q.in("id", shown)] : recent, ownerUnknown);
    return { ids, late, log: req.log };
  } catch (err) { return failed(err); }
}
/**
 * Reads a list without them. A report can be filed, or move into the list, between
 * the reading of what to leave out and the reading of the list. So this looks again
 * afterwards, and reads the list again without what is new. Answers as a read does;
 * what could not be checked is an error, and never the list.
 */
export async function readWithoutKept(kept: KeptReports | null, read: (ids: string[]) => PromiseLike<any>): Promise<{ data: any; error: any; count?: any }> {
  if (!kept) return { data: null, error: { message: "which of these reports concern the administrator could not be read" }, count: null };
  try {
    let { ids } = kept;
    for (let turn = 0; turn < 4; turn++) {
      const answer = await read(ids);
      if (answer.error) return answer;
      const late = (await kept.late(unique((Array.isArray(answer.data) ? answer.data : []).map((r: Row) => r.id)))).filter((id) => !ids.includes(id));
      if (late.length === 0) return answer;
      ids = notTooMany("reports", [...ids, ...late]);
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

/** Something was left out of this administrator's list. If nobody else can read it, only the log can say so. Never throws. */
export async function logIfNobodyElse(log: any, sc: any, adminId: string, table: string, leftOut: number): Promise<void> {
  if (leftOut === 0) return;
  try {
    if ((await activeAdministrators(sc)).active.some((id) => id !== adminId)) return;
    log?.error?.({ adminId, table, leftOut }, "reports were left out of this administrator's list, and there is NO OTHER active administrator who can read them");
  } catch (err) {
    log?.error?.({ err, adminId, table, leftOut }, "reports were left out of this administrator's list, and it could not be read whether another administrator exists");
  }
}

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
 * alert on one of this administrator's own bookings. Null after it answered that
 * this could not be read.
 */
export async function leaveOutOwnAlertNotices<Q>(req: any, res: any, sc: any, adminId: string, query: Q): Promise<{ query: Q } | null> {
  try {
    const { bookings } = await readOwnCases(sc, adminId, "rent_buddy_safety_events");
    const alerts = await inChunks("the alerts on the administrator's bookings", bookings, (chunk) => sc.from("rent_buddy_safety_events").select("id").in("booking_id", chunk));
    const notices = unique((await inChunks("the notices about these alerts", alerts.map((a) => a.id), (chunk) =>
      sc.from("notifications").select("id").eq("source_type", "rent_buddy_safety_event").in("source_id", chunk))).map((n) => n.id));
    if (notices.length > MOST) throw new UnreadableError("notifications", `${notices.length} notices have to be left out: too many for one read`);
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
  "bio_restricted", "messaging_restricted", "visibility_restricted", "posts_hidden", "content_removed", "event_removed", "circle_removed",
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
      const ids = cited(table);
      return ids.length ? await reportsKeptFrom(sc, adminId, table, (q) => q.in("id", ids)) : [];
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
