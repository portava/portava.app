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
import { answerWasCut, countIfMany, partsOfPairs, readPairBlocks } from "./exclusionSet.js";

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
  if (pairs.length === 0) return { ok: true, between: () => false };
  const blocks = await readPairBlocks(sc, pairs.map((p) => [p.ownerId, p.personId]));
  return blocks.ok ? { ok: true, between: (ownerId, personId) => same(ownerId) !== same(personId) && blocks.between(ownerId, personId) } : unreadable(blocks.reason);
}

/** Who of these persons is in which of these circles now: its owner, or a member with no block between the two. One read for up to 75 pairs. */
export async function membersOfCircles(sc: Reader, asked: readonly Pair[]): Promise<{ ok: true; has: (ownerId: string, personId: string) => boolean } | Unreadable> {
  const pairs = asked.filter((p) => same(p.ownerId) !== same(p.personId));
  const found = new Set<string>(), parts = partsOfPairs(pairs, (p) => [p.ownerId, p.personId]);
  while (parts.length > 0) {
    const part = parts.shift()!, wanted = new Set(part.map(keyOf)), rowKey = (r: any) => keyOf({ ownerId: String(r.user_id), personId: String(r.other_id) });
    const [owners, persons] = [[...new Set(part.map((p) => p.ownerId))], [...new Set(part.map((p) => p.personId))]], counted = countIfMany(owners, persons);
    const answer = await sc.from("circle_memberships").select("user_id, other_id", counted).in("user_id", owners).in("other_id", persons);
    if (answer.error || !Array.isArray(answer.data)) return unreadable(answer.error ?? "no list of members");
    if (answerWasCut(answer, counted)) { parts.push(part.slice(0, part.length >> 1), part.slice(part.length >> 1)); continue; }
    // Two lists of ids also match people in circles that nobody asked about: their blocks need no reading.
    const { data, error } = await withoutBlockedMembers<{ data: any; error: unknown }>(sc, {}, Promise.resolve({ data: answer.data.filter((r: any) => wanted.has(rowKey(r))), error: null }));
    if (error || !Array.isArray(data)) return unreadable(error ?? "no list of members");
    for (const r of data) found.add(rowKey(r));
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
