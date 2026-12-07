import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { tripCard, tripPeriod } from "../routes/rentBuddyHostTrips.js";

describe("Rent-a-Buddy host trip sharing", () => {
  const owner = randomUUID(), alice = randomUUID(), bob = randomUUID(), host = randomUUID(), trip = randomUUID();
  const otherHost = randomUUID(), otherOwner = randomUUID(), pkg = randomUUID(), otherPkg = randomUUID();
  let db: PGlite;
  const scalar = async <T>(sql: string, args: unknown[] = []) => (await db.query<{ value: T }>(sql, args)).rows[0]?.value;
  const share = (who = owner, mode = "request_to_join", pack: string | null = null, replace = true) =>
    scalar<string>("select set_rent_buddy_trip_sharing($1,$2,$3,$4,$5) value", [who,trip,mode,pack,replace]);
  const apply = (who = alice) => scalar<{status: string; requestId: string | null}>(
    "select request_rent_buddy_shared_trip($1,$2,$3,'May I join?') value", [who,host,trip]);
  const approve = (req: string, by = owner) => scalar<{status:string; version?: number}>(
    "select approve_rent_buddy_shared_trip($1,$2,$3,null,$4) value", [by,trip,req,randomUUID()]);

  before(async () => {
    db = new PGlite();
    await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE TABLE profiles(id uuid PRIMARY KEY);
      CREATE TABLE rent_buddy_profiles(id uuid PRIMARY KEY,user_id uuid UNIQUE,status text,admin_status text);
      CREATE TABLE rent_buddy_packages(id uuid PRIMARY KEY,buddy_id uuid,is_active boolean,admin_review_status text);
      CREATE TABLE trips(id uuid PRIMARY KEY,owner_id uuid,visibility text,show_on_profile boolean,status text,allow_join_requests boolean,start_date date,end_date date,timezone text,max_members integer);
      CREATE TABLE trip_members(trip_id uuid,user_id uuid,role text,status text,joined_at timestamptz,PRIMARY KEY(trip_id,user_id));
      CREATE TABLE trip_join_requests(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),trip_id uuid,user_id uuid,status text,message text,reviewed_by uuid,reviewed_at timestamptz,created_at timestamptz DEFAULT now(),UNIQUE(trip_id,user_id));
      CREATE TABLE blocks(blocker_id uuid,blocked_id uuid);
      CREATE TABLE feature_flags(flag text PRIMARY KEY,enabled boolean);
      CREATE FUNCTION trip_kernel_execute(cmd jsonb) RETURNS jsonb LANGUAGE plpgsql AS $$
        BEGIN
          IF cmd->>'expected_trip_version'='0' THEN RETURN '{"ok":false,"reason":"TRIP_VERSION_CONFLICT"}'::jsonb; END IF;
          INSERT INTO trip_members VALUES((cmd->>'trip_id')::uuid,(cmd->'payload'->>'user_id')::uuid,'member','accepted',now());
          RETURN '{"ok":true,"version":7}'::jsonb;
        END; $$;`);
    await db.exec(readFileSync(new URL("../migrations/4025_rent_buddy_host_trip_sharing.sql", import.meta.url), "utf8"));
  });
  after(async () => { await db.close(); });
  beforeEach(async () => {
    await db.exec("TRUNCATE profiles,rent_buddy_profiles,rent_buddy_packages,trips,trip_members,trip_join_requests,blocks,feature_flags CASCADE");
    for (const id of [owner,alice,bob,otherOwner]) await db.query("INSERT INTO profiles VALUES($1)",[id]);
    await db.query("INSERT INTO rent_buddy_profiles VALUES($1,$2,'active','active'),($3,$4,'active','active')",[host,owner,otherHost,otherOwner]);
    await db.query("INSERT INTO rent_buddy_packages VALUES($1,$2,true,'approved'),($3,$4,true,'approved')",[pkg,host,otherPkg,otherHost]);
    await db.query(`INSERT INTO trips
      SELECT $1,$2,'public',true,'planning',true,today+2,today+6,'America/New_York',2
      FROM (SELECT (now() AT TIME ZONE 'America/New_York')::date AS today) AS local_day`,[trip,owner]);
    await db.query("INSERT INTO trip_members VALUES($1,$2,'owner','accepted',now())",[trip,owner]);
  });

  it("makes the host listing table and write functions service-only", async () => {
    for (const role of ["anon","authenticated"]) {
      assert.equal(await scalar("SELECT has_table_privilege($1,'rent_buddy_trip_shares','select,insert,update,delete') value",[role]),false);
      assert.equal(await scalar("SELECT has_function_privilege($1,'request_rent_buddy_shared_trip(uuid,uuid,uuid,text)','execute') value",[role]),false);
      assert.equal(await scalar("SELECT has_function_privilege($1,'approve_rent_buddy_shared_trip(uuid,uuid,uuid,integer,text)','execute') value",[role]),false);
      assert.equal(await scalar("SELECT has_function_privilege($1,'set_rent_buddy_trip_sharing(uuid,uuid,text,uuid,boolean)','execute') value",[role]),false);
    }
  });

  it("defaults to private, checks actual trip ownership, respects source privacy, and forgets old opt-ins", async () => {
    assert.equal((await apply()).status,"not_found");
    assert.equal(await share(otherOwner),"not_found");
    await db.query("UPDATE trips SET visibility='private' WHERE id=$1",[trip]);
    assert.equal(await share(),"edit_privacy");
    await db.query("UPDATE trips SET visibility='public' WHERE id=$1",[trip]);
    assert.equal(await share(),"ok");
    await db.query("UPDATE trips SET show_on_profile=false WHERE id=$1",[trip]);
    await db.query("UPDATE trips SET show_on_profile=true WHERE id=$1",[trip]);
    assert.equal((await apply()).status,"not_found");
    assert.equal(await share(owner,"shared"),"ok"); assert.equal((await apply()).status,"not_found");
    await db.query(`UPDATE trips SET start_date=(now() AT TIME ZONE timezone)::date-2,
      end_date=(now() AT TIME ZONE timezone)::date-1 WHERE id=$1`,[trip]);
    assert.equal(await share(),"not_joinable");
  });

  it("allows requests through the trip's last local day and closes them the following day", async () => {
    await db.exec("BEGIN");
    try {
      // These zones are 25 hours apart, so the database session is always at
      // least a date ahead. PostgreSQL fixes now() throughout the transaction.
      await db.exec("SET LOCAL TIME ZONE 'Pacific/Kiritimati'");
      await db.query(`UPDATE trips SET timezone='Pacific/Pago_Pago', start_date=today-1, end_date=today
        FROM (SELECT (now() AT TIME ZONE 'Pacific/Pago_Pago')::date AS today) AS local_day
        WHERE id=$1`,[trip]);
      assert.equal(await scalar("SELECT current_date > end_date AS value FROM trips WHERE id=$1",[trip]),true);
      assert.equal(await share(),"ok");
      const request = await apply();
      assert.equal(request.status,"pending");
      await db.query("UPDATE trips SET end_date=end_date-1 WHERE id=$1",[trip]);
      assert.equal(await scalar("SELECT share_mode AS value FROM rent_buddy_trip_shares WHERE trip_id=$1",[trip]),"shared");
      assert.equal(await share(),"not_joinable");
      assert.equal((await apply(bob)).status,"not_found");
      assert.equal((await approve(request.requestId!)).status,"closed");
    } finally {
      await db.exec("ROLLBACK");
    }
  });

  it("rejects draft and foreign packages, preserves an omitted package, and never sells or admits a customer on request", async () => {
    assert.equal(await share(owner,"shared",otherPkg),"invalid_package");
    await db.query("UPDATE rent_buddy_packages SET admin_review_status='pending' WHERE id=$1",[pkg]);
    assert.equal(await share(owner,"shared",pkg),"invalid_package");
    await db.query("UPDATE rent_buddy_packages SET admin_review_status='approved' WHERE id=$1",[pkg]);
    assert.equal(await share(owner,"shared",pkg),"ok");
    assert.equal(await share(owner,"request_to_join",null,false),"ok");
    assert.equal(await scalar("SELECT package_id value FROM rent_buddy_trip_shares WHERE trip_id=$1",[trip]),pkg);
    const first = await apply(); assert.equal(first.status,"pending");
    const replay = await apply(); assert.equal(replay.status,"pending"); assert.equal(replay.requestId,first.requestId);
    assert.equal(await scalar("SELECT count(*)::integer value FROM trip_members"),1);
    const other = await apply(bob); assert.notEqual(other.requestId,first.requestId);
    assert.equal((await approve(first.requestId!,otherOwner)).status,"not_found");
    assert.equal((await approve(first.requestId!)).status,"approved");
    assert.equal((await approve(other.requestId!)).status,"full");
    assert.equal((await apply()).status,"member");
    assert.equal(await scalar("SELECT count(*)::integer value FROM trip_members"),2);
    await assert.rejects(db.query("UPDATE trip_join_requests SET status='cancelled' WHERE id=$1",[first.requestId]),/already decided/);
  });

  it("rejects stale requests after privacy changes, host suspension, a block, withdrawal, or a host decision", async () => {
    await share(); const req = (await apply()).requestId!;
    await share(owner,"private");
    assert.equal((await approve(req)).status,"closed");
    await share();
    await db.query("UPDATE rent_buddy_profiles SET admin_status='disabled' WHERE id=$1",[host]);
    assert.equal((await apply()).status,"not_found"); assert.equal((await approve(req)).status,"closed");
    await db.query("UPDATE rent_buddy_profiles SET admin_status='active' WHERE id=$1",[host]);
    await db.query("INSERT INTO blocks VALUES($1,$2)",[alice,owner]);
    assert.equal((await apply()).status,"not_found"); assert.equal((await approve(req)).status,"closed");
    await db.exec("DELETE FROM blocks");
    await db.query("UPDATE trip_join_requests SET status='cancelled' WHERE id=$1",[req]);
    assert.equal((await approve(req)).status,"conflict");
    assert.equal((await apply()).requestId,req);
    await db.query("UPDATE trip_join_requests SET status='declined' WHERE id=$1",[req]);
    assert.equal((await apply()).status,"declined");
    assert.equal(await scalar("SELECT count(*)::integer value FROM trip_members"),1);
  });

  it("honors the enabled trip kernel and never commits a partial approval", async () => {
    await db.exec("INSERT INTO feature_flags VALUES('trip_kernel_enabled',true)");
    await share(); const req = (await apply()).requestId!;
    const rejected = await scalar<{status:string}>("select approve_rent_buddy_shared_trip($1,$2,$3,0,$4) value",[owner,trip,req,randomUUID()]);
    assert.equal(rejected.status,"kernel_refused");
    assert.equal(await scalar("SELECT status value FROM trip_join_requests WHERE id=$1",[req]),"pending");
    assert.equal(await scalar("SELECT count(*)::integer value FROM trip_members"),1);
    assert.deepEqual(await approve(req),{status:"approved",version:7});
  });

  it("keeps source notes, exact future dates, and hidden cities out of the listing", () => {
    const now = new Date("2026-12-01T16:00:00Z");
    const row = { id: trip,title:"Market walk",start_date:"2026-12-03",end_date:"2026-12-04",timezone:"America/New_York",status:"planning",
      destination_city:"Private town",destination_country:"US",visibility:"public",show_on_profile:true,allow_join_requests:true,show_destination_city:false,show_exact_dates:true,trip_notes:"private address" };
    const card = tripCard(row,"request_to_join",false,now);
    assert.deepEqual(card,{tripId:trip,title:"Market walk",period:"upcoming",shareMode:"request_to_join",city:null,country:"US",startDate:null,endDate:null});
    assert.equal(tripPeriod({...row,status:"completed"},now),"past");
    assert.equal(tripPeriod({...row,start_date:null},now),"undated");
    assert.equal(tripCard({...row,allow_join_requests:false},"request_to_join",false,now).shareMode,"shared");
  });
});
