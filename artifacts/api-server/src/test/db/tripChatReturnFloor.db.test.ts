/**
 * D17-4: nobody loses the start of their trip chat when 4329 is rolled back. Its rollback refuses while somebody would,
 * and a step of its own repairs the rows made while 4329 was away. In a throwaway clone. The controls run the rollback as
 * it was before that check.
 * With telegraph_history_bound_enabled off, routes/groupChat.ts bounds a member's messages by trip_return_from_at alone.
 */
import { after, afterEach, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { HAVE_DB, command, jsonLiteral, kernel, scalar, seedUser } from "./localDb.ts";
import { bookingOwnerWorld, type World } from "./bookingOwnerWorld.ts";
import { chatsOff, migration, noticesOff, rollback, script } from "./proposalFixtures.ts";

type Json = Record<string, any>;
const UNCHECKED = chatsOff(), ROLLBACK = rollback(4329);
/** The step after a rollback alone, and the one after an older server has run (docs/qualification/trip-invitations/README.md). */
const REPAIRS = ["2026-12-16-4329-trip-chat-departure-resume", "2026-12-29-4329-chat-starts-after-previous-server"].map((name) => ({ name, REPAIR: script(name) }));
const RECOVERY = migration(4442), RECOVERY_UNDO = rollback(4442);

it("the rollback refuses before its first change, and names the step that repairs what it cannot see", () => {
  const code = ROLLBACK.replace(/^\s*--.*$/gm, ""), changes = code.search(/^(DROP|ALTER|CREATE|DELETE|UPDATE)\b/m);
  for (const why of ["Roll back 4442 before 4329", "Roll back 4443 before 4329", "Synchronize that chat before rollback", "traveler still waits for the trip chat", "is back still waits for the trip chat"])
    assert.ok(code.indexOf(why) > 0 && code.lastIndexOf(why) < changes, why);
  assert.match(ROLLBACK, /-- 2026-12-16-4329-trip-chat-departure-resume\.sql: it gives those rows their start/);
});

for (const { name, REPAIR } of REPAIRS) describe(`a returned traveler keeps the start of the trip chat (${name})`, { skip: !HAVE_DB }, () => {
  let w: World;
  const notices: string[] = [];
  before(async () => {
    w = await bookingOwnerWorld("chat_floor");
    for (const sql of [noticesOff(), rollback(4440), RECOVERY_UNDO, rollback(4443)]) await w.root.all(sql); // they come off before 4329
    w.root.client.on("notice", (n) => { notices.push(String(n.message)); });
    await w.root.all("INSERT INTO public.feature_flags(flag,enabled) VALUES ('telegraph_history_bound_enabled',false) ON CONFLICT(flag) DO UPDATE SET enabled=false");
  });
  afterEach(async () => { await w?.sweep(); });
  after(async () => { await w?.close(); });

  const protect = (on: boolean) => w.root.all("UPDATE public.feature_flags SET enabled=$1 WHERE flag='telegraph_history_bound_enabled'", [on]);
  const installed = () => w.root.one<boolean>("SELECT EXISTS(SELECT FROM pg_trigger WHERE tgname='guard_trip_chat_access')");
  const refused = async (sql: string, why: RegExp) => { await assert.rejects(w.root.all(sql), why); await w.root.all("ROLLBACK"); };
  /** A traveler left, a message followed, and the traveler accepted a reviewed return. They have never opened this chat. */
  async function returned(chat = true, member = false, hooks?: {
    beforeLeave: (host: string, guest: string) => Promise<void>;
    afterLeave: (thread: string, guest: string) => Promise<void>;
  }) {
    const host = seedUser("host"), guest = seedUser("guest"), trip = randomUUID(), thread = randomUUID(), message = randomUUID();
    const issue = (type: string, actor: string, payload: object) => command({ trip_id: trip, actor_user_id: actor, type, payload });
    const generation = () => JSON.parse(scalar(`SELECT json_build_object('host','${host}','created_at',created_at,'status',status) FROM public.trip_members WHERE trip_id='${trip}' AND user_id='${guest}'`)!);
    assert.equal(kernel(issue("CREATE_TRIP", host, { title: "Return", destination_city: "Porto", visibility: "private" })).ok, true);
    assert.equal(kernel(issue("INVITE_PARTICIPANT", host, { user_id: guest })).ok, true);
    const invitation = generation();
    assert.equal(kernel(issue("ACCEPT_INVITE", guest, { invitation })).ok, true);
    if (chat) await w.root.all("INSERT INTO public.message_threads(id,thread_type,trip_id,title,status) VALUES ($1,'trip',$2,'Return','active')", [thread, trip]);
    if (member) await w.root.all("INSERT INTO public.message_thread_members(thread_id,user_id,role) VALUES ($1,$2,'member')", [thread, guest]);
    await hooks?.beforeLeave(host, guest);
    await w.root.all("UPDATE public.trip_members SET status='left',permissions_version=7 WHERE trip_id=$1 AND user_id=$2", [trip, guest]);
    await hooks?.afterLeave(thread, guest);
    if (chat) await w.root.all("INSERT INTO public.messages(id,thread_id,sender_id,body) VALUES ($1,$2,$3,'While away')", [message, thread, host]);
    assert.equal(kernel(issue("INVITE_PARTICIPANT", host, { user_id: guest, departure: { role: "member", created_at: invitation.created_at, permissions_version: 7 } })).ok, true);
    const reply = issue("ACCEPT_INVITE", guest, { invitation: { ...generation(), reviewed: true, revision: "c".repeat(64) } });
    assert.equal(JSON.parse(scalar(`SET ROLE service_role; SELECT public.trip_invitation_response_once(${jsonLiteral(reply)},true)`)!).ok, true);
    /** What chat synchronization writes for a crew member without a row. */
    const sync = async (joined = "clock_timestamp()") => (await w.session()).all(`INSERT INTO public.message_thread_members(thread_id,user_id,role,joined_at,left_at) VALUES ($1,$2,'member',${joined},NULL)`, [thread, guest]);
    const row = () => w.root.one<Json>("SELECT to_jsonb(c) FROM public.message_thread_members c WHERE thread_id=$1 AND user_id=$2", [thread, guest]);
    /** The messages from the absence that the app shows with the general history switch off. */
    const shown = () => w.root.one<number>(`SELECT count(*)::int FROM public.messages m JOIN public.message_thread_members c ON c.thread_id=m.thread_id AND c.user_id=$2
      WHERE m.id=$1 AND c.left_at IS NULL AND (c.trip_return_from_at IS NULL OR m.created_at>=c.trip_return_from_at)`, [message, guest]);
    return { host, guest, trip, thread, message, sync, row, shown };
  }
  async function repair() {
    notices.length = 0;
    await w.root.all(REPAIR);
    return Number(/given a chat start: (\d+)/.exec(notices.join("\n"))![1]);
  }

  it("CONTROL: a row made while 4329 is rolled back shows the absence, also after 4329 is back", async () => {
    const t = await returned();
    await w.script(UNCHECKED);
    await t.sync();
    assert.equal((await t.row()).trip_return_from_at, null);
    assert.equal(await t.shown(), 1);
    await refused(REPAIR, /Install 4329 again/);
    await w.script(migration(4329));
    assert.equal((await t.row()).trip_return_from_at, null);
    assert.equal(await t.shown(), 1);

    const { trip_return_from_at: _none, visible_from_sequence: _sequence, ...before } = await t.row();
    assert.equal(await repair(), 1);
    const { trip_return_from_at: from, visible_from_sequence: _later, ...after } = await t.row();
    assert.equal(from, after.visible_from_at);
    assert.deepEqual(after, before, "the window, the join time and the member's own choices are as they were");
    assert.equal(await t.shown(), 0);
    assert.equal(await repair(), 0, "a second run changes nothing");
  });

  it("the rollback refuses until the chat was synchronized, and then keeps the start", async () => {
    const t = await returned(), without = await returned(false);
    await refused(ROLLBACK, /not in the trip chat yet/);
    assert.equal(await installed(), true);
    await t.sync("now()-interval '1 day'");
    const row = await t.row();
    assert.equal(row.trip_return_from_at, row.visible_from_at);
    await w.script(ROLLBACK); // the trip without a chat has no earlier messages and does not stop it
    assert.equal(await installed(), false);
    const { trip_access_ended_at: _dropped, ...kept } = row;
    assert.deepEqual(await t.row(), kept);
    assert.equal(await t.shown(), 0);
    await w.script(migration(4329));
    assert.equal(await installed(), true);
    assert.equal(await without.row(), undefined);
  });

  it("repairs only an open row of an accepted returned traveler, never with an earlier start", async () => {
    const stale = await returned(), closed = await returned(), gone = await returned(), done = await returned();
    await done.sync();
    await w.script(UNCHECKED);
    // A request that was slow, or an older client, named a time from before the return.
    await stale.sync("now()-interval '1 day'");
    await closed.sync();
    await w.root.all("UPDATE public.message_thread_members SET left_at=clock_timestamp() WHERE thread_id=$1", [closed.thread]);
    await gone.sync();
    await w.script(migration(4329));
    await w.root.all("ALTER TABLE public.trip_members DISABLE TRIGGER trip_members_end_thread_membership");
    await w.root.all("UPDATE public.trip_members SET status='removed' WHERE trip_id=$1 AND user_id=$2", [gone.trip, gone.guest]);
    await w.root.all("ALTER TABLE public.trip_members ENABLE TRIGGER trip_members_end_thread_membership");
    // Someone who never left has no return and no start.
    const crew = randomUUID();
    await w.root.all("INSERT INTO public.message_threads(id,thread_type,trip_id,title,status) VALUES ($1,'group',NULL,'Other','active')", [crew]);
    await w.root.all("INSERT INTO public.message_thread_members(thread_id,user_id) VALUES ($1,$2),($3,$4)", [crew, stale.guest, stale.thread, stale.host]);
    const others = async () => [await closed.row(), await gone.row(), await done.row(),
      ...(await w.root.all("SELECT to_jsonb(c) v FROM public.message_thread_members c WHERE (thread_id=$1) OR (thread_id=$2 AND user_id=$3)", [crew, stale.thread, stale.host]))];
    const before = await others();
    assert.equal(await stale.shown(), 1);
    assert.equal(await repair(), 1);
    assert.deepEqual(await others(), before);
    const row = await stale.row();
    assert.equal(await w.root.one("SELECT $1::timestamptz=max(invited_at) FROM public.trip_return_invitations WHERE trip_id=$2", [row.trip_return_from_at, stale.trip]), true);
    assert.equal(row.visible_from_at, row.trip_return_from_at);
    assert.equal(await stale.shown(), 0);
  });

  it("the rollback refuses while the chat recovery is installed or a returned traveler still waits for their chat", async () => {
    // This one was in the chat before they left, and accepted while the protection was off.
    const t = await returned(true, true);
    assert.notEqual((await t.row()).trip_access_ended_at, null);
    await refused(ROLLBACK, /still waits for the trip chat/);
    await w.root.all(RECOVERY);
    await refused(ROLLBACK, /Roll back 4442 before 4329/);
    await protect(true);
    try {
      const row = await t.row();
      assert.deepEqual([row.left_at, row.trip_access_ended_at], [null, null]);
      await refused(ROLLBACK, /Roll back 4442 before 4329/);
    } finally { await protect(false); }
    assert.equal(await installed(), true);
    await w.root.all(RECOVERY_UNDO);
    await w.script(ROLLBACK);
    assert.equal(await installed(), false);
    assert.equal(await t.shown(), 0);
    await w.script(migration(4329));
  });

  it("waits for nobody longer than its limit", async () => {
    const t = await returned();
    await w.script(UNCHECKED); await t.sync(); await w.script(migration(4329));
    const busy = await w.hold("SELECT 1 FROM public.trips WHERE id=$1 FOR UPDATE", [t.trip]);
    try { await refused(REPAIR, /lock timeout/); } finally { await busy.release(); }
    assert.equal((await t.row()).trip_return_from_at, null);
    assert.equal(await repair(), 1);
  });

  it("a trip departure leaves direct, circle and group chats alone and a lost departure marker stays closed", async () => {
    await protect(true);
    try {
      // Prove the return actually reopens a chat when the marker survives.
      const control = await returned(true, true);
      const reopened = await control.row();
      assert.deepEqual([reopened.left_at, reopened.trip_access_ended_at], [null, null]);
      assert.ok(reopened.trip_return_from_at);
      assert.equal(await control.shown(), 0);
      const ids = [randomUUID(), randomUUID(), randomUUID()];
      const unrelated = (guest: string) => w.root.all(`SELECT t.thread_type, m.left_at, m.trip_access_ended_at, m.trip_return_from_at
        FROM public.message_thread_members m JOIN public.message_threads t ON t.id=m.thread_id
        WHERE t.id=ANY($1::uuid[]) AND m.user_id=$2 ORDER BY t.thread_type`, [ids, guest]);
      const open = ["circle","direct","group"].map(thread_type =>
        ({thread_type, left_at:null, trip_access_ended_at:null, trip_return_from_at:null}));
      let closed: string | undefined;
      const t = await returned(true, true, {
        async beforeLeave(host, guest) {
          await w.root.all(`INSERT INTO public.message_threads(id,thread_type,circle_owner_id,status)
            VALUES ($1,'direct',NULL,'active'),($2,'circle',$4,'active'),($3,'group',NULL,'active')`, [...ids,host]);
          await w.root.all(`INSERT INTO public.message_thread_members(thread_id,user_id,role)
            SELECT thread,person,'member' FROM unnest($1::uuid[]) thread CROSS JOIN unnest($2::uuid[]) person`, [ids,[guest,host]]);
          assert.deepEqual(await unrelated(guest),open);
        },
        async afterLeave(thread, guest) {
          assert.deepEqual(await unrelated(guest),open);
          const interval = await w.root.one<Json>(`SELECT to_jsonb(m) FROM public.message_thread_members m
            WHERE thread_id=$1 AND user_id=$2`, [thread,guest]);
          assert.ok(interval.left_at);
          assert.equal(interval.trip_access_ended_at,interval.left_at);
          closed = interval.left_at;
          await w.script(UNCHECKED);
          assert.equal(await installed(),false);
          assert.equal(await w.root.one("SELECT left_at IS NOT NULL FROM public.message_thread_members WHERE thread_id=$1 AND user_id=$2", [thread,guest]),true);
          await w.script(migration(4329));
          assert.equal(await installed(),true);
        },
      });
      assert.equal(await w.root.one("SELECT enabled FROM public.feature_flags WHERE flag='telegraph_history_bound_enabled'"), true);
      const row = await t.row();
      assert.equal(row.trip_return_from_at, null);
      assert.equal(row.left_at,closed);
      assert.equal(row.trip_access_ended_at,null);
      assert.equal(await t.shown(),0);
      await assert.rejects(w.root.all("UPDATE public.message_thread_members SET left_at=NULL WHERE thread_id=$1 AND user_id=$2",
        [t.thread,t.guest]), /A chat exit cannot be reversed by synchronization/);
      assert.equal((await t.row()).left_at,closed);
      assert.deepEqual(await unrelated(t.guest),open);
    } finally { await protect(false); }
  });
});
