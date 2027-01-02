/**
 * Whom a report is about, for every kind of thing that can be reported.
 *
 * Used by lib/adminOwnCases.ts: an administrator who is one of these people is not
 * a reader of the report. lib/contentOwner.ts answers another question, the ONE
 * account a moderation action is written against, and stays as it is.
 *
 *   user, profile   the account itself
 *   buddy_listing   the Buddy (the id is the listing's or the user's)
 *   post            its author
 *   comment         who wrote it, not the author of the post
 *   review          who wrote it, not the person reviewed; of a Rent-a-Buddy booking, everybody on that booking
 *   hidden_gem      who submitted it
 *   media           its owner, and who uploaded it for them; post_media: its owner
 *   message         who sent it, and everybody who is or was in that chat
 *   thread          everybody who is or was in the chat, and who started it. Direct,
 *                   group, circle, trip, event and booking chats are all rows of
 *                   message_threads. A report of a chat does not say which of its
 *                   people it is about.
 *   trip            its owner, and everybody on the trip (somebody who left only while
 *                   the trip still keeps their row)
 *   event           the host, the co-hosts and the moderators. Not the guests: a
 *                   guest is reported as a user.
 *   place           nobody: the routes let nobody own a place
 *   story, highlight, memory: the owner. shared_moment: its owner, and everybody who is or was in it.
 *
 * A call cannot be reported as such; the people in it are reported as users.
 * Content that is gone: rows of these tables are deleted only together with the
 * account that owns them (a removed post or message keeps its row), so its owner is
 * no administrator any more. For a message the OTHER people of the chat still can
 * be. Their chat is then taken from the report or from its evidence; when neither
 * says it, the report is `unknown`, and so is a kind that is not in this list.
 */
import { everyRow, inChunks, rowsOf, chunksOf, unique, UnreadableError } from "./boundedReads.js";
import { isTableAbsentError } from "./tableAbsence.js";

type Row = Record<string, any>;
export interface Reported { report: string; thing: string; thread?: string | null }

/** [the column that names the thing, the columns that name a person, the read, a row that does not count]. Each projection is written out: the production schema scanner reads it. */
type Tie = [thing: string, people: string[], read: (sc: any) => any, not?: (row: Row) => boolean];
const TIES: Record<string, Tie[]> = {
  post: [["id", ["author_id"], (sc) => sc.from("posts").select("id, author_id")]],
  post_media: [["id", ["user_id"], (sc) => sc.from("post_media").select("id, user_id")]],
  comment: [["id", ["user_id"], (sc) => sc.from("posts_comments").select("id, user_id")]],
  review: [["id", ["reviewer_id"], (sc) => sc.from("reviews").select("id, reviewer_id")]],
  hidden_gem: [["id", ["submitted_by"], (sc) => sc.from("hidden_gems").select("id, submitted_by")]],
  media: [["id", ["owner_user_id", "uploader_user_id"], (sc) => sc.from("media_assets").select("id, owner_user_id, uploader_user_id")],
    ["id", ["user_id"], (sc) => sc.from("post_media").select("id, user_id")]], // an id from a post's own media
  trip: [
    ["id", ["owner_id"], (sc) => sc.from("trips").select("id, owner_id")],
    ["trip_id", ["user_id"], (sc) => sc.from("trip_members").select("trip_id, user_id, status"), (row) => ["invited", "declined"].includes(row.status)],
  ],
  event: [
    ["id", ["host_id"], (sc) => sc.from("events").select("id, host_id")],
    ["event_id", ["user_id"], (sc) => sc.from("event_cohosts").select("event_id, user_id")],
    ["event_id", ["user_id"], (sc) => sc.from("event_roles").select("event_id, user_id, role"), (row) => row.role === "banned"],
  ], ...tiesOfOwnPages(),
};
/** Kinds with more people than the one owner that moderation_reports stores with the report. */
const SEVERAL_PEOPLE = new Set(["thread", "message", "trip", "event", "media", "review", "shared_moment"]);
/** True when the stored owner already answers whether the report is about somebody. */
export const ownerSaysAll = (type: string) => !SEVERAL_PEOPLE.has(type);

/** Which of the things `ids` have this person in one of the columns of `ties`. */
async function tied(sc: any, userId: string, ids: string[], ties: Tie[]): Promise<Set<string>> {
  const found = new Set<string>();
  await Promise.all(ties.flatMap(([thing, people, read, not]) => people.flatMap((column) => chunksOf(ids).map(async (chunk) => {
    // At most one row for each thing and person, so one page holds them all.
    const rows = await rowsOf(`the people of the reported content (${thing}, ${column})`, read(sc).eq(column, userId).in(thing, chunk));
    for (const row of rows) if (row[column] === userId && !not?.(row)) found.add(row[thing]);
  }))));
  return found;
}

/**
 * Which of these chats this person is or was in, or started. Leaving a chat keeps
 * the row with left_at. Only an event's host deletes it, by removing or banning a
 * guest: then the event's log or the ban says it, or the messages they wrote.
 */
