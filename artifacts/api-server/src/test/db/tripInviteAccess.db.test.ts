/**
 * Migration 4396 on real PostgreSQL: who may reach trip invite links and their slot functions, whose
 * name a client may create a trip in, which links it cancels and when, that it ends no join and is
 * ended by none, what the rollback leaves, and what the owner's report lists.
 * tripInviteAccess.http.db.test.ts covers the routes over the same schema.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, before, describe, it } from "node:test";

import { buildApplyStatement, checksumOf, classifyMigration } from "../../../../../scripts/src/apply-migrations.ts";
import { HAVE_DB, command, currentDatabaseUrl, deleteUser, exec, jsonLiteral, kernel, psql, rows, scalar, seedUser } from "./localDb.js";
import { onOwnCopy } from "./tripInviteCopy.js";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const MIGRATION = read("../../migrations/4396_trip_invite_access.sql");
const ROLLBACK = read("../../../../../db/rollback/2026-12-18-4396-trip-invite-access-rollback.sql");
const REPORT = read("../../../sql/trip-invite-link-authority.sql");
/** The client rights and policies as they were before 4396, and no record of an earlier install. */
const OLD_RULES = `GRANT ALL ON trip_invite_links TO anon, authenticated;
      CREATE POLICY trip_invite_links_public_read ON trip_invite_links FOR SELECT USING (revoked_at IS NULL);
      CREATE POLICY trip_invite_links_owner ON trip_invite_links USING (created_by = auth.uid());
      CREATE POLICY trips_insert_test ON trips FOR INSERT TO authenticated WITH CHECK (true);`;
const NEVER_INSTALLED = `COMMENT ON TABLE trip_invite_links IS NULL;`;
/** What 4396 writes on the table: no time and no number, or two databases built alike would differ. */
const NOTE = "Read and written by the API only. Links older than this rule were cancelled.";
/** Both files open and close their own transaction; a rehearsal puts them inside one that is undone. */
const inside = (sql: string) => sql.replace(/^BEGIN;$/m, "").replace(/^COMMIT;$/m, "");

type Person = "anon" | "stranger" | "member" | "co_host" | "owner";
const people = {} as Record<Exclude<Person, "anon">, string>;
const trip = randomUUID();
const link = randomUUID();
const token = `token-${link}`;

function as(person: Person, sql: string) {
  const claims = person === "anon" ? { role: "anon" } : { role: "authenticated", sub: people[person] };
  return psql(
    `DO $$ BEGIN PERFORM set_config('request.jwt.claims','${JSON.stringify(claims)}',true);
       PERFORM set_config('request.jwt.claim.sub','${person === "anon" ? "" : people[person]}',true); END $$;
     SET LOCAL ROLE ${claims.role};\n${sql}`,
    { single: true },
  );
}
function refused(person: Person, sql: string, why: RegExp) {
  const r = as(person, sql);
  assert.notEqual(r.status, 0, `${person} was allowed: ${sql}\n${r.stdout}`);
  assert.match(r.stderr, why, `${person}: ${sql}`);
}
/** One more session, beside this one. */
const run = (sql: string) => new Promise<{ status: number | null; stdout: string; stderr: string }>((done) => {
  const child = spawn("psql", ["-X", "-q", "-At", "-v", "ON_ERROR_STOP=1", currentDatabaseUrl()], { stdio: "pipe" });
  let stdout = "", stderr = "";
  child.stdout.on("data", (chunk) => { stdout += chunk; });
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  child.on("close", (status) => done({ status, stdout, stderr }));
  child.stdin.end(sql);
});
const until = async (what: string, sql: string) => {
  for (let i = 0; i < 600; i++) { if (scalar(sql) === "t") return; await new Promise((r) => setTimeout(r, 50)); }
  assert.fail(`timed out: ${what}`);
};
/** As the runner applies it: the file's body and its receipt in one transaction. */
const install = (sql = MIGRATION) => run(buildApplyStatement({ filename: "4396_trip_invite_access.sql", checksum: checksumOf(MIGRATION),
  body: (classifyMigration(sql, "4396_trip_invite_access.sql") as { body: string }).body, appliedBy: "ci", notes: "test" }));
