/**
 * One chat suggestion becomes at most one active plan item, in any trip (4453, on top of 2420), and a poll only while
 * it may still be used (4454), in throwaway clones. Each half takes its number off first: the control writes without it
 * and must see the fault. Then it installs the numbered file itself.
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { HAVE_DB, command, exec, kernel, scalar, seedUser } from "./localDb.ts";
import { bookingOwnerWorld, type World } from "./bookingOwnerWorld.ts";
import { bodyOf, guardOf, md5, migration, rollback } from "./proposalFixtures.ts";
import { pollMessageId } from "../../routes/telegraphChat.ts";

const LAYER = migration(4453), UNDO = rollback(4453);
const INDEX = "trip_plan_items_telegraph_card_once";
const RECEIPT = "SELECT count(*)::int FROM public.schema_migration_ledger WHERE filename='4453_telegraph_card_once_in_a_plan.sql'";

/**
 * Two real sessions: somebody leaves a trip through the function of 4440 while their card becomes a plan or a poll. The
 * one that is `first` holds its rows until the other waits. With the departure first, it holds the two rows that its
 * function takes at its start, and the whole function runs while the other waits. Says how each one ended.
 */
async function meetDeparture(w: World, first: string, who: { trip: string; person: string; thread: string }, write: string, args: unknown[] = []) {
  const leaver = await w.session("owner"), writer = await w.session();
  const said = (p: Promise<unknown>, done: string) => p.then(() => done, (e: any) => `${e.code} ${e.message}`);
  const joined = await w.root.one<string>("SELECT created_at::text FROM public.trip_members WHERE trip_id=$1 AND user_id=$2", [who.trip, who.person]);
  const leave = () => said(leaver.all("SELECT public.trip_apply_departure($1,$2,$3::timestamptz)", [who.trip, who.person, joined]), "left");
  const [holder, other] = first === "departure" ? [leaver, writer] : [writer, leaver];
  await holder.all("BEGIN");
  let left: Promise<string> | string, written: Promise<string> | string;
  if (first === "departure") {
    await leaver.all("SELECT FROM public.trips WHERE id=$1 FOR UPDATE", [who.trip]);
    await leaver.all("SELECT FROM public.trip_members WHERE trip_id=$1 AND user_id=$2 FOR UPDATE", [who.trip, who.person]);
    written = said(writer.all(write, args), "written");
    await w.waitingOnLock(other.pid);
    left = await leave();
  } else {
    written = await said(writer.all(write, args), "written");
    left = leave();
    await w.waitingOnLock(other.pid);
  }
  await holder.all((await (first === "departure" ? left : written)).match(/^(left|written)$/) ? "COMMIT" : "ROLLBACK");
  const ends = await Promise.all([left, written]);
  const seat = await w.root.one<boolean>(`SELECT m.status='left' AND s.left_at IS NOT NULL FROM public.trip_members m, public.message_thread_members s
    WHERE m.trip_id=$1 AND m.user_id=$2 AND s.thread_id=$3 AND s.user_id=$2`, [who.trip, who.person, who.thread]);
  return [ends[0] + (seat ? ", seat closed" : ""), ends[1]] as const;
}

it("the route recognises the index 4453 creates, and the rollback knows its function", () => {
  const route = readFileSync(new URL("../../routes/telegraphChat.ts", import.meta.url), "utf8");
  const known = new RegExp(/const CARD_TAKEN = \/(.+)\/;/.exec(route)![1]!);
  assert.match(LAYER, new RegExp(`CREATE UNIQUE INDEX ${INDEX} `));
  assert.match(UNDO, new RegExp(`DROP INDEX public\\.${INDEX};`));
  assert.match(`duplicate key value violates unique constraint "${INDEX}"`, known);
  assert.match('duplicate key value violates unique constraint "trip_plan_items_source_uniq"', known);
  assert.equal(guardOf(UNDO), md5(bodyOf(LAYER, "check_telegraph_plan_suggestion")));
});

