/** The places that a person's posts put on the shared list, when the account goes.
 *
 * A public post can add the venue it tags to `places`, which everybody sees, with its
 * exact point. Such a place goes with the post, unless something else stands behind it
 * (withdrawPostPlace, lib/places/postPlace). It has to go first: the post says who its
 * author is, and only then do the author's own reviews and plans not count.
 *
 * Some things of the author's own do keep a place, though: a hidden gem, because
 * everybody sees it, and whatever the database refuses to lose a place under. They go
 * with the account as well, but later, and then nothing would lead to the place any
 * more. So they go before the places:
 *
 *   reports about places   erase_intel_contributions, which runs before this
 *   hidden gems            the ones at these places here, the rest in delete_hidden_gems
 *   albums of their own    the ones that only such a place anchors and nobody else is in
 *   routes of bookings     taken out of the calendar, the booking goes with the account
 *
 * What outlives the account keeps its place, as it does for any post: a recap of a day,
 * a stop of a Trail, an album with somebody else in it.
 *
 * THE REFERENCES HAVE TO BE THERE STILL. `post:<id>` in external_place_references is the
 * only record of which post added which place. A withdrawal that finds none has nothing
 * to do and says so, and the place would stay. So no step may delete them before the posts
 * go, a ruling on that table included: right after the claim would be too early for it. */
import { withdrawPostPlace } from '../../lib/places/postPlace.js';
import { ownedIds } from './erasureHolds.js';

const CHUNK = 100;
function* chunks<T>(all: readonly T[]): Generator<T[]> {
  for (let at = 0; at < all.length; at += CHUNK) yield all.slice(at, at + CHUNK);
}
interface Answer { data?: unknown; error?: any }
function must(what: string, answer: Answer | null | undefined): void {
  if (!answer || answer.error) throw new Error(`${what}: ${answer?.error?.message ?? 'no answer'}`);
}
async function rows(what: string, query: PromiseLike<Answer>): Promise<any[]> {
  const answer = await query;
  must(what, answer);
  if (!Array.isArray(answer.data)) throw new Error(`${what}: the answer held no rows`);
  return answer.data;
}

/** Gets everything of their own out of the way, and returns what takes the place of one
 * post off the list. That throws when it could not be done, and then the post has to
 * stay: the next attempt finds the place only through it. Where something of their own is
 * still in the way, only the posts at such places are held back.
 * `identityGoes`: false for the removal of the content alone, which keeps the albums and
 * the bookings, and with them their places. */
export async function placesOfPosts(sc: any, userId: string, postIds: readonly string[], { reportsErased, identityGoes }: { reportsErased: boolean; identityGoes: boolean }): Promise<(postId: string) => Promise<void>> {
  const listed = new Map<string, string>(); // the post, and the place it stands behind
  for (const ids of chunks(postIds)) {
    for (const { provider_place_id, place_id } of await rows('places of their posts', sc.from('external_place_references')
      .select('provider_place_id, place_id').eq('provider', 'user').in('provider_place_id', ids.map(id => `post:${id}`)))) listed.set(String(provider_place_id).slice('post:'.length), place_id);
  }
  const places = new Set(listed.values());
  let inTheWay: string | null = null;
  if (places.size > 0) {
    try {
      if (!reportsErased) throw new Error('their reports about places could not be erased');
      await eraseGems(sc, userId, places);
      if (identityGoes) { await eraseAlbums(sc, userId, places); await leaveCalendar(sc, userId); }
    } catch (error) { inTheWay = (error as Error).message; }
  }
  return async (postId) => {
    if (inTheWay !== null && listed.has(postId)) throw new Error(`place of post ${postId}: something of their own still keeps it (${inTheWay})`);
    if (!(await withdrawPostPlace(sc, postId))) throw new Error(`place of post ${postId}: could not be taken off the shared list`);
  };
}

/** Their pictures are gone by now, and only these rows named them. */
async function eraseGems(sc: any, userId: string, places: ReadonlySet<string>): Promise<void> {
  for (const ids of chunks([...places])) must('hidden gems at these places', await sc.from('hidden_gems').delete().eq('submitted_by', userId).in('canonical_place_id', ids));
}

/** An album needs a place, a day at a place or a trip. The database refuses to take the
 * last of them away, so an album that has nothing but such places goes first. One with
 * somebody else in it is not theirs alone. It stays, and so does its place. */
async function eraseAlbums(sc: any, userId: string, places: ReadonlySet<string>): Promise<void> {
  for await (const ids of ownedIds(sc, 'shared_moments', 'owner_id', userId)) {
    for (const part of chunks(ids)) {
      const albums = await rows('their albums', sc.from('shared_moments').select('id, place_id, place_day_id').in('id', part).is('trip_id', null));
      const days = new Map<string, string>(), dayIds = albums.flatMap(({ place_day_id }) => place_day_id ?? []);
      if (dayIds.length > 0) for (const { id, place_id } of await rows('days of their albums', sc.from('place_days').select('id, place_id').in('id', dayIds))) days.set(id, place_id);
      for (const { id, place_id, place_day_id } of albums) {
        if ((place_id && !places.has(place_id)) || (place_day_id && !places.has(days.get(place_day_id) ?? ''))) continue;
        if (await somebodyElseIsIn(sc, userId, id)) continue;
        const gone = await sc.from('shared_moments').delete().eq('id', id).eq('owner_id', userId);
        // A recap of the album refuses that. It keeps the album, so it keeps the place.
        if (!/^23/.test(gone?.error?.code ?? '')) must('an album at these places', gone);
      }
    }
  }
}
async function somebodyElseIsIn(sc: any, userId: string, album: string): Promise<boolean> {
  const members = await rows('members of an album', sc.from('shared_moment_memberships').select('id').eq('moment_id', album).neq('user_id', userId).limit(1));
  return members.length > 0 || (await rows('contributions to an album', sc.from('shared_moment_contributions').select('id').eq('moment_id', album)
    .or(`contributor_id.is.null,contributor_id.neq.${userId}`).limit(1))).length > 0;
}

/** Where a booking starts and ends is kept in a table that the server cannot read (4295),
 * so every booking of theirs is taken out of the calendar, by the function for that. */
async function leaveCalendar(sc: any, userId: string): Promise<void> {
  for (let after: string | null = null; ;) {
    const query = sc.from('trip_reservations').select('id, trip_id, version').eq('user_id', userId).eq('status', 'confirmed').order('id', { ascending: true }).limit(CHUNK);
    const page = await rows('their bookings', after === null ? query : query.gt('id', after));
    for (const { id, trip_id, version } of page) {
      const answer = await sc.rpc('trip_reservation_calendar_review', { actor: userId, target: trip_id, item: id, p: { mode: 'withdraw', version } });
      if (['PGRST202', '42883', 'SCHEMA_MISSING'].includes(answer?.error?.code)) return; // from before 4295: there is no such calendar
      must('the route of a booking', answer);
      // `forbidden`: they are no longer on that trip, and the function changes nothing for them.
      if (answer.data?.error === 'conflict') throw new Error('the route of a booking: the booking has just changed');
    }
    if (page.length < CHUNK) return;
    after = page.at(-1).id;
  }
}
