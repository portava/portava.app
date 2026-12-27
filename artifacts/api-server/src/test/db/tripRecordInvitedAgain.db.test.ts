/**
 * The organizer invites somebody again who holds only the record of a trip that goes on with new dates: 4427, on top of
 * 4328 and 4329. This suite takes it off in a throwaway clone, where the control invites with 4328 alone and must see it
 * refused, and installs it again. The offline case proves the pins and the restored texts.
 */
import { after, afterEach, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { HAVE_DB, command, exec, jsonLiteral, kernel, scalar, seedUser } from "./localDb.ts";
import { bookingOwnerWorld, type World } from "./bookingOwnerWorld.ts";
import { bodyOf, chatsOff, fixture, md5, migration, noticesOff, rollback } from "./proposalFixtures.ts";

const LAYER = migration(4427), UNDO = rollback(4427);
const LIMIT = fixture("tripMemberLimitProposal"), LIMIT_UNDO = fixture("tripMemberLimitRollbackProposal");
const CHAT = migration(4443), CHAT_UNDO = rollback(4443);
const CHANGED = ["trip_open_return_invite", "trip_close_return_invite", "trip_invitation_response_once"];
const FUNCTIONS = `(SELECT jsonb_object_agg(proname,md5(prosrc)||coalesce(proacl::text,'')||prosecdef||coalesce(proconfig::text,'')) FROM pg_proc WHERE pronamespace='public'::regnamespace
  AND (proname LIKE 'trip_%' OR proname LIKE '%trip_chat%' OR proname='enforce_trip_max_members'))`;
const CATALOG = `SELECT jsonb_build_object('functions',${FUNCTIONS},
  'triggers',(SELECT jsonb_object_agg(tgname,pg_get_triggerdef(oid)||tgenabled::text) FROM pg_trigger WHERE NOT tgisinternal AND tgrelid='public.trip_members'::regclass),
  'checks',(SELECT jsonb_object_agg(conname,pg_get_constraintdef(oid)) FROM pg_constraint WHERE conrelid='public.trip_return_invitations'::regclass)) v`;
type Mode = "kernel" | "legacy";
type Trip = { host: string; guest: string; trip: string; row: string; kept: Record<string, any> };
const MODES = ["kernel", "legacy"] as const;

/** The needle and replacement of one edited function in a file. */
const edit = (sql: string, fn: string) => {
  const m = new RegExp(`\\('public\\.${fn}\\([a-z,]*\\)'::regprocedure,'([0-9a-f]{32})','([0-9a-f]{32})',\\$(old|new)\\$([\\s\\S]*?)\\$\\3\\$,\\$(old|new)\\$([\\s\\S]*?)\\$\\5\\$\\)`).exec(sql);
  assert.ok(m, fn);
  return { was: m[1]!, becomes: m[2]!, needle: m[4]!, replacement: m[6]! };
};
it("every pin is the md5 of the text it stands for, and the rollback puts the 4328 texts back", () => {
  const f4328 = migration(4328);
  const installed: Record<string, string> = { trip_open_return_invite: bodyOf(f4328, "trip_open_return_invite"), trip_close_return_invite: bodyOf(f4328, "trip_close_return_invite") };
  let once = bodyOf(migration(4327), "trip_invitation_response_once");
  for (const m of f4328.matchAll(/\('public\.trip_invitation_response_once\(jsonb,boolean\)'::regprocedure,\$old\$([\s\S]*?)\$old\$,\$new\$([\s\S]*?)\$new\$\)/g)) once = once.replace(m[1]!, () => m[2]!);
  installed["trip_invitation_response_once"] = once;
  for (const fn of CHANGED) {
    const body = installed[fn]!, up = edit(LAYER, fn), down = edit(UNDO, fn);
    assert.equal(up.was, md5(body), fn);
    assert.equal(body.split(up.needle).length, 2, fn);
    const next = body.replace(up.needle, () => up.replacement);
    assert.equal(up.becomes, md5(next), fn);
    assert.deepEqual(down, { was: up.becomes, becomes: up.was, needle: up.replacement, replacement: up.needle }, fn);
  }
  assert.ok(UNDO.includes(`IS DISTINCT FROM '${md5(bodyOf(LAYER, "trip_return_unanswered_records"))}'`));
});

describe("4427: inviting the holder of a trip's record again", { skip: !HAVE_DB }, () => {
  let w: World, admin: string;
  before(async () => {
    w = await bookingOwnerWorld("record_again");
    await w.root.all(CHAT_UNDO); // one case below installs it again
    const installed = await w.root.one<any>(CATALOG);
    await w.root.all(UNDO);
    assert.deepEqual((await w.root.one<any>(CATALOG)).checks, installed.checks, "the wider check stays after the rollback");
    // As before 4427, the check of 4328 included.
    const check = "trip_return_invitations_departure_check";
    await w.root.all(`ALTER TABLE public.trip_return_invitations DROP CONSTRAINT ${check}, ADD CONSTRAINT ${check} ${/CHECK\(departure[^,]*\)/.exec(migration(4328))![0]}`);
    admin = seedUser("record_admin"); exec(`UPDATE public.profiles SET role='admin' WHERE id='${admin}'`);
  });
  afterEach(async () => { await w?.sweep(); });
  after(async () => { await w?.close(); });

  const refused = async (sql: string, why: RegExp) => { await assert.rejects(w.root.all(sql), why); await w.root.all("ROLLBACK"); };
  const issue = (trip: string, type: string, actor: string, payload: object, more: object = {}) => {
    const answer = kernel(command({ trip_id: trip, actor_user_id: actor, type, payload, ...more }));
    assert.equal(answer.ok, true, JSON.stringify(answer));
    return answer;
  };
  const asService = (sql: string) => scalar(`SET ROLE service_role; ${sql}`);
  const person = (row: string) => JSON.parse(scalar(`SELECT to_jsonb(m) FROM public.trip_members m WHERE ${row}`) ?? "null") as Record<string, any> | null;
  const place = (t: Trip) => { const m = person(t.row); return m && `${m["role"]}/${m["status"]}/${m["permissions"]?.access ?? "-"}`; };
  const RECORD = "member/accepted/retained_record_only";
  const goesOn = (t: Pick<Trip, "trip">) => exec(`UPDATE public.trips SET status='active',end_date=current_date+20 WHERE id='${t.trip}'`);
  const isOver = (t: Pick<Trip, "trip">) => exec(`UPDATE public.trips SET status='completed' WHERE id='${t.trip}'`);

  /** Somebody was taken off a trip, the trip ended, and an appeal gave them its record. Then the trip goes on. */
  function record(role: "member" | "co_host" | "viewer" = "member"): Trip {
    const host = seedUser("record_host"), guest = seedUser("record_guest"), trip = randomUUID(), row = `trip_id='${trip}' AND user_id='${guest}'`;
    issue(trip, "CREATE_TRIP", host, { title: "Record", destination_city: "Porto", visibility: "private" });
    issue(trip, "ADD_PARTICIPANT", host, { user_id: guest, role: "member" });
    exec(`INSERT INTO public.message_threads(id,thread_type,trip_id,title,status) VALUES (gen_random_uuid(),'trip','${trip}','Record','active');
      INSERT INTO public.message_thread_members(thread_id,user_id,role) SELECT id,'${guest}','member' FROM public.message_threads WHERE trip_id='${trip}'`);
    if (role !== "member") exec(`UPDATE public.trip_members SET role='${role}' WHERE ${row}`);
    const removal = issue(trip, "REMOVE_PARTICIPANT", host, { user_id: guest });
    isOver({ trip });
    issue(trip, "ADMIN_RESTORE_PARTICIPANT", admin, { user_id: guest, role, access: "retained_record_only", appeal_id: randomUUID(), removal_event_id: removal.event_id }, { actor_role: "admin" });
    goesOn({ trip });
    const kept = person(row)!;
    assert.equal(kept["permissions"].access, "retained_record_only", "fixture check: only the record");
    return { host, guest, trip, row, kept };
  }
  const departure = (t: Trip) => { const m = person(t.row)!; return { role: m["role"], created_at: m["created_at"], permissions_version: m["permissions_version"] }; };
  const invite = (t: Trip, mode: Mode, over: { by?: string; previous?: object; key?: string } = {}): boolean => {
    const by = over.by ?? t.host, previous = over.previous ?? departure(t), key = over.key ?? randomUUID();
    return mode === "kernel"
      ? kernel(command({ trip_id: t.trip, actor_user_id: by, type: "INVITE_PARTICIPANT", idempotency_key: key, payload: { user_id: t.guest, departure: previous } })).ok
      : asService(`SELECT public.trip_open_return_invite('${t.trip}','${by}','${t.guest}','${key}',${jsonLiteral(previous)})`) === "t";
  };
  /** The answer to the invitation as it stands, as the routes send it. */
  const reply = (t: Trip, what: "accept" | "decline" | "cancel") => {
    const m = person(t.row)!, invitation = { host: t.host, created_at: m["created_at"], status: m["status"], reviewed: true, revision: "c".repeat(64) };
    return command({ trip_id: t.trip, actor_user_id: what === "cancel" ? t.host : t.guest, type: { accept: "ACCEPT_INVITE", decline: "DECLINE_INVITE", cancel: "REMOVE_PARTICIPANT" }[what],
      payload: { invitation, ...(what === "cancel" ? { user_id: t.guest } : {}) } });
  };
  const send = (cmd: object, mode: Mode | null) => JSON.parse(asService(`SELECT public.trip_invitation_response_once(${jsonLiteral(cmd)},${mode === null ? "NULL" : mode === "kernel"})`)!);
  /** Everything the row held before, apart from the two values that say it was written again. */
  const asBefore = (t: Trip) => {
    const { permissions_version: before, updated_at: _a, ...kept } = t.kept, { permissions_version: now, updated_at: _b, ...back } = person(t.row)!;
    assert.deepEqual(back, kept);
    assert.equal(now, before + 2, "opened and closed once");
  };
  const waits = (t: Trip) => scalar(`SELECT count(*) FROM public.user_interaction_cooldowns WHERE user_id='${t.host}' AND target_user_id='${t.guest}' AND cooldown_type='trip_invite' AND expires_at>now()+interval '47 hours'`);
  const invitations = (t: Trip) => scalar(`SELECT count(*) FROM public.trip_return_invitations WHERE trip_id='${t.trip}'`);
  const protect = (on: boolean) => exec(`SET ROLE service_role; INSERT INTO public.feature_flags(flag,enabled) VALUES ('telegraph_history_bound_enabled',${on})
    ON CONFLICT(flag) DO UPDATE SET enabled=excluded.enabled`);
  const chatOpen = (t: Trip) => scalar(`SELECT m.left_at IS NULL FROM public.message_thread_members m JOIN public.message_threads h ON h.id=m.thread_id WHERE h.trip_id='${t.trip}' AND m.user_id='${t.guest}'`) === "t";
  const giveBack = () => Number(asService("SELECT public.trip_return_unanswered_records()"));

  for (const mode of MODES) it(`CONTROL (${mode}): 4328 alone refuses the invitation and changes nothing`, () => {
    const t = record();
    assert.equal(invite(t, mode), false);
    assert.deepEqual([person(t.row), invitations(t)], [t.kept, "0"]);
  });

  it("installs once, changes only what it names, and is closed to clients", async () => {
    const prior = await w.root.one<any>(CATALOG);
    const limit = "FOR EACH ROW EXECUTE FUNCTION public.enforce_trip_max_members()";
    for (const other of [`AFTER INSERT OR UPDATE OF status ON public.trip_members ${limit}`, `BEFORE INSERT OR UPDATE ON public.trip_members ${limit}`,
      `BEFORE INSERT OR UPDATE OF status ON public.trip_members ${limit.replace("EXECUTE", "WHEN (NEW.status IS NOT NULL) EXECUTE")}`,
      `BEFORE INSERT OR UPDATE OF status ON public.trip_members ${limit.replace("enforce_trip_max_members", "other_limit")}`]) {
      await w.root.all(`BEGIN; CREATE FUNCTION public.other_limit() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RETURN NEW; END'; DROP TRIGGER trip_members_max_members_guard ON public.trip_members; CREATE TRIGGER trip_members_max_members_guard ${other}`);
      await refused(LAYER.replace(/^BEGIN;$/m, ""), /not checked by the 0115 trigger/);
    }
    await w.root.all("BEGIN; ALTER FUNCTION public.resume_trip_chat_after_acceptance() RENAME TO resume_other");
    await refused(LAYER.replace(/^BEGIN;$/m, ""), /install 4329 first/);
    for (const fn of CHANGED) await refused(LAYER.replace(edit(LAYER, fn).was, "0".repeat(32)), new RegExp(`${fn}.* is not the 4328 text`));
    assert.deepEqual(await w.root.one(CATALOG), prior, "a refused installation leaves nothing behind");
    await w.root.all(LAYER);
    const next = await w.root.one<any>(CATALOG);
    const differs = (kind: string) => [...new Set([...Object.keys(prior[kind]), ...Object.keys(next[kind])])].filter((k) => prior[kind][k] !== next[kind][k]).sort();
    assert.deepEqual(differs("functions"), [...CHANGED, "trip_return_unanswered_records"].sort());
    assert.deepEqual(differs("triggers"), ["trip_members_max_members_guard", "trip_members_max_members_guard_update"]);
    assert.deepEqual(differs("checks"), ["trip_return_invitations_departure_check"]);
    for (const fn of CHANGED) assert.equal(next.functions[fn].slice(32), prior.functions[fn].slice(32), `${fn}: same grants and settings`);
    for (const [role, may] of [["anon", "f"], ["authenticated", "f"], ["service_role", "t"]])
      assert.equal(scalar(`SELECT has_function_privilege('${role}','public.trip_return_unanswered_records()','EXECUTE')`), may, role);
    await refused(LAYER, /already installed/);
  });

  for (const mode of MODES) {
    it(`${mode}: accepting makes a full member, and nothing of the record is copied`, () => {
      const t = record("co_host");
      exec(`INSERT INTO public.plan_editors VALUES ('${t.trip}','${t.guest}') ON CONFLICT DO NOTHING`);
      assert.equal(invite(t, mode), true);
      assert.equal(place(t), "invited/invited/-", "not on the trip before the answer");
      const answer = reply(t, "accept"), invited = person(t.row)!;
      assert.equal(send(answer, mode).ok, true);
      const m = person(t.row)!;
      assert.deepEqual([m["role"], m["status"], m["permissions"], m["created_at"]], ["member", "accepted", null, invited["created_at"]]);
      assert.equal(scalar(`SELECT count(*) FROM public.plan_editors WHERE ${t.row}`), "0");
      const again = send(answer, null);
      assert.deepEqual([again.ok, again.duplicate], [true, true]);
      assert.equal(JSON.parse(scalar(`SELECT departure->'permissions' FROM public.trip_return_invitations WHERE trip_id='${t.trip}'`)!).restored_by_appeal, t.kept["permissions"].restored_by_appeal, "the history keeps what the person held");
    });
    for (const [what, role] of [["decline", "viewer"], ["cancel", "co_host"], ["decline", "member"]] as const) it(`${mode}: after ${what} a ${role}'s record comes back as it was`, () => {
      const t = record(role);
      exec(`UPDATE public.trip_members SET created_at='2026-03-04 05:06:07.123457+00',joined_at='2026-03-05 05:06:07.654321+00' WHERE ${t.row}`);
      t.kept = person(t.row)!;
      assert.equal(invite(t, mode), true);
      const answer = reply(t, what);
      assert.equal(send(answer, mode).ok, true);
      asBefore(t);
      assert.equal(waits(t), what === "decline" ? "1" : "0", "a decline has its waiting time, a cancellation none");
      // The answer was lost and is sent again: acknowledged, and nothing is written twice.
      const again = send(answer, null);
      assert.deepEqual([again.ok, again.duplicate, again.action], [true, true, what]);
      asBefore(t);
      assert.equal(invite(t, mode), what === "cancel", "the wait after a decline holds here too");
    });
    it(`${mode}: an older answer is not repeated over a newer invitation`, () => {
      const t = record();
      assert.equal(invite(t, mode), true);
      const first = reply(t, "cancel");
      assert.equal(send(first, mode).ok, true);
      assert.equal(invite(t, mode), true);
      assert.equal(send(first, null).ok, false, "a newer invitation is open");
      const second = reply(t, "cancel");
      assert.equal(send(second, mode).ok, true);
      assert.equal(send(first, null).ok, false, "the newer one was the last");
      assert.equal(send(second, null).ok, true);
      exec(`UPDATE public.trip_members SET created_at=created_at+interval '1 day' WHERE ${t.row}`);
      assert.equal(send(second, null).ok, false, "the record of another membership is not the one that came back");
      exec(`UPDATE public.trip_members SET created_at=created_at-interval '1 day' WHERE ${t.row}`);
      assert.equal(send(second, null).ok, true);
      exec(`UPDATE public.trip_members SET permissions=NULL WHERE ${t.row}`);
      assert.equal(send(second, null).ok, false, "a full membership is not the record that came back");
    });
    it(`${mode}: only this organizer, this record and a trip that is not over`, () => {
      const t = record(), stranger = seedUser("record_stranger"), now = departure(t);
      for (const previous of [{ ...now, permissions_version: now.permissions_version + 1 }, { ...now, role: "viewer" }, { ...now, created_at: "2022-01-01" }]) assert.equal(invite(t, mode, { previous }), false);
      assert.equal(invite(t, mode, { by: stranger }), false);
      exec(`INSERT INTO public.blocks(blocker_id,blocked_id) VALUES ('${t.guest}','${t.host}')`);
      assert.equal(invite(t, mode), false, "a block");
      exec(`DELETE FROM public.blocks WHERE blocker_id='${t.guest}'`);
      isOver(t);
      assert.equal(invite(t, mode), false, "the trip is over");
      goesOn(t); exec(`UPDATE public.trips SET end_date=current_date-3 WHERE id='${t.trip}'`);
      assert.equal(invite(t, mode), false, "its last day has passed");
      goesOn(t);
      for (const other of ["status='left'", "status='removed'", "status='declined'"]) {
        exec(`UPDATE public.trip_members SET ${other} WHERE ${t.row}`);
        assert.equal(invite(t, mode), false, other);
      }
      exec(`UPDATE public.trip_members SET status='accepted',permissions=NULL WHERE ${t.row}`);
      assert.equal(invite(t, mode), false, "somebody who is on the trip");
      assert.equal(invitations(t), "0");
    });
    it(`${mode}: a full trip still gives the record back, and still refuses one more member`, () => {
      const t = record();
      assert.equal(invite(t, mode), true);
      const other = seedUser("record_other");
      exec(`UPDATE public.trips SET max_members=(SELECT count(*)+1 FROM public.trip_members WHERE trip_id='${t.trip}' AND status='accepted') WHERE id='${t.trip}'`);
      issue(t.trip, "ADD_PARTICIPANT", t.host, { user_id: other, role: "member" });
      assert.throws(() => send(reply(t, "accept"), mode), /trip_full/);
      assert.equal(place(t), "invited/invited/-", "the invitation stays open");
      assert.equal(send(reply(t, "decline"), mode).ok, true);
      asBefore(t);
      assert.throws(() => exec(`INSERT INTO public.trip_members(trip_id,user_id,role,status) VALUES ('${t.trip}','${seedUser("record_late")}','member','accepted')`), /trip_full/);
      const left = seedUser("record_left");
      exec(`INSERT INTO public.trip_members(trip_id,user_id,role,status) VALUES ('${t.trip}','${left}','member','left')`);
      for (const permissions of ["NULL", `'{"access":"retained_record_only"}'`]) // only an invitation gives a record back past the limit
        assert.throws(() => exec(`UPDATE public.trip_members SET status='accepted',permissions=${permissions} WHERE trip_id='${t.trip}' AND user_id='${left}'`), /trip_full/);
    });
  }

  it("somebody who left is still kept as 4328 keeps them", () => {
    const t = record();
    // Their record came back once before. That is another invitation, and no reason to give it back now.
    assert.equal(invite(t, "kernel"), true);
    assert.equal(send(reply(t, "cancel"), "kernel").ok, true);
    exec(`UPDATE public.trip_members SET status='left',role='co_host',permissions=NULL WHERE ${t.row}`);
    assert.equal(invite(t, "kernel"), true);
    const answer = reply(t, "decline"), invited = person(t.row)!;
    assert.equal(send(answer, "kernel").ok, true);
    const m = person(t.row)!;
    assert.deepEqual([m["role"], m["status"], m["permissions"], m["created_at"], m["joined_at"]], ["member", "left", null, invited["created_at"], null]);
    assert.equal(send(answer, null).ok, true);
    assert.throws(() => exec(`INSERT INTO public.trip_return_invitations SELECT trip_id,traveler_id,invited_at+interval '1 day',host_id,sha256('x'),departure||'{"status":"accepted"}' FROM public.trip_return_invitations WHERE trip_id='${t.trip}' AND departure->>'status'='left'`), /departure_check/, "no other accepted row is kept as a departure");
    for (const departure of [`departure||'{"status":"accepted","permissions":{"access":"viewer"}}'`, `departure||'{"status":"invited"}'`])
      assert.throws(() => exec(`INSERT INTO public.trip_return_invitations SELECT trip_id,traveler_id,invited_at+interval '1 day',host_id,sha256('x'),${departure} FROM public.trip_return_invitations WHERE trip_id='${t.trip}' AND departure->>'status'='left'`), /departure_check/, departure);
    // What 4328 lets in stays let in: the check only became wider.
    const own = /CHECK\((departure[^,]*)\)/.exec(migration(4328))![1]!;
    assert.ok(LAYER.includes(`${own} OR (`), own);
  });

  it("an invitation nobody answered gives the record back when the trip is over, and only then", async () => {
    const waiting = record(), ended = record("viewer"), past = record(), gone = record(), busy = record();
    for (const t of [waiting, ended, past, gone, busy]) {
      if (t === gone) exec(`UPDATE public.trip_members SET status='left',permissions=NULL WHERE ${t.row}`);
      assert.equal(invite(t, "kernel"), true);
    }
    assert.equal(giveBack(), 0, "none of these trips is over");
    for (const t of [ended, gone, busy]) isOver(t);
    exec(`UPDATE public.trips SET end_date=current_date-3 WHERE id='${past.trip}'`);
    const other = await w.hold("SELECT 1 FROM public.trips WHERE id=$1 FOR UPDATE", [busy.trip]);
    const events = (t: Trip) => scalar(`SELECT version||'/'||(SELECT count(*) FROM public.trip_events WHERE trip_id='${t.trip}') FROM public.trips WHERE id='${t.trip}'`);
    const before = events(ended);
    assert.equal(giveBack(), 2);
    asBefore(ended); asBefore(past);
    assert.equal(events(ended), before, "nobody acted, so there is no event");
    assert.deepEqual([place(waiting), place(gone), place(busy)], ["invited/invited/-", "invited/invited/-", "invited/invited/-"]);
    await other.release();
    assert.deepEqual([giveBack(), giveBack()], [1, 0], "the trip that was in use comes with the next run");
    asBefore(busy);
    assert.equal(waits(ended), "0", "nobody declined");
  });

  it("the end of a trip is its own day, not the server's", () => {
    const t = record();
    assert.equal(invite(t, "kernel"), true);
    const zone = (z: string) => scalar(`SELECT (clock_timestamp() AT TIME ZONE '${z}')::date::text`)!;
    const [east, west] = ["Pacific/Kiritimati", "Pacific/Pago_Pago"];
    assert.notEqual(zone(east), zone(west), "fixture check: 25 hours apart");
    exec(`UPDATE public.trips SET end_date='${zone(west)}',timezone='${west}' WHERE id='${t.trip}'`);
    assert.equal(giveBack(), 0, "still its last day there");
    exec(`UPDATE public.trips SET timezone='${east}' WHERE id='${t.trip}'`);
    assert.equal(giveBack(), 1);
    asBefore(t);
  });

  it("the invite link somebody once came by may be gone when the record returns", () => {
    const t = record(), link = randomUUID();
    exec(`INSERT INTO public.trip_invite_links(id,trip_id,token,created_by) VALUES ('${link}','${t.trip}','${link}','${t.host}');
      UPDATE public.trip_members SET invite_link_id='${link}' WHERE ${t.row}`);
    assert.equal(invite(t, "legacy"), true);
    exec(`DELETE FROM public.trip_invite_links WHERE id='${link}'`);
    assert.equal(send(reply(t, "decline"), "legacy").ok, true);
    asBefore(t); // t.kept was read before the link was set, so this says: no link, everything else as it was
  });

  for (const with4443 of [false, true]) it(`the chat ${with4443 ? "with 4443 opens for the acceptance only" : "of 4329 stays closed for somebody who was removed"}`, async () => {
    if (with4443) await w.root.all(CHAT);
    protect(true);
    try {
      const declined = record(), accepted = record(), over = record();
      for (const t of [declined, accepted, over]) assert.equal(invite(t, "kernel"), true);
      assert.equal(send(reply(declined, "decline"), "kernel").ok, true);
      isOver(over); assert.equal(giveBack(), 1);
      assert.equal(send(reply(accepted, "accept"), "kernel").ok, true);
      assert.deepEqual([chatOpen(declined), chatOpen(over), chatOpen(accepted)], [false, false, with4443]);
      protect(true); // turning the protection on again opens the chats that waited: not for a record
      assert.deepEqual([chatOpen(declined), chatOpen(over)], [false, false]);
      if (with4443) assert.equal(scalar(`SELECT visible_from_at>=(SELECT created_at FROM public.trip_members WHERE ${accepted.row}) FROM public.message_thread_members WHERE user_id='${accepted.guest}'`), "t", "from the acceptance on");
    } finally { protect(false); if (with4443) await w.root.all(CHAT_UNDO); }
  });

  it("goes in before or after the member limit draft, and comes off before 4328", async () => {
    asService("SELECT count(public.trip_close_return_invite(trip_id,user_id)) FROM public.trip_members WHERE role='invited' AND status='invited'"); // what earlier cases left open
    await refused(rollback(4328), /Roll back 4427 before 4328/);
    await w.root.all(LIMIT);
    const t = record();
    exec(`UPDATE public.trips SET max_members=2 WHERE id='${t.trip}'`);
    assert.equal(invite(t, "kernel"), true);
    issue(t.trip, "ADD_PARTICIPANT", t.host, { user_id: seedUser("record_other"), role: "member" });
    assert.equal(send(reply(t, "decline"), "kernel").ok, true);
    asBefore(t);

    // An open invitation of a record stops the rollback; the others do not.
    const open = record();
    assert.equal(invite(open, "kernel"), true);
    await refused(UNDO, /has an invitation that is not answered/);
    assert.equal(asService(`SELECT public.trip_close_return_invite('${open.trip}','${open.guest}')`), "t");
    asBefore(open);
    await w.root.all(UNDO);
    assert.equal(invite(open, "kernel"), false, "as before the file");
    await refused(UNDO, /not the 4427 one/);
    await w.root.all(LAYER);
    await w.root.all(LIMIT_UNDO);
    await w.root.all(UNDO);
    // The chat rules of 4329 read what 4328 records, so that file goes back in between.
    await refused(rollback(4328), /Roll back 4440 before 4328/);
    for (const sql of [noticesOff(), rollback(4440), rollback(4442)]) await w.root.all(sql);
    await refused(rollback(4328), /Roll back 4329 before 4328/);
    await w.root.all(chatsOff());
    await w.root.all(rollback(4329).replace(/COMMIT;\s*$/, "") + rollback(4328).replace(/^BEGIN;$/m, "").replace(/COMMIT;\s*$/, "ROLLBACK;"));
    for (const n of [4329, 4440, 4441, 4442]) await w.root.all(migration(n));
  });

  it("the rollback leaves the catalog as it was, apart from the wider check on the history", async () => {
    const prior = await w.root.one<any>(CATALOG);
    await w.root.all(LAYER);
    await w.root.all(UNDO);
    assert.deepEqual(await w.root.one(CATALOG), prior);
    assert.match(prior.checks.trip_return_invitations_departure_check, /retained_record_only/);
  });
});
