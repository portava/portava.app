/**
 * A public trip can be found until its owner switches that off (the owner's decision of 2026-12-24). The change is SQL, so it
 * is a proposal (proposals/trip_shown_in_discovery.sql); this suite applies it to the migrated schema and takes it back.
 * Trips are made and changed through the real routes, with the trip kernel on, as in production, and off.
 *
 * Run (loopback; unsandboxed): LOCAL_DB_URL=... node --import tsx/esm --test src/test/db/tripShownInDiscovery.db.test.ts
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { PRESSED_SKIP_REASON, openPressedLayoverDb, type PressedDb, type PressedUser } from "./pressedLayoverDb.js";
import { productionBaseFlags, startPressedLayoverApp, type PressedApp } from "./pressedLayoverApp.js";

const sql = (name: string) => readFileSync(new URL(`./proposals/${name}`, import.meta.url), "utf8");
const [APPLY, UNDO] = [sql("trip_shown_in_discovery.sql"), sql("trip_shown_in_discovery.rollback.sql")];
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

describe("a public trip is found until its owner switches that off", { skip: PRESSED_SKIP_REASON }, () => {
  let db: PressedDb, app: PressedApp, owner: PressedUser, stranger: PressedUser, found: string | undefined;
  const one = async (q: string) => (await db.query<any>(q))[0];
  const startsAs = async (): Promise<string> => (await one("SELECT column_default AS d FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'trips' AND column_name = 'show_in_discovery'")).d;
  const shown = async (id: string) => (await one(`SELECT show_in_discovery AS s FROM public.trips WHERE id = '${id}'`)).s;

  before(async () => {
    db = await openPressedLayoverDb();
    found = await startsAs();
    await db.exec(UNDO);
    await productionBaseFlags(db);
    const routers = await Promise.all([import("../../routes/trips.js"), import("../../routes/discoverySearch.js")]);
    app = await startPressedLayoverApp(db, { extraRouters: routers.map((m) => (m as any).default) });
    owner = await db.seedUser("owner"); stranger = await db.seedUser("stranger");
  });
  after(async () => {
    await app?.close();
    if (found) await db.exec(found === "true" ? APPLY : UNDO);
    await db?.close();
  });

  const create = async (title: string, visibility?: string): Promise<string> => {
    const r = await app.call("POST", "/api/trips", owner, { title, destinationCity: "Tokyo", startDate: day(30), endDate: day(34), ...(visibility ? { visibility } : {}) }, { "Idempotency-Key": randomUUID() });
    assert.equal(r.status, 201, r.raw);
    return r.body.id;
  };
  const save = async (id: string, body: object) => { const r = await app.call("PATCH", `/api/trips/${id}`, owner, body, { "Idempotency-Key": randomUUID() }); assert.equal(r.status, 200, r.raw); };
  const finds = async (word: string): Promise<string[]> => {
    const r = await app.call("GET", `/api/discovery/search?type=trips&q=${word}`, stranger);
    assert.equal(r.status, 200, r.raw);
    return r.body.results.map((x: any) => x.id);
  };

  for (const kernelOn of [true, false]) it(`kernel flag ${kernelOn ? "on" : "off"}: found from the start, not while it is private, never again once switched off`, async () => {
    await db.setFlag("trip_kernel_enabled", kernelOn);
    const word = kernelOn ? "Bukharatrip" : "Khivatrip";
    const before = await create(`${word} before`, "public");
    assert.deepEqual([await shown(before), await finds(word)], [false, []], "as it is without the proposal");

    await db.exec(APPLY);
    try {
      assert.deepEqual([await shown(before), await finds(word)], [false, []], "a trip that exists is not switched on");
      const open = await create(`${word} open`, "public"), quiet = await create(`${word} quiet`, "private"), unsaid = await create(`${word} unsaid`);
      assert.deepEqual([await shown(open), await finds(word)], [true, [open]], "neither the private one nor the one that said nothing");
      await save(quiet, { visibility: "public" });
      assert.deepEqual((await finds(word)).sort(), [open, quiet].sort(), "a private trip that is made public");
      await save(open, { showInDiscovery: false });
      await save(open, { title: `${word} renamed` });
      await save(open, { visibility: "private" });
      await save(open, { visibility: "public" });
      assert.deepEqual([await shown(open), await finds(word)], [false, [quiet]], "off stays off, whatever else is saved");
      assert.equal(await shown(unsaid), true);

      await db.exec(UNDO);
      const later = await create(`${word} later`, "public");
      assert.deepEqual([await shown(later), await shown(quiet)], [false, true], "the way back changes no trip");
    } finally { await db.exec(UNDO); }
  });
});
