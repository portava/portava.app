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
function unreadable(req: any, res: any, adminId: string, table: string, err: unknown): null {
  req.log?.error?.({ err: (err as any)?.cause ?? err, adminId, table }, "an administrator's own cases could not be read — the list is refused, because nothing could be left out of it");
  sendError(res, "db_error", "This list could not be read. Please try again.", { exposeDetail: true });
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

/** For a route: the ids to leave out, or null after it answered that this could not be read. */
export async function keptReportsOr500(req: any, res: any, sc: any, adminId: string, table: ReportTable, narrow?: Narrow, ownerUnknown?: Set<string>): Promise<string[] | null> {
  try {
    const kept = await reportsKeptFrom(sc, adminId, table, narrow, ownerUnknown);
    if (kept.length > MOST) throw new UnreadableError(table, `${kept.length} reports have to be left out: too many for one read`);
    if (kept.length) void logIfNobodyElse(req.log, sc, adminId, table, kept.length);
    return kept;
  } catch (err) { return unreadable(req, res, adminId, table, err); }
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

/** For a route that acts on one report: true after it answered, because for this administrator the report does not exist, or that is unknown. */
export async function refusedAsOwnReport(req: any, res: any, sc: any, adminId: string, table: ReportTable, reportId: unknown): Promise<boolean> {
  try {
    const kept = await reportsKeptFrom(sc, adminId, table, (q) => q.eq("id", reportId));
    if (!kept.includes(String(reportId).toLowerCase())) return false;
    sendError(res, "not_found", "Report not found");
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
