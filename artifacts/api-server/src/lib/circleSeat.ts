/**
 * Who may use a circle's chat while a block stands between them and the circle's owner: nobody.
 *
 * A block closes the person's row in the chat (lib/circleStanding.ts). That write can fail, and a block older than it left
 * the row open. So every door of a conversation passes the membership it has read through `withoutBlockedSeats`: reading,
 * sending, media, sharing, search, realtime, notifications, the inbox. An open row across a block is then no row, and the
 * door answers as it answers somebody who is not a member. A door without it is named in circleChatDoors.test.ts.
 *
 * Whether a thread is a circle's, and whose, never changes, so it is read once for each thread and remembered. After that
 * an ordinary thread costs nothing here, and blocks are read only for a circle's thread and never for its owner.
 *
 * While blocks cannot be read, a door of one circle's chat refuses. A read over all chats of one person may ask for the
 * rest (`partly`): the seats in other people's circles are left out, and the answer names them. The route must pass
 * that on in its own answer, because a chat may not vanish without a word.
 */
import { isExcluded, readBlockExclusions } from "./exclusionSet.js";

type Answer = { data: unknown; error: unknown };
type Seat = { thread_id?: unknown; user_id?: unknown; left_at?: unknown } | null | undefined;
/** `leftOut`: only after `partly`. The threads whose open rows are missing because their circle's blocks could not be read. */
type Partly<T> = T & { leftOut?: string[] };
type Unreadable = { ok: false; error: { code: string; message: string; details: string } };

const UNREADABLE = "degraded_unavailable"; const TRY_AGAIN = "We could not check this conversation right now. Please try again shortly.";
const unreadable = (what: unknown): Unreadable => ({ ok: false, error: { code: UNREADABLE, message: TRY_AGAIN, details: String(what) } });

/** The code for a failed membership read: retryable when it was the block with the circle's owner that could not be read. */
export function seatErrorCode(error: unknown): "degraded_unavailable" | "db_error" {
  return (error as { code?: unknown } | null)?.code === UNREADABLE ? UNREADABLE : "db_error";
}

const IDS_PER_READ = 150;
const REMEMBERED_THREADS = 50_000;
/** For each database client: thread id -> the circle's owner, or null for a thread that is not a circle's. */
const remembered = new WeakMap<object, Map<string, string | null>>();
const same = (id: string) => id.toLowerCase(); // a thread id from a URL may be written in capitals

/** The circle's owner for each of these threads that is a circle's. */
async function circleOwners(sc: any, threadIds: readonly string[]): Promise<{ ok: true; ownerOf: (threadId: string) => string | null } | Unreadable> {
  let known = remembered.get(sc);
  if (!known || known.size > REMEMBERED_THREADS) remembered.set(sc, known = new Map());
  const missing = [...new Set(threadIds)].filter((id) => !known.has(same(id)));
  for (let i = 0; i < missing.length; i += IDS_PER_READ) {
    const ids = missing.slice(i, i + IDS_PER_READ);
    const threads = sc.from("message_threads").select("id, thread_type, circle_owner_id");
    const { data, error } = await (ids.length === 1 ? threads.eq("id", ids[0]).maybeSingle() : threads.in("id", ids));
    if (error) return unreadable(error.message ?? "message_threads unreadable");
    for (const row of [data].flat().filter(Boolean) as Array<{ id?: string; thread_type?: string; circle_owner_id?: string | null }>) {
      known.set(same(row.id ?? ids[0]!), row.thread_type === "circle" ? row.circle_owner_id ?? null : null);
    }
  }
  return { ok: true, ownerOf: (threadId) => known.get(same(threadId)) ?? null };
}

/**
 * The answer of a read of message_thread_members, without the open rows across a block with the circle's owner. `at` names
 * the thread and the person where the read asked for one; otherwise each row must carry its `thread_id` or `user_id`.
 * Blocks or threads that cannot be read make it a failed read, never a membership and never "not a member".
 *
 * `partly` is for the many chats of one person. Then unreadable blocks cost only the rows they are about: the other rows
 * are the answer, with `leftOut`. If no open row is left, it is a failed read with `leftOut`, because an empty list would
 * say that there is no chat. If it cannot be read whose a thread is, it is a failed read without `leftOut`.
 */