describe("4453: a chat suggestion reaches one plan", { skip: !HAVE_DB }, () => {
  let w: World;
  before(async () => {
    w = await bookingOwnerWorld("card_once");
    await w.root.all(UNDO);
    assert.equal(await w.root.one(RECEIPT), 0, "the rollback takes the receipt back");
  });
  after(async () => { await w?.close(); });

  function twoTrips() {
    const owner = seedUser("card_owner"), trips = [randomUUID(), randomUUID()] as const;
    for (const trip of trips) {
      const made = kernel(command({ trip_id: trip, actor_user_id: owner, type: "CREATE_TRIP", payload: { title: "Cards", destination_city: "Porto", visibility: "private" } }));
      assert.equal(made.ok, true, JSON.stringify(made));
    }
    const thread = randomUUID(), card = randomUUID();
    exec(`INSERT INTO public.message_threads(id,thread_type,created_by,is_e2ee) VALUES ('${thread}','direct','${owner}',false);
      INSERT INTO public.message_thread_members(thread_id,user_id) VALUES ('${thread}','${owner}');
      INSERT INTO public.telegraph_chat_suggestions(id,thread_id,user_id,intent_type,title,reason,status,expires_at)
      VALUES ('${card}','${thread}','${owner}','place','Tapas','nearby','shown',now()+interval '1 hour');`);
    return { owner, trips, card, thread };
  }
  type Trips = ReturnType<typeof twoTrips>;
  const plan = (t: Trips, trip: string, source_type = "telegraph") =>
    kernel(command({ trip_id: trip, actor_user_id: t.owner, type: "ADD_PLAN", payload: { title: "Tapas", source_type, source_id: t.card, location_is_private: true } }));
  const direct = (t: Trips) => `INSERT INTO public.trip_plan_items(trip_id,creator_id,title,source_type,source_id) VALUES ($1,'${t.owner}','Tapas','telegraph','${t.card}')`;
  const active = (t: Trips) => Number(scalar(`SELECT count(*) FROM public.trip_plan_items WHERE source_id='${t.card}' AND removed_at IS NULL`));
  const installed = () => w.root.one<boolean>(`SELECT to_regclass('public.${INDEX}') IS NOT NULL`);

  it("CONTROL: without it one card lands in two trips, and 4453 then refuses to install", async () => {
    const t = twoTrips();
    for (const trip of t.trips) assert.equal(plan(t, trip).ok, true);
    assert.equal(active(t), 2);
    await assert.rejects(w.root.all(LAYER), /1 suggestions are already in more than one plan/);
    await w.root.all("ROLLBACK");
    assert.equal(await installed(), false);
    assert.equal(active(t), 2, "nothing was deleted");
    exec(`UPDATE public.trip_plan_items SET removed_at=now() WHERE source_id='${t.card}' AND trip_id='${t.trips[1]}'`);
  });

  it("refuses the second trip through the kernel, frees a removed card, and leaves other sources alone", async () => {
    await w.root.all(LAYER);
    const t = twoTrips();
    assert.equal(plan(t, t.trips[0]).ok, true);
    assert.throws(() => plan(t, t.trips[1]), new RegExp(INDEX));
    assert.equal(active(t), 1);
    exec(`UPDATE public.trip_plan_items SET removed_at=now() WHERE source_id='${t.card}'`);
    assert.equal(plan(t, t.trips[1]).ok, true);
    const place = twoTrips();
    for (const trip of place.trips) assert.equal(plan(place, trip, "place").ok, true);
    assert.equal(active(place), 2);
    await assert.rejects(w.root.all(LAYER), /already installed/);
    await w.root.all("ROLLBACK");
  });

  it("two devices at the same moment: one item", async () => {
    const t = twoTrips(), [a, b] = [await w.session(), await w.session()];
    await a.all("BEGIN");
    await a.all(direct(t), [t.trips[0]]);
    const second = assert.rejects(b.all(direct(t), [t.trips[1]]), (e: any) => e.code === "23505" && e.constraint === INDEX);
    await w.waitingOnLock(b.pid);
    await a.all("COMMIT");
    await second;
    assert.equal(active(t), 1);
  });

  it("a disabled or stale card cannot reach a trip, even after the route's earlier check", async () => {
    for (const change of [
      "UPDATE public.profiles SET show_telegraph_dm=false WHERE id=$1",
      "UPDATE public.message_thread_members SET left_at=now() WHERE user_id=$1",
      "UPDATE public.message_threads SET is_e2ee=true WHERE created_by=$1",
      "UPDATE public.telegraph_chat_suggestions SET status='dismissed' WHERE user_id=$1",
      "UPDATE public.telegraph_chat_suggestions SET expires_at=now() WHERE user_id=$1",
      "UPDATE public.telegraph_chat_suggestions SET trip_id=$2 WHERE user_id=$1",
    ]) {
      const t = twoTrips();
      await w.root.all(change, change.includes("$2") ? [t.owner, t.trips[1]] : [t.owner]);
      await assert.rejects(w.root.all(direct(t), [t.trips[0]]), (e: any) => e.code === "42501" && /suggestion is no longer available/.test(e.message));
      assert.equal(active(t), 0);
    }
  });

  it("the trip command passes the refusal on in the words the route looks for", async () => {
    const t = twoTrips();
    exec(`UPDATE public.telegraph_chat_suggestions SET status='dismissed' WHERE id='${t.card}'`);
    assert.throws(() => plan(t, t.trips[0]), /This suggestion is no longer available/);
    assert.equal(active(t), 0);
  });

  it("an entry that stands outlives its card, and its maker's account", async () => {
    const t = twoTrips(), item = () => JSON.parse(scalar(`SELECT jsonb_build_array(creator_id,source_id,title) FROM public.trip_plan_items WHERE trip_id='${t.trips[0]}'`)!);
    const other = seedUser("card_other");
    await w.root.all(direct(t), [t.trips[0]]);
    exec(`UPDATE public.telegraph_chat_suggestions SET status='acted' WHERE id='${t.card}'`);
    const set = (what: string) => w.root.all(`UPDATE public.trip_plan_items SET ${what} WHERE trip_id='${t.trips[0]}'`);
    await set("title='Dinner'");
    for (const what of [`creator_id='${other}'`, `source_id='${randomUUID()}'`, `trip_id='${t.trips[1]}'`]) await assert.rejects(set(what), /no longer available/, what);
    // What the key to auth.users does when the account goes, and then the ruling for a private place.
    await set("creator_id=NULL");
    assert.deepEqual(item(), [null, t.card, "Dinner"]);
    await assert.rejects(set(`creator_id='${other}'`), /no longer available/);
    await set("source_id=NULL");
    assert.deepEqual(item(), [null, null, "Dinner"]);
    await assert.rejects(set(`source_id='${t.card}'`), /no longer available/);
  });

  for (const kind of ["trip", "circle"]) it(kind + " cards respect their own switch and conversation", async () => {
    const t = twoTrips();
    const trip = t.trips[0];
    const setting = kind === "trip" ? "show_telegraph_trip" : "show_telegraph_circle";
    if (kind === "trip") {
      await w.root.all("UPDATE public.message_threads SET thread_type='trip',trip_id=$1 WHERE id=$2", [trip, t.thread]);
      await assert.rejects(w.root.all(direct(t), [t.trips[1]]), /suggestion is no longer available/);
    } else {
      await w.root.all("UPDATE public.message_threads SET thread_type='circle',circle_owner_id=$1 WHERE id=$2", [t.owner, t.thread]);
    }
    await w.root.all(`UPDATE public.profiles SET ${setting}=false WHERE id=$1`, [t.owner]);
    await assert.rejects(w.root.all(direct(t), [trip]), /suggestion is no longer available/);
    await w.root.all(`UPDATE public.profiles SET ${setting}=true,show_telegraph_dm=false WHERE id=$1`, [t.owner]);
    await w.root.all(direct(t), [trip]);
    assert.equal(active(t), 1);
  });

  it("a circle member loses permission across an owner block even when the chat seat remains", async () => {
    const t = twoTrips(), circle = seedUser("circle_owner");
    await w.root.all("UPDATE public.message_threads SET thread_type='circle',circle_owner_id=$1 WHERE id=$2", [circle,t.thread]);
    await w.root.all("INSERT INTO public.circle_memberships(user_id,other_id) VALUES ($1,$2)", [circle,t.owner]);
    await w.root.all("INSERT INTO public.blocks(blocker_id,blocked_id) VALUES ($1,$2)", [circle,t.owner]);
    await assert.rejects(w.root.all(direct(t), [t.trips[0]]), /suggestion is no longer available/);
    assert.equal(active(t), 0);
  });

  for (const finish of ["COMMIT", "ROLLBACK"]) it("a plan waits for a concurrent opt-out to " + finish, async () => {
    const t = twoTrips(), setting = await w.session("owner"), writer = await w.session();
    await setting.all("BEGIN");
    await setting.all("UPDATE public.profiles SET show_telegraph_dm=false WHERE id=$1", [t.owner]);
    const attempt = writer.all(direct(t), [t.trips[0]]).then(() => "written", (e: Error) => e.message);
    try { await w.waitingOnLock(writer.pid); } finally { await setting.all(finish); }
    if (finish === "COMMIT") assert.match(await attempt, /suggestion is no longer available/);
    else assert.equal(await attempt, "written");
    assert.equal(active(t), finish === "COMMIT" ? 0 : 1);
  });

  for (const step of ["the trip", "the membership"]) it(`a plan and a removal from the trip at the same moment: the removal holds ${step} first`, async () => {
    const t = twoTrips(), trip = t.trips[0], traveler = seedUser("card_traveler"), card = randomUUID();
    exec(`INSERT INTO public.trip_members(trip_id,user_id,role,status) VALUES ('${trip}','${traveler}','member','accepted');
      INSERT INTO public.message_thread_members(thread_id,user_id) VALUES ('${t.thread}','${traveler}');
      UPDATE public.message_threads SET thread_type='trip',trip_id='${trip}' WHERE id='${t.thread}';
      INSERT INTO public.telegraph_chat_suggestions(id,thread_id,user_id,intent_type,title,reason,status,expires_at)
      VALUES ('${card}','${t.thread}','${traveler}','place','Tapas','nearby','shown',now()+interval '1 hour');`);
    const removal = await w.session("owner"), writer = await w.session();
    await removal.all("BEGIN");
    await removal.all("SELECT FROM public.trips WHERE id=$1 FOR UPDATE", [trip]);
    if (step === "the membership") await removal.all("SELECT FROM public.trip_members WHERE trip_id=$1 AND user_id=$2 FOR UPDATE", [trip, traveler]);
    const attempt = writer.all(direct({ ...t, owner: traveler, card }), [trip]).then(() => "written", (e: any) => `${e.code} ${e.message}`);
    await w.waitingOnLock(writer.pid);
    const removed = await removal.all("DELETE FROM public.trip_members WHERE trip_id=$1 AND user_id=$2", [trip, traveler]).then(() => "removed", (e: any) => e.code);
    await removal.all(removed === "removed" ? "COMMIT" : "ROLLBACK");
    assert.deepEqual([removed, await attempt], ["removed", "42501 This suggestion is no longer available"]);
  });

  for (const first of ["departure", "plan"] as const) it(`a plan and a departure from the trip (4440) at the same moment, the ${first} first`, async () => {
    const t = twoTrips(), trip = t.trips[0], traveler = seedUser("card_leaver"), card = randomUUID();
    exec(`INSERT INTO public.trip_members(trip_id,user_id,role,status) VALUES ('${trip}','${traveler}','member','accepted');
      INSERT INTO public.message_thread_members(thread_id,user_id) VALUES ('${t.thread}','${traveler}');
      UPDATE public.message_threads SET thread_type='trip',trip_id='${trip}' WHERE id='${t.thread}';
      INSERT INTO public.telegraph_chat_suggestions(id,thread_id,user_id,intent_type,title,reason,status,expires_at)
      VALUES ('${card}','${t.thread}','${traveler}','place','Tapas','nearby','shown',now()+interval '1 hour');`);
    const [left, written] = await meetDeparture(w, first, { trip, person: traveler, thread: t.thread }, direct({ ...t, owner: traveler, card }), [trip]);
    assert.deepEqual([left, written], ["left, seat closed", first === "plan" ? "written" : "42501 This suggestion is no longer available"]);
  });

  it("rolls back without touching a plan, refuses another function, and installs again", async () => {
    const plans = () => w.root.one("SELECT md5(string_agg(i::text,'|' ORDER BY i.id)) FROM public.trip_plan_items i");
    const refuse = async () => { await assert.rejects(w.root.all(UNDO), /not the 4453 one/); await w.root.all("ROLLBACK"); };
    const before = await plans();
    await w.root.all(UNDO);
    assert.equal(await installed(), false);
    await refuse();
    await w.root.all(LAYER);
    assert.equal(await installed(), true);
    assert.equal(await plans(), before);
    const kept = await w.root.one<string>("SELECT pg_get_functiondef('public.check_telegraph_plan_suggestion()'::regprocedure)");
    await w.root.all(kept.replace("RETURN NEW;\nEND", "RETURN NEW; -- changed later\nEND"));
    await refuse();
    assert.equal(await installed(), true);
  });
});

