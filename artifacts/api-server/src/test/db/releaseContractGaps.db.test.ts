/**
 * Hosted checks that the December 22 requirement review found missing (4.A4, 9.A7, 16.B9, 18.B3, 18.B8, 22.A4) and
 * the two savers of D30-1. Rollbacks use a transaction that ends in ROLLBACK or a separate throwaway
 * database for the historical event schema. Skipped without LOCAL_DB_URL.
 */
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { Client } from "pg";
import { HAVE_DB, command, currentDatabaseUrl, deleteUser, exec, jsonLiteral, kernel, psql, scalar, seedUser } from "./localDb.ts";
import { chatsOff, noticesOff, rollback } from "./proposalFixtures.ts";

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

/** The statements of a script that manages its own transaction, without that BEGIN and COMMIT. */
const statementsOf = (path: string) => inside(readFileSync(new URL(path, import.meta.url), "utf8"), path);
function inside(sql: string, name = "script"): string {
  assert.equal(sql.match(/^BEGIN;$/gm)?.length, 1, name);
  assert.equal(sql.match(/^COMMIT;$/gm)?.length, 1, name);
  return sql.replace(/^BEGIN;$/m, "").replace(/^COMMIT;$/m, "");
}
/** Runs the script in a transaction that is never committed, and says how it ended. */
const rehearse = (sql: string) => psql(`BEGIN; SET LOCAL lock_timeout='10s'; ${sql}; ROLLBACK;`);

describe("Rollbacks refuse or pause as their headers say", { skip }, () => {
  it("the 4345 rollback stops the visibility writer until the migration is applied again", () => {
    const signature = "public.compass_note_visible(uuid,text,text)";
    const allowed = `has_function_privilege('service_role','${signature}','EXECUTE')`;
    const state = () => scalar(`SELECT md5(prosrc)||${allowed} FROM pg_proc WHERE oid='${signature}'::regprocedure`);
    const before = state();
    const expect = (value: boolean, when: string) =>
      `DO $check$ BEGIN IF ${allowed} IS DISTINCT FROM ${value} THEN RAISE EXCEPTION 'wrong access ${when}'; END IF; END $check$;`;
    const run = rehearse([
      expect(true, "before"),
      statementsOf("../../../../../db/rollback/2026-12-16-4345-compass-visible-withdrawal-rollback.sql"), expect(false, "while rolled back"),
      statementsOf("../../migrations/4345_compass_visible_withdrawal.sql"), expect(true, "after reapplication"),
    ].join("\n"));
    assert.equal(run.status, 0, run.stderr);
    assert.equal(state(), before);
  });

  it("the 4330 rollback refuses while Roam is on", () => {
    // A receipt of 4428 stops the script earlier, and rollbackOrderGuards has that case.
    const run = rehearse(`DELETE FROM public.schema_migration_ledger WHERE filename='4428_roam_retirement_reconciliation.sql';
      INSERT INTO public.feature_flags(flag,enabled) VALUES('shared_moments_enabled',true)
        ON CONFLICT (flag) DO UPDATE SET enabled=true;
      ${statementsOf("../../../../../db/rollback/2026-12-16-4330-roam-trip-replacement-consent-rollback.sql")}`);
    assert.notEqual(run.status, 0);
    assert.match(run.stderr, /Pause the Roam owner before rollback/);
  });
});

