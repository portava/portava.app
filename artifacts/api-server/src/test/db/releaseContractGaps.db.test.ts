/**
 * Hosted checks that the December 22 requirement review found missing (4.A4, 18.B3, 22.A4). They read or use the
 * integrated schema as it is and change no function. Skipped without LOCAL_DB_URL.
 */
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { HAVE_DB, command, deleteUser, exec, jsonLiteral, kernel, scalar, seedUser } from "./localDb.ts";

const skip = !HAVE_DB && "LOCAL_DB_URL required";
const asService = (query: string) => scalar("SET ROLE service_role; " + query);

function serviceOnly(signature: string) {
  for (const role of ["anon", "authenticated", "service_role"]) {
    assert.equal(scalar(`SELECT has_function_privilege('${role}','public.${signature}','EXECUTE')`), role === "service_role" ? "t" : "f", `${role} on ${signature}`);
  }
  // A NULL ACL means the default, which lets everyone execute.
  assert.equal(scalar(`SELECT proacl IS NOT NULL AND NOT EXISTS (SELECT FROM aclexplode(proacl) a WHERE a.grantee=0)
    FROM pg_proc WHERE oid='public.${signature}'::regprocedure`), "t", `PUBLIC on ${signature}`);
}

describe("Reviewed Trail options are read with the caller's rights (4340)", { skip }, () => {
  const signature = "reviewed_trail_options(uuid,uuid,uuid,uuid,bigint)";
  it("belongs to the service role alone and is not a definer function", () => {
    serviceOnly(signature);
    assert.equal(scalar(`SELECT prosecdef FROM pg_proc WHERE oid='public.${signature}'::regprocedure`), "f");
  });
  it("runs when the service role calls it directly, and offers a stranger nothing", () => {
    const [actor, device, item, version] = Array.from({ length: 4 }, () => randomUUID());
    const answer = asService(`SELECT public.reviewed_trail_options('${actor}','${device}','${item}','${version}',
      extract(epoch FROM clock_timestamp())::bigint)`);
    const options = answer ? JSON.parse(answer) : null;
    assert.ok(options === null || (Array.isArray(options) && options.length === 0), answer ?? "");
  });
});

describe("Booking change functions are closed to clients (4372)", { skip }, () => {
  for (const signature of [
    "rab_suggest_booking_changes(uuid,uuid,uuid,uuid,integer,jsonb,text)",
    "rab_answer_open_request(uuid,uuid,uuid,uuid,text,text)",
    "rab_answer_window_open(timestamptz,timestamptz)",
    "rab_answer_window_closes_at(timestamptz,timestamptz,date)",
  ]) it(signature.split("(")[0], () => serviceOnly(signature));
});

describe("A return invitation follows the trip's end (4328)", { skip }, () => {
  let host: string, guest: string, trip: string;
  const issue = (type: string, actor: string, payload: object) => command({ trip_id: trip, actor_user_id: actor, type, payload });
  const member = () => scalar(`SELECT role::text||'/'||status FROM public.trip_members WHERE trip_id='${trip}' AND user_id='${guest}'`);
  const history = () => scalar(`SELECT count(*) FROM public.trip_return_invitations WHERE trip_id='${trip}'`);
  const reopen = () => {
    const previous = scalar(`SELECT json_build_object('role',role,'created_at',created_at,'permissions_version',permissions_version)
      FROM public.trip_members WHERE trip_id='${trip}' AND user_id='${guest}'`);
    return asService(`SELECT public.trip_open_return_invite('${trip}','${host}','${guest}','${randomUUID()}',${jsonLiteral(JSON.parse(previous!))})`);
  };
  const ENDINGS = {
    "its end date has passed": "start_date=current_date-10, end_date=current_date-3",
    "it is completed": "status='completed'",
    "it is cancelled": "status='cancelled'",
  };
  beforeEach(() => {
    host = seedUser("rcg_host"); guest = seedUser("rcg_guest"); trip = randomUUID();
    assert.equal(kernel(issue("CREATE_TRIP", host, { title: "Return", destination_city: "Porto", visibility: "private" })).ok, true);
    assert.equal(kernel(issue("INVITE_PARTICIPANT", host, { user_id: guest })).ok, true);
    exec(`UPDATE public.trip_members SET role='member',status='left' WHERE trip_id='${trip}' AND user_id='${guest}'`);
  });
  afterEach(() => { deleteUser(host); deleteUser(guest); });

  it("CONTROL: opens while the trip is still ahead", () => {
    assert.equal(reopen(), "t");
    assert.equal(member(), "invited/invited");
    assert.equal(history(), "1");
  });
  for (const [reason, change] of Object.entries(ENDINGS)) {
    it(`is not opened once ${reason}`, () => {
      exec(`UPDATE public.trips SET ${change} WHERE id='${trip}'`);
      assert.equal(reopen(), "f");
      assert.equal(member(), "member/left");
      assert.equal(history(), "0");
    });
    it(`cannot be accepted once ${reason}`, () => {
      assert.equal(reopen(), "t");
      const invitation = JSON.parse(scalar(`SELECT json_build_object('host','${host}','created_at',created_at,'status',status)
        FROM public.trip_members WHERE trip_id='${trip}' AND user_id='${guest}'`)!);
      exec(`UPDATE public.trips SET ${change} WHERE id='${trip}'`);
      assert.equal(kernel(issue("ACCEPT_INVITE", guest, { invitation })).ok, false);
      assert.equal(member(), "invited/invited");
    });
  }
});