describe("4454: a chat suggestion becomes a poll only while it may be used", { skip: !HAVE_DB }, () => {
  const POLLS = migration(4454), NO_POLLS = rollback(4454);
  let w: World;
  before(async () => { w = await bookingOwnerWorld("card_poll"); await w.root.all(NO_POLLS); });
  after(async () => { await w?.close(); });

  function chat() {
    const owner = seedUser("poll_owner"), thread = randomUUID(), card = randomUUID();
    exec(`INSERT INTO public.message_threads(id,thread_type,created_by,is_e2ee) VALUES ('${thread}','direct','${owner}',false);
      INSERT INTO public.message_thread_members(thread_id,user_id) VALUES ('${thread}','${owner}');
      INSERT INTO public.telegraph_chat_suggestions(id,thread_id,user_id,intent_type,title,reason,status,expires_at)
      VALUES ('${card}','${thread}','${owner}','time_poll','Dinner','soon','shown',now()+interval '1 hour');`);
    return { owner, thread, card, id: pollMessageId(card) };
  }
  type Chat = ReturnType<typeof chat>;
  const BODY = JSON.stringify({ type: "time_poll", question: "When?", options: ["Noon", "Night"], votes: {}, createdBy: randomUUID() });
  const post = (c: Chat, id = c.id, body = BODY) => `INSERT INTO public.messages(id,thread_id,sender_id,body) VALUES ('${id}','${c.thread}','${c.owner}','${body}')`;
  const posted = (c: Chat) => Number(scalar(`SELECT count(*) FROM public.messages WHERE thread_id='${c.thread}'`));
  const gone = (e: any) => e.code === "42501" && /^This suggestion is no longer available/.test(e.message);

  it("the poll the route writes is the one the check looks for, and the rollback knows the function", () => {
    const route = readFileSync(new URL("../../routes/telegraphChat.ts", import.meta.url), "utf8");
    assert.match(route, /const pollBody = JSON\.stringify\(\{\s+type: "time_poll",/, "the type comes first in the text");
    assert.ok(POLLS.includes(`starts_with(NEW.body,'{"type":"time_poll"')`) && BODY.startsWith('{"type":"time_poll"'));
    assert.equal(guardOf(NO_POLLS), md5(bodyOf(POLLS, "check_telegraph_poll_suggestion")));
  });

  it("CONTROL: without it a card that was switched off after the route's look still becomes a poll", async () => {
    const c = chat();
    exec(`UPDATE public.profiles SET show_telegraph_dm=false WHERE id='${c.owner}'`);
    await w.root.all(post(c));
    assert.equal(posted(c), 1);
  });

  it("a card in use becomes its poll once, for many cards", async () => {
    await w.root.all(POLLS);
    for (let i = 0; i < 24; i++) { // every variant and leading digit of the digest
      const c = chat();
      await w.root.all(post(c));
      assert.equal(posted(c), 1);
      await assert.rejects(w.root.all(post(c)), (e: any) => e.code === "23505");
      exec(`UPDATE public.telegraph_chat_suggestions SET status='acted' WHERE id='${c.card}'`);
      await assert.rejects(w.root.all(post(c)), gone);
    }
    await assert.rejects(w.root.all(POLLS), /already installed/);
    await w.root.all("ROLLBACK");
  });

  it("a disabled, stale or foreign card becomes no poll", async () => {
    for (const change of [
      (c: Chat) => `UPDATE public.profiles SET show_telegraph_dm=false WHERE id='${c.owner}'`,
      (c: Chat) => `UPDATE public.message_thread_members SET left_at=now() WHERE user_id='${c.owner}'`,
      (c: Chat) => `UPDATE public.message_threads SET is_e2ee=true WHERE id='${c.thread}'`,
      (c: Chat) => `UPDATE public.telegraph_chat_suggestions SET status='dismissed' WHERE id='${c.card}'`,
      (c: Chat) => `UPDATE public.telegraph_chat_suggestions SET expires_at=now() WHERE id='${c.card}'`,
      (c: Chat) => `UPDATE public.telegraph_chat_suggestions SET user_id='${seedUser("poll_other")}' WHERE id='${c.card}'`,
      (c: Chat) => `UPDATE public.telegraph_chat_suggestions SET thread_id='${chat().thread}' WHERE id='${c.card}'`,
      (c: Chat) => `DELETE FROM public.telegraph_chat_suggestions WHERE id='${c.card}'`,
    ]) {
      const c = chat();
      exec(change(c));
      await assert.rejects(w.root.all(post(c)), gone, String(change));
      assert.equal(posted(c), 0);
    }
  });

  it("every other message passes, also one with the text of a poll", async () => {
    const c = chat();
    exec(`UPDATE public.profiles SET show_telegraph_dm=false WHERE id='${c.owner}'; DELETE FROM public.telegraph_chat_suggestions WHERE id='${c.card}'`);
    await w.root.all(post(c, randomUUID()));
    await w.root.all(post(c, c.id, "See you at noon"));
    await w.root.all(`UPDATE public.messages SET body='${BODY}' WHERE id='${c.id}'`);
    assert.equal(posted(c), 2);
  });

  it("trip and circle chats follow their own switch and membership", async () => {
    const trip = chat(), tripId = randomUUID();
    assert.equal(kernel(command({ trip_id: tripId, actor_user_id: trip.owner, type: "CREATE_TRIP", payload: { title: "Polls", destination_city: "Porto", visibility: "private" } })).ok, true);
    exec(`UPDATE public.message_threads SET thread_type='trip',trip_id='${tripId}' WHERE id='${trip.thread}'; UPDATE public.profiles SET show_telegraph_trip=false WHERE id='${trip.owner}'`);
    await assert.rejects(w.root.all(post(trip)), gone);
    exec(`UPDATE public.profiles SET show_telegraph_trip=true WHERE id='${trip.owner}'; UPDATE public.trip_members SET role='viewer' WHERE trip_id='${tripId}'`);
    await assert.rejects(w.root.all(post(trip)), gone, "a viewer uses no card of the trip");
    exec(`UPDATE public.trip_members SET role='owner' WHERE trip_id='${tripId}'`);
    await w.root.all(post(trip));

    const circle = chat(), host = seedUser("poll_circle");
    exec(`UPDATE public.message_threads SET thread_type='circle',circle_owner_id='${host}' WHERE id='${circle.thread}'`);
    await assert.rejects(w.root.all(post(circle)), gone, "no place in the circle");
    exec(`INSERT INTO public.circle_memberships(user_id,other_id) VALUES ('${host}','${circle.owner}'); INSERT INTO public.blocks(blocker_id,blocked_id) VALUES ('${host}','${circle.owner}')`);
    await assert.rejects(w.root.all(post(circle)), gone, "blocked by its owner");
    exec(`DELETE FROM public.blocks WHERE blocker_id='${host}'; INSERT INTO public.circle_memberships(user_id,other_id) VALUES ('${host}','${circle.owner}') ON CONFLICT DO NOTHING`);
    await w.root.all(post(circle));
    assert.deepEqual([posted(trip), posted(circle)], [1, 1]);
  });

  for (const finish of ["COMMIT", "ROLLBACK"]) it("a poll waits for a concurrent opt-out to " + finish, async () => {
    const c = chat(), setting = await w.session("owner"), writer = await w.session();
    await setting.all("BEGIN");
    await setting.all("UPDATE public.profiles SET show_telegraph_dm=false WHERE id=$1", [c.owner]);
    const attempt = writer.all(post(c)).then(() => "written", (e: Error) => e.message);
    try { await w.waitingOnLock(writer.pid); } finally { await setting.all(finish); }
    if (finish === "COMMIT") assert.match(await attempt, /suggestion is no longer available/);
    else assert.equal(await attempt, "written");
    assert.equal(posted(c), finish === "COMMIT" ? 0 : 1);
  });

  for (const which of ["one card on two devices", "the cards of two members"]) for (const numbered of [true, false]) {
    it(`two polls at the same moment both get an answer: ${which}, message numbers ${numbered ? "on" : "off"}`, async () => {
      const c = chat(), other = seedUser("poll_second"), card = randomUUID();
      exec(`INSERT INTO public.message_thread_members(thread_id,user_id) VALUES ('${c.thread}','${other}');
        INSERT INTO public.telegraph_chat_suggestions(id,thread_id,user_id,intent_type,title,reason,status,expires_at)
        VALUES ('${card}','${c.thread}','${other}','time_poll','Lunch','soon','shown',now()+interval '1 hour');`);
      const second = which === "one card on two devices" ? c : { ...c, owner: other, card, id: pollMessageId(card) };
      const flag = (on: boolean) => w.root.all("UPDATE public.feature_flags SET enabled=$1 WHERE flag='telegraph_message_kernel_enabled'", [on]);
      await flag(numbered);
      const [a, b] = [await w.session(), await w.session()];
      // Both are stopped at the switch of their sender, behind the look at the conversation.
      const settings = await w.hold("SELECT id FROM public.profiles WHERE id=ANY($1::uuid[]) FOR UPDATE", [[c.owner, other]]);
      const answer = (p: Promise<unknown>) => p.then(() => "posted", (e: any) => String(e.code));
      const answers = [answer(a.all(post(c))), answer(b.all(post(second)))];
      try { await w.waitingTogether(a.pid, b.pid); } finally { await settings.release(); }
      const got = (await Promise.all(answers)).sort();
      await flag(false);
      assert.deepEqual(got, second === c ? ["23505", "posted"] : ["posted", "posted"]);
      assert.equal(posted(c), second === c ? 1 : 2);
      if (numbered) assert.equal(scalar(`SELECT string_agg(sequence::text,',' ORDER BY sequence) FROM public.messages WHERE thread_id='${c.thread}'`), second === c ? "1" : "1,2");
    });
  }

  it("a poll and a removal from the trip at the same moment: the person is removed and the poll is refused", async () => {
    const c = chat(), host = seedUser("poll_host"), trip = randomUUID();
    assert.equal(kernel(command({ trip_id: trip, actor_user_id: host, type: "CREATE_TRIP", payload: { title: "Polls", destination_city: "Porto", visibility: "private" } })).ok, true);
    exec(`INSERT INTO public.trip_members(trip_id,user_id,role,status) VALUES ('${trip}','${c.owner}','member','accepted');
      UPDATE public.message_threads SET thread_type='trip',trip_id='${trip}' WHERE id='${c.thread}'`);
    const removal = await w.session("owner"), writer = await w.session();
    await removal.all("BEGIN");
    await removal.all("SELECT FROM public.trip_members WHERE trip_id=$1 AND user_id=$2 FOR UPDATE", [trip, c.owner]);
    const attempt = writer.all(post(c)).then(() => "posted", (e: any) => `${e.code} ${e.message}`);
    await w.waitingOnLock(writer.pid);
    const removed = await removal.all("DELETE FROM public.trip_members WHERE trip_id=$1 AND user_id=$2", [trip, c.owner]).then(() => "removed", (e: any) => e.code);
    await removal.all(removed === "removed" ? "COMMIT" : "ROLLBACK");
    assert.deepEqual([removed, await attempt], ["removed", "42501 This suggestion is no longer available"]);
  });

  for (const first of ["departure", "poll"] as const) for (const numbered of [true, false]) {
    it(`a poll and a departure from the trip (4440) at the same moment, the ${first} first, message numbers ${numbered ? "on" : "off"}`, async () => {
      const c = chat(), host = seedUser("poll_host"), trip = randomUUID();
      assert.equal(kernel(command({ trip_id: trip, actor_user_id: host, type: "CREATE_TRIP", payload: { title: "Polls", destination_city: "Porto", visibility: "private" } })).ok, true);
      exec(`INSERT INTO public.trip_members(trip_id,user_id,role,status) VALUES ('${trip}','${c.owner}','member','accepted');
        UPDATE public.message_threads SET thread_type='trip',trip_id='${trip}' WHERE id='${c.thread}'`);
      const flag = (on: boolean) => w.root.all("UPDATE public.feature_flags SET enabled=$1 WHERE flag='telegraph_message_kernel_enabled'", [on]);
      await flag(numbered);
      try {
        const [left, written] = await meetDeparture(w, first, { trip, person: c.owner, thread: c.thread }, post(c));
        assert.deepEqual([left, written, posted(c)], ["left, seat closed", ...(first === "poll" ? ["written", 1] : ["42501 This suggestion is no longer available", 0])]);
      } finally { await flag(false); }
    });
  }

  it("rolls back alone without touching a message, refuses another function, and installs again", async () => {
    const state = () => w.root.one("SELECT md5(string_agg(m::text,'|' ORDER BY m.id)) FROM public.messages m");
    const refuse = async () => { await assert.rejects(w.root.all(NO_POLLS), /not the 4454 one/); await w.root.all("ROLLBACK"); };
    const before = await state();
    await w.root.all("INSERT INTO public.schema_migration_ledger(filename,checksum,applied_by) VALUES ('4454_telegraph_card_once_in_a_poll.sql','synthetic','manual')");
    await w.root.all(NO_POLLS);
    assert.equal(await w.root.one("SELECT count(*)::int FROM public.schema_migration_ledger WHERE filename LIKE '4454%'"), 0);
    await refuse();
    await w.root.all(rollback(4453)); // in either order
    await w.root.all(POLLS);
    await w.root.all(migration(4453));
    assert.equal(await state(), before);
    const kept = await w.root.one<string>("SELECT pg_get_functiondef('public.check_telegraph_poll_suggestion()'::regprocedure)");
    await w.root.all(kept.replace("RETURN NEW;\nEND", "RETURN NEW; -- changed later\nEND"));
    await refuse();
  });
});
