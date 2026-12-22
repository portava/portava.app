/**
 * PROPOSED (D19-2): accepting the last place of a trip with a member limit
 * (fixtures/tripMemberLimitProposal.sql, on top of 0115), in a throwaway clone.
 * The control runs the same acceptances on 0115 alone and must see them refused.
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { HAVE_DB, command, exec, jsonLiteral, kernel, scalar, seedUser } from "./localDb.ts";
import { bookingOwnerWorld, type World } from "./bookingOwnerWorld.ts";

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}.sql`, import.meta.url), "utf8");
const LAYER = fixture("tripMemberLimitProposal"), UNDO = fixture("tripMemberLimitRollbackProposal");
const CATALOG = `SELECT jsonb_build_object(
  'function',(SELECT jsonb_build_array(md5(prosrc),prosecdef,proconfig,proacl::text,proowner) FROM pg_proc WHERE oid='public.enforce_trip_max_members()'::regprocedure),
  'triggers',(SELECT jsonb_agg(pg_get_triggerdef(oid)||tgenabled::text ORDER BY tgname) FROM pg_trigger WHERE tgfoid='public.enforce_trip_max_members()'::regprocedure)) v`;

describe("PROPOSED: an invited traveler can accept the last place of a limited trip", { skip: !HAVE_DB }, () => {
  let w: World;
  before(async () => { w = await bookingOwnerWorld("trip_limit"); });
  after(async () => { await w?.close(); });

  const issue = (trip: string, type: string, actor: string, payload: object) => kernel(command({ trip_id: trip, actor_user_id: actor, type, payload }));
  /** A trip for `places` people: the organizer's accepted row and one guest invited the ordinary way. */
  function limited(places: number) {
    const host = seedUser("limit_host"), guest = seedUser("limit_guest"), trip = randomUUID();
    assert.equal(issue(trip, "CREATE_TRIP", host, { title: "Limited", destination_city: "Porto", visibility: "private" }).ok, true);
    exec(`UPDATE public.trips SET max_members=${places} WHERE id='${trip}'`);
    assert.equal(issue(trip, "INVITE_PARTICIPANT", host, { user_id: guest }).ok, true);
    assert.equal(scalar(`SELECT count(*) FROM public.trip_members WHERE trip_id='${trip}' AND status='accepted'`), "2", "fixture check: the invitation already holds a place");
    return { host, guest, trip };
  }
  type Trip = ReturnType<typeof limited>;
  const seat = (t: Trip, user = t.guest) => scalar(`SELECT role::text||'/'||status FROM public.trip_members WHERE trip_id='${t.trip}' AND user_id='${user}'`);
  function accept(t: Trip, mode: "kernel" | "legacy") {
    const review = JSON.parse(scalar(`SELECT json_build_object('host','${t.host}','created_at',created_at,'status',status)
      FROM public.trip_members WHERE trip_id='${t.trip}' AND user_id='${t.guest}'`)!);
    return mode === "kernel" ? issue(t.trip, "ACCEPT_INVITE", t.guest, { invitation: review })
      : JSON.parse(scalar(`SET ROLE service_role; SELECT public.trip_legacy_invitation_response('${t.trip}','${t.guest}','${t.guest}','accept',${jsonLiteral(review)})`)!);
  }
  const join = (t: Trip, user: string, status = "accepted") =>
    exec(`INSERT INTO public.trip_members(trip_id,user_id,role,status) VALUES ('${t.trip}','${user}',${status === "invited" ? "'invited'" : "'member'"},'${status}')`);

  for (const mode of ["kernel", "legacy"] as const) it(`CONTROL (${mode}): on 0115 alone the last place cannot be accepted`, () => {
    const t = limited(2);
    assert.throws(() => accept(t, mode), /trip_full/);
    assert.equal(seat(t), "invited/accepted");
  });

  it("installs once, changes only the function body, and refuses an unknown body", async () => {
    const prior = await w.root.one<any>(CATALOG);
    await w.root.all(LAYER);
    const next = await w.root.one<any>(CATALOG);
    assert.notEqual(next.function[0], prior.function[0]);
    assert.deepEqual(next.function.slice(1), prior.function.slice(1));
    assert.deepEqual(next.triggers, prior.triggers);
    await assert.rejects(w.root.all(LAYER), /not the 0115 body/);
    await w.root.all("ROLLBACK");
    assert.deepEqual(await w.root.one(CATALOG), next);
  });

  for (const mode of ["kernel", "legacy"] as const) it(`${mode}: the invited guest takes the last place, and a third person is still refused`, () => {
    const t = limited(2), third = seedUser("limit_third");
    assert.equal(accept(t, mode).ok, true);
    assert.equal(seat(t), "member/accepted");
    assert.throws(() => join(t, third), /trip_full/);
    assert.equal(issue(t.trip, "INVITE_PARTICIPANT", t.host, { user_id: third }).reason, "TRIP_PARTICIPANT_CAPACITY_REACHED");
    assert.equal(seat(t, third), null);
  });

  it("an invitation that holds no place is refused when the others fill the trip, and accepted when one leaves", () => {
    const t = limited(2), late = seedUser("limit_late");
    join(t, late, "invited");
    const take = () => exec(`UPDATE public.trip_members SET role='member',status='accepted' WHERE trip_id='${t.trip}' AND user_id='${late}'`);
    assert.throws(take, /trip_full/);
    assert.equal(seat(t, late), "invited/invited");
    exec(`UPDATE public.trip_members SET status='left',role='member' WHERE trip_id='${t.trip}' AND user_id='${t.guest}'`);
    take();
    assert.equal(seat(t, late), "member/accepted");
  });

  it("two people who accept the last place at once: one gets it", async () => {
    const t = limited(3), late = [seedUser("limit_one"), seedUser("limit_two")];
    for (const user of late) join(t, user, "invited");
    const [a, b] = [await w.session(), await w.session()];
    const take = (s: typeof a, user: string) => s.all("UPDATE public.trip_members SET role='member',status='accepted' WHERE trip_id=$1 AND user_id=$2", [t.trip, user]);
    await a.all("BEGIN");
    await take(a, late[0]!);
    const second = assert.rejects(take(b, late[1]!), /trip_full/);
    await w.waitingOnLock(b.pid);
    await a.all("COMMIT");
    await second;
    assert.deepEqual(late.map((user) => seat(t, user)), ["member/accepted", "invited/invited"]);
  });

  it("a seat on another trip does not open one here, and a trip without a limit is unlimited", () => {
    const full = limited(2), other = limited(2);
    assert.throws(() => exec(`UPDATE public.trip_members SET trip_id='${full.trip}',status='accepted' WHERE trip_id='${other.trip}' AND user_id='${other.guest}'`), /trip_full/);
    exec(`UPDATE public.trips SET max_members=NULL WHERE id='${full.trip}'`);
    join(full, seedUser("limit_free"));
  });

  it("rolls back to the exact 0115 body, refuses a second rollback, and installs again", async () => {
    const next = await w.root.one<any>(CATALOG);
    await w.root.all(UNDO);
    assert.equal(await w.root.one("SELECT md5(prosrc) FROM pg_proc WHERE oid='public.enforce_trip_max_members()'::regprocedure"),
      /IS DISTINCT FROM '([0-9a-f]{32})'/.exec(LAYER)![1]);
    await assert.rejects(w.root.all(UNDO), /not the member limit body/);
    await w.root.all("ROLLBACK");
    assert.throws(() => accept(limited(2), "legacy"), /trip_full/);
    await w.root.all(LAYER);
    assert.deepEqual(await w.root.one(CATALOG), next);
    assert.equal(accept(limited(2), "legacy").ok, true);
  });
});