export async function withoutBlockedSeats<T extends Answer>(sc: any, at: { threadId?: string | null; userId?: string; partly?: boolean }, read: PromiseLike<T>): Promise<Partly<T>> {
  const answer = (await read) as Partly<T>;
  if (!answer || answer.error || !answer.data) return answer;
  const seatOf = (row: Seat) => ({ thread: String(at.threadId ?? row?.thread_id ?? ""), user: String(at.userId ?? row?.user_id ?? "") });
  const isOpen = (row: Seat) => !!row && (row.left_at ?? null) === null;
  const rows = [answer.data].flat() as Seat[];
  const seats = rows.filter(isOpen).map(seatOf).filter((s) => s.thread && s.user);
  if (seats.length === 0) return answer;
  try {
    const blocked = await blockedSeats(sc, seats);
    const out = blocked.ok ? blocked.seats : at.partly ? blocked.undecided : undefined;
    if (!out) return { ...answer, data: null, error: (blocked as Unreadable).error };
    if (out.size === 0) return answer;
    const stays = (row: Seat) => { const s = seatOf(row); return !isOpen(row) || !out.has(`${same(s.thread)} ${s.user}`); };
    if (!blocked.ok) {
      const leftOut = rows.filter((row) => !stays(row)).map((row) => seatOf(row).thread);
      return rows.some((row) => isOpen(row) && stays(row)) ? { ...answer, data: rows.filter(stays), leftOut } : { ...answer, data: null, error: blocked.error, leftOut };
    }
    return { ...answer, data: Array.isArray(answer.data) ? rows.filter(stays) : stays(rows[0]) ? answer.data : null };
  } catch (err) {
    return { ...answer, data: null, error: unreadable((err as Error)?.message).error };
  }
}

async function blockedSeats(sc: any, seats: ReadonlyArray<{ thread: string; user: string }>): Promise<{ ok: true; seats: Set<string> } | (Unreadable & { undecided?: Set<string> })> {
  const circles = await circleOwners(sc, seats.map((s) => s.thread));
  if (!circles.ok) return circles;
  const guests = seats.flatMap((s) => { const owner = circles.ownerOf(s.thread); return owner && owner !== s.user ? [{ ...s, owner }] : []; });
  const found = new Set<string>();
  const people = [...new Set(guests.map((g) => g.user))];
  // One person in several circles, or the people of one circle: one read of the blocks for each, not one for each row.
  const [centres, centreOf, otherOf] = people.length === 1
    ? [people, (g: (typeof guests)[number]) => g.user, (g: (typeof guests)[number]) => g.owner] as const
    : [[...new Set(guests.map((g) => g.owner))], (g: (typeof guests)[number]) => g.owner, (g: (typeof guests)[number]) => g.user] as const;
  for (const centre of centres) {
    const around = guests.filter((g) => centreOf(g) === centre);
    const blocks = await readBlockExclusions(sc, centre, { among: [...new Set(around.map(otherOf))] });
    if (!blocks.ok) return { ...unreadable(blocks.reason), undecided: new Set(guests.map((g) => `${same(g.thread)} ${g.user}`)) };
    for (const g of around) if (isExcluded(blocks, otherOf(g))) found.add(`${same(g.thread)} ${g.user}`);
  }
  return { ok: true, seats: found };
}

/** For a door that asks the database function itself who is a member: may this person use this thread, as far as blocks go? */
export async function circleSeatRefusal(sc: any, threadId: string, userId: string): Promise<"blocked" | "unreadable" | null> {
  const seat = await withoutBlockedSeats(sc, { threadId, userId }, Promise.resolve({ data: {} as unknown, error: null as unknown }));
  return seat.error ? "unreadable" : seat.data ? null : "blocked";
}

/**
 * The owner's own circle chat, for a moment when the chat sync cannot tell who may sit in it because blocks cannot be read.
 * The owner is never across a block with themselves, and nobody is added here: a guest across a block stays outside at every
 * door above. Null when blocks can be read (so something else failed), and when the owner has no open row in a chat yet.
 */
export async function ownCircleChatWithoutSync(sc: any, ownerId: string): Promise<string | null> {
  if ((await readBlockExclusions(sc, ownerId)).ok) return null;
  const { data: thread, error } = await sc.from("message_threads").select("id").eq("thread_type", "circle").eq("circle_owner_id", ownerId).maybeSingle();
  if (error || !thread) return null;
  const { data: seat, error: seatErr } = await sc.from("message_thread_members").select("user_id").eq("thread_id", thread.id).eq("user_id", ownerId).is("left_at", null).maybeSingle();
  return seatErr || !seat ? null : thread.id;
}
