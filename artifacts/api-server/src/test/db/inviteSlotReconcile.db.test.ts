/**
 * Places on trip invite links that somebody took without joining (reconcile_invite_link_slots, 0111 and 4487), on copies of the
 * database this suite is given: one place and several, places that are used, a second run at the same time, and guests who join
 * or claim a place in the same moment. Sessions are held open with transactions; nothing waits for a clock.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import pg from "pg";
import { sweepStrandedSlots } from "../../lib/inviteSlotSweeper.js";
import { HAVE_DB, exec, psql, rows, scalar, seedUser } from "./localDb.js";
import { onOwnCopy } from "./tripInviteCopy.js";

const file = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const UP = file("../../migrations/4487_invite_places_freed.sql"), DOWN = file("../../../../../db/rollback/2026-12-29-4487-invite-places-freed-rollback.sql");
const EARLIER = "acf7d2ea31a9aadf7d52f3fe6e0f2aca";
const text = () => scalar("SELECT md5(prosrc) FROM pg_proc WHERE oid='public.reconcile_invite_link_slots(integer)'::regprocedure");
const run = (sql: string) => { const r = psql(sql); assert.equal(r.status, 0, r.stderr); };
const refused = (sql: string, why: RegExp) => { const r = psql(sql); assert.notEqual(r.status, 0); assert.match(r.stderr, why); };

const person = () => seedUser("inviteplace");
const FREE = "SELECT * FROM reconcile_invite_link_slots(5)";
function newTrip(): string {
  const id = randomUUID();
  exec(`INSERT INTO trips(id,owner_id,title,destination_city,status) VALUES('${id}','${person()}','Shared','Lisbon','planning')`);
  return id;
}
/** A link for `max` people, on which `taken` people took a place `ago`. */
function newLink(trip: string, max: number, taken: string[], ago = "1 hour"): string {
  const id = randomUUID();
  exec(`INSERT INTO trip_invite_links(id,trip_id,token,created_by,max_uses,use_count) SELECT '${id}',id,'${id}',owner_id,${max},${taken.length} FROM trips WHERE id='${trip}'`);
  for (const who of taken) exec(`INSERT INTO trip_invite_link_attempts(link_id,user_id,claimed_at) VALUES('${id}','${who}',now()-interval '${ago}')`);
  return id;
}
const join = (trip: string, who: string, link: string) => `INSERT INTO trip_members(trip_id,user_id,role,status,joined_at,invite_link_id) VALUES('${trip}','${who}','member','accepted',now(),'${link}')`;
const claim = (link: string, who: string) => `SELECT claim_invite_link_slot_for_user('${link}','${who}') AS said`;
/** The uses that are counted, and who still has an attempt. */
const state = (link: string) => [Number(scalar(`SELECT use_count FROM trip_invite_links WHERE id='${link}'`)),
  exec(`SELECT user_id FROM trip_invite_link_attempts WHERE link_id='${link}' ORDER BY user_id`)];
/** One run, which fails when it has to wait for somebody. */
const freed = () => exec("SET lock_timeout='1s'; SELECT link_id||' '||user_id FROM reconcile_invite_link_slots(5)").sort();

/** A copy with 4487, and sessions beside this one. */
const withPlaces = (label: string, work: (open: () => Promise<pg.Client>) => Promise<void>) => onOwnCopy(label, async (url) => {
  if (text() === EARLIER) run(UP);
  const clients: pg.Client[] = [];
  try {
    await work(async () => { const c = new pg.Client({ connectionString: url }); clients.push(c); await c.connect(); await c.query("SET lock_timeout='5s'"); return c; });
  } finally { for (const c of clients) await c.end(); }
});

