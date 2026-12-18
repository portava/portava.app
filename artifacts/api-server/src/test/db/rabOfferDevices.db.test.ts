/**
 * One Buddy offer open on several devices, through the mounted marketplace
 * routes on the migrated schema. Each stale answer waits on the row lock a
 * checkout holds (4214 rab_market_checkout accepts the offer and declines its
 * siblings inside the booking's transaction), so the order is proved by
 * pg_blocking_pids rather than by timing.
 *
 * Run: LOCAL_DB_URL=postgresql://... node --import tsx/esm --test src/test/db/rabOfferDevices.db.test.ts
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { Client } from "pg";
import { PRESSED_SKIP_REASON, applyPress, openForPress, type PressedDb, type PressedUser } from "./pressedLayoverDb.js";
import { productionBaseFlags, startPressedLayoverApp, type PressedApp } from "./pressedLayoverApp.js";

const PRESS = { migrations: [], flags: { rent_buddy_enabled: true } } as const;
let db: PressedDb, app: PressedApp, holder: Client, traveler: PressedUser, buddy: PressedUser, profile: string;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const path = (id: string, action: string) => `/api/rent-a-buddy/offers/${id}/${action}`;

async function seed(expires = "1 hour"): Promise<{ request: string; offer: string }> {
  const request = randomUUID(), offer = randomUUID();
  await db.exec(`INSERT INTO public.rent_buddy_requests(id,traveler_id,city,category,status,expires_at) VALUES('${request}','${traveler.id}','Fixture','city','open',now()+interval '1 day');
    INSERT INTO public.rent_buddy_offers(id,request_id,buddy_profile_id,buddy_user_id,proposed_price_usd,status,expires_at) VALUES('${offer}','${request}','${profile}','${buddy.id}',40,'pending',now()+interval '${expires}');`);
  return { request, offer };
}
const stored = async (offer: string) => (await db.query<{ status: string; accepted_booking_id: string | null; rab_terms_revision: string }>(
  `SELECT status,accepted_booking_id::text,rab_terms_revision::text FROM public.rent_buddy_offers WHERE id='${offer}'`))[0]!;

/** Runs `write` in an open transaction, waits until `stale` is blocked by it, commits, then returns the stale reply. */
async function overtaken(write: string, stale: () => ReturnType<PressedApp["call"]>) {
  await holder.query("BEGIN");
  try {
    await holder.query(write);
    const pid = (await holder.query("SELECT pg_backend_pid() v")).rows[0].v;
    const reply = stale();
    let blocked = false;
    for (let i = 0; i < 100 && !blocked; i++) {
      blocked = (await holder.query("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))) v", [pid])).rows[0].v;
      if (!blocked) await sleep(50);
    }
    assert.equal(blocked, true, "the stale answer never reached the held row");
    await holder.query("COMMIT");
    return await reply;
  } catch (e) { await holder.query("ROLLBACK").catch(() => {}); throw e; }
}

describe("Buddy offer answered on two devices", { skip: PRESSED_SKIP_REASON }, () => {
  before(async () => {
    db = await openForPress(PRESS); await productionBaseFlags(db); await applyPress(db, PRESS);
    app = await startPressedLayoverApp(db, { extraRouters: [(await import("../../routes/rentABuddyMarketplace.js")).default] });
    holder = new Client({ connectionString: db.databaseUrl! }); await holder.connect();
    traveler = await db.seedUser(`offt${randomUUID().slice(0, 6)}`); buddy = await db.seedUser(`offb${randomUUID().slice(0, 6)}`);
    profile = randomUUID();
    await db.exec(`INSERT INTO public.rent_buddy_profiles(id,user_id,city,status,admin_status,hourly_rate_usd) VALUES('${profile}','${buddy.id}','Fixture','active','active',40)`);
  });
  after(async () => { await holder?.end(); await app?.close(); await db?.close(); });

  it("a Decline overtaken by a checkout keeps the accepted offer and its booking", async () => {
    const { offer } = await seed(), booking = randomUUID();
    const r = await overtaken(`UPDATE public.rent_buddy_offers SET status='accepted',accepted_booking_id='${booking}',updated_at=now() WHERE id='${offer}'`,
      () => app.call("POST", path(offer, "decline"), traveler));
    const row = await stored(offer);
    assert.deepEqual([row.status, row.accepted_booking_id], ["accepted", booking]);
    assert.deepEqual([r.status, r.body.error, r.body.currentStatus], [409, "invalid_transition", "accepted"], r.raw);
  });

  it("a Withdraw overtaken by a checkout reports the state that won, not the one it read first", async () => {
    const { offer } = await seed();
    const r = await overtaken(`UPDATE public.rent_buddy_offers SET status='accepted',accepted_booking_id='${randomUUID()}' WHERE id='${offer}'`,
      () => app.call("POST", path(offer, "withdraw"), buddy));
    assert.equal((await stored(offer)).status, "accepted");
    assert.deepEqual([r.status, r.body.currentStatus], [409, "accepted"], r.raw);
  });

  it("Decline and Withdraw from two devices leave one answer, and both devices then read it", async () => {
    const { request, offer } = await seed();
    const [d, w] = await Promise.all([app.call("POST", path(offer, "decline"), traveler), app.call("POST", path(offer, "withdraw"), buddy)]);
    assert.deepEqual([d.status, w.status].sort(), [200, 409], `${d.raw} ${w.raw}`);
    const winner = d.status === 200 ? "declined" : "withdrawn";
    assert.equal((await stored(offer)).status, winner);
    assert.equal((d.status === 409 ? d : w).body.currentStatus, winner);
    const mine = await app.call("GET", "/api/rent-a-buddy/me/offers", buddy), theirs = await app.call("GET", `/api/rent-a-buddy/requests/${request}/offers`, traveler);
    for (const list of [mine, theirs]) assert.equal(list.body.offers.find((o: any) => o.id === offer).status, winner, list.raw);
  });

  it("repeating an answer whose reply was lost changes nothing further", async () => {
    for (const [action, user, status] of [["decline", traveler, "declined"], ["withdraw", buddy, "withdrawn"]] as const) {
      const { offer } = await seed();
      assert.equal((await app.call("POST", path(offer, action), user)).status, 200);
      const first = await stored(offer);
      const again = await app.call("POST", path(offer, action), user);
      assert.equal(again.status, 200, again.raw);
      assert.deepEqual(await stored(offer), { ...first, status });
    }
  });

  it("an offer past its deadline reads as expired on both devices and cannot be reviewed", async () => {
    const { request, offer } = await seed("-1 second");
    const mine = await app.call("GET", "/api/rent-a-buddy/me/offers", buddy), theirs = await app.call("GET", `/api/rent-a-buddy/requests/${request}/offers`, traveler);
    for (const list of [mine, theirs]) assert.equal(list.body.offers.find((o: any) => o.id === offer).status, "expired", list.raw);
    const terms = await db.query<{ v: unknown }>(`SELECT public.rab_market_offer_terms('${traveler.id}','${offer}') v`);
    assert.equal(terms[0]!.v, null, "the checkout's own rule agrees");
    assert.equal((await stored(offer)).status, "pending", "reading does not write");
  });
});
