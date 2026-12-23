/**
 * Who is in somebody's trusted circle.
 *
 * A person is in it when they own it, or when they have the membership row (circle_memberships: user_id is the owner,
 * other_id the member) and no block stands between them and the OWNER, in either direction. A block ends the membership
 * (lib/circleStanding.ts), but that write can fail, and a block older than it left the row. So a read of
 * circle_memberships that decides something passes withoutBlockedMembers, whether it asks about one person, one circle or
 * many. A read without it is named in circleReaders.test.ts, with the reason. The owner has no row: ask that first.
 *
 * A block between two members of somebody else's circle changes nothing here.
 */
import { readBlockExclusions } from "./exclusionSet.js";

type Reader = { from: (table: string) => any };
type Pair = { ownerId: string; personId: string };
type Unreadable = { ok: false; error: { code: string; message: string; details: string } };

const unreadable = (what: unknown): Unreadable =>
  ({ ok: false, error: { code: "degraded_unavailable", message: "We could not check this circle right now. Please try again shortly.", details: String(what) } });
const same = (id: string) => id.toLowerCase(); // an id from a URL or a body may be written in capitals
const keyOf = (p: Pair) => `${same(p.ownerId)} ${same(p.personId)}`;

/** Between which of these owners and persons a block stands, in either direction. An owner is never across one from themselves. */
export async function blocksWithOwners(sc: Reader, asked: readonly Pair[]): Promise<{ ok: true; between: (ownerId: string, personId: string) => boolean } | Unreadable> {
  const pairs = asked.filter((p) => same(p.ownerId) !== same(p.personId));
  const found = new Set<string>();
  // One person in several circles, or the people of one circle: one read of the blocks for each, not one for each row.
  const onePerson = new Set(pairs.map((p) => same(p.personId))).size === 1;
  const [centreOf, otherOf] = onePerson ? [(p: Pair) => p.personId, (p: Pair) => p.ownerId] : [(p: Pair) => p.ownerId, (p: Pair) => p.personId];
  for (const centre of new Set(pairs.map(centreOf))) {
    const around = pairs.filter((p) => centreOf(p) === centre);
    const blocks = await readBlockExclusions(sc, centre, { among: [...new Set(around.map(otherOf))] });
    if (!blocks.ok) return unreadable(blocks.reason);
    const across = new Set([...blocks.ids].map(same));
    for (const p of around) if (across.has(same(otherOf(p)))) found.add(keyOf(p));
  }
  return { ok: true, between: (ownerId, personId) => found.has(keyOf({ ownerId, personId })) };
}

/** Counterparts per read of the memberships: their ids travel in the address, and an answer stays below the row cap. */
const PER_READ = 150;

/** Who of these persons is in which of these circles now: its owner, or a member with no block between the two. */
export async function membersOfCircles(sc: Reader, asked: readonly Pair[]): Promise<{ ok: true; has: (ownerId: string, personId: string) => boolean } | Unreadable> {
  const pairs = asked.filter((p) => same(p.ownerId) !== same(p.personId));
  const found = new Set<string>();
  const onePerson = new Set(pairs.map((p) => same(p.personId))).size === 1;
  const sides = (p: Pair) => (onePerson ? [p.personId, p.ownerId] : [p.ownerId, p.personId]) as [string, string];
  for (const id of new Set(pairs.map((p) => sides(p)[0]))) {
    const others = [...new Set(pairs.filter((p) => sides(p)[0] === id).map((p) => sides(p)[1]))];
    for (let i = 0; i < others.length; i += PER_READ) {
      const some = others.slice(i, i + PER_READ);
      const { data, error } = await (onePerson
        ? withoutBlockedMembers<{ data: any; error: unknown }>(sc, {}, sc.from("circle_memberships").select("user_id, other_id").eq("other_id", id).in("user_id", some))
        : withoutBlockedMembers<{ data: any; error: unknown }>(sc, {}, sc.from("circle_memberships").select("user_id, other_id").eq("user_id", id).in("other_id", some)));
      if (error || !Array.isArray(data)) return unreadable(error ?? "no list of members");
      for (const r of data) found.add(keyOf({ ownerId: String(r.user_id), personId: String(r.other_id) }));
    }
  }
  return { ok: true, has: (ownerId, personId) => same(ownerId) === same(personId) || found.has(keyOf({ ownerId, personId })) };
}

/**
 * The answer of a read of circle_memberships, without the rows across a block with the circle's owner. `at` names the
 * owner or the member where the read asked for one; otherwise each row must carry its `user_id` or `other_id`.
 * Blocks that cannot be read make it a failed read (`degraded_unavailable`), never a membership and never "not a member".
 */
export async function withoutBlockedMembers<T extends { data: unknown; error: unknown }>(
  sc: Reader, at: { ownerId?: string; memberId?: string }, read: PromiseLike<T>,
): Promise<T> {
  const answer = await read;
  if (!answer || answer.error || !answer.data) return answer;
  const rows = [answer.data].flat() as Array<{ user_id?: unknown; other_id?: unknown }>;
  const pairOf = (row: (typeof rows)[number]) => ({ ownerId: String(at.ownerId ?? row.user_id ?? ""), personId: String(at.memberId ?? row.other_id ?? "") });
  const pairs = rows.map(pairOf);
  const blocks = pairs.every((p) => p.ownerId && p.personId) ? await blocksWithOwners(sc, pairs) : unreadable("a membership row without its owner or member");
  if (!blocks.ok) return { ...answer, data: null, error: blocks.error };
  const stays = (row: (typeof rows)[number]) => { const p = pairOf(row); return !blocks.between(p.ownerId, p.personId); };
  if (rows.every(stays)) return answer;
  return { ...answer, data: Array.isArray(answer.data) ? rows.filter(stays) : null };
}