const everyone: Person[] = ["anon", "stranger", "member", "co_host", "owner"];
const trips = (id: string, owner: string) =>
  `INSERT INTO public.trips(id,owner_id,title,destination_city) VALUES('${id}',${owner},'Direct','Lisbon');`;

describe("4396: trip invite links and trip ownership", { skip: !HAVE_DB }, () => {
  before(() => {
    for (const name of ["stranger", "member", "co_host", "owner"] as const) people[name] = seedUser(`invite_${name}`);
    const made = kernel(command({ actor_user_id: people.owner, trip_id: trip, type: "CREATE_TRIP",
      payload: { title: "Private trip", destination_city: "Lisbon", visibility: "private" } }));
    assert.equal(made.ok, true, JSON.stringify(made));
    exec(`INSERT INTO trip_members(trip_id,user_id,role,status) VALUES
            ('${trip}','${people.member}','member','accepted'),('${trip}','${people.co_host}','co_host','accepted');
          INSERT INTO trip_invite_links(id,trip_id,token,created_by) VALUES('${link}','${trip}','${token}','${people.owner}');`);
  });
  after(() => { for (const id of Object.values(people)) deleteUser(id); });

  it("keeps every client, signed in or not, away from the links and the attempts", () => {
    const denied = /permission denied for table trip_invite_link/;
    for (const person of everyone) {
      const self = person === "anon" ? people.stranger : people[person];
      for (const sql of [
        `SELECT token FROM public.trip_invite_links;`,
        `SELECT count(*) FROM public.trip_invite_links WHERE trip_id='${trip}';`,
        `INSERT INTO public.trip_invite_links(trip_id,token,created_by) VALUES('${trip}','${randomUUID()}','${self}');`,
        `UPDATE public.trip_invite_links SET revoked_at=NULL, created_by='${self}' WHERE id='${link}';`,
        `DELETE FROM public.trip_invite_links WHERE id='${link}';`,
        `TRUNCATE public.trip_invite_links CASCADE;`,
        `SELECT user_id FROM public.trip_invite_link_attempts;`,
        `INSERT INTO public.trip_invite_link_attempts(link_id,user_id) VALUES('${link}','${self}');`,
      ]) refused(person, sql, denied);
    }
    assert.deepEqual(rows(`SELECT id::text, token, created_by::text FROM trip_invite_links WHERE trip_id='${trip}'`),
      [{ id: link, token, created_by: people.owner }]);
  });

  it("lets no client run a slot function, and the API all of them", () => {
    const calls = [`claim_invite_link_slot('${link}')`, `claim_invite_link_slot_for_user('${link}','${people.stranger}')`,
      `release_invite_link_slot('${link}')`, `reconcile_invite_link_slots(60)`, `cleanup_stale_invite_link_attempts()`];
    for (const person of everyone) for (const call of calls) refused(person, `SELECT public.${call};`, /permission denied for function/);
    exec(`SET LOCAL ROLE service_role; SELECT count(*) FROM (SELECT ${calls.slice(0, 3).map((c) => `public.${c}::text`).join(",")}) x;
      DELETE FROM public.trip_invite_link_attempts WHERE link_id='${link}';
      UPDATE public.trip_invite_links SET use_count=0 WHERE id='${link}';
      INSERT INTO public.trip_invite_links(trip_id,token,created_by,revoked_at) VALUES('${trip}','${randomUUID()}','${people.owner}',now());`, { single: true });
  });

  it("lets a person create a trip for themselves and for nobody else", () => {
    const own = randomUUID(), other = randomUUID();
    const r = as("stranger", trips(own, `'${people.stranger}'`));
    assert.equal(r.status, 0, r.stderr);
    for (const owner of [`'${people.owner}'`, "NULL"]) refused("stranger", trips(other, owner), /row-level security policy for table "trips"/);
    refused("anon", trips(other, `'${people.owner}'`), /row-level security policy for table "trips"/);
    refused("stranger", `UPDATE public.trips SET owner_id='${people.owner}' WHERE id='${own}';`, /row-level security policy for table "trips"/);
    assert.deepEqual(rows(`SELECT id::text, owner_id::text FROM trips WHERE id IN ('${own}','${other}')`), [{ id: own, owner_id: people.stranger }]);
  });

  it("closes a database with the old rules, can run twice, and its rollback does not open it again", () => {
    const state = `SELECT md5(string_agg(x,',' ORDER BY x)) FROM (
      SELECT relname||coalesce(relacl::text,'-') FROM pg_class WHERE oid IN ('trip_invite_links'::regclass,'trip_invite_link_attempts'::regclass,'trips'::regclass)
      UNION ALL SELECT proname||coalesce(proacl::text,'-') FROM pg_proc WHERE proname ~ 'invite_link'
      UNION ALL SELECT polname||polrelid::regclass||coalesce(pg_get_expr(polqual,polrelid),'')||coalesce(pg_get_expr(polwithcheck,polrelid),'')
        FROM pg_policy WHERE polrelid IN ('trip_invite_links'::regclass,'trips'::regclass)) s(x);`;
    const old = `${OLD_RULES}
      GRANT SELECT (token) ON trip_invite_links TO PUBLIC;
      GRANT EXECUTE ON FUNCTION claim_invite_link_slot(uuid) TO PUBLIC;`;
    const receipt = `INSERT INTO schema_migration_ledger(filename,checksum,applied_by) VALUES('4396_trip_invite_access.sql','test','manual') ON CONFLICT DO NOTHING;`;
    const left = `SELECT count(*) FROM schema_migration_ledger WHERE filename='4396_trip_invite_access.sql';`;
    const out = exec(["BEGIN;", state, old, state, inside(MIGRATION), state, inside(MIGRATION), state,
      receipt, inside(ROLLBACK), state, left, inside(MIGRATION), state, "ROLLBACK;", state].join("\n"));
    const [now, opened, first, second, rolled, ledger, again, end] = out;
    assert.notEqual(opened, now, "the fixture did open the database");
    assert.deepEqual([first, second, rolled, again, end], [now, now, now, now, now]);
    assert.equal(ledger, "0");

    const open = psql(`BEGIN;\n${old}\n${inside(ROLLBACK)}\nROLLBACK;`);
    assert.match(open.stderr, /ROLLBACK REFUSED \(4396\)/);
    const unheld = psql(`BEGIN;\nDROP POLICY trips_insert ON trips;\n${inside(MIGRATION)}\nROLLBACK;`);
    assert.match(unheld.stderr, /PRECONDITION FAILED \(4396\): trips_insert/);
  });

  it("notices each way back in", () => {
    const post = MIGRATION.slice(MIGRATION.indexOf("DO $post$"));
    for (const [change, why] of [
      ["GRANT SELECT (token) ON trip_invite_links TO authenticated;", /client still holds authenticated SELECT/],
      ["GRANT TRUNCATE ON trip_invite_links TO PUBLIC;", /client still holds anon TRUNCATE/],
      ["CREATE POLICY p ON trip_invite_links USING (true);", /unexpected policy p/],
      ["CREATE VIEW v_links AS SELECT token FROM trip_invite_links; GRANT SELECT ON v_links TO anon;", /read invite links through v_links/],
      ["CREATE FUNCTION f_links() RETURNS SETOF text LANGUAGE sql SECURITY DEFINER AS 'SELECT token FROM trip_invite_links'; GRANT EXECUTE ON FUNCTION f_links() TO anon;", /client may run f_links/],
      ["CREATE POLICY p ON trips FOR INSERT TO authenticated WITH CHECK (auth.uid() IS NOT NULL);", /another owner through p/],
      ["REVOKE INSERT ON trip_invite_links FROM service_role;", /API lost INSERT/],
      [NEVER_INSTALLED, /record of the cancelled links is missing/],
    ] as const) assert.match(psql(`BEGIN;\n${change}\n${post}\nROLLBACK;`).stderr, why, change);
  });

  it("lists for the owner only the links whose creator may not invite, without tokens", () => {
    const ids = { stranger: randomUUID(), member: randomUUID(), co_host: randomUUID() };
    exec(Object.entries(ids).map(([who, id]) => `INSERT INTO trip_invite_links(id,trip_id,token,created_by)
      VALUES('${id}','${trip}','token-${id}','${people[who as keyof typeof ids]}');`).join("\n"));
    const out = exec(REPORT);
    const listed = out.filter((l) => l.includes(trip));
    assert.deepEqual(listed.map((l) => l.split("|")[0]).sort(), Object.values(ids).sort());
    assert.ok(listed.every((l) => l.endsWith("|open|0|0")), listed.join("\n"));
    assert.equal(out.some((l) => l.includes("token-")), false);
    assert.equal(scalar(`SELECT count(*) FROM trip_invite_links WHERE trip_id='${trip}' AND revoked_at IS NULL`), "4", "the report changed nothing");
  });

  it("cancels every link there is as the revoke route does, once, and the rollback brings none back", () => {
    const ids = { open: randomUUID(), limited: randomUUID(), used_up: randomUUID(), expired: randomUUID(), revoked: randomUUID(), later: randomUUID() };
    const add = (id: string, columns: string, values: string) => `INSERT INTO trip_invite_links(id,trip_id,token,created_by,${columns})
      VALUES('${id}','${trip}','token-${id}','${people.owner}',${values});`;
    const mine = `WHERE id IN (${Object.values(ids).map((id) => `'${id}'`).join(",")})`;
    // Everything but revoked_at, and revoked_at by itself.
    const rest = `SELECT md5(string_agg((to_jsonb(l)-'revoked_at')::text,'' ORDER BY id)) FROM trip_invite_links l ${mine};`;
    const cancelled = `SELECT coalesce(string_agg(id::text,',' ORDER BY id),'-') FROM trip_invite_links ${mine} AND revoked_at IS NOT NULL;`;
    const people_on = `SELECT md5(string_agg(m::text,'' ORDER BY m::text)) FROM trip_members m;`;
    const record = `SELECT obj_description('trip_invite_links'::regclass);`;
    const claim = `SELECT claim_invite_link_slot_for_user('${ids.limited}','${people.stranger}');`;
    const join = command({ actor_user_id: people.stranger, trip_id: trip, type: "JOIN_VIA_LINK", payload: { invite_link_id: ids.limited, joined_at: new Date().toISOString() } });
    const slot = `SELECT use_count||' '||(SELECT count(*) FROM trip_invite_link_attempts WHERE link_id='${ids.limited}') FROM trip_invite_links WHERE id='${ids.limited}';`;

    const out = exec([`BEGIN;`, OLD_RULES, NEVER_INSTALLED,
      add(ids.open, "max_uses", "NULL"), add(ids.limited, "max_uses", "1"), add(ids.used_up, "max_uses,use_count", "1,1"),
      add(ids.expired, "expires_at", "now()-interval '1 day'"), add(ids.revoked, "revoked_at", "'2026-01-01Z'"),
      `UPDATE trip_members SET invite_link_id='${ids.open}' WHERE trip_id='${trip}' AND user_id='${people.member}';`,
      claim,
      `SELECT count(*) FROM trip_invite_links WHERE revoked_at IS NULL;`, people_on, rest,
      inside(MIGRATION), people_on, rest, cancelled, record,
      `SELECT count(DISTINCT revoked_at)||' '||bool_and(revoked_at>=now()) FROM trip_invite_links ${mine} AND id<>'${ids.revoked}';`,
      `SELECT revoked_at='2026-01-01Z' FROM trip_invite_links WHERE id='${ids.revoked}';`,
      // A slot reserved before: it admits nobody, and giving it back does not make the link work again.
      slot, `SELECT (r->>'ok')||' '||(r->>'reason') FROM trip_kernel_execute(${jsonLiteral(join)}) r;`,
      `SELECT release_invite_link_slot('${ids.limited}');`, slot, cancelled,
      // Made by the API afterwards. Neither a second install nor the rollback and a new install touches it.
      add(ids.later, "max_uses", "NULL"), inside(MIGRATION), cancelled, inside(ROLLBACK), cancelled, inside(MIGRATION), cancelled, record,
      // Unless clients could read it again: then it is as exposed as the first ones were.
      `GRANT SELECT ON trip_invite_links TO anon;`, inside(MIGRATION), cancelled, record, `ROLLBACK;`].join("\n"));

    const all = (...left: string[]) => Object.values(ids).filter((id) => !left.includes(id)).sort().join(",");
    const [claimed, open, before, restBefore, after, restAfter, first, note, stamp, kept, held, refusedJoin, free, still, second, rolled, third, sameNote, reopened, ...notes] = out;
    assert.equal(claimed, "claimed");
    assert.equal(after, before, "nobody leaves a trip");
    assert.equal(restAfter, restBefore, "only revoked_at changed");
    assert.equal(first, all(ids.later), "every link, whatever its state");
    assert.ok(Number(open) > 1);
    assert.equal(note, NOTE);
    assert.deepEqual([stamp, kept], ["1 true", "t"], "one moment for all, and an earlier revocation keeps its own");
    assert.deepEqual([held, refusedJoin, free], ["1 1", "false TRIP_AUTH_NOT_LINK_HOLDER", "0 1"]);
    assert.deepEqual([still, second, rolled, third], [first, first, first, first]);
    assert.equal(sameNote, note, "the record outlives the rollback");
    assert.equal(reopened, all());
    assert.deepEqual(notes, [NOTE], "said once, also after a second install that cancelled");
    const [empty, ...kept_too] = exec(`BEGIN;\nUPDATE trip_members SET invite_link_id=NULL;\nDELETE FROM trip_invite_links;\n${NEVER_INSTALLED}\n${inside(MIGRATION)}\n${record}
      COMMENT ON TABLE trip_invite_links IS 'An older note.';\n${inside(MIGRATION)}\n${record}\nROLLBACK;`);
    assert.equal(empty, NOTE, "the same on a database that had no link");
    assert.deepEqual(kept_too, ["An older note.", NOTE]);
    assert.match(psql(`BEGIN;\n${inside(ROLLBACK)}\nROLLBACK;`).stderr, /cancelled links stay cancelled/i);
  });

  it("leaves no link from a client, whenever it was written, and no harm to one the API makes", async () => {
    await onOwnCopy("trip_invites", async () => {
      exec(`${OLD_RULES}\n${NEVER_INSTALLED}`);
      const waiting = (n: number) => `SELECT count(*)>=${n} FROM pg_locks WHERE relation='trip_invite_links'::regclass AND NOT granted`;
      const ids = { early: randomUUID(), late: randomUUID(), api: randomUUID() };
      const insert = (id: string, creator: string) => `INSERT INTO trip_invite_links(id,trip_id,token,created_by) VALUES('${id}','${trip}','token-${id}','${creator}');`;
      const client = `SELECT set_config('request.jwt.claim.sub','${people.stranger}',false), set_config('request.jwt.claims','{"role":"authenticated","sub":"${people.stranger}"}',false); SET ROLE authenticated;`;
      // Lining the sessions up takes longer than the file waits for a table, so here it waits longer.
      const patient = MIGRATION.replace("lock_timeout='200ms'", "lock_timeout='60s'");
      assert.ok(patient !== MIGRATION);

      // Written before the lock, committed only once everybody else waits.
      const early = run(`${client} BEGIN; ${insert(ids.early, people.stranger)} RESET ROLE;
        DO $$ BEGIN FOR i IN 1..600 LOOP EXIT WHEN (SELECT count(*)>=3 FROM pg_locks WHERE relation='trip_invite_links'::regclass AND NOT granted); PERFORM pg_sleep(0.05); END LOOP; END $$; COMMIT;`);
      await until("the client's insert", `SELECT count(*)>0 FROM pg_locks WHERE relation='trip_invite_links'::regclass AND mode='RowExclusiveLock' AND granted`);
      const migration = install(patient);
      await until("the migration", waiting(1));
      const late = run(`${client} ${insert(ids.late, people.stranger)}`);
      const api = run(`SET ROLE service_role; ${insert(ids.api, people.owner)}`);
      const [e, m, l, a] = await Promise.all([early, migration, late, api]);

      assert.deepEqual([e.status, m.status, a.status], [0, 0, 0], e.stderr + m.stderr + a.stderr);
      assert.notEqual(l.status, 0);
      assert.match(l.stderr, /permission denied for table trip_invite_links/);
      assert.deepEqual(rows(`SELECT id::text, revoked_at IS NOT NULL AS cancelled FROM trip_invite_links WHERE id IN ('${ids.early}','${ids.late}','${ids.api}') ORDER BY 2`),
        [{ id: ids.api, cancelled: false }, { id: ids.early, cancelled: true }]);
      assert.equal(scalar(`SELECT count(*) FROM schema_migration_ledger WHERE filename='4396_trip_invite_access.sql' AND applied_by='ci'`), "1");
    });
  });

  it("neither ends nor is ended by a claim, a repair, a join or a revocation, and gives up without a trace", async () => {
    await onOwnCopy("trip_invite_locks", async () => {
      exec(`${OLD_RULES}\n${NEVER_INSTALLED}`);
      const ids = { claim: randomUUID(), join: randomUUID(), revoke: randomUUID(), stranded: randomUUID() };
      const guests = [0, 1, 2, 3].map((n) => seedUser(`invite_guest${n}`)) as [string, string, string, string];
      exec(Object.values(ids).map((id) => `INSERT INTO trip_invite_links(id,trip_id,token,created_by,max_uses) VALUES('${id}','${trip}','token-${id}','${people.owner}',50);`).join("\n") + `
        INSERT INTO trip_invite_link_attempts(link_id,user_id,claimed_at) VALUES('${ids.stranded}','${people.stranger}',now()-interval '1 day'),
          ('${ids.join}','${guests[0]}',now()),('${ids.join}','${guests[1]}',now());`);
      const state = `SELECT (SELECT md5(string_agg(l::text,'' ORDER BY id)) FROM trip_invite_links l)||coalesce(obj_description('trip_invite_links'::regclass),' none')
        ||(SELECT relacl::text FROM pg_class WHERE oid='trip_invite_links'::regclass)||(SELECT count(*) FROM pg_policy WHERE polrelid IN ('trip_invite_links'::regclass,'trips'::regclass))
        ||(SELECT count(*) FROM schema_migration_ledger WHERE filename='4396_trip_invite_access.sql')`;

      // The statements of the API, each as the transaction it is.
      const join = (guest: string) => `SELECT trip_kernel_execute(${jsonLiteral(command({ actor_user_id: guest, trip_id: trip, type: "JOIN_VIA_LINK",
        payload: { invite_link_id: ids.join, joined_at: new Date().toISOString() } }))})->>'ok';`;
      const plainJoin = (guest: string) => `INSERT INTO trip_members(trip_id,user_id,role,status,invite_link_id) VALUES('${trip}','${guest}','member','accepted','${ids.join}');`;
      const claim = (guest: string) => `SELECT claim_invite_link_slot_for_user('${ids.claim}','${guest}');`;
      const repair = `SELECT count(*) FROM reconcile_invite_link_slots(5);`;
      const revoke = `UPDATE trip_invite_links SET revoked_at=now() WHERE id='${ids.revoke}';`;
      /** Nobody was picked to end a deadlock. Before 4487 a repair that finds a slot fails for a reason of its own. */
      const repairs = scalar("SELECT md5(prosrc)<>'acf7d2ea31a9aadf7d52f3fe6e0f2aca' FROM pg_proc WHERE oid='public.reconcile_invite_link_slots(integer)'::regprocedure") === "t";
      const fine = (who: string, r: { status: number | null; stderr: string }) => {
        assert.doesNotMatch(r.stderr, /deadlock|lock timeout/, who);
        if (who !== "repair" || repairs) assert.equal(r.status, 0, `${who}: ${r.stderr}`);
      };

      // A transaction somebody left open on trips. The file gives up, and trips answer all the while.
      const was = scalar(state);
      const idle = run(`BEGIN; SELECT count(*) FROM trips; DO $$ BEGIN FOR i IN 1..1200 LOOP
        EXIT WHEN EXISTS(SELECT FROM pg_class WHERE relname='let_go'); PERFORM pg_sleep(0.05); END LOOP; END $$; COMMIT;`);
      await until("the open transaction", `SELECT count(*)>0 FROM pg_locks WHERE relation='trips'::regclass AND granted AND pid<>pg_backend_pid()`);
      let settled = false, answered = 0;
      const refusedInstall = install().finally(() => { settled = true; });
      while (!settled) { fine("a read of trips", await run(`SET lock_timeout='5s'; SELECT count(*) FROM trips;`)); answered++; }
      const gaveUp = await refusedInstall;
      assert.notEqual(gaveUp.status, 0);
      assert.match(gaveUp.stderr, /stayed in use\. Nothing was changed; install it again/);
      assert.ok(answered > 1);
      assert.equal(scalar(state), was, "nothing changed and no receipt");
      exec(`CREATE TABLE public.let_go();`);
      fine("the open transaction", await idle);
      exec(`DROP TABLE public.let_go;`);

      // Everybody arrives while the links are being cancelled: the trigger holds that up until they wait.
      exec(`CREATE FUNCTION wait_for_the_others() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
          IF NEW.id='${ids.claim}' AND OLD.revoked_at IS NULL THEN FOR i IN 1..1200 LOOP
            EXIT WHEN (SELECT count(DISTINCT pid)>=6 FROM pg_locks WHERE NOT granted AND database=(SELECT oid FROM pg_database WHERE datname=current_database()));
            PERFORM pg_sleep(0.05); END LOOP; END IF; RETURN NEW; END $$;
        CREATE TRIGGER wait_for_the_others BEFORE UPDATE ON trip_invite_links FOR EACH ROW EXECUTE FUNCTION wait_for_the_others();`);
      const first = install();
      await until("the cancelling", `SELECT count(*)>0 FROM pg_locks WHERE relation='trip_invite_links'::regclass AND mode='RowExclusiveLock' AND granted`);
      const arrivals = { claim: claim(guests[2]), repair, join: join(guests[0]), "plain join": plainJoin(guests[3]), revoke,
        cleanup: `SELECT count(*) FROM cleanup_stale_invite_link_attempts();` };
      const results = await Promise.all(Object.entries(arrivals).map(async ([who, sql]) => [who, await run(sql)] as const));
      fine("4396", await first);
      for (const [who, r] of results) {
        // Since 4470 the row of a new member waits for the link as well: one that is cancelled by then admits nobody here either.
        if (who === "plain join" && scalar("SELECT to_regprocedure('public.trip_members_link_still_open()') IS NOT NULL") === "t") {
          assert.notEqual(r.status, 0);
          assert.match(r.stderr, /invite_link_closed/);
        } else fine(who, r);
      }
      assert.equal(results.find(([who]) => who === "join")![1].stdout, "false\n", "a cancelled link admits nobody");
      exec(`DROP FUNCTION wait_for_the_others() CASCADE; DELETE FROM trip_members WHERE user_id='${guests[3]}';`);

      // Each is half way, holding what it takes first, when the file asks for its tables.
      const asked = `DO $$ BEGIN FOR i IN 1..3000 LOOP
        IF EXISTS(SELECT FROM pg_locks WHERE mode='AccessExclusiveLock' AND NOT granted AND database=(SELECT oid FROM pg_database WHERE datname=current_database())) THEN RETURN; END IF;
        PERFORM pg_sleep(0.01); END LOOP; RAISE 'the file never asked'; END $$;`;
      exec(`UPDATE trip_invite_links SET revoked_at=NULL WHERE id='${ids.join}';`);
      const tripFirst = `SELECT id FROM trips WHERE id='${trip}' FOR UPDATE;`;
      for (const [who, held, rest] of [
        ["join", tripFirst, join(guests[1])],
        ["plain join", tripFirst, plainJoin(guests[3])],
        ["claim", `SELECT count(*) FROM trip_invite_link_attempts;`, claim(guests[3])],
        ["claim", claim(guests[0]), ``],
        ["repair", `SELECT a.user_id FROM trip_invite_link_attempts a JOIN trip_invite_links l ON l.id=a.link_id FOR UPDATE OF a SKIP LOCKED;`, repair],
        ["revoke", `SELECT count(*) FROM trip_invite_links;`, revoke],
      ] as const) {
        const session = run(`BEGIN; ${held} SELECT 'holds'; ${asked} ${rest} COMMIT;`);
        await until(who, `SELECT count(*)>0 FROM pg_locks WHERE relation IN ('trips'::regclass,'trip_invite_links'::regclass,'trip_invite_link_attempts'::regclass) AND granted AND pid<>pg_backend_pid()`);
        const again = await install();
        const r = await session;
        fine(`4396 against a ${who}`, again); fine(who, r);
        if (who === "join") assert.match(r.stdout, /true\n$/, "the join goes first");
      }
      await until("the counters", `SELECT count(*)=0 FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid()`);
      assert.equal(scalar(`SELECT deadlocks FROM pg_stat_database WHERE datname=current_database()`), "0");
    });
  });
});

// 4399 closed these to clients; the row policies and older files proved above are still there.
import { clientRightsAsBefore4399 } from "./clientRights.js";
clientRightsAsBefore4399("trips");
