/**
 * A non-repeatable stamp is held at most once per person, whatever the number
 * of concurrent awarders or source objects. user_stamps_live_award_unique (2072)
 * is keyed per SOURCE, so two awards of one non-repeatable definition from two
 * bookings (two released reviews delivered at once, a stale worker after its
 * lease, two manual approvals) could each insert a live row.
 *
 * Executed: StampAwardEngine.awardStamp through the psql adapter as service_role
 * against the disposable schema with migration 4381_stamp_non_repeatable_once.
 * The two awards interleave at every await in one process (the adapter is
 * synchronous per statement), which is the read-then-insert window.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { after, before, describe, it } from "node:test";
import { HAVE_DB, LOCAL_DB_URL, exec, scalar, seedUser } from "./localDb.js";
import { creatorPsqlClient } from "./creatorLedgerPsqlClient.js";

const skip = !HAVE_DB && "requires a disposable schema from scripts/local-db";
const users: string[] = [];
const slugs: string[] = [];

function definition(repeatable: boolean): string {
  const slug = `fx_once_${randomUUID().slice(0, 8)}`;
  slugs.push(slug);
  exec(`INSERT INTO stamp_definitions(slug,name,stamp_type,category,rarity,is_active,is_repeatable)
    VALUES('${slug}','Fixture','rent_buddy','rent_buddy','rare',true,${repeatable})`);
  return slug;
}
const live = (user: string, slug: string) => Number(scalar(`SELECT count(*) FROM user_stamps s JOIN stamp_definitions d
  ON d.id=s.stamp_definition_id WHERE s.user_id='${user}' AND d.slug='${slug}' AND NOT s.is_revoked`));

/** One psql session as service_role, run asynchronously; `sqlText` controls its own transaction. */
function session(sqlText: string): Promise<{ status: number | null; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn("psql", ["-X", "-q", "-v", "ON_ERROR_STOP=1", "-At", LOCAL_DB_URL], { stdio: ["pipe", "ignore", "pipe"] });
    let err = "";
    child.stderr.setEncoding("utf8").on("data", (c: string) => { err += c; });
    child.on("close", (status) => resolve({ status, stderr: err }));
    child.stdin.end(`SET ROLE service_role;\n${sqlText}\n`);
  });
}
async function until(query: string, what: string, ms = 8000): Promise<void> {
  const t0 = Date.now();
  for (;;) {
    if (scalar(query) === "t") return;
    if (Date.now() - t0 > ms) throw new Error(`not observed within ${ms} ms: ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}
const sleeping = (tag: string) => `SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE query LIKE '%${tag}%' AND wait_event = 'PgSleep' AND pid <> pg_backend_pid())`;
const waitingOnLock = (tag: string) => `SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE query LIKE '%${tag}%' AND wait_event_type = 'Lock' AND pid <> pg_backend_pid())`;
const defId = (slug: string) => scalar(`SELECT id FROM stamp_definitions WHERE slug='${slug}'`)!;
const insertStamp = (user: string, slug: string) =>
  `INSERT INTO user_stamps(user_id,stamp_definition_id,source_type,source_id) VALUES('${user}','${defId(slug)}','rent_buddy','${randomUUID()}');`;
const awardEvents = (user: string, slug: string) => Number(scalar(`SELECT count(*) FROM stamp_award_events e JOIN stamp_definitions d
  ON d.id=e.stamp_definition_id WHERE e.user_id='${user}' AND d.slug='${slug}' AND e.status='awarded'`));

describe("non-repeatable stamps are held once", { skip }, () => {
  before(() => {
  });
  after(() => {
    const u = users.map((x) => `'${x}'`).join(",") || "NULL";
    exec(`SET LOCAL session_replication_role = replica;
      DELETE FROM user_stamps WHERE user_id IN (${u}); DELETE FROM stamp_progress WHERE user_id IN (${u}); DELETE FROM stamp_award_events WHERE user_id IN (${u});
      DELETE FROM stamp_definitions WHERE slug IN (${slugs.map((s) => `'${s}'`).join(",") || "NULL"});
      DELETE FROM profiles WHERE id IN (${u}); DELETE FROM auth.users WHERE id IN (${u});`, { single: true });
  });

  it("two concurrent awards from different sources leave one live stamp; a repeatable one is unaffected", async () => {
    const { awardStamp } = await import("../../services/passport/StampAwardEngine.js");
    const db = creatorPsqlClient({ flags: { stamp_system_v2_enabled: true } });
    const person = seedUser("stamponce"); users.push(person);
    const once = definition(false), many = definition(true);
    const award = (slug: string) => awardStamp(db, { userId: person, definitionSlug: slug, sourceType: "rent_buddy", sourceId: randomUUID() });

    const results = await Promise.all([award(once), award(once)]);
    assert.equal(live(person, once), 1, "one live non-repeatable stamp");
    assert.deepEqual(results.map((r) => r.awarded).sort(), [false, true]);
    assert.match(results.find((r) => !r.awarded)!.reason, /^already_(earned|awarded)$/, "the loser is told it is a duplicate, not a failure");
    assert.equal(awardEvents(person, once), 1, "the loser leaves no 'awarded' event claiming a stamp the person does not hold");

    await Promise.all([award(many), award(many)]);
    assert.equal(live(person, many), 2, "repeatable definitions keep one stamp per source");
    assert.throws(() => exec(`UPDATE stamp_definitions SET is_repeatable=false WHERE slug='${many}'`), /user_stamps_live_once/,
      "a definition cannot become non-repeatable while someone holds two live copies");

    // Revocation frees the slot, as the existing per-source index already allows.
    exec(`UPDATE user_stamps SET is_revoked=true WHERE user_id='${person}' AND stamp_definition_id=(SELECT id FROM stamp_definitions WHERE slug='${once}')`);
    assert.equal((await award(once)).awarded, true);
    assert.equal(live(person, once), 1);
  });

  /** An award that was recorded by a process that stopped before it stored the stamp. */
  function interrupted(person: string, slug: string): string {
    const source = randomUUID();
    exec(`INSERT INTO stamp_award_events(user_id,stamp_definition_id,source_type,source_id,idempotency_key,status)
      VALUES('${person}','${defId(slug)}','rent_buddy','${source}','${person}:${defId(slug)}:rent_buddy:${source}','awarded')`);
    return source;
  }

  it("two that finish one interrupted award at once leave its stamp and its record", async () => {
    const { awardStamp } = await import("../../services/passport/StampAwardEngine.js");
    const db = creatorPsqlClient({ flags: { stamp_system_v2_enabled: true } });
    const person = seedUser("stampheal"); users.push(person);
    const once = definition(false), sourceId = interrupted(person, once);
    const award = () => awardStamp(db, { userId: person, definitionSlug: once, sourceType: "rent_buddy", sourceId });
    const results = await Promise.all([award(), award()]);
    assert.equal(live(person, once), 1);
    assert.equal(awardEvents(person, once), 1, "the stamp comes from this award, so its record stays");
    assert.deepEqual(results.map((r) => r.reason).sort(), ["already_awarded", "awarded"]);
    assert.equal((await award()).reason, "already_awarded");
  });

  it("whose stamp refused the award cannot be read: the record stays until it can, and then goes", async () => {
    const { awardStamp } = await import("../../services/passport/StampAwardEngine.js");
    const db = creatorPsqlClient({ flags: { stamp_system_v2_enabled: true } });
    const person = seedUser("stampunread"); users.push(person);
    const once = definition(false), sourceId = interrupted(person, once);
    exec(insertStamp(person, once)); // held from another source
    let inserted = false;
    const unreadable: any = { select: () => unreadable, eq: () => unreadable, is: () => unreadable, maybeSingle: async () => ({ data: null, error: { code: "57014", message: "fixture" } }) };
    const failing = { ...db, from(table: string) {
      if (table !== "user_stamps") return db.from(table);
      if (inserted) return unreadable;
      const real = db.from(table), insert = real.insert.bind(real);
      real.insert = (row: unknown) => { inserted = true; return insert(row); };
      return real;
    } };
    const input = { userId: person, definitionSlug: once, sourceType: "rent_buddy", sourceId };
    assert.deepEqual(await awardStamp(failing as any, input), { awarded: false, reason: "eligibility_unavailable" });
    assert.ok(inserted);
    assert.deepEqual([live(person, once), awardEvents(person, once)], [1, 1]);
    assert.equal((await awardStamp(db, input)).reason, "already_earned");
    assert.deepEqual([live(person, once), awardEvents(person, once)], [1, 0]);
  });

  it("a REPEATABLE READ writer cannot add a second live copy that committed after its snapshot", async () => {
    const person = seedUser("stamprr"); users.push(person);
    const once = definition(false);
    const writer = session(`BEGIN ISOLATION LEVEL REPEATABLE READ;
      SELECT count(*) FROM user_stamps WHERE user_id='${person}';
      SELECT /* stamp-rr-A */ pg_sleep(1.5);
      ${insertStamp(person, once)}
      COMMIT;`);
    await until(sleeping("stamp-rr-A"), "the repeatable-read writer holds its snapshot");
    exec(insertStamp(person, once));
    const r = await writer;
    assert.equal(live(person, once), 1, "still one live stamp");
    assert.notEqual(r.status, 0, "the stale writer is refused");
    assert.match(r.stderr, /user_stamps_live_once|could not serialize/);
  });

  it("an award racing a definition becoming non-repeatable cannot leave two live copies (award first)", async () => {
    const person = seedUser("stampflip1"); users.push(person);
    const slug = definition(true);
    exec(insertStamp(person, slug));
    const award = session(`BEGIN; ${insertStamp(person, slug)} SELECT /* stamp-flip-A */ pg_sleep(1.5); COMMIT;`);
    await until(sleeping("stamp-flip-A"), "the award is inserted and uncommitted");
    const flip = session(`BEGIN; UPDATE stamp_definitions SET is_repeatable=false WHERE slug='${slug}' /* stamp-flip-B */; COMMIT;`);
    const [a, f] = await Promise.all([award, flip]);
    const repeatable = scalar(`SELECT is_repeatable FROM stamp_definitions WHERE slug='${slug}'`) === "t";
    assert.equal(a.status, 0, "the award that came first commits");
    assert.notEqual(f.status, 0, "the flip sees both live copies and is refused");
    assert.ok(repeatable && live(person, slug) === 2, "two live copies only while the definition stays repeatable");
  });

  it("an award racing a definition becoming non-repeatable cannot leave two live copies (flip first)", async () => {
    const person = seedUser("stampflip2"); users.push(person);
    const slug = definition(true);
    exec(insertStamp(person, slug));
    const flip = session(`BEGIN; UPDATE stamp_definitions SET is_repeatable=false WHERE slug='${slug}';
      SELECT /* stamp-flip-C */ pg_sleep(1.5); COMMIT;`);
    await until(sleeping("stamp-flip-C"), "the flip is applied and uncommitted");
    const award = session(`BEGIN; /* stamp-flip-D */ ${insertStamp(person, slug)} COMMIT;`);
    const [f, a] = await Promise.all([flip, award]);
    assert.equal(f.status, 0, "the flip that came first commits");
    assert.notEqual(a.status, 0, "the award waits for the flip, then sees a non-repeatable definition already held");
    assert.match(a.stderr, /user_stamps_live_once/);
    assert.equal(live(person, slug), 1);
  });
});
