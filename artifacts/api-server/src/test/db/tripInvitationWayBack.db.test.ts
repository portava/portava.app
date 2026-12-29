/**
 * The way back of docs/qualification/trip-invitations/README.md, carried out file by file in the order that the page
 * gives, on a copy of a database with every update. Then its step 3 is carried out again as it stands there. Nothing is
 * run here that the page does not name.
 *
 * Asked are the order, the text of the functions, the place of somebody who had left a trip, what somebody who came
 * back in between sees of the trip chat, and whether a co-host and a viewer are in it again. What two servers do in
 * between is rehearse.mjs beside the page.
 */
import { it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { command, exec, HAVE_DB, jsonLiteral, kernel, rows, scalar, seedUser } from "./localDb.ts";
import { migration, rollback, script } from "./proposalFixtures.ts";
import { onOwnCopy } from "./tripInviteCopy.ts";

const page = readFileSync(new URL("../../../../../docs/qualification/trip-invitations/README.md", import.meta.url), "utf8");
/** The files and scripts that a passage of the page names, in its order. */
const named = (text: string): (string | number)[] => [...text.matchAll(/`(2026-[\w-]+)\.sql`|\b(4\d{3})\b/g)].map(([, name, n]) => name ?? Number(n));
const steps = page.split("## The steps\n")[1]?.split("The way back:") ?? [];
const forward = named(/^3\. [^]*?(?=^4\. )/m.exec(steps[0] ?? "")?.[0] ?? "");
const back = [...(steps[1]?.split("Each file is one transaction.")[0] ?? "").matchAll(/^\d\. (?:The rollback files? of [\d, and]+\.|`2026-[\w-]+\.sql`)/gm)].flatMap(([step]) => named(step));

it("the rehearsal beside the page takes the same files in the same order", () => {
  const code = readFileSync(new URL("../../../../../docs/qualification/trip-invitations/rehearse.mjs", import.meta.url), "utf8");
  const files = forward.filter((step) => typeof step === "number");
  assert.ok(files.length >= 13, files.join(", "));
  assert.deepEqual(named(/^const FILES = .*$/m.exec(code)![0]), files);
  // The way back in it: each loop over `back`, the script between them and the last file by itself.
  const taken = [...code.matchAll(/^ +(?:for \(const n of (\[[\d, ]+\])\) back\(n\);|exec\(script\("(2026-[\w-]+)"\)\);|back\((\d{4})\);)$/gm)];
  assert.deepEqual(taken.flatMap(([, list, name, n]) => list ? named(list) : [name ?? Number(n)]), back);
});

it("the page and the script say on which switch the older server keeps to the start of a chat", () => {
  const places = { "step 7": /^7\. [^]*?(?=^8\. )/m.exec(steps[1] ?? "")?.[0], "Still open": page.split("## Still open\n")[1],
    script: script("2026-12-29-4329-return-to-previous-server") };
  for (const [name, text] of Object.entries(places))
    assert.match((text ?? "").replace(/^--|`/gm, "").replace(/\s+/g, " "), /older server keeps to a start only while telegraph_history_bound_enabled is on/, name);
});

const done = (r: { ok?: boolean }) => assert.equal(r.ok, true, JSON.stringify(r));
/** A trip of its own and what its host and travelers do on it. */
function newTrip() {
  const host = seedUser("way_host"), trip = randomUUID(), at = (who: string) => `trip_id='${trip}' AND user_id='${who}'`;
  const issue = (type: string, actor: string, payload: object) => command({ trip_id: trip, actor_user_id: actor, type, payload });
  const invitation = (who: string) => rows(`SELECT '${host}' AS host,created_at,status FROM public.trip_members WHERE ${at(who)}`)[0]!;
  done(kernel(issue("CREATE_TRIP", host, { title: "Way back", destination_city: "Porto", visibility: "private" })));
  return {
    host, trip,
    /** An ordinary invitation and its acceptance. */
    joins(who: string) {
      done(kernel(issue("INVITE_PARTICIPANT", host, { user_id: who })));
      done(kernel(issue("ACCEPT_INVITE", who, { invitation: invitation(who) })));
    },
    leaves: (who: string) => done(JSON.parse(scalar(`SELECT public.trip_apply_departure(trip_id,user_id,created_at) FROM public.trip_members WHERE ${at(who)}`)!)),
    removes: (who: string) => done(kernel(issue("REMOVE_PARTICIPANT", host, { user_id: who }))),
    becomes: (who: string, role: "co_host" | "viewer") => done(kernel(issue("SET_PARTICIPANT_ROLE", host, { user_id: who, role }))),
    /** The return invitation that somebody who left gets, and the answer to it. */
    returns(who: string, answer: "ACCEPT_INVITE" | "DECLINE_INVITE") {
      done(kernel(issue("INVITE_PARTICIPANT", host, { user_id: who, departure: rows(`SELECT role,created_at,permissions_version FROM public.trip_members WHERE ${at(who)}`)[0] })));
      const reply = issue(answer, who, { invitation: { ...invitation(who), reviewed: true, revision: "c".repeat(64) } });
      done(JSON.parse(scalar(`SET ROLE service_role; SELECT public.trip_invitation_response_once(${jsonLiteral(reply)},true)`)!));
    },
    row: (who: string) => rows(`SELECT m.*,EXISTS (SELECT FROM public.plan_editors e WHERE e.trip_id=m.trip_id AND e.user_id=m.user_id) AS may_edit FROM public.trip_members m WHERE ${at(who)}`),
  };
}

/** Ben may edit the plan, and leaves the trip as the server does it. */
function departed() {
  const t = newTrip(), ben = seedUser("way_ben");
  t.joins(ben);
  exec(`INSERT INTO public.plan_editors(trip_id,user_id) VALUES ('${t.trip}','${ben}') ON CONFLICT DO NOTHING`);
  t.leaves(ben);
  return { left: () => t.row(ben) };
}

/**
 * One trip chat. Ben left and declined the way back. Cleo, Dan and Eve left and came back, so their chat has a start.
 * Eve is a co-host since then. Finn is a viewer who was there all the time, and so is Gwen. Hugo, a co-host, closed the chat.
 */
function chatInBetween() {
  const t = newTrip(), thread = randomUUID(), names = ["ben", "cleo", "dan", "eve", "finn", "gwen", "hugo"] as const;
  const people = Object.fromEntries(names.map((name) => [name, seedUser(`way_${name}`)])) as Record<(typeof names)[number], string>;
  const { ben, cleo, dan, eve, finn, gwen, hugo } = people;
  const says = (body: string) => exec(`INSERT INTO public.messages(thread_id,sender_id,body) VALUES ('${thread}','${t.host}','${body}')`);
  const closes = (who: string) => exec(`UPDATE public.message_thread_members SET left_at=now() WHERE thread_id='${thread}' AND user_id='${who}'`);
  /** Today's server gives a seat to whoever is on the trip and has none yet, whatever their role. */
  const seat = (who: string, role = "member") => exec(`INSERT INTO public.message_thread_members(thread_id,user_id,role) VALUES ('${thread}','${who}','${role}')`);
  for (const who of Object.values(people)) t.joins(who);
  for (const who of [ben, cleo, dan, eve]) t.leaves(who);
  t.becomes(finn, "viewer"); t.becomes(gwen, "viewer"); t.becomes(hugo, "co_host");
  exec(`INSERT INTO public.message_threads(id,thread_type,trip_id,title,status) VALUES ('${thread}','trip','${t.trip}','Way back','active')`);
  seat(t.host, "admin");
  for (const who of [finn, gwen, hugo]) seat(who);
  says("While they were away");
  t.returns(ben, "DECLINE_INVITE");
  for (const who of [cleo, dan, eve]) { t.returns(who, "ACCEPT_INVITE"); seat(who); }
  t.becomes(eve, "co_host");
  closes(hugo);
  says("While Ben was away");
  /**
   * Both older servers write the organizer and the members in one statement, with these columns, whenever somebody opens
   * the chat or joins. Then they close the seat of everybody else, and to them a co-host and a viewer are such.
   */
  const olderSync = () => exec(`INSERT INTO public.message_thread_members(thread_id,user_id,role,joined_at,left_at)
    SELECT '${thread}',user_id,CASE role WHEN 'owner' THEN 'admin' ELSE 'member' END,now(),NULL FROM public.trip_members
     WHERE trip_id='${t.trip}' AND role IN ('owner','member') AND status='accepted'
    ON CONFLICT (thread_id,user_id) DO UPDATE SET role=excluded.role,joined_at=excluded.joined_at,left_at=excluded.left_at;
    UPDATE public.message_thread_members SET left_at=now() WHERE thread_id='${thread}' AND left_at IS NULL AND user_id NOT IN
     (SELECT user_id FROM public.trip_members WHERE trip_id='${t.trip}' AND role IN ('owner','member') AND status='accepted')`);
  /** What the app shows, bounded by a start or by none. */
  const shown = (who: string, start: string) => rows<{ body: string }>(`SELECT m.body FROM public.messages m JOIN public.message_thread_members c ON c.thread_id=m.thread_id AND c.user_id='${who}'
    WHERE m.thread_id='${thread}' AND c.left_at IS NULL AND (${start} IS NULL OR m.created_at>=${start}) ORDER BY m.created_at`).map((m) => m.body);
  const all = (start: string) => () => Object.fromEntries(names.map((name) => [name, shown(people[name], start)]));
  return {
    /**
     * Ben comes back by an ordinary invitation, Cleo closes the chat herself, and the host removes Dan and Gwen and takes
     * them in again. Gwen is a viewer again before that server writes a seat for her.
     */
    onTheOlderServer() {
      t.joins(ben); olderSync();
      says("Ben is back");
      closes(cleo);
      t.removes(dan); t.removes(gwen);
      says("While Cleo and Dan were out");
      t.joins(dan); t.joins(gwen); t.becomes(gwen, "viewer");
      assert.doesNotThrow(olderSync, "the older server can still open the chat of this trip");
      says("Everybody is back");
      olderSync(); // somebody opens the chat once more, which sets joined_at to now for everybody
      says("The last one");
    },
    /** Today's server always keeps to this start. */
    sees: all("c.trip_return_from_at"),
    /** Every server keeps to this one while telegraph_history_bound_enabled is on. */
    seesProtected: all("c.visible_from_at"),
    /** The older servers do not know the first start, so while the switch is off they keep to none. */
    seesUnprotectedOnTheOlderServer: all("NULL::timestamptz"),
  };
}

it("every step of the way back runs at its place, and step 3 puts the functions and the people back", { skip: !HAVE_DB }, () => onOwnCopy("trip_way_back", async () => {
  assert.ok(back.length >= 12 && back.at(-1) === 4325, back.join(", "));
  // Chats and returns of other suites. On the page the servers settle them first.
  exec("DELETE FROM public.message_threads WHERE thread_type='trip'; UPDATE public.feature_flags SET enabled=false WHERE flag='telegraph_history_bound_enabled';");
  const ben = departed(), leftRow = ben.left(), chat = chatInBetween();
  assert.deepEqual(leftRow.map((r) => [r.role, r.status, r.may_edit]), [["member", "left", true]]);
  exec("DELETE FROM public.trip_departure_notices;"); // on the page the worker sends them first
  const functions = () => rows<{ name: string; text: string }>("SELECT p.oid::regprocedure::text AS name, md5(p.prosrc) AS text FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND p.prokind='f' ORDER BY 1");
  const triggers = () => rows("SELECT tgname,tgenabled FROM pg_trigger WHERE tgrelid='public.message_thread_members'::regclass AND NOT tgisinternal ORDER BY 1");
  const installed = functions(), guarded = triggers();
  const run = (way: (string | number)[], file: (n: number) => string) => {
    for (const step of way) {
      try { exec(typeof step === "number" ? file(step) : script(step)); }
      catch (error) { assert.fail(`${step} does not run at its place in ${way.join(", ")}: ${(error as Error).message.split("\n--- script ---")[0]}`); }
    }
  };
  assert.throws(() => exec(script("2026-12-29-4329-return-to-previous-server")), /Roll back 4329 first/);
  run(back, rollback);
  assert.notDeepEqual(functions(), installed);
  assert.deepEqual(ben.left(), [], "to an older server the departed row would be a traveler");
  chat.onTheOlderServer();
  const reopened = ["Everybody is back", "The last one"], sinceBen = ["Ben is back", "While Cleo and Dan were out", ...reopened];
  const everything = ["While they were away", "While Ben was away", ...sinceBen], out = { eve: [], finn: [], gwen: [], hugo: [] };
  const since = { ben: sinceBen, cleo: reopened, dan: reopened };
  assert.deepEqual(chat.sees(), { ...since, ben: everything, ...out }, "CONTROL: the older server gives Ben's chat no start, and has no co-host or viewer in the chat");
  assert.deepEqual(chat.seesProtected(), { ...since, ...out });
  assert.deepEqual(chat.seesUnprotectedOnTheOlderServer(), { ben: everything, cleo: everything, dan: everything, ...out }, "CONTROL: with the switch off that server shows a returned traveler everything");
  run(forward, migration);
  assert.deepEqual(functions(), installed);
  assert.deepEqual(triggers(), guarded, "every rule on a seat in a chat is there and in force");
  assert.deepEqual(ben.left(), leftRow, "whoever had left is back at their place, with the right to edit the plan");
  // Eve and Finn had a seat until the older server closed it. Hugo had closed the chat himself, and Gwen was off the trip.
  const now = { ...since, eve: everything.slice(1), finn: everything, gwen: [], hugo: [] };
  assert.deepEqual(chat.sees(), now, "whoever came back in between sees everything since then, and nothing written while they were away; a co-host and a viewer see what they saw before, and everything since");
  assert.deepEqual(chat.seesProtected(), now, "the same while the history protection is on");
  assert.equal(scalar("SELECT to_regclass('public.trip_left_members') IS NULL AND to_regclass('public.trip_chat_open_seats') IS NULL"), "t");
}));