describe("Two people save one community place at the same time (D30-1)", { skip }, () => {
  it("uses the last wishlist copy, even when the save callback arrives after removal", () => {
    const who = seedUser("place_saver");
    const osm = "node/" + BigInt("0x" + randomUUID().slice(0, 8)).toString();
    const sync = () => asService(`SELECT public.sync_discovery_osm_bookmark('${who}','${osm}','{"name":"Park"}',NULL)`);
    const facts = () => scalar(`SELECT saved_count::text||'/'||(
      SELECT count(*) FROM public.discovery_place_saves WHERE place_id=p.id)
      FROM public.discovery_places p WHERE osm_id='${osm}'`);
    try {
      exec(`INSERT INTO public.wishlist_places(user_id,place_id,list_id,place_data) VALUES
        ('${who}','${osm}','first','{}'),('${who}','osm/${osm}','second','{}')`);
      assert.equal(sync(), "1");
      assert.equal(sync(), "1");
      assert.equal(facts(), "1/1");
      exec(`DELETE FROM public.wishlist_places WHERE user_id='${who}' AND list_id='first'`);
      assert.equal(facts(), "1/1");
      exec(`DELETE FROM public.wishlist_places WHERE user_id='${who}'`);
      assert.equal(facts(), "0/0");
      assert.equal(sync(), "0");
      assert.equal(facts(), "0/0");
    } finally {
      deleteUser(who);
      exec(`DELETE FROM public.discovery_places WHERE osm_id='${osm}'`);
    }
  });

  it("counts both, and counts a repeated save once", async () => {
    const [author, first, second] = ["author", "first", "second"].map((label) => seedUser(`rcg_${label}`));
    const place = randomUUID();
    const save = (who: string) => `SELECT public.discovery_save_community_place('${who}','${place}') saved`;
    const count = () => scalar(`SELECT saved_count FROM public.discovery_places WHERE id='${place}'`);
    const clients = [0, 1].map(() => new Client({ connectionString: currentDatabaseUrl() }));
    try {
      exec(`INSERT INTO public.discovery_places(id,city,name,place_type,submitted_by)
        VALUES('${place}','Fixture','Two savers','traveler_pick','${author}')`);
      assert.equal(count(), "0");
      for (const client of clients) {
        await client.connect();
        await client.query("SET statement_timeout='8s'; SET ROLE service_role");
      }
      const [holder, waiting] = clients;
      const pid = (await waiting!.query("SELECT pg_backend_pid() pid")).rows[0].pid;
      await holder!.query("BEGIN");
      await holder!.query(save(first!));
      const pending = waiting!.query(save(second!));
      const until = Date.now() + 5000;
      let blocked = false;
      while (!blocked && Date.now() < until) {
        blocked = scalar(`SELECT cardinality(pg_blocking_pids(${pid}))>0`) === "t";
      }
      await holder!.query("COMMIT");
      assert.equal((await pending).rows[0].saved, true);
      assert.equal(blocked, true, "the second save has to meet the first one's open transaction");
      assert.equal(count(), "2");
      asService(save(second!));
      assert.equal(count(), "2");
    } finally {
      for (const client of clients) await client.end();
      exec(`DELETE FROM public.discovery_place_saves WHERE place_id='${place}'; DELETE FROM public.discovery_places WHERE id='${place}'`);
      for (const user of [first, second, author]) deleteUser(user!);
    }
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
  it("keeps the 4328 rollback from running while the return is pending", () => {
    assert.equal(reopen(), "t");
    const undo4328 = statementsOf("../../../../../db/rollback/2026-12-16-4328-trip-return-invitations-rollback.sql");
    const early = rehearse(undo4328);
    assert.notEqual(early.status, 0);
    assert.match(early.stderr, /Roll back 4427 before 4328/);
    const undo4427 = inside(rollback(4427)), later = [undo4427, noticesOff(), rollback(4440), rollback(4442), rollback(4443)].map((sql, i) => i ? inside(sql) : sql);
    assert.match(rehearse(`${undo4427}; ${undo4328}`).stderr, /Roll back 4440 before 4328/);
    assert.match(rehearse([...later, undo4328].join("; ")).stderr, /Roll back 4329 before 4328/);
    const run = rehearse([...later, inside(chatsOff()), undo4328].join("; "));
    assert.notEqual(run.status, 0);
    assert.match(run.stderr, /4328: resolve pending return invitations before rollback/);
    assert.equal(member(), "invited/invited");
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

// Exercise the original 4263 writer, 4336 audience change and its exact
// pause/resume pair before later migrations replace the same definitions.
describe("4336 event cards across audience changes", { skip }, () => {
  it("refuses unbound cards, rechecks both writes after waits and preserves an attributed receipt through pause", async () => {
    const { openServerTrailFixture } = await import("../helpers/nativeTrailFixture.ts");
    const { eventMenuOwnerSchema, discoveryMenuOwnerSchema, installMenuSources } = await import("../helpers/eventMenuOwnerSchema.ts");
    const migration = (file: string) => readFileSync(new URL("../../migrations/" + file + ".sql", import.meta.url), "utf8");
    const control = (op: "rollback" | "resume") =>
      readFileSync(new URL("../../../../../db/rollback/2026-12-16-4336-event-menu-audience-" + op + ".sql", import.meta.url), "utf8");
    const viewer = randomUUID(), host = randomUUID(), event = randomUUID(), device = randomUUID(), trip = randomUUID();
    const db = await openServerTrailFixture(currentDatabaseUrl());
    let writer: Client | undefined;
    try {
      await db.exec(eventMenuOwnerSchema + discoveryMenuOwnerSchema);
      await installMenuSources(db,migration);
      for (const name of ["4260_event_menu_owner_read","4261_event_menu_publication","4262_event_menu_session_editor",
        "4263_event_menu_legacy_evidence"]) await db.exec(migration(name));
      await db.exec(`
        INSERT INTO profiles(id,role) VALUES ('${viewer}','user'),('${host}','user');
        INSERT INTO trips VALUES ('${trip}','Tokyo');
        INSERT INTO trip_members VALUES ('${trip}','${viewer}','accepted','member');
        INSERT INTO events VALUES ('${event}','${host}',now(),'Tokyo',now()+interval '1 hour',now()+interval '2 hours',
          'open',false,'public','free',100,0);
        INSERT INTO event_menu_evidence_actors VALUES ('${viewer}',true);`);
      const url = new URL(currentDatabaseUrl());
      url.pathname = "/" + (await db.query<{name:string}>("SELECT current_database() AS name")).rows[0]!.name;
      const actor = writer = new Client({connectionString:url.toString()});
      await actor.connect();
      await actor.query("SET ROLE service_role; SET statement_timeout='15s'");
      const pid = (await actor.query("SELECT pg_backend_pid() pid")).rows[0].pid;
      const issue = async () => {
        const page = (await actor.query("SELECT event_menu_legacy_list($1,$2,'pulse',NULL,'Tokyo',ARRAY[$3::uuid]) AS page",
          [viewer,device,event])).rows[0].page;
        assert.deepEqual(page.items,[event]);
        assert.ok(page.response);
        return String(page.response);
      };
      const action = async (receipt:string,kind:string) => (await actor.query(
        "SELECT event_menu_legacy_action($1,$2,$3,$4,$5,NULL,NULL,NULL) AS result",[viewer,device,receipt,event,kind])).rows[0].result;
      const save = (receipt:string) => actor.query("SELECT event_menu_owned_save($1,$2,$3,$4) AS result",[viewer,device,receipt,event]);
      const add = (receipt:string) => actor.query("SELECT event_menu_legacy_add($1,$2,$3,statement_timestamp(),$4) AS item",
        [viewer,device,receipt,{source_type:"event",source_id:event,trip_id:trip,title:"Museum",category:"activity",status:"planned",sort_order:1}]);
      const counts = async () => (await db.query(`SELECT (SELECT count(*)::int FROM event_saves) AS saves,
        (SELECT count(*)::int FROM trip_plan_items) AS plans, (SELECT count(*)::int FROM event_menu_private_hides) AS hides,
        (SELECT count(*)::int FROM event_menu_legacy_actions WHERE kind<>'visible_impression') AS actions`)).rows[0];
      const empty = {saves:0,plans:0,hides:0,actions:0};
      const old = await issue();
      assert.equal(await action(old,"visible_impression"),"accepted");
      for (const name of ["4264_event_menu_owner_workflows","4265_shadow_discovery_catalog",
        "4288_discovery_reviewed_creators","4336_event_menu_audience"]) await db.exec(migration(name));
      const refused = {code:"42501",message:"Event list is unavailable"};
      await assert.rejects(save(old),refused);
      await assert.rejects(add(old),refused);
      assert.equal(await action(old,"hide"),"refused");
      assert.deepEqual(await counts(),empty);

      const current = await issue();
      assert.equal(await action(current,"visible_impression"),"accepted");
      for (const [label,lock,write] of [
        ["bookmark", "LOCK TABLE event_saves IN SHARE MODE",save],
        ["itinerary", "LOCK TABLE trip_plan_items IN SHARE MODE",add],
        ["receipt", `SELECT pg_advisory_xact_lock(hashtextextended('${current}',4086))`,add],
      ] as const) {
        await db.exec("BEGIN; "+lock);
        const outcome = write(current).then(() => null,(err:unknown) => err);
        try {
          for (let n=0; ;n++) {
            if ((await db.query("SELECT pg_backend_pid()=ANY(pg_blocking_pids($1)) AS waiting",[pid])).rows[0]!.waiting) break;
            assert.ok(n<400,label+" did not block on the expected writer");
            await new Promise(resolve => setTimeout(resolve,10));
          }
          await db.exec(`INSERT INTO blocks VALUES ('${viewer}','${host}'); COMMIT`);
        } catch (err) {
          await db.exec("ROLLBACK");
          throw err;
        }
        const error = await outcome as {code?:string;message?:string} | null;
        assert.deepEqual({code:error?.code,message:error?.message},refused,label);
        assert.deepEqual(await counts(),empty,label);
        await db.exec("DELETE FROM blocks");
      }
      assert.equal((await save(current)).rows[0].result,"accepted");
      const original = async () => (await db.query("SELECT to_jsonb(a) AS receipt FROM event_menu_legacy_actions a WHERE response=$1 AND kind='save'",[current])).rows;
      const receipt = await original();
      assert.equal(receipt.length,1);
      await db.exec(control("rollback"));
      await assert.rejects(action(current,"save"),{code:"42501"});
      await assert.rejects(add(current),{code:"42501"});
      await db.exec(control("resume"));
      assert.equal(await action(current,"save"),"replayed");
      assert.deepEqual(await original(),receipt);
      assert.deepEqual(await counts(),{...empty,saves:1,actions:1});
      assert.ok((await add(current)).rows[0].item.id);
      assert.deepEqual(await counts(),{...empty,saves:1,plans:1,actions:2});
    } finally {
      await writer?.end().catch(() => {});
      await db.close();
    }
  });
});
