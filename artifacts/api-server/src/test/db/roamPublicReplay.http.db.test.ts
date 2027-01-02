/**
 * What a person was already shown stops working when the permission behind it goes: a public Live Plan and its card,
 * the pages of the three Following feeds, a backup card, a last-call card and its notice.
 *
 * Mounted routes over the installed SQL and PostgREST (roamRoutesWorld.ts). docs/qualification/roam holds the longer
 * scenarios these follow. `V2_SEATS` is what the frozen v2 seat owner (`live.submit`, `live.occupied`) answered to the
 * same 28 commands when that replay ran on this schema; v2 itself is not in this repository.
 */
import { after, afterEach, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { runRoamCoordinator } from "../../server/trips/roamCoordinator.js";
import { dispatchRoamOffer } from "../../services/roam/AssistedDelivery.js";
import { inboxDelivery } from "../../services/roam/InboxDelivery.js";
import { roamTripsOwner } from "../../services/roam/TripsCoordination.js";
import { HAVE_DB } from "./localDb.ts";
import { bookingOwnerWorld, type World } from "./bookingOwnerWorld.ts";
import { inMs, roamRoutesWorld, type RoutesWorld } from "./roamRoutesWorld.ts";

type Json = Record<string, any>;
/** outcome, places left, checkpoint */
const V2_SEATS: Array<[string, number, number]> = [
  ["pending", 3, 1], ["pending", 3, 1], ["approved", 1, 1], ["full", 1, 1], ["full", 1, 1], ["withdrawn", 3, 1], ["pending", 3, 1],
  ["paused", 3, 1], ["approval_closed", 3, 1], ["open", 3, 1], ["approved", 0, 1], ["waitlist_disabled", 0, 1], ["full", 0, 1], ["full", 0, 1],
  ["waitlist_enabled", 0, 1], ["waitlist", 0, 1], ["waitlisted", 0, 1], ["withdrawn", 3, 1], ["held", 1, 1], ["approved", 1, 1], ["moved", 1, 2],
  ["approved", 1, 2], ["unavailable", 1, 2], ["started", 1, 2], ["joining_closed", 1, 2], ["checked_in", 1, 2], ["moved", 1, 3], ["ended", 0, 3],
];

describe("Roam: what was shown before a permission ended", { skip: !HAVE_DB }, () => {
  let w: World, r: RoutesWorld;
  before(async () => { w = await bookingOwnerWorld("roam_public"); r = await roamRoutesWorld(w); });
  afterEach(async () => { await w?.sweep(); });
  after(async () => { await r?.close(); await w?.close(); });

  const count = (sql: string, args: unknown[] = []) => w.root.one<number>(`SELECT count(*)::int ${sql}`, args);
  const cardOf = async (who: string, plan: { id: string; city: string }, party = 2) => (await r.panel(who, plan.city, party)).find((c) => c.id === plan.id);

  for (const blocker of ["host", "traveler"] as const) {
    it(`a public Live Plan is withheld after the ${blocker} blocks, its old card asks for nothing, and it is back only with access`, async () => {
      const plan = await r.livePlan(), who = await r.person("traveler"), bystander = await r.person("bystander");
      const shown = await cardOf(who, plan);
      assert.ok(shown);
      const asked = r.cmd("request", { card: shown.card, party: 2 });
      const [from, to] = blocker === "host" ? [plan.host, who] : [who, plan.host];
      await r.block(from, to);
      assert.deepEqual(await r.act(who, plan.id, asked, 404), { error: "not_found" });
      assert.deepEqual(await r.panel(who, plan.city), []);
      await r.call(who, `/roam/outings/${plan.id}`, null, 404);
      assert.ok(await cardOf(bystander, plan), "others still see it");
      assert.deepEqual([await count("FROM public.roam_admission_receipts WHERE action_key=$1", [asked.key]), await count("FROM public.roam_parties WHERE outing_id=$1", [plan.id])], [0, 0]);
      await r.unblock(from, to);
      assert.equal((await cardOf(who, plan))!.remaining, 3);
    });
  }

  it("three Following feeds of 1,110 posts keep one order to the end, and a block after page one empties the next page and the reopened feed", async () => {
    const viewer = await r.person("viewer"), author = await r.person("author"), other = await r.person("other"), size = 1110;
    const place = await r.place("Catalog town"), id = (n: number) => `d0010000-0000-4000-8000-${String(n).padStart(12, "0")}`;
    await w.root.all("INSERT INTO public.user_follows(follower_id,following_id) VALUES ($1,$2),($1,$3)", [viewer, author, other]);
    // Post 1100 came out last. 55 is by somebody unfollowed after page one, 62 turns private then, and 63 only then turns public.
    await w.root.all(`INSERT INTO public.posts(id,author_id,content,created_at,published_at,visibility)
      SELECT ('d0010000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid, CASE WHEN n=55 THEN $2::uuid ELSE $1::uuid END,'Catalog',now()-n*interval '1 minute',
        CASE WHEN n=1100 THEN now()-interval '1 second' ELSE now()-interval '2 days' END,(CASE WHEN n=63 THEN 'private' ELSE 'public' END)::post_visibility FROM generate_series(1,$3::int) n`, [author, other, size]);
    await w.root.all(`INSERT INTO public.post_media(post_id,user_id,media_type,mime_type,processing_status,moderation_status,public_url)
      SELECT id,author_id,'video','video/mp4','ready','approved','https://fixture.invalid/clip.mp4' FROM public.posts WHERE id BETWEEN $1 AND $2`, [id(1), id(size)]);
    await w.root.all("UPDATE public.posts SET has_video=true,location_city='Catalog town',canonical_place_id=$3 WHERE id BETWEEN $1 AND $2", [id(1), id(size), place]);
    const session = () => `limit=50&sessionId=${randomUUID()}`;
    const feeds = [
      { name: "Watch", at: `/media/feed?mode=fullscreen&feedType=following&${session()}`, page: 50 },
      { name: "Grid", at: `/media/feed?mode=grid&filter=following&${session()}`, page: 50 },
      { name: "Home", at: "/wall?mode=following&limit=40", page: 40 },
    ];
    // On, a feed is one signed, frozen order. Off, each page reads on from the last post.
    const frozen = (on: boolean) => w.root.all("INSERT INTO public.feature_flags(flag,enabled) VALUES ('roam_v2_for_you_enabled',$1) ON CONFLICT(flag) DO UPDATE SET enabled=excluded.enabled", [on]);
    await frozen(true);
    const ids = (page: Json) => (page.items as Json[]).map((x) => (x.id ?? x.canonicalObjectId) as string);
    const first: Json[] = [];
    for (const f of feeds) first.push(await r.call(viewer, f.at));
    await w.root.all("DELETE FROM public.user_follows WHERE follower_id=$1 AND following_id=$2", [viewer, other]);
    await w.root.all("UPDATE public.posts SET visibility=(CASE WHEN id=$1 THEN 'private' ELSE 'public' END)::post_visibility WHERE id IN ($1,$2)", [id(62), id(63)]);
    await r.call(other, `${feeds[0]!.at}&cursor=${first[0]!.nextCursor}`, null, 400);

    const whole = [1100, ...Array.from({ length: size }, (_, i) => i + 1).filter((n) => ![55, 62, 63, 1100].includes(n))].map(id);
    for (const [i, f] of feeds.entries()) {
      const seen = ids(first[i]!);
      assert.equal(seen.length, f.page, f.name);
      let cursor = first[i]!.nextCursor as string | null, pages = 1;
      while (cursor) {
        assert.ok(pages++ < 30, f.name);
        const page = await r.call(viewer, `${f.at}&cursor=${cursor}`);
        seen.push(...ids(page));
        cursor = page.nextCursor;
      }
      assert.deepEqual(seen, whole, f.name);
    }

    for (const signed of [true, false]) for (const [from, to] of [[author, viewer], [viewer, author]] as const) {
      await frozen(signed);
      const issued: Json[] = [];
      for (const f of feeds) { const page = await r.call(viewer, f.at); assert.equal(ids(page).length, f.page, f.name); assert.ok(page.nextCursor); issued.push(page); }
      assert.equal(issued.every((page) => /^rw1\./.test(page.nextCursor)), signed);
      await r.block(from, to);
      for (const [i, f] of feeds.entries()) {
        assert.deepEqual(ids(await r.call(viewer, `${f.at}&cursor=${encodeURIComponent(issued[i]!.nextCursor)}`)), [], `${f.name}: the next page`);
        assert.deepEqual(ids(await r.call(viewer, f.at)), [], `${f.name}: opened again`);
      }
      await r.unblock(from, to);
    }
  });

  /** A traveler refused as full at an outing that has ended, and another outing of the same host and place with six free places. */
  async function refused() {
    const host = await r.person("host"), who = await r.person("traveler"), occupier = await r.person("occupier"), city = `Town ${randomUUID().slice(0, 8)}`;
    const source = await r.livePlan({ activity: "source" }, { host, city });
    const asks: Array<[string, number, Json]> = [];
    for (const [person, party] of [[who, 2], [occupier, 3]] as const)
      asks.push([person, party, await r.act(person, source.id, r.cmd("request", { party, card: (await cardOf(person, source, party))!.card }))]);
    const approve = ([person, party, made]: [string, number, Json]) => r.act(host, source.id, r.cmd("approve", { requestId: made.requestId, bookerId: person, party }));
    assert.equal((await approve(asks[1]!)).outcome, "approved");
    const full = await approve(asks[0]!);
    assert.equal(full.outcome, "full");
    await r.act(host, source.id, r.cmd("end"));
    const target = await r.livePlan({ activity: "target", capacity: 6 }, { host, city, place: source.place });
    const assist = (person: string, body: Json, status = 200) => r.call(person, "/roam/assistance", body, status);
    const open = async (lane: string) => (await assist(who, { action: "open", lane, source: source.id, denial: full.actionKey, venue: source.place })).cards as Json[];
    const grant = async (lane: string) => {
      const id = randomUUID();
      assert.equal((await assist(host, { action: "grant", id, outing: target.id, checkpoint: 1, lane, opens: inMs(-60_000), closes: inMs(120_000), releaseAt: inMs(240_000), releaseUntil: inMs(300_000),
        cutoff: inMs(600_000), publicClose: inMs(420_000), marginUntil: inMs(360_000), pendingSeconds: 90, delaySeconds: 3, entrySeconds: 0, offerSeconds: 90 })).grant, id);
      return id;
    };
    const revoke = async (id: string) => assert.equal((await assist(host, { action: "revoke_grant", outing: target.id, checkpoint: 1, grant: id })).outcome, "revoked");
    const consent = (lane: string, enabled: boolean) => assist(who, { action: "consent", lane, enabled });
    /** Neither reading nor filing works, and all six places are free. */
    const dead = async (token: string, what: string) => {
      for (const action of ["inspect", "file"]) assert.deepEqual(await assist(who, { action, token }, 409), { error: "offer_unavailable" }, `${what}: ${action}`);
      assert.equal((await r.call(who, `/roam/outings/${target.id}`)).remaining, 6, what);
      assert.equal(await count("FROM public.roam_parties WHERE outing_id=$1", [target.id]), 0, what);
    };
    return { host, who, target, assist, open, grant, revoke, consent, dead };
  }

  it("a renewed backup permission, the traveler's or the host's, does not revive an old card", async () => {
    const s = await refused();
    const given = await s.grant("early");
    await s.consent("early", true);
    const shown = (await s.open("early"))[0]!;
    assert.equal(shown.outing, s.target.id);
    await s.consent("early", false);
    await s.dead(shown.token, "consent withdrawn");
    await s.consent("early", true);
    await s.dead(shown.token, "consent given again");
    await s.revoke(given);
    const renewed = await s.grant("early");
    const fresh = (await s.open("early"))[0]!;
    assert.notEqual(fresh.token, shown.token);
    await s.dead(shown.token, "granted again");
    // The new card is a real one, and it too ends with its own grant.
    assert.equal((await s.assist(s.who, { action: "file", token: fresh.token })).outcome, "filed");
    await s.revoke(renewed);
    assert.deepEqual(await s.assist(s.host, { action: "release", outing: s.target.id, checkpoint: 1, grant: renewed, accepted: [fresh.token], reviewed: [fresh.token] }, 404), { error: "not_found" });
    assert.equal((await r.call(s.who, `/roam/outings/${s.target.id}`)).remaining, 6);
  });

  it("a last-call grant replaced while its notice is being delivered sends no notice and reserves no place, and without the replacement the same delivery does arrive", async () => {
    for (const replaced of [true, false]) {
      const s = await refused();
      await s.consent("last", true);
      const given = await s.grant("last");
      const card = (await s.open("last"))[0]!;
      assert.equal(card.outing, s.target.id);
      const inbox = inboxDelivery(r.client as never), asked: boolean[] = [];
      const during = { lookup: inbox.lookup, settle: async (token: string, person: string, authorized: () => Promise<boolean>) => {
        assert.deepEqual([token, person], [card.token, s.who]);
        asked.push(await authorized());
        if (replaced) { await s.revoke(given); await s.grant("last"); }
        asked.push(await authorized());
        return inbox.settle(token, person, authorized);
      } };
      assert.equal(await dispatchRoamOffer(r.client as never, during, "app_inbox"), replaced ? "suppressed" : "accepted");
      assert.deepEqual(asked, [true, !replaced]);
      assert.equal(await dispatchRoamOffer(r.client as never, inbox, "app_inbox"), "idle");
      const notices = () => count("FROM public.notifications WHERE action_url=$1", [`/roam/offer/${card.token}`]);
      assert.equal(await notices(), replaced ? 0 : 1);
      if (!replaced) { assert.equal((await s.assist(s.who, { action: "file", token: card.token })).outcome, "requested"); continue; }
      await s.dead(card.token, "the replaced last call");
      assert.deepEqual(await s.open("last"), [], "the new grant issues no second card for the same refusal");
      assert.equal(await notices(), 0);
    }
  });

  it("a party that is checked in stays in through a move, leaves by the booker's withdrawal, and the host's end is answered once", async () => {
    const plan = await r.livePlan({ startsAt: inMs(3_600_000), capacity: 4 }, { start: false });
    const booker = await r.person("booker"), guest = await r.person("guest"), principal = await r.person("coordinator"), outsider = await r.person("outsider");
    const trip = randomUUID(), stop = randomUUID(), link = randomUUID();
    await w.root.all("INSERT INTO public.trips(id,owner_id,title,destination_city) VALUES ($1,$2,'Walk',$3)", [trip, booker, plan.city]);
    await w.root.all("INSERT INTO public.trip_members(trip_id,user_id,status) VALUES ($1,$2,'accepted')", [trip, guest]);
    await w.root.all("INSERT INTO public.trip_plan_items(id,trip_id,creator_id,title,place_id,starts_at,ends_at,location_is_private) VALUES ($1,$2,$3,'Hall',$4,$5,$6,false)", [stop, trip, booker, plan.place, inMs(1_800_000), inMs(9_000_000)]);
    await w.root.all("INSERT INTO public.roam_trip_coordinators(trip,principal,expires_at) VALUES ($1,$2,now()+interval '20 minutes')", [trip, principal]);
    const on = (who: string, body: Json, status = 200) => r.call(who, `/roam/trip-links/${link}`, body, status);
    await on(booker, { action: "propose", stop, version: 0, outing: plan.id, checkpoint: 1, people: [booker, guest] });
    for (const who of [booker, guest]) await on(who, { action: "consent", checkpoint: 1 });
    // The stored worker sends the request, through the route.
    const scope = await r.client.rpc("roam_coordinate", { actor: booker, link_key: link, op: "proposal", args: {} });
    const job = await r.call(booker, `/trips/roam/${link}/dispatch`, { checkpoint: 1, scope: scope.data.scope });
    const owner = roamTripsOwner(r.base, async () => principal);
    assert.equal(await runRoamCoordinator(r.client as never, principal, owner), "submitted");
    const op = { operation: job.operation as string, review: (await owner.review(link)).review };
    const receipt = (await owner.command(link, "reconcile", op)).receipt;
    assert.equal((await r.act(plan.host, plan.id, r.cmd("approve", { requestId: link, bookerId: booker, party: 2 }))).outcome, "approved");
    const calendar = async (who: string) => (await r.call(who, "/compass/roam-outings")).outings as Json[];
    const active = async () => (await owner.command(link, "reconcile", op)).active;
    assert.equal(await active(), true);

    // Before arrival a move asks both travelers again. After check-in it does not.
    await r.act(plan.host, plan.id, r.cmd("move", { meeting: "West entrance", meetUntil: inMs(4_000_000) }));
    assert.deepEqual([(await on(booker, { action: "read" })).currentState, await active()], ["reconfirm", false]);
    await on(guest, { action: "consent", checkpoint: 1 }, 409);
    await on(guest, { action: "consent", checkpoint: 2 });
    const accept = r.cmd("accept_move", { requestId: link, checkpoint: 2 });
    await r.act(booker, plan.id, accept, 409);
    await on(booker, { action: "consent", checkpoint: 2 });
    assert.equal((await r.act(booker, plan.id, accept)).outcome, "approved");
    await w.root.all("UPDATE public.trip_plan_items SET starts_at=now()-interval '10 minutes' WHERE id=$1", [stop]);
    await w.root.all("UPDATE public.roam_occurrences SET starts_at=now()-interval '1 minute' WHERE id=$1", [plan.id]);
    await r.act(plan.host, plan.id, r.cmd("start", { checkpoint: 2 }));
    assert.equal((await r.act(booker, plan.id, r.cmd("checkin", { requestId: link, checkpoint: 2 }))).outcome, "checked_in");
    assert.equal((await r.act(plan.host, plan.id, r.cmd("move", { checkpoint: 2, meeting: "After check-in", meetUntil: inMs(3_900_000) }))).checkpoint, 3);
    const arrived = await on(guest, { action: "read" });
    assert.deepEqual([arrived.currentState, arrived.memberCheckpoint, arrived.checkpoint, arrived.wholePartyApproved, arrived.memberDeadline], ["checked_in", 2, 3, true, null]);
    assert.deepEqual([await active(), (await calendar(guest))[0]!.acceptedCheckpoint, await calendar(outsider)], [true, 2, []]);
    assert.equal((await r.call(guest, `/roam/outings/${plan.id}`)).remaining, 2);

    assert.equal((await r.act(booker, plan.id, r.cmd("withdraw", { requestId: link, checkpoint: 3 }))).outcome, "withdrawn");
    assert.deepEqual([await active(), await calendar(booker), await calendar(guest)], [false, [], []]);
    assert.equal(await w.root.one("SELECT public.roam_seats_used($1,clock_timestamp())::int", [plan.id]), 0);
    const end = r.cmd("end", { checkpoint: 3 }), ended = await r.act(plan.host, plan.id, end);
    assert.equal(ended.outcome, "ended");
    assert.deepEqual(await r.act(plan.host, plan.id, end), ended);
    assert.deepEqual([await count("FROM public.roam_admission_receipts WHERE action_key=$1", [end.key]), await count("FROM public.roam_admission_receipts WHERE outing_id=$1 AND action_key=$2", [plan.id, link])], [1, 1]);
    assert.deepEqual((await owner.command(link, "reconcile", op)).receipt, receipt);
  });

  it("a recap is attached by its host once, shown to its audience, and gone with its source", async () => {
    const plan = await r.livePlan(), guest = await r.person("guest"), post = randomUUID(), asset = randomUUID(), at = `/roam/outings/${plan.id}/recap`;
    await w.root.all("INSERT INTO public.posts(id,author_id,canonical_place_id) VALUES ($1,$2,$3)", [post, plan.host, plan.place]);
    await w.root.all(`INSERT INTO public.post_media(id,user_id,post_id,media_type,mime_type,processing_status,moderation_status) VALUES ($1,$2,$3,'image','image/png','ready','approved')`, [asset, plan.host, post]);
    const intent = randomUUID(), shown = async (who: string) => ((await r.call(who, at)).items as Json[]).map((x) => x.id);
    await r.call(guest, at, { asset, intent }, 403);
    const group = await r.call(plan.host, at, { asset, intent });
    assert.equal((await r.call(plan.host, at, { asset, intent })).id, group.id);
    await r.call(plan.host, at, { asset, intent, audience: "public" }, 409);
    assert.deepEqual([await shown(plan.host), await shown(guest)], [[group.id], []]);
    const open = await r.call(plan.host, at, { asset, intent: randomUUID(), audience: "public" });
    assert.deepEqual(await shown(guest), [open.id]);
    await r.act(plan.host, plan.id, r.cmd("end"));
    const listed = async () => ((await r.call(guest, `/roam/posts/${plan.post}/recaps`)).outings as Json[]).map((o) => o.id);
    assert.deepEqual(await listed(), [plan.id]);
    await w.root.all("UPDATE public.posts SET visibility='private' WHERE id=$1", [post]);
    assert.deepEqual([await shown(plan.host), await shown(guest)], [[], []]);
    await w.root.all("UPDATE public.posts SET sharing_disabled=true WHERE id=$1", [plan.post]);
    assert.deepEqual(await listed(), []);
  });

  it("28 seat commands through the routes give the outcomes, free places and checkpoints of the v2 seat owner", async () => {
    const [host, cohost, a, b] = [await r.person("host"), await r.person("cohost"), await r.person("a"), await r.person("b")];
    const moment = randomUUID(), id = randomUUID();
    await w.root.all("INSERT INTO public.shared_moments(id,owner_id,place_id,title) VALUES ($1,$2,$3,'Fixture')", [moment, host, await r.place("Seat town")]);
    for (const [who, role] of [[host, "owner"], [cohost, "member"], [a, "member"], [b, "member"]] as const)
      await w.root.all("INSERT INTO public.shared_moment_memberships(moment_id,user_id,role,status) VALUES ($1,$2,$3,'accepted') ON CONFLICT DO NOTHING", [moment, who, role]);
    await r.call(host, `/shared-moments/${moment}/outings`, { id, meeting: "Museum entrance", capacity: 3, allowLate: false, waitlistEnabled: true, holdSeconds: 60, reconfirmSeconds: 60,
      startsAt: inMs(-3_600_000), endsAt: inMs(7_200_000), requestUntil: inMs(4_000_000), decisionUntil: inMs(5_000_000), meetUntil: inMs(6_000_000), cohosts: [cohost] });
    const askA = r.cmd("request", { party: 2 }), askB = r.cmd("request", { party: 2 }), waits = r.cmd("waitlist", { party: 2 });
    const review = (who: string, made: Json, party = 2) => r.cmd("approve", { bookerId: who, requestId: made.key, party });
    const grow = () => r.cmd("resize", { requestId: askB.key, party: 3, expectedParty: 2 });
    const steps: Array<[string, Json]> = [
      [a, askA], [b, askB], [host, review(a, askA)], [cohost, review(b, askB)], [b, grow()], [a, r.cmd("withdraw", { requestId: askA.key })], [b, grow()],
      [host, r.cmd("pause")], [host, review(b, askB, 3)], [host, r.cmd("open")], [cohost, review(b, askB, 3)], [host, r.cmd("disable_waitlist")],
      [a, r.cmd("request", { party: 2 })], [a, r.cmd("waitlist", { party: 2 })], [cohost, r.cmd("enable_waitlist")], [a, r.cmd("request", { party: 2 })], [a, waits],
      [b, r.cmd("withdraw", { requestId: askB.key })], [host, r.cmd("offer", { party: 2, bookerId: a, requestId: waits.key })], [a, r.cmd("take_offer", { party: 2, requestId: waits.key })],
      [host, r.cmd("move", { meeting: "Museum side entrance", meetUntil: inMs(5_900_000) })], [a, r.cmd("accept_move", { requestId: waits.key, checkpoint: 2 })],
      [a, r.cmd("checkin", { requestId: waits.key, checkpoint: 2 })], [host, r.cmd("start", { checkpoint: 2 })], [b, r.cmd("request", { party: 1, checkpoint: 2 })],
      [a, r.cmd("checkin", { requestId: waits.key, checkpoint: 2 })], [host, r.cmd("move", { checkpoint: 2, meeting: "Checked-in stop", meetUntil: inMs(5_800_000) })],
      [host, r.cmd("end", { checkpoint: 3 })],
    ];
    const got: typeof V2_SEATS = [];
    for (const [who, command] of steps) {
      const { outcome } = await r.act(who, id, command), now = await r.call(who, `/roam/outings/${id}`);
      got.push([outcome, now.remaining, now.checkpoint]);
    }
    assert.deepEqual(got, V2_SEATS);
  });
});
