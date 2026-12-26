import { test } from "node:test";
import assert from "node:assert/strict";
import { writeNotification, insertInAppNotice } from "../services/notifications/notificationWriter.js";

const baseline = { filename: "4022_telegraph_receipt_and_window_compatibility.sql", checksum: "e053982f1d61d16b97bd149506a89e497861d20b9de8a65085484975b35c0db5" };
const atomic = { filename: "4362_notification_atomic_delivery.sql", checksum: "b58b537c0bd2923839b4420f10c1f397e412523456806d3a102b2c6f0cbd9fe2" };
const cutover = { filename: "4387_notification_cutover.sql", checksum: "4a4b314605bebab03f392a37b032de6e9fe150ef5b78c77a6590a5878de15196" };
const all = [cutover, baseline, atomic];
const row = { user_id: "recipient", id: "notice" };
const created = { data: { outcome: "created", row }, error: null };

function client(rows: typeof all, answer: unknown = created, count = rows.length) {
  const calls: string[] = [];
  const db = {
    from(name: string) {
      if (name === "schema_migration_ledger") return { select: () => ({ in: () => ({ data: rows, count }) }) };
      return { insert: () => {
        calls.push(name);
        return { error: null, select: () => ({ single: () => ({ data: row, error: null }) }) };
      }};
    },
    rpc(name: string, params: any) {
      calls.push(name);
      assert.deepEqual(params.p_row, row);
      if (answer instanceof Error) throw answer;
      return answer;
    },
  };
  return { db: db as any, calls };
}

test("beta notification writes", async t => {
  const prior = process.env.PORTAVA_DEPLOYMENT_ENV;
  process.env.PORTAVA_DEPLOYMENT_ENV = "beta";
  t.after(() => {
    if (prior === undefined) delete process.env.PORTAVA_DEPLOYMENT_ENV;
    else process.env.PORTAVA_DEPLOYMENT_ENV = prior;
  });
  for (const rows of [[baseline], all]) {
    await t.test("complete schema with " + rows.length + " receipt(s)", async () => {
      const { db, calls } = client(rows);
      assert.deepEqual((await writeNotification(db, row)).data, row);
      assert.equal((await insertInAppNotice(db, row)).error, null);
      assert.deepEqual(calls, Array(2).fill(rows === all ? "notification_insert_unless_duplicate" : "notifications"));
    });
  }
  await t.test("empty, mixed, truncated or corrupt ledger stops both paths", async () => {
    for (const rows of [[], [atomic], [baseline, atomic], [baseline, cutover], [baseline, baseline],
                        [baseline, atomic, { ...cutover, checksum: "backfill" }], [baseline]]) {
      const { db, calls } = client(rows, created, rows.length === 1 ? 3 : rows.length);
      assert.ok((await writeNotification(db, row)).error);
      assert.ok((await insertInAppNotice(db, row)).error);
      assert.deepEqual(calls, []);
    }
  });
  await t.test("no fallback after timeout, refusal or invalid proof", async () => {
    for (const result of [new Error("timeout"), { error: { code: "PGRST202" } }, { data: null },
      { data: { outcome: "created", row: { ...row, user_id: "another" } } },
      { data: { outcome: "created", row: { ...row, id: "another" } } }]) {
      const { db, calls } = client(all, result);
      assert.ok((await writeNotification(db, row)).error);
      assert.deepEqual(calls, ["notification_insert_unless_duplicate"]);
    }
  });
  await t.test("withheld notice is never reported as delivered", async () => {
    const { db } = client(all, { data: { outcome: "duplicate", reason: "consent_withheld" } });
    assert.equal((await writeNotification(db, row)).duplicate, true);
    assert.ok((await insertInAppNotice(db, row)).error);
  });
});
