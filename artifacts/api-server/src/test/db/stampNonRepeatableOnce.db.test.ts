/**
 * A non-repeatable stamp is held at most once per person, whatever the number
 * of concurrent awarders or source objects. user_stamps_live_award_unique (2072)
 * is keyed per SOURCE, so two awards of one non-repeatable definition from two
 * bookings (two released reviews delivered at once, a stale worker after its
 * lease, two manual approvals) could each insert a live row.
 *
 * Executed: StampAwardEngine.awardStamp through the psql adapter as service_role
 * against the disposable schema with the stamp_non_repeatable_once migration.
 * The two awards interleave at every await in one process (the adapter is
 * synchronous per statement), which is the read-then-insert window.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, before, describe, it } from "node:test";
import { HAVE_DB, exec, scalar, seedUser } from "./localDb.js";
import { creatorPsqlClient } from "./creatorLedgerPsqlClient.js";

const skip = !HAVE_DB && "requires a disposable schema from scripts/local-db";
const DRAFT = new URL("../../../migration-drafts/stamp_non_repeatable_once.sql", import.meta.url);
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

describe("non-repeatable stamps are held once", { skip }, () => {
  before(() => {
    if (scalar(`SELECT count(*) FROM pg_indexes WHERE indexname='user_stamps_live_once'`) === "0") exec(readFileSync(DRAFT, "utf8"));
  });
  after(() => {
    const u = users.map((x) => `'${x}'`).join(",") || "NULL";
    exec(`SET LOCAL session_replication_role = replica;
      DELETE FROM user_stamps WHERE user_id IN (${u}); DELETE FROM stamp_award_events WHERE user_id IN (${u});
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

    await Promise.all([award(many), award(many)]);
    assert.equal(live(person, many), 2, "repeatable definitions keep one stamp per source");
    assert.throws(() => exec(`UPDATE stamp_definitions SET is_repeatable=false WHERE slug='${many}'`), /user_stamps_live_once/,
      "a definition cannot become non-repeatable while someone holds two live copies");

    // Revocation frees the slot, as the existing per-source index already allows.
    exec(`UPDATE user_stamps SET is_revoked=true WHERE user_id='${person}' AND stamp_definition_id=(SELECT id FROM stamp_definitions WHERE slug='${once}')`);
    assert.equal((await award(once)).awarded, true);
    assert.equal(live(person, once), 1);
  });
});
