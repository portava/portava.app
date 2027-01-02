/**
 * The first save of one setting changes that setting and no other.
 *
 * Without a row, a person's memories follow the visibility of each memory, and
 * every category is in the daily digest. The column defaults say something else
 * (memories_visible 'circle', digest_enabled false). So the first switch that
 * somebody moved also closed their memories to strangers, or ended the digest of
 * a category. A made-up table hides this, because it has no column defaults:
 * here each new row gets the ones of the database.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/settingsFirstSave.test.ts
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import express from "express";
import { _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import { makeChoicesDb, type ChoicesDb } from "./helpers/choicesDb.js";
import passportStampsRouter from "../routes/passportStamps.js";
import { loadCollectionVisibility } from "../services/passport/PassportProjectionService.js";
import { NotificationPreferenceService } from "../services/notifications/NotificationPreferenceService.js";

const ME = "cc000000-0000-4000-a000-000000000041";
type Row = Record<string, any>;

const baseline = readFileSync(new URL("../../baseline/20260819_baseline_structure.sql", import.meta.url), "utf8");
/** The column defaults of a table, words and switches only. */
function columnDefaults(table: string): Row {
  const body = baseline.split(`CREATE TABLE public.${table} (`)[1]!.split("\n);")[0]!;
  return Object.fromEntries([...body.matchAll(/^ {4}(\w+) (?:text|boolean) DEFAULT (?:'(\w+)'::text|(true|false)) NOT NULL/gm)]
    .map(([, column, word, flag]) => [column, word ?? flag === "true"]));
}
/** A database in which a new row of `table` gets the column defaults, as soon as it is written. */
function world(table: string, rows: Row[] = []): ChoicesDb {
  const defaults = columnDefaults(table), held: Row[] = [];
  const add = held.push.bind(held);
  held.push = (...made) => add(...made.map((row) => ({ ...defaults, ...row })));
  held.push(...rows);
  const db = makeChoicesDb({ profiles: [{ id: ME, account_status: "active" }], profile_privacy_settings: [], [table]: held });
  const client = { from: db.from, auth: { getUser: async () => ({ data: { user: { id: ME } }, error: null }) } };
  _setTestClient(client as any, true);
  _setTestServiceClient(client as any);
  return db;
}

describe("PATCH /me/passport/visibility-preferences", () => {
  const TABLE = "passport_visibility_preferences";
  let server: Server, base = "";
  before(async () => {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { (req as any).log = { info() {}, warn() {}, error() {}, debug() {} }; next(); });
    app.use("/api", passportStampsRouter);
    server = createServer(app);
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", () => done()));
    base = `http://127.0.0.1:${(server.address() as any).port}/api`;
  });
  after(() => { _setTestClient(null as any, false); _setTestServiceClient(null as any); server.close(); });
  const save = async (patch: Row) => {
    const res = await fetch(`${base}/me/passport/visibility-preferences`, {
      method: "PATCH", headers: { authorization: "Bearer t", "content-type": "application/json" }, body: JSON.stringify(patch),
    });
    return { status: res.status, body: await res.json() as Row };
  };
  const stranger = (db: ChoicesDb) => loadCollectionVisibility(db as any, ME, "public");

  it("the first switch does not close the person's memories to others", async () => {
    const db = world(TABLE);
    assert.deepEqual(await stranger(db), { stamps: true, memories: true }, "before: each memory by its own visibility");
    const { status, body } = await save({ showCityMap: false });
    assert.equal(status, 200);
    assert.deepEqual([body.showCityMap, body.showNeighborhoods, body.defaultMemoryVisibility], [false, true, "private"]);
    assert.deepEqual(await stranger(db), { stamps: true, memories: true }, "after: the same");
    assert.equal(db.tables[TABLE]!.length, 1);
  });

  it("a row that is there keeps who may see the memories", async () => {
    for (const memories_visible of ["private", "circle", "public"]) {
      const db = world(TABLE, [{ user_id: ME, memories_visible, stamps_visible: "private" }]);
      assert.equal((await save({ showPlanStamps: false })).status, 200);
      const row = db.tables[TABLE]![0]!;
      assert.deepEqual([row.memories_visible, row.stamps_visible, row.show_plan_stamps], [memories_visible, "private", false]);
    }
  });

  it("says so when the row could not be made, and changes nothing", async () => {
    const db = world(TABLE), from = db.from, writes: Row[] = [];
    db.from = (table) => {
      const query = from(table);
      if (table === TABLE) query.upsert = (sent: Row) => { writes.push(sent); const failed = Promise.resolve({ data: null, error: { message: "down", code: "57P01" } }); return Object.assign(failed, { select: () => Object.assign(failed, { single: () => failed }) }); };
      return query;
    };
    const client = { from: db.from, auth: { getUser: async () => ({ data: { user: { id: ME } }, error: null }) } };
    _setTestClient(client as any, true);
    assert.equal((await save({ showCityMap: false })).status, 500);
    assert.equal(writes.length, 1, "after a first write that failed there is no second one");
  });
});

describe("the switches of one notification category", () => {
  const TABLE = "notification_category_preferences";
  async function after(patch: Row, stored: Row[] = [], category: "pulse" | "telegraph" = "pulse") {
    const db = world(TABLE, stored);
    const service = new NotificationPreferenceService(db as any);
    await service.upsertCategoryPreferences(ME, category, patch);
    const all = await service.getCategoryPreferences(ME);
    assert.equal(all.length, 1);
    const { inAppEnabled, pushEnabled, digestEnabled } = all[0]!;
    return { inAppEnabled, pushEnabled, digestEnabled };
  }
  const released = { inAppEnabled: true, pushEnabled: true, emailEnabled: false, digestEnabled: false }; // what an older app sends with every change

  it("turning push off leaves the digest on", async () =>
    assert.deepEqual(await after({ pushEnabled: false }), { inAppEnabled: true, pushEnabled: false, digestEnabled: true }));

  it("so it does when an older app sends all four values", async () => {
    assert.deepEqual(await after({ ...released, pushEnabled: false }), { inAppEnabled: true, pushEnabled: false, digestEnabled: true });
    assert.deepEqual(await after({ ...released, inAppEnabled: false }), { inAppEnabled: false, pushEnabled: true, digestEnabled: true });
  });

  it("a category without a digest is not said to have one", async () =>
    assert.equal((await after({ pushEnabled: false }, [], "telegraph")).digestEnabled, false));

  it("turning the digest off ends it, in every app", async () => {
    assert.equal((await after({ digestEnabled: false })).digestEnabled, false);
    assert.equal((await after(released)).digestEnabled, false);
  });

  it("a digest that is off stays off when another switch is moved", async () => {
    const off = [{ user_id: ME, category: "pulse", digest_enabled: false }];
    assert.equal((await after({ pushEnabled: false }, off)).digestEnabled, false);
    assert.equal((await after({ ...released, pushEnabled: false }, off)).digestEnabled, false);
  });

  it("an older app can turn it off once the category has a row", async () =>
    assert.deepEqual(await after({ ...released, pushEnabled: false }, [{ user_id: ME, category: "pulse", push_enabled: false, digest_enabled: true }]),
      { inAppEnabled: true, pushEnabled: false, digestEnabled: false }));
});