describe("places on invite links that nobody uses", { skip: !HAVE_DB && "requires a disposable schema from scripts/local-db" }, () => {
  it("a stranded place is free again, and the next guest gets it", () => withPlaces("invite_place_one", async (open) => {
    const trip = newTrip(), [gone, next] = [person(), person()], link = newLink(trip, 1, [gone]), db = await open();
    assert.equal(scalar(claim(link, next)), "limit_reached");
    const { rows: [row, ...more] } = await db.query(`SELECT f.*, CASE WHEN claimed_at BETWEEN now()-interval '61 minutes' AND now()-interval '1 hour' THEN 'an hour ago' END AS claimed FROM (${FREE}) f`);
    assert.deepEqual([row.link_id, row.user_id, row.trip_id, row.claimed, more.length], [link, gone, trip, "an hour ago", 0]);
    assert.deepEqual(state(link), [0, []]);
    assert.equal(scalar(claim(link, next)), "claimed");
  }));

  it("the timed job reports what it freed", () => withPlaces("invite_place_job", async (open) => {
    const trip = newTrip(), gone = person(), link = newLink(trip, 1, [gone], "2 days"), db = await open();
    const client = { rpc: async (name: string, args: { min_age_minutes: number }) => {
      try { return { data: (await db.query(`SELECT * FROM ${name}($1)`, [args.min_age_minutes])).rows, error: null }; } catch (error) { return { data: null, error }; }
    } };
    const swept = await sweepStrandedSlots({ client });
    assert.equal(swept.error, null);
    assert.deepEqual(swept.slots.map((s) => [s.linkId, s.userId, s.tripId]), [[link, gone, trip]]);
  }));

  it("a used place and one that was taken just now stay, on several links with many stranded ones", () => withPlaces("invite_place_many", async () => {
    const [here, there] = [newTrip(), newTrip()], used = person(), young = person(), stranded = Array.from({ length: 12 }, () => person());
    const a = newLink(here, 20, [used, ...stranded]), b = newLink(there, 20, stranded.slice(0, 2)), c = newLink(there, 20, [young], "1 minute");
    exec(join(here, used, a));
    assert.deepEqual(freed(), [...stranded.map((who) => `${a} ${who}`), ...stranded.slice(0, 2).map((who) => `${b} ${who}`)].sort());
    assert.deepEqual([state(a), state(b), state(c)], [[1, [used]], [0, []], [1, [young]]]);
    assert.deepEqual(freed(), [], "a second run finds nothing");
    // A counter that is too low already does not go below nothing.
    const d = newLink(here, 5, stranded.slice(0, 2));
    exec(`UPDATE trip_invite_links SET use_count=1 WHERE id='${d}'`);
    assert.equal(freed().length, 2);
    assert.deepEqual(state(d), [0, []]);
  }));

  it("a guest who is joining keeps the place, and the others are freed without waiting", () => withPlaces("invite_place_join", async (open) => {
    const [busy, quiet] = [newTrip(), newTrip()], [guest, gone] = [person(), person()], link = newLink(busy, 1, [guest]), other = newLink(quiet, 1, [gone]);
    const joining = await open();
    await joining.query("BEGIN"); await joining.query(join(busy, guest, link));
    assert.deepEqual(freed(), [`${other} ${gone}`]);
    await joining.query("COMMIT");
    assert.deepEqual(freed(), []);
    assert.deepEqual(state(link), [1, [guest]]);
    assert.equal(scalar(claim(link, person())), "limit_reached", "the link was for one person");
  }));

  it("a guest who joins after the run has begun keeps the place", () => withPlaces("invite_place_late", async (open) => {
    // The run stands still at its first link, whichever that is. The guest of the other one joins meanwhile.
    const trips = [newTrip(), newTrip()], guests = [person(), person()], links = trips.map((trip, i) => newLink(trip, 1, [guests[i]!]));
    exec(`CREATE FUNCTION stand_still() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_advisory_xact_lock(4487); RETURN NEW; END $$;
      CREATE TRIGGER stand_still BEFORE UPDATE OF use_count ON trip_invite_links FOR EACH ROW EXECUTE FUNCTION stand_still();`);
    const gate = await open(), sweeper = await open(), guest = [await open(), await open()];
    await sweeper.query("SET lock_timeout=0");
    await gate.query("BEGIN"); await gate.query("SELECT pg_advisory_xact_lock(4487)");
    const swept = sweeper.query(FREE);
    swept.catch(() => {});
    for (let tries = 0; scalar("SELECT count(*) FROM pg_locks WHERE locktype='advisory' AND NOT granted") === "0"; tries += 1) {
      assert.ok(tries < 200, "the run never stood still"); await new Promise((ok) => setTimeout(ok, 25));
    }
    const joined = guests.map((who, i) => { const p = guest[i]!.query(join(trips[i]!, who, links[i]!)).then(() => i); p.catch(() => {}); return p; });
    const later = await Promise.race(joined);
    await gate.query("COMMIT");
    assert.deepEqual((await swept).rows.map((r) => r.link_id), [links[1 - later]]);
    await Promise.all(joined);
    assert.deepEqual(state(links[later]!), [1, [guests[later]]], "the use of the one who joined stays counted");
  }));

  it("two runs at once free a place once, and a run beside a claim waits for nobody", () => withPlaces("invite_place_two", async (open) => {
    const trip = newTrip(), [gone, next] = [person(), person()], link = newLink(trip, 2, [gone]);
    const first = await open(), claiming = await open();
    await claiming.query("BEGIN");
    assert.equal((await claiming.query(claim(link, next))).rows[0].said, "claimed");
    assert.deepEqual(freed(), []);
    await claiming.query("COMMIT");
    await first.query("BEGIN");
    assert.equal((await first.query(FREE)).rowCount, 1);
    assert.deepEqual(freed(), []);
    await first.query("COMMIT");
    assert.deepEqual(state(link), [1, [next]]);
  }));

  it("4487: apply, apply again, undo, apply again; only the server may run the function", () => withPlaces("invite_place_file", async () => {
    const now = text(), shape = () => rows("SELECT proname,proargnames,proallargtypes::text,pronargdefaults,prosecdef,provolatile,proacl::text,proconfig FROM pg_proc WHERE proname='reconcile_invite_link_slots'");
    const with4487 = shape();
    run(UP); assert.equal(text(), now);
    run(DOWN); assert.equal(text(), EARLIER); assert.deepEqual(shape(), with4487);
    const link = newLink(newTrip(), 1, [person()]);
    refused(FREE, /column reference "link_id" is ambiguous/);
    refused(DOWN, /4487 is not installed/);
    run(UP); assert.equal(text(), now); assert.deepEqual(shape(), with4487);
    assert.equal(freed().length, 1); assert.deepEqual(state(link), [0, []]);
    for (const role of ["anon", "authenticated"]) refused(`SET ROLE ${role}; ${FREE}`, /permission denied for function/);
    run(`SET ROLE service_role; ${FREE}`);
    exec(`DO $x$ BEGIN EXECUTE replace(pg_get_functiondef('public.reconcile_invite_link_slots(integer)'::regprocedure),'before_that','that_time'); END $x$`);
    refused(UP, /PRECONDITION FAILED \(4487\)/); refused(DOWN, /is not the text of 4487/);
  }));
});
