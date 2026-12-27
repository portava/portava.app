import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";

// The rule "Money returned by hand" for a restored backup: docs/qualification/rc-capture-withdrawal/DRAIN.md.
const root = new URL("../../../../", import.meta.url);
const migrations = new URL("artifacts/api-server/src/migrations/", root);
const page = (name: string) => new URL(`docs/qualification/rc-capture-withdrawal/${name}`, root);
const sql = readdirSync(migrations).filter(f => f.endsWith(".sql")).sort()
  .map(f => readFileSync(new URL(f, migrations), "utf8").split("\n").map(l => l.replace(/^\s*--.*$/, "")).join("\n"));

type Table = { name: string; text: string; parents: string[] };
const tables: Table[] = sql.flatMap(text => [...text.matchAll(/CREATE TABLE (?:IF NOT EXISTS )?public\.(\w+)\s*\([\s\S]*?\n\s*\);|CREATE TABLE (?:IF NOT EXISTS )?public\.(\w+)\s*\([\s\S]*?\)\);/g)]
  .map(m => ({ name: (m[1] ?? m[2])!, text: m[0], parents: [...m[0].matchAll(/REFERENCES public\.(\w+)/g)].map(r => r[1]!) })));

/** Every table that hangs on a Trail payment, each after the one it names. */
function hanging(): Table[] {
  const found = [tables.find(t => t.name === "trail_fare_bookings")!];
  for (let grew = true; grew;) {
    grew = false;
    for (const t of tables) if (!found.includes(t) && t.parents.some(p => found.some(f => f.name === p))) { found.push(t); grew = true; }
  }
  return found;
}
/** The numbered list of the rule, in the order in which the page takes the tables over. */
function takenOver(): string[] {
  const part = readFileSync(page("DRAIN.md"), "utf8").split("\n### Money returned by hand\n")[1]?.split(/\n##+ /)[0] ?? "";
  return [...part.matchAll(/^ *\| \d \| `(\w+)`/gm)].map(m => m[1]!);
}
const compare = () => existsSync(page("compare-after-restore.sql")) ? readFileSync(page("compare-after-restore.sql"), "utf8") : "";

async function database(): Promise<PGlite> {
  const db = new PGlite();
  // Only the marks that the comparison asks the journal for.
  await db.exec("CREATE TABLE public.payment_transactions (scope text NOT NULL, idempotency_key text NOT NULL)");
  for (const t of hanging()) await db.exec(t.text);
  for (const text of sql) for (const m of text.matchAll(/ALTER TABLE public\.(\w+)\s+ADD COLUMN[\s\S]*?;/g)) {
    if (hanging().some(t => t.name === m[1])) await db.exec(m[0]);
  }
  return db;
}
const PAID = "10000000-0000-4000-8000-000000000001", ALLOWED = "10000000-0000-4000-8000-000000000002";
const WHO = "20000000-0000-4000-8000-000000000001", ENTRY = "30000000-0000-4000-8000-000000000001";
const T = "2026-12-20T10:00:00Z", JOURNAL = "a".repeat(64);

/** What both databases hold: one payment that was taken and one that was only allowed. */
async function backup(db: PGlite) {
  for (const [n, id] of [PAID, ALLOWED].entries()) {
    await db.query(`INSERT INTO trail_fare_bookings VALUES ('carrier', $1, '{}', $2, 0, $3, '{}', NULL)`, [`b${n}`, id, WHO]);
    await db.query(`INSERT INTO trail_fare_instructions (id, request_id, trip_id, version_id, quote_id, line_index, payer, issuer, booking, native_receipt, material, valid_until, created_at)
      VALUES ($1, $2, $2, $2, $1, 0, $2, 'carrier', $3, 'r', '{}', 1, $4)`, [id, WHO, `b${n}`, T]);
  }
  await db.query(`INSERT INTO trail_fare_intent_links VALUES ($1, 'fake', 'pi_1', 'platform', NULL, $2)`, [PAID, T]);
  await db.query(`INSERT INTO trail_fare_observations VALUES ($1, $2, 0, 1000, 3, 0, 'succeeded')`, [PAID, T]);
  await db.query(`INSERT INTO trail_fare_credit_requests (instruction, credit, amount_minor, command_key, asked_at) VALUES ($1, 'c1', 400, 'k1', $2)`, [PAID, T]);
}
/** What happened after the backup, and is therefore only in the damaged database. */
async function since(db: PGlite) {
  await db.query(`UPDATE trail_fare_bookings SET cancellation_receipt = 'gone' WHERE booking = 'b0'`);
  await db.query(`UPDATE trail_fare_instructions SET held_credits = '{"c2":1}', case_sends = '{"c1":400}', case_closed_for = '{"left":400}' WHERE id = $1`, [PAID]);
  await db.query(`UPDATE trail_fare_credit_requests SET closed_ref = 'CASE-1' WHERE instruction = $1`, [PAID]);
  await db.query(`INSERT INTO trail_fare_outside_returns (id, instruction, amount_minor, answer, credit, case_ref, credits, back_minor, bank_minor, direct_minor, recorded_by, recorded_at)
    VALUES ($1, $2, 400, 'sent', 'c1', 'CASE-1', '{}', 0, 0, 0, $3, $4)`, [ENTRY, PAID, WHO, T]);
  await db.query(`INSERT INTO trail_fare_disputes VALUES ($1, 'fake', 'd1', $2, 0, 'needs_response', 100, 'USD')`, [PAID, T]);
  // Allowed before the backup, taken after it.
  await db.query(`UPDATE trail_fare_instructions SET claimed_at = $2, capture_claimed_at = $2 WHERE id = $1`, [ALLOWED, T]);
  await db.query(`INSERT INTO trail_fare_intent_links VALUES ($1, 'fake', 'pi_2', 'platform', NULL, $2)`, [ALLOWED, T]);
  await db.query(`INSERT INTO trail_fare_observations VALUES ($1, $2, 0, 700, 3, 0, 'succeeded')`, [ALLOWED, T]);
  await db.query(`INSERT INTO trail_posted_fare_movements VALUES ($1, 'fake', 'ch_2', 'capture', 700, 'USD', $2)`, [ALLOWED, JOURNAL]);
  await db.query(`INSERT INTO payment_transactions VALUES ('trail_fare', $1)`, [JOURNAL]);
}
type Line = { name: string; key: string; field: string; checksum: string };
const read = async (db: PGlite) => ((await db.exec(compare())).find(r => r.fields.length === 4)?.rows ?? []) as Line[];
/** The lines of diff: what one of the two databases has and the other has not. */
async function differences(a: PGlite, b: PGlite): Promise<string[]> {
  const [x, y] = (await Promise.all([read(a), read(b)])).map(rows => new Map(rows.map(r => [`${r.name} ${r.key} ${r.field}`, r.checksum])));
  return [...new Set([...x!.keys(), ...y!.keys()])].filter(k => x!.get(k) !== y!.get(k)).sort();
}
async function takeOver(from: PGlite, to: PGlite, name: string) {
  const pk = (await to.query<{ c: string }>(`SELECT a.attname AS c FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
    WHERE i.indisprimary AND i.indrelid = $1::regclass`, [`public.${name}`])).rows.map(r => r.c);
  const rows = (await from.query<{ body: Record<string, unknown> }>(`SELECT to_jsonb(t) AS body FROM public.${name} t`)).rows;
  for (const { body } of rows) {
    const set = Object.keys(body).filter(c => !pk.includes(c)).map(c => `${c} = excluded.${c}`).join(", ");
    await to.query(`INSERT INTO public.${name} SELECT * FROM jsonb_populate_record(NULL::public.${name}, $1::jsonb) ON CONFLICT (${pk.join(", ")}) DO ${set ? `UPDATE SET ${set}` : "NOTHING"}`, [JSON.stringify(body)]);
  }
}

describe("money of a Trail payment after a backup was restored", () => {
  it("the rule and the comparison name every table that hangs on a Trail payment", () => {
    const names = hanging().map(t => t.name).sort();
    assert.ok(names.length >= 8 && names.includes("trail_fare_outside_returns"), names.join());
    assert.deepEqual(takenOver().slice().sort(), names);
    assert.deepEqual([...compare().matchAll(/FROM public\.(trail_\w+)/g)].map(m => m[1]).sort(), names);
  });

  it("the comparison finds what is missing, the order of the rule takes it over, and then nothing differs", async () => {
    const [damaged, restored] = [await database(), await database()];
    try {
      await backup(damaged); await backup(restored);
      assert.ok((await read(damaged)).length > 60);
      assert.deepEqual(await differences(damaged, restored), []);
      await since(damaged);
      const missing = await differences(damaged, restored);
      const seen = (name: string, id: string, field: string) => missing.some(l => l.startsWith(`${name} `) && l.includes(id) && l.endsWith(` ${field}`));
      for (const field of ["held_credits", "case_sends", "case_closed_for"]) assert.ok(seen("trail_fare_instructions", PAID, field), field);
      assert.ok(seen("trail_fare_instructions", ALLOWED, "claimed_at"));
      assert.ok(seen("trail_fare_credit_requests", PAID, "closed_ref"));
      assert.ok(seen("trail_fare_bookings", "b0", "cancellation_receipt"));
      assert.ok(seen("trail_fare_intent_links", ALLOWED, "intent"));
      assert.deepEqual([...new Set(missing.map(l => l.split(" ")[0]))].sort(), hanging().map(t => t.name).sort());

      for (const name of takenOver()) await takeOver(damaged, restored, name);
      // A movement that came without its journal entry is still a difference.
      assert.deepEqual(await differences(damaged, restored), [`trail_posted_fare_movements ["${ALLOWED}", "ch_2"] in_journal`]);
      await restored.query(`INSERT INTO payment_transactions VALUES ('trail_fare', $1)`, [JOURNAL]);
      assert.deepEqual(await differences(damaged, restored), []);
    } finally { await damaged.close(); await restored.close(); }
  });

  it("a payment that is missing altogether goes in before what hangs on it", async () => {
    const [damaged, empty] = [await database(), await database()];
    try {
      await backup(damaged); await since(damaged);
      await assert.rejects(takeOver(damaged, empty, "trail_fare_intent_links"), /foreign key/);
      const order = takenOver();
      assert.equal(order.length, hanging().length);
      for (const name of order) await takeOver(damaged, empty, name);
    } finally { await damaged.close(); await empty.close(); }
  });
});
