/**
 * PROPOSED (D17-3): a return accepted while chat history protection was off gets its trip chat back when the
 * protection is turned on (fixtures/tripReturnChatRecoveryProposal.sql, on top of 4329), in a throwaway clone.
 * The control turns the protection on with 4329 alone and must see the chat stay closed.
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { HAVE_DB, asUser, command, exec, jsonLiteral, kernel, scalar, seedUser } from "./localDb.ts";
import { bookingOwnerWorld, type World } from "./bookingOwnerWorld.ts";

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}.sql`, import.meta.url), "utf8");
const LAYER = fixture("tripReturnChatRecoveryProposal"), UNDO = fixture("tripReturnChatRecoveryRollbackProposal");
const INSTALLED = "SELECT to_regprocedure('public.resume_trip_chats_after_protection()') IS NOT NULL";
const CATALOG = `SELECT jsonb_build_object(
  'functions',(SELECT jsonb_object_agg(proname,md5(prosrc)||coalesce(proacl::text,'')) FROM pg_proc WHERE pronamespace='public'::regnamespace
     AND proname IN ('guard_trip_chat_access','resume_trip_chat_after_acceptance','trip_members_end_thread_membership')),
  'triggers',(SELECT jsonb_agg(pg_get_triggerdef(oid)||tgenabled::text ORDER BY tgname) FROM pg_trigger WHERE NOT tgisinternal
     AND tgrelid IN ('public.feature_flags'::regclass,'public.message_thread_members'::regclass,'public.trip_members'::regclass))) v`;

describe("PROPOSED: turning chat history protection on opens the chats of travelers who returned meanwhile", { skip: !HAVE_DB }, () => {
  let w: World;
  before(async () => { w = await bookingOwnerWorld("return_chat"); });
  after(async () => { await w?.close(); });

  const protect = (on: boolean) => exec(`SET ROLE service_role; INSERT INTO public.feature_flags(flag,enabled) VALUES ('telegraph_history_bound_enabled',${on})
    ON CONFLICT(flag) DO UPDATE SET enabled=excluded.enabled`);
  const issue = (trip: string, type: string, actor: string, payload: object) => {
    const answer = kernel(command({ trip_id: trip, actor_user_id: actor, type, payload }));
    assert.equal(answer.ok, true, JSON.stringify(answer));
  };
  /** Crew with a muted chat, a departure, a reviewed return and its acceptance, all with the protection off. */
  function returned(accepted = true) {
    protect(false);
    const host = seedUser("return_host"), guest = seedUser("return_guest"), trip = randomUUID(), thread = randomUUID(), message = randomUUID();
    const row = `trip_id='${trip}' AND user_id='${guest}'`, chat = `thread_id='${thread}' AND user_id='${guest}'`;
    const generation = () => JSON.parse(scalar(`SELECT json_build_object('host','${host}','created_at',created_at,'status',status) FROM public.trip_members WHERE ${row}`)!);
    issue(trip, "CREATE_TRIP", host, { title: "Return", destination_city: "Porto", visibility: "private" });
    issue(trip, "INVITE_PARTICIPANT", host, { user_id: guest });
    const first = generation();
    issue(trip, "ACCEPT_INVITE", guest, { invitation: first });
    exec(`INSERT INTO public.message_threads(id,thread_type,trip_id,title,status) VALUES ('${thread}','trip','${trip}','Return','active');
      INSERT INTO public.message_thread_members(thread_id,user_id,role,notification_level) VALUES ('${thread}','${guest}','member','muted');
      UPDATE public.trip_members SET status='left',permissions_version=7 WHERE ${row};
      INSERT INTO public.messages(id,thread_id,sender_id,body) VALUES ('${message}','${thread}','${host}','While away')`);
    issue(trip, "INVITE_PARTICIPANT", host, { user_id: guest, departure: { role: "member", created_at: first.created_at, permissions_version: 7 } });
    const reply = command({ trip_id: trip, actor_user_id: guest, type: "ACCEPT_INVITE", payload: { invitation: { ...generation(), reviewed: true, revision: "c".repeat(64) } } });
    const at = { host, guest, trip, thread, message, row, chat, reply };
    if (!accepted) return at;
    assert.equal(JSON.parse(scalar(`SET ROLE service_role; SELECT public.trip_invitation_response_once(${jsonLiteral(reply)},true)`)!).ok, true);
    assert.equal(scalar(`SELECT role::text||'/'||status FROM public.trip_members WHERE ${row}`), "member/accepted", "fixture check");
    assert.equal(open(at), false, "fixture check: accepting without the protection keeps the chat closed");
    return at;
  }
  const open = (t: { chat: string }) => scalar(`SELECT left_at IS NULL FROM public.message_thread_members WHERE ${t.chat}`) === "t";
  const seat = (t: { chat: string }) => scalar(`SELECT to_jsonb(m)::text FROM public.message_thread_members m WHERE ${t.chat}`);

  it("CONTROL: with 4329 alone the chat stays closed after the protection is on", () => {
    const t = returned();
    protect(true);
    assert.equal(open(t), false);
  });

  it("installs once, leaves 4329 as it is, is closed to clients, and refuses other bodies", async () => {
    protect(false);
    const prior = await w.root.one<any>(CATALOG);
    await w.root.all(LAYER);
    const next = await w.root.one<any>(CATALOG);
    assert.deepEqual(next.functions, prior.functions);
    assert.equal(next.triggers.length, prior.triggers.length + 1);
    for (const role of ["anon", "authenticated"])
      assert.equal(await w.root.one("SELECT has_function_privilege($1::name,'public.resume_trip_chats_after_protection()','EXECUTE')", [role]), false);
    await assert.rejects(w.root.all(LAYER), /already installed/);
    await w.root.all("ROLLBACK");
    await w.root.all(UNDO);
    await w.root.all("BEGIN; ALTER FUNCTION public.guard_trip_chat_access() RENAME TO guard_trip_chat_access_other");
    await assert.rejects(w.root.all(LAYER.replace(/^BEGIN;$/m, "")), /not the 4329 bodies/);
    await w.root.all("ROLLBACK");
    assert.equal(await w.root.one(INSTALLED), false);
    await w.root.all(LAYER);
    assert.deepEqual(await w.root.one(CATALOG), next);
  });

  it("opens the chat with a new private interval, keeps mute, and does it once", () => {
    const t = returned();
    protect(true);
    assert.equal(scalar(`SELECT left_at IS NULL AND trip_access_ended_at IS NULL AND trip_return_from_at IS NOT NULL
      AND visible_from_at=trip_return_from_at AND joined_at=trip_return_from_at AND role::text='member' AND notification_level='muted'
      FROM public.message_thread_members WHERE ${t.chat}`), "t");
    // App users do not read messages directly. Exercise the 4329 policy
    // predicate as the traveler using the actual message and return times.
    const sent = scalar(`SELECT created_at::text FROM public.messages WHERE id='${t.message}'`);
    const since = scalar(`SELECT visible_from_at::text FROM public.message_thread_members WHERE ${t.chat}`);
    assert.ok(sent && since);
    const visible = (at: string) => asUser(t.guest,
      `SELECT authz.trip_chat_return_visible('${t.thread}','${at}'::timestamptz)::text`).at(-1);
    assert.equal(visible(sent), "false", "what was written while they were away stays private");
    assert.equal(visible(since), "true", "messages at the return boundary are visible");
    assert.throws(() => asUser(t.guest, `SELECT count(*) FROM public.messages WHERE id='${t.message}'`),
      /permission denied for table messages/);
    const opened = seat(t);
    protect(true);
    protect(false);
    protect(true);
    assert.equal(seat(t), opened, "the interval does not move");
  });

  it("does nothing while the protection stays off, or when another flag changes", () => {
    const t = returned();
    protect(false);
    exec("INSERT INTO public.feature_flags(flag,enabled) VALUES ('return_chat_rehearsal',true) ON CONFLICT(flag) DO UPDATE SET enabled=true");
    assert.equal(open(t), false);
  });

  for (const [what, change] of [
    ["who left the chat on purpose", (t: any) => `UPDATE public.message_thread_members SET left_at=clock_timestamp(),trip_access_ended_at=NULL WHERE ${t.chat}`],
    ["who was removed from the trip again", (t: any) => `UPDATE public.trip_members SET status='removed' WHERE ${t.row}`],
    ["who left the trip again", (t: any) => `UPDATE public.trip_members SET status='left' WHERE ${t.row}`],
    ["whose membership is not the invited one", (t: any) => `UPDATE public.trip_members SET created_at=created_at+interval '1 second' WHERE ${t.row}`],
    ["whose role 4329 does not admit", (t: any) => `UPDATE public.trip_members SET role='co_host' WHERE ${t.row}`],
  ] as const) it(`leaves the chat closed for somebody ${what}, and still opens the others`, () => {
    const t = returned(), other = returned();
    exec(change(t));
    protect(true);
    assert.deepEqual([open(t), open(other)], [false, true]);
  });

  it("a removal that is being saved wins: the flag waits for it and the chat stays closed", async () => {
    const t = returned();
    const [host, admin] = [await w.session(), await w.session()];
    await host.all("BEGIN");
    await host.all("SELECT 1 FROM public.trips WHERE id=$1 FOR UPDATE", [t.trip]);
    await host.all("UPDATE public.trip_members SET status='removed' WHERE trip_id=$1 AND user_id=$2", [t.trip, t.guest]);
    const on = admin.all("UPDATE public.feature_flags SET enabled=true WHERE flag='telegraph_history_bound_enabled'");
    await w.waitingOnLock(admin.pid);
    await host.all("COMMIT");
    await on;
    assert.equal(open(t), false);
    assert.equal(scalar("SELECT enabled FROM public.feature_flags WHERE flag='telegraph_history_bound_enabled'"), "t", "the switch itself is not refused");
  });

  it("an acceptance in flight while the protection is switched on: the documented repeat opens it, and the documented count says so", async () => {
    // Step 3 of the instruction in the proposal, exactly as it is written there.
    const count = /3\. this must be 0[^\n]*\n((?:--      .*\n)+)/.exec(LAYER)![1]!.replace(/^--\s*/gm, "");
    const still = () => Number(scalar(count));
    const on = () => exec("UPDATE public.feature_flags SET enabled=true WHERE flag='telegraph_history_bound_enabled'");
    protect(true); on();
    assert.equal(still(), 0, "nobody waits from the earlier cases");
    const t = returned(false), traveler = await w.session();
    await traveler.all("BEGIN");
    assert.equal((await traveler.one<{ ok: boolean }>("SELECT public.trip_invitation_response_once($1::jsonb,true)", [JSON.stringify(t.reply)])).ok, true);
    on();
    await traveler.all("COMMIT");
    assert.deepEqual([open(t), still()], [false, 1]);
    on();
    assert.deepEqual([open(t), still()], [true, 0]);
    const opened = seat(t);
    on();
    assert.equal(seat(t), opened, "repeating it changes nothing");
  });

  it("does not let a client or a direct write reopen a chat", () => {
    const t = returned();
    assert.throws(() => exec(`SET ROLE service_role; UPDATE public.message_thread_members SET left_at=NULL,trip_access_ended_at=NULL WHERE ${t.chat}`), /cannot be reversed/);
    assert.throws(() => exec("SET ROLE authenticated; SELECT public.resume_trip_chats_after_protection()"), /permission denied/);
  });

  it("rolls back alone, keeps the opened chats, and opens the waiting ones when it is installed again", async () => {
    const before = returned();
    protect(true);
    const opened = seat(before);
    await w.root.all(UNDO);
    assert.equal(await w.root.one(INSTALLED), false);
    await assert.rejects(w.root.all(UNDO), /not the proposed body/);
    await w.root.all("ROLLBACK");
    assert.equal(seat(before), opened);
    const waiting = returned();
    protect(true);
    assert.equal(open(waiting), false);
    await w.root.all(LAYER); // the protection is on: the installation itself catches up
    assert.equal(open(waiting), true);
    assert.equal(seat(before), opened);
  });
});
