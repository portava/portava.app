/**
 * An ordinary request without a quote (not a Layover): a Buddy's accept, decline or suggested change that waits for a
 * lock at its own write is decided by the clock after that wait (RAB-05, migration 4374 over 4372).
 *
 * rabPlanWriteDeadline.db.test.ts covers the same functions for a Layover booking, and rabQuoteWriteDeadline.db.test.ts
 * the quoted answers. A SHARE lock on the table stands in for whatever is in the way: the row can be read and locked,
 * so the first look at the close is behind the answer when it starts to wait.
 */
import { after, afterEach, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { HAVE_DB } from "./localDb.ts";
import { bookingOwnerWorld, type Session, type World } from "./bookingOwnerWorld.ts";

type Json = Record<string, any>;
type Action = "accept" | "decline" | "suggest";
const ACTIONS: Action[] = ["accept", "decline", "suggest"];
const CHANGES = JSON.stringify([{ field: "start_time", current: {}, proposed: { start_time: "13:00" } }, { field: "duration_h", current: {}, proposed: { duration_h: 2 } }]);
const table = (action: Action) => action === "suggest" ? "public.buddy_booking_change_requests" : "public.rent_buddy_bookings";

describe("an unquoted answer that waits at its write", { skip: !HAVE_DB }, () => {
  let w: World;
  const traveler = randomUUID(), buddyUser = randomUUID(), buddy = randomUUID();
  before(async () => {
    w = await bookingOwnerWorld("unquoted");
    for (const id of [traveler, buddyUser]) {
      await w.root.all("INSERT INTO auth.users(id,email) VALUES ($1,$2)", [id, `${id}@example.invalid`]);
      await w.root.all("INSERT INTO public.profiles(id,handle,name) VALUES ($1,$2,'Fixture') ON CONFLICT(id) DO NOTHING", [id, `unq_${id.slice(0, 8)}`]);
    }
    await w.root.all(`INSERT INTO public.rent_buddy_profiles(id,user_id,city,status,verified,admin_status,hourly_rate_usd,risk_hold)
      VALUES ($1,$2,'Lisbon','active',true,'active',40,false)`, [buddy, buddyUser]);
  });
  afterEach(async () => { await w?.sweep(); });
  after(async () => { await w?.close(); });

  let day = 1;
  /** Each request has a day of its own: a Buddy's accepted times may not overlap. */
  const request = async (closesIn: string) => {
    const id = randomUUID();
    await w.root.all(`INSERT INTO public.rent_buddy_bookings(id,buddy_id,traveler_id,city,category,booking_date,start_time,duration_h,group_size,total_usd,deposit_usd,cash_balance_usd,status,expires_at)
      VALUES ($1,$2,$3,'Lisbon','city',(now()+make_interval(days=>$5))::date,'12:00',1,1,40,0,40,'requested',clock_timestamp()+$4::interval)`, [id, buddy, traveler, closesIn, ++day]);
    return id;
  };
  const answer = (s: Session, id: string, action: Action, actor = buddyUser, by = traveler) => action === "suggest"
    ? s.one<Json>("SELECT public.rab_suggest_booking_changes($1,$2,$3,$4,NULL,$5,NULL)", [actor, id, buddy, by, CHANGES])
    : s.one<Json>("SELECT public.rab_answer_open_request($1,$2,$3,$4,$5,'no')", [actor, id, buddy, by, action]);
  const state = async (id: string) => [await w.root.one<Json>("SELECT to_jsonb(b) FROM public.rent_buddy_bookings b WHERE id=$1", [id]),
    await w.root.one<number>("SELECT count(*)::int FROM public.buddy_booking_change_requests WHERE booking_id=$1", [id])] as const;
  const closed = (id: string) => w.root.all("SELECT pg_sleep(greatest(0,extract(epoch FROM expires_at-clock_timestamp()))+0.05) FROM public.rent_buddy_bookings WHERE id=$1", [id]);

  /** The answer starts in time, stands still at its write, and goes on after the close. */
  async function late(action: Action) {
    const id = await request("2500 milliseconds"), was = await state(id), s = await w.session();
    const wall = await w.hold(`LOCK TABLE ${table(action)} IN SHARE MODE`);
    const sent = answer(s, id, action);
    await w.waitingOnLock(s.pid);
    assert.equal(await w.root.one("SELECT expires_at>clock_timestamp() FROM public.rent_buddy_bookings WHERE id=$1", [id]), true, "it began to wait in time");
    await closed(id);
    await wall.release();
    return { id, was, outcome: (await sent).outcome };
  }

  for (const action of ACTIONS) {
    it(`${action}: released after the close, it is refused and leaves nothing`, async () => {
      const { id, was, outcome } = await late(action);
      assert.equal(outcome, "request_expired");
      assert.deepEqual(await state(id), was);
    });

    it(`${action}: released in time, it stands`, async () => {
      const id = await request("1 minute"), s = await w.session();
      const wall = await w.hold(`LOCK TABLE ${table(action)} IN SHARE MODE`);
      const sent = answer(s, id, action);
      await w.waitingOnLock(s.pid);
      await wall.release();
      assert.equal((await sent).outcome, "ok");
      const [row, changes] = await state(id);
      assert.deepEqual([row.status, changes], { accept: ["scheduled", 0], decline: ["declined", 0], suggest: ["requested", 2] }[action]);
      if (action !== "suggest") assert.equal((await answer(s, id, action)).outcome, "invalid_transition", "the same answer sent again changes nothing");
      assert.deepEqual((await state(id))[1], changes);
    });
  }

  it("CONTROL: without the second look at the clock each late answer would stand", async () => {
    const look = "NOT public.rab_answer_window_open(closes, decided)";
    const bodies: string[] = [];
    for (const fn of ["rab_answer_open_request", "rab_suggest_booking_changes"]) {
      const body = await w.root.one<string>("SELECT pg_get_functiondef(oid) FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname=$1", [fn]);
      assert.equal(body.split(look).length, 2, fn);
      bodies.push(body);
    }
    try {
      for (const body of bodies) await w.script(body.replace(look, "false"));
      for (const action of ACTIONS) {
        const { id, was, outcome } = await late(action);
        assert.equal(outcome, "ok");
        assert.notDeepEqual(await state(id), was);
      }
    } finally { for (const body of bodies) await w.script(body); }
  });

  it("another person, a changed traveler and the client roles are refused, and nothing changes", async () => {
    const id = await request("1 minute"), was = await state(id), s = await w.session();
    assert.equal((await answer(s, id, "accept", traveler)).outcome, "not_found");
    assert.equal((await answer(s, id, "suggest", randomUUID())).outcome, "party_changed");
    for (const action of ACTIONS) assert.equal((await answer(s, id, action, buddyUser, randomUUID())).outcome, "party_changed");
    const client = await w.session("owner");
    for (const role of ["anon", "authenticated"]) {
      await client.all(`SET ROLE ${role}`);
      for (const action of ACTIONS) await assert.rejects(answer(client, id, action), /permission denied/);
      await client.all("RESET ROLE");
    }
    assert.deepEqual(await state(id), was);
  });
});
