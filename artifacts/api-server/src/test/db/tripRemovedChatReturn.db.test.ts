/**
 * D17-2: a traveler the host removed and invited back gets the trip chat back, from the new acceptance on (4443, on top of
 * 4329). This suite takes 4443 off in a throwaway clone, where the control removes and accepts with 4329 alone and must
 * see the chat stay closed, and installs it again. The offline cases prove the pins and the restored text.
 */
import { after, afterEach, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { HAVE_DB, asUser, command, exec, jsonLiteral, kernel, scalar, seedUser } from "./localDb.ts";
import { bookingOwnerWorld, type World } from "./bookingOwnerWorld.ts";
import { bodyOf, chatsOff, md5, migration, noticesOff, orderOf, rollback } from "./proposalFixtures.ts";

const LAYER = migration(4443), UNDO = rollback(4443);
const RECOVERY = migration(4442), LEAVE = migration(4440);
/** guard_trip_chat_access as 4443 leaves it: a seat for everybody on the trip (tripChatEveryRole.db.test.ts). */
const SEATS = "a78c5fe83bc52474688aed044f64067e";
const INSTALLED = "SELECT to_regprocedure('public.resume_trip_chat_after_removal()') IS NOT NULL";
const CATALOG = `SELECT jsonb_build_object(
  'functions',(SELECT jsonb_object_agg(proname,md5(prosrc)||coalesce(proacl::text,'')) FROM pg_proc WHERE pronamespace='public'::regnamespace
     AND proname IN ('guard_trip_chat_access','resume_trip_chat_after_acceptance','trip_members_end_thread_membership')),
  'triggers',(SELECT jsonb_agg(pg_get_triggerdef(oid)||tgenabled::text ORDER BY tgname) FROM pg_trigger WHERE NOT tgisinternal
     AND tgrelid IN ('public.feature_flags'::regclass,'public.message_thread_members'::regclass,'public.trip_members'::regclass))) v`;
type Mode = "kernel" | "legacy";
type Trip = { host: string; guest: string; trip: string; thread: string; row: string; chat: string };

const replaced = (sql: string, a: string, b: string) => {
  const m = new RegExp(`needle text:=\\$${a}\\$([\\s\\S]*?)\\$${a}\\$;\\s*replacement text:=\\$${b}\\$([\\s\\S]*?)\\$${b}\\$;`).exec(sql)!;
  return [m[1]!, m[2]!];
};
it("every pin is the md5 of the text it stands for", () => {
  const f4329 = migration(4329);
  for (const fn of ["guard_trip_chat_access", "resume_trip_chat_after_acceptance"]) assert.ok(LAYER.includes(`'${md5(bodyOf(f4329, fn))}'`), fn);
  for (const fn of ["resume_trip_chat_after_removal", "resume_removed_trip_chats_after_protection"]) assert.ok(UNDO.includes(`'${md5(bodyOf(LAYER, fn))}'`), fn);
  const window = /FUNCTION authz\.trip_chat_return_visible[\s\S]*?AS \$window\$([\s\S]*?)\$window\$/;
  assert.ok(LAYER.includes(`('${md5(window.exec(f4329)![1]!)}','${md5(window.exec(LAYER)![1]!)}')`), "installs on the 4329 text and again on its own");
  // The departure trigger is 3763 with the two edits of 4329, then this one.
  let body = bodyOf(migration(3763), "trip_members_end_thread_membership");
  const [was, then] = replaced(f4329, "old", "new"), [now, next] = replaced(LAYER, "old", "new");
  body = body.replace(was!, () => then!);
  assert.ok(LAYER.includes(`IS DISTINCT FROM '${md5(body)}'`));
  assert.equal(body.split(now!).length, 2);
  const changed = body.replace(now!, () => next!);
  assert.ok(LAYER.includes(`IS DISTINCT FROM '${md5(changed)}'`) && UNDO.includes(`IS DISTINCT FROM '${md5(changed)}'`));
  assert.deepEqual(replaced(UNDO, "new", "old"), [next, now], "the rollback puts the 4329 text back");
  assert.ok(UNDO.includes(`IS DISTINCT FROM '${md5(body)}'`));
  // The guard is the one of 4329 with one condition changed. 4442 installs on either.
  const guard = bodyOf(f4329, "guard_trip_chat_access"), [narrow, wide] = replaced(LAYER, "was", "now");
  assert.equal(guard.split(narrow!).length, 2);
  const widened = md5(guard.replace(narrow!, () => wide!));
  assert.equal(widened, SEATS);
  for (const text of [LAYER, UNDO]) assert.ok(text.includes(`IS DISTINCT FROM '${widened}'`) && text.includes(`IS DISTINCT FROM '${md5(guard)}'`));
  assert.deepEqual(replaced(UNDO, "now", "was"), [wide, narrow], "the rollback puts the 4329 guard back");
  assert.ok(RECOVERY.includes(`NOT IN ('${md5(guard)}','${widened}')`));
});

describe("4443: the trip chat of a traveler who was removed and came back", { skip: !HAVE_DB }, () => {
  let w: World;
  // Without 4443, 4442, 4441 and 4440, which come off before 4329. One case below installs 4440 and 4442 again.
  before(async () => { w = await bookingOwnerWorld("removed_chat"); for (const sql of [noticesOff(), rollback(4440), rollback(4442), UNDO]) await w.root.all(sql); });
  afterEach(async () => { await w?.sweep(); });
  after(async () => { await w?.close(); });

  const refused = async (sql: string, why: RegExp) => { await assert.rejects(w.root.all(sql), why); await w.root.all("ROLLBACK"); };
  const protect = (on: boolean) => exec(`SET ROLE service_role; INSERT INTO public.feature_flags(flag,enabled) VALUES ('telegraph_history_bound_enabled',${on})
    ON CONFLICT(flag) DO UPDATE SET enabled=excluded.enabled`);
  const issue = (trip: string, type: string, actor: string, payload: object) => {
    const answer = kernel(command({ trip_id: trip, actor_user_id: actor, type, payload }));
    assert.equal(answer.ok, true, JSON.stringify(answer));
  };
  /** A guest with a muted trip chat, and one message of the host before anything happens. */
  function crew() {
    const host = seedUser("removed_host"), guest = seedUser("removed_guest"), trip = randomUUID(), thread = randomUUID();
    issue(trip, "CREATE_TRIP", host, { title: "Removed", destination_city: "Porto", visibility: "private" });
    const t = { host, guest, trip, thread, row: `trip_id='${trip}' AND user_id='${guest}'`, chat: `thread_id='${thread}' AND user_id='${guest}'` };
    invite(t); accept(t, "kernel");
    exec(`INSERT INTO public.message_threads(id,thread_type,trip_id,title,status) VALUES ('${thread}','trip','${trip}','Removed','active');
      INSERT INTO public.message_thread_members(thread_id,user_id,role,notification_level) VALUES ('${thread}','${guest}','member','muted')`);
    return { ...t, earlier: say(t) };
  }
  const say = (t: Pick<Trip, "thread" | "host">): string => { const id = randomUUID(); exec(`INSERT INTO public.messages(id,thread_id,sender_id,body) VALUES ('${id}','${t.thread}','${t.host}','Hello')`); return id; };
  const invite = (t: Pick<Trip, "trip" | "host" | "guest">, departure?: object) => issue(t.trip, "INVITE_PARTICIPANT", t.host, { user_id: t.guest, ...(departure ? { departure } : {}) });
  const invitation = (t: Pick<Trip, "host" | "row">) => JSON.parse(scalar(`SELECT json_build_object('host','${t.host}','created_at',created_at,'status',status) FROM public.trip_members WHERE ${t.row}`)!);
  const answer = (t: Pick<Trip, "trip" | "guest" | "host" | "row">) => command({ trip_id: t.trip, actor_user_id: t.guest, type: "ACCEPT_INVITE", payload: { invitation: { ...invitation(t), reviewed: true, revision: "c".repeat(64) } } });
  const accept = (t: Pick<Trip, "trip" | "guest" | "host" | "row">, mode: Mode) =>
    assert.equal(JSON.parse(scalar(`SET ROLE service_role; SELECT public.trip_invitation_response_once(${jsonLiteral(answer(t))},${mode === "kernel"})`)!).ok, true);
  const remove = (t: Trip, mode: Mode) => mode === "kernel" ? issue(t.trip, "REMOVE_PARTICIPANT", t.host, { user_id: t.guest })
    : exec(`SET ROLE service_role; DELETE FROM public.trip_members WHERE ${t.row}`);
  /** The traveler ends the place themself, and the organizer sends the reviewed return invitation. */
  const depart = (t: Trip) => exec(`UPDATE public.trip_members SET status='left',permissions_version=permissions_version+1 WHERE ${t.row}`);
  const inviteAgain = (t: Trip) => invite(t, JSON.parse(scalar(`SELECT jsonb_build_object('role',role,'created_at',created_at,'permissions_version',permissions_version) FROM public.trip_members WHERE ${t.row}`)!));
  const seat = (t: Trip) => scalar(`SELECT to_jsonb(m)::text FROM public.message_thread_members m WHERE ${t.chat}`);
  const open = (t: Trip) => scalar(`SELECT left_at IS NULL FROM public.message_thread_members WHERE ${t.chat}`) === "t";
  const marked = (t: Trip) => scalar(`SELECT coalesce(trip_access_ended_at=left_at,false) FROM public.message_thread_members WHERE ${t.chat}`) === "t";
  /** An open interval of its own, with the choices the traveler had made. */
  const fresh = (t: Trip) => assert.equal(scalar(`SELECT left_at IS NULL AND trip_access_ended_at IS NULL AND trip_return_from_at IS NOT NULL AND visible_from_at=trip_return_from_at
    AND joined_at=trip_return_from_at AND role::text='member' AND notification_level='muted' FROM public.message_thread_members WHERE ${t.chat}`), "t");
  /** What the 4329 policy lets the traveler read directly, for a message or for the start of the new interval. */
  const reads = (t: Trip, id?: string) => {
    const at = scalar(id ? `SELECT created_at::text FROM public.messages WHERE id='${id}'` : `SELECT visible_from_at::text FROM public.message_thread_members WHERE ${t.chat}`);
    return asUser(t.guest, `SELECT authz.trip_chat_return_visible('${t.thread}','${at}'::timestamptz)::text`).at(-1);
  };

  for (const mode of ["kernel", "legacy"] as const) it(`CONTROL (${mode}): with 4329 alone the chat of a removed traveler stays closed`, () => {
    protect(true);
    const t = crew();
    remove(t, mode); invite(t); accept(t, mode);
    assert.deepEqual([open(t), marked(t)], [false, false]);
    protect(true);
    assert.equal(open(t), false);
  });

  it("installs once, changes one condition of the 4329 guard, keeps the acceptance as it is, and is closed to clients", async () => {
    const prior = await w.root.one<any>(CATALOG);
    await w.root.all("BEGIN; ALTER FUNCTION public.guard_trip_chat_access() RENAME TO guard_trip_chat_access_other");
    await refused(LAYER.replace(/^BEGIN;$/m, ""), /not the 4329 bodies/);
    assert.deepEqual(await w.root.one(CATALOG), prior);
    await w.root.all(LAYER);
    const next = await w.root.one<any>(CATALOG);
    assert.equal(next.functions.resume_trip_chat_after_acceptance, prior.functions.resume_trip_chat_after_acceptance);
    const was: string = prior.functions.guard_trip_chat_access;
    assert.equal(next.functions.guard_trip_chat_access, SEATS + was.slice(32), "the reviewed body, with the grants it had");
    await w.root.all(UNDO);
    assert.deepEqual(await w.root.one(CATALOG), prior, "and undone it is as it was");
    await w.root.all(LAYER);
    assert.equal(next.triggers.length, prior.triggers.length + 2);
    for (const fn of ["resume_trip_chat_after_removal", "resume_removed_trip_chats_after_protection"]) for (const role of ["anon", "authenticated"])
      assert.equal(await w.root.one("SELECT has_function_privilege($1::name,$2::regprocedure,'EXECUTE')", [role, `public.${fn}()`]), false);
    await refused(LAYER, /already installed/);
    assert.deepEqual(await w.root.one(CATALOG), next);
  });

  for (const mode of ["kernel", "legacy"] as const) it(`${mode}: the chat opens with the acceptance, from that moment on, and keeps mute`, () => {
    protect(true);
    const t = crew();
    remove(t, mode);
    assert.deepEqual([open(t), marked(t)], [false, true]);
    const away = say(t);
    invite(t);
    assert.equal(open(t), false, "an invitation opens nothing");
    accept(t, mode);
    fresh(t);
    assert.deepEqual([reads(t, t.earlier), reads(t, away), reads(t)], ["false", "false", "true"]);
    protect(false);
    assert.deepEqual([reads(t, away), scalar(`SELECT trip_return_from_at IS NOT NULL FROM public.message_thread_members WHERE ${t.chat}`)], ["false", "t"], "the start outlives the switch");
  });

  it("a chat the traveler left on purpose stays closed, before or after the removal", () => {
    protect(true);
    const first = crew(), later = crew();
    const exit = (t: Trip) => exec(`SET ROLE service_role; UPDATE public.message_thread_members SET left_at=clock_timestamp(),trip_access_ended_at=NULL WHERE ${t.chat}`);
    exit(first);
    const was = seat(first);
    for (const t of [first, later]) remove(t, "kernel");
    exit(later);
    assert.equal(marked(later), false);
    for (const t of [first, later]) { invite(t); accept(t, "kernel"); }
    protect(true);
    assert.deepEqual([open(first), open(later), seat(first)], [false, false, was]);
  });

  it("a voluntary departure still returns through 4329 alone, and nothing else opens it", () => {
    protect(true);
    const t = crew(), u = crew();
    for (const x of [t, u]) depart(x);
    inviteAgain(t); accept(t, "kernel");
    fresh(t);
    exec(`UPDATE public.trip_members SET status='accepted' WHERE ${u.row}`);
    protect(true);
    assert.equal(open(u), false, "no return invitation, no new membership");
  });

  it("left, returned, then removed and invited the ordinary way: a new and later start, although an old return invitation exists", () => {
    protect(true);
    const t = crew();
    depart(t); inviteAgain(t); accept(t, "kernel");
    const start = () => scalar(`SELECT visible_from_at FROM public.message_thread_members WHERE ${t.chat}`)!, first = start();
    remove(t, "kernel"); invite(t); accept(t, "kernel");
    fresh(t);
    assert.ok(start() > first);
  });

  for (const when of ["at the acceptance", "only afterwards"] as const)
    it(`left, returned with the protection off, then removed and invited the ordinary way: it opens when the protection is on ${when}`, () => {
      protect(false);
      const t = crew();
      depart(t); inviteAgain(t); accept(t, "kernel");
      assert.deepEqual([open(t), marked(t)], [false, true], "fixture check: 4329 leaves it closed with the mark of the departure");
      remove(t, "kernel");
      if (when === "at the acceptance") protect(true);
      invite(t); accept(t, "kernel");
      assert.equal(open(t), when === "at the acceptance");
      protect(true);
      fresh(t);
    });

  it("a new row opens it too, but not a kept record, another crew role or a changed role", () => {
    protect(true);
    const add = (t: Trip, role: string, permissions = "{}") => exec(`INSERT INTO public.trip_members(trip_id,user_id,role,status,permissions) VALUES ('${t.trip}','${t.guest}','${role}','accepted','${permissions}')`);
    const made = [["member", "{}", true], ["member", '{"access":"retained_record_only"}', false], ["viewer", "{}", false], ["co_host", "{}", false]] as const;
    for (const [role, permissions, expected] of made) {
      const t = crew();
      remove(t, "kernel"); add(t, role, permissions);
      assert.equal(open(t), expected, `${role} ${permissions}`);
      if (role !== "viewer") continue;
      exec(`UPDATE public.trip_members SET role='member' WHERE ${t.row}`);
      assert.equal(open(t), false, "a role change is no new membership");
    }
  });

  it("accepted while the protection is off: it stays closed until the switch, opens once, and the start does not move", () => {
    protect(false);
    const t = crew(), gone = crew();
    for (const x of [t, gone]) { remove(x, "kernel"); invite(x); accept(x, "kernel"); assert.equal(open(x), false); }
    remove(gone, "kernel");
    protect(true);
    fresh(t);
    assert.equal(open(gone), false, "removed again before the switch");
    const was = seat(t);
    protect(true); protect(false); protect(true);
    assert.equal(seat(t), was);
  });

  const back = (t: Trip) => { exec(`UPDATE public.trip_members SET role='invited' WHERE ${t.row}`); exec(`UPDATE public.trip_members SET role='member' WHERE ${t.row}`); };

  it("turned back into an invitation and accepted again while the protection is off: the switch opens it, but not one that is still an invitation", () => {
    protect(false);
    const t = crew(), kept = crew(), waiting = crew();
    depart(kept); inviteAgain(kept); accept(kept, "kernel");
    for (const x of [t, kept]) { back(x); assert.equal(open(x), false); }
    back(waiting); exec(`UPDATE public.trip_members SET role='invited' WHERE ${waiting.row}`);
    const away = say(t);
    protect(true);
    for (const x of [t, kept]) fresh(x);
    assert.deepEqual([reads(t, t.earlier), reads(t, away), reads(t)], ["false", "false", "true"]);
    assert.equal(open(waiting), false);
    exec(`UPDATE public.trip_members SET role='member' WHERE ${waiting.row}`);
    fresh(waiting);
  });

  it("the switch opens it for somebody who became the organizer meanwhile, as the chat's admin", () => {
    protect(false);
    const t = crew(), again = crew(), ended = crew();
    for (const x of [t, ended]) { remove(x, "kernel"); invite(x); accept(x, "kernel"); }
    back(again);
    for (const x of [t, again]) exec(`UPDATE public.trip_members SET role=(CASE WHEN user_id='${x.guest}' THEN 'owner' ELSE 'member' END)::public.member_role WHERE trip_id='${x.trip}' AND user_id IN ('${x.guest}','${x.host}');
      UPDATE public.trips SET owner_id='${x.guest}' WHERE id='${x.trip}'`);
    protect(true);
    for (const x of [t, again]) assert.equal(scalar(`SELECT left_at IS NULL AND trip_access_ended_at IS NULL AND role::text='admin' AND joined_at=visible_from_at AND visible_from_at=trip_return_from_at FROM public.message_thread_members WHERE ${x.chat}`), "t");
    fresh(ended);
  });

  it("an earlier acceptance does not count for a later reviewed return: with the protection off, 4329 decides that one alone", async () => {
    protect(false);
    const t = crew();
    remove(t, "kernel"); invite(t); accept(t, "kernel");
    depart(t); inviteAgain(t); accept(t, "kernel");
    protect(true);
    assert.equal(open(t), false);
    // This is an accepted return waiting for 4329, not a removal. Check the
    // dedicated rollback guard here, without the order line that refuses first
    // while 4443 is installed, then end this seat before the rollback case below.
    await refused(rollback(4329).replace(orderOf(4329), ""), /a returned traveler still waits for the trip chat/);
    assert.equal(open(t), false);
    depart(t);
  });

  it("an acceptance still being saved while the protection is switched on: the documented repeat opens it", async () => {
    protect(false);
    const t = crew(), repeat = /^--\s+(UPDATE public\.feature_flags SET enabled=true [^\n]*;)$/m.exec(LAYER)![1]!;
    remove(t, "kernel"); invite(t);
    const reply = answer(t), traveler = await w.session();
    await traveler.all("BEGIN");
    assert.equal((await traveler.one<{ ok: boolean }>("SELECT public.trip_invitation_response_once($1::jsonb,true)", [JSON.stringify(reply)])).ok, true);
    exec(repeat);
    await traveler.all("COMMIT");
    assert.equal(open(t), false);
    exec(repeat);
    fresh(t);
  });

  it("a removal being saved wins over the switch", async () => {
    protect(false);
    const t = crew(), [host, admin] = [await w.session(), await w.session()];
    remove(t, "kernel"); invite(t); accept(t, "kernel");
    await host.all("BEGIN");
    await host.all("SELECT 1 FROM public.trips WHERE id=$1 FOR UPDATE", [t.trip]);
    await host.all("DELETE FROM public.trip_members WHERE trip_id=$1 AND user_id=$2", [t.trip, t.guest]);
    const on = admin.all("UPDATE public.feature_flags SET enabled=true WHERE flag='telegraph_history_bound_enabled'");
    await w.waitingOnLock(admin.pid);
    await host.all("COMMIT");
    await on;
    assert.equal(open(t), false);
  });

  it("a chat that cannot be opened refuses the acceptance as a whole, and a direct write still cannot open one", () => {
    protect(true);
    const t = crew();
    remove(t, "kernel"); invite(t);
    exec(`CREATE FUNCTION public.rehearsal_refuse() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.left_at IS NULL AND OLD.left_at IS NOT NULL THEN RAISE EXCEPTION 'rehearsal'; END IF; RETURN NEW; END $$;
      CREATE TRIGGER a_rehearsal_refuse BEFORE UPDATE ON public.message_thread_members FOR EACH ROW EXECUTE FUNCTION public.rehearsal_refuse()`);
    try { assert.throws(() => accept(t, "kernel")); } finally { exec("DROP TRIGGER a_rehearsal_refuse ON public.message_thread_members; DROP FUNCTION public.rehearsal_refuse()"); }
    assert.equal(scalar(`SELECT role::text FROM public.trip_members WHERE ${t.row}`), "invited");
    assert.throws(() => exec(`SET ROLE service_role; UPDATE public.message_thread_members SET left_at=NULL,trip_access_ended_at=NULL WHERE ${t.chat}`), /cannot be reversed/);
    accept(t, "kernel");
    fresh(t);
  });

  it("4329 cannot be undone before it; undone and installed again it keeps the open chats and opens those that waited", async () => {
    protect(true);
    const before = crew();
    remove(before, "kernel"); invite(before); accept(before, "kernel");
    const was = seat(before), full = await w.root.one<any>(CATALOG);
    for (const older of [rollback(4329), chatsOff()]) await refused(older, /Roll back 4443 before 4329/);
    assert.deepEqual(await w.root.one(CATALOG), full);
    const waiting = crew(), late = crew();
    remove(waiting, "kernel"); invite(waiting);
    await w.root.all(UNDO);
    assert.equal(await w.root.one(INSTALLED), false);
    await refused(UNDO, /not the 4443 one/);
    protect(false);
    accept(waiting, "kernel");
    await refused(rollback(4329), /removed and is back still waits for the trip chat/);
    protect(true);
    remove(late, "kernel"); invite(late); accept(late, "kernel");
    assert.deepEqual([open(waiting), open(late), seat(before)], [false, false, was]);
    await w.root.all(LAYER);
    assert.deepEqual([open(waiting), open(late), seat(before)], [true, false, was], "a removal made meanwhile has no mark");
  });

  it("with 4440 and 4442 installed too, each chat opens once and by its own rule", async () => {
    await w.root.all(LEAVE); await w.root.all(RECOVERY);
    protect(false);
    const own = crew(), taken = crew(), both = crew();
    const leave = (t: Trip) => issue(t.trip, "LEAVE_TRIP", t.guest, { created_at: JSON.parse(scalar(`SELECT to_json(created_at)::text FROM public.trip_members WHERE ${t.row}`)!) });
    for (const t of [own, both]) { leave(t); inviteAgain(t); accept(t, "kernel"); }
    for (const t of [taken, both]) { remove(t, "kernel"); invite(t); accept(t, "kernel"); }
    assert.deepEqual([own, taken, both].map(open), [false, false, false]);
    protect(true);
    for (const t of [own, taken, both]) fresh(t);
    const were = [own, taken, both].map(seat);
    protect(true);
    assert.deepEqual([own, taken, both].map(seat), were);
  });

  it("removed before their chat row was ever written: the return still starts at the new acceptance", () => {
    protect(true);
    for (const mode of ["kernel", "legacy"] as const) {
      const t = crew();
      exec(`DELETE FROM public.message_thread_members WHERE ${t.chat}`);
      remove(t, mode);
      assert.deepEqual([open(t), marked(t)], [false, true], mode);
      const away = say(t);
      invite(t); accept(t, mode);
      assert.deepEqual([open(t), reads(t, t.earlier), reads(t, away), reads(t)], [true, "false", "false", "true"], mode);
    }
    const t = crew();
    exec(`DELETE FROM public.message_thread_members WHERE ${t.chat}`);
    remove(t, "kernel"); invite(t);
    exec(`DELETE FROM public.message_thread_members WHERE ${t.chat}; DELETE FROM public.trip_members WHERE ${t.row}`);
    assert.equal(seat(t), null, "an invitation that is taken back was never a place in the crew");
  });

  it("deleting the trip or the account is not held up by that row, and leaves none", () => {
    const gone = crew(), closed = crew();
    for (const t of [gone, closed]) exec(`DELETE FROM public.message_thread_members WHERE ${t.chat}`);
    exec(`DELETE FROM auth.users WHERE id='${gone.guest}'`);
    exec(`DELETE FROM public.message_threads WHERE id='${closed.thread}'; DELETE FROM public.trip_members WHERE ${closed.row}`);
    for (const t of [gone, closed]) assert.equal(scalar(`SELECT count(*) FROM public.message_thread_members WHERE ${t.chat}`), "0");
  });

  it("returned by a reviewed invitation, turned back into an invitation, accepted: the chat opens again", () => {
    protect(true);
    const t = crew();
    depart(t); inviteAgain(t); accept(t, "kernel");
    exec(`UPDATE public.trip_members SET role='invited' WHERE ${t.row}`);
    assert.deepEqual([open(t), marked(t)], [false, true]);
    exec(`UPDATE public.trip_members SET role='member' WHERE ${t.row}`);
    fresh(t);
  });
});