async function chatsWith(sc: any, userId: string, threads: string[]): Promise<Set<string>> {
  const found = await tied(sc, userId, threads, [
    ["thread_id", ["user_id"], (c) => c.from("message_thread_members").select("thread_id, user_id")],
    ["id", ["created_by", "circle_owner_id"], (c) => c.from("message_threads").select("id, created_by, circle_owner_id")],
  ]);
  const rest = threads.filter((t) => !found.has(t));
  if (rest.length === 0) return found;
  for (const m of await inChunks("the messages of the reported chats", rest, (chunk) =>
    sc.from("messages").select("id, thread_id, sender_id").eq("sender_id", userId).in("thread_id", chunk))) if (m.sender_id === userId) found.add(m.thread_id);
  const events = (await inChunks("the events of the reported chats", rest, (chunk) =>
    sc.from("events").select("id, chat_thread_id").in("chat_thread_id", chunk))).filter((e) => rest.includes(e.chat_thread_id));
  if (events.length === 0) return found;
  const ids = events.map((e) => e.id as string);
  const people = await tied(sc, userId, ids, TIES.event!.map(([thing, columns, read]): Tie => [thing, columns, read])); // whoever was banned was in it
  for (const l of await inChunks("the log of the events", ids, (chunk) => sc.from("event_activity_log").select("id, event_id, action, metadata")
    .eq("action", "attendee_removed").contains("metadata", { targetUserId: userId }).in("event_id", chunk))) if (l.metadata?.targetUserId === userId) people.add(l.event_id);
  for (const e of events) if (people.has(e.id)) found.add(e.chat_thread_id);
  return found;
}

/** What the evidence of a report says about a message whose row is gone. */
async function evidenceOf(sc: any, reports: string[]): Promise<Map<string, Row>> {
  try {
    return new Map((await inChunks("the evidence of the reports", reports, (chunk) =>
      sc.from("telegraph_report_evidence").select("id, report_id, thread_id, author_id").in("report_id", chunk))).map((e) => [e.report_id, e]));
  } catch (err) {
    if (err instanceof UnreadableError && isTableAbsentError(err.cause)) return new Map(); // no table, no evidence
    throw err;
  }
}

async function messagesWith(sc: any, userId: string, reported: Reported[], mine: Set<string>, unknown: Set<string>): Promise<void> {
  const messages = new Map((await inChunks("the reported messages", unique(reported.map((r) => r.thing)), (chunk) =>
    sc.from("messages").select("id, thread_id, sender_id").in("id", chunk))).map((m) => [m.id as string, m]));
  const gone = reported.filter((r) => !messages.has(r.thing));
  const evidence = gone.length ? await evidenceOf(sc, gone.map((r) => r.report)) : new Map<string, Row>();
  const chatOf = (r: Reported) => messages.get(r.thing)?.thread_id ?? evidence.get(r.report)?.thread_id ?? r.thread ?? null;
  const chats = await chatsWith(sc, userId, unique(reported.map(chatOf)));
  for (const r of reported) {
    if ((messages.get(r.thing)?.sender_id ?? evidence.get(r.report)?.author_id) === userId || chats.has(chatOf(r))) mine.add(r.report);
    else if (!chatOf(r)) unknown.add(r.report);
  }
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
/**
 * Of these reports of one kind, those this person is reported in (`mine`), and
 * those nobody can say it of (`unknown`). `bookings`: the ones they are on. A failed read throws.
 */
export async function reportsAbout(sc: any, userId: string, listings: string[], type: string, reported: Reported[], bookings: string[] = []): Promise<{ mine: Set<string>; unknown: Set<string> }> {
  const mine = new Set<string>(), unknown = new Set<string>();
  const add = (things: Set<string> | string[]) => { const has = new Set(things); for (const r of reported) if (has.has(r.thing)) mine.add(r.report); };
  const ids = unique(reported.map((r) => r.thing)).filter((id) => UUID.test(id));
  if (type === "user" || type === "profile") add([userId]);
  else if (type === "buddy_listing") add([userId, ...listings]);
  else if (type === "thread") add(await chatsWith(sc, userId, ids));
  else if (type === "message") await messagesWith(sc, userId, reported.filter((r) => UUID.test(r.thing)), mine, unknown);
  else if (Object.hasOwn(TIES, type)) add(await tied(sc, userId, ids, TIES[type]!));
  else if (type !== "place") for (const r of reported) unknown.add(r.report);
  if (type === "review" && bookings.length) {
    const own = new Set(bookings), rows = await inChunks("the bookings of the reported reviews", ids, (chunk) => sc.from("reviews").select("id, entity_type, entity_id").in("id", chunk));
    add(rows.filter((r) => r.entity_type === "rent_buddy_booking" && own.has(r.entity_id)).map((r) => r.id as string));
  }
  return { mine, unknown };
}

/** What has a page of its own. Somebody who was only asked into a shared moment, or asked to join it, has no part in it. */
function tiesOfOwnPages(): Record<string, Tie[]> {
  return {
    story: [["id", ["owner_id"], (sc) => sc.from("stories").select("id, owner_id")]],
    highlight: [["id", ["owner_id"], (sc) => sc.from("highlights").select("id, owner_id")]],
    memory: [["id", ["owner_id"], (sc) => sc.from("memories").select("id, owner_id")]],
    shared_moment: [
      ["id", ["owner_id"], (sc) => sc.from("shared_moments").select("id, owner_id")],
      ["moment_id", ["user_id"], (sc) => sc.from("shared_moment_memberships").select("moment_id, user_id, status"), (row) => ["invited", "requested", "declined"].includes(row.status)],
    ],
  };
}
