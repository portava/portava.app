/**
 * The approximate point the server derives for a gem that has none.
 *
 * The app sends only the exact point. A gem that is approximate or revealed
 * later then has no place for anybody but its submitter, so nobody finds it
 * nearby. What is measured here: who gets such a point, that it says the grid
 * cell and nothing finer, that every door that stores or edits a gem keeps it
 * right, and that the proposed SQL for the rows already stored computes the
 * same. That SQL is read and evaluated as text; no database ran it.
 *
 * Run: node --import tsx/esm --test src/test/hiddenGemApproximatePoint.test.ts
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { gemCeilingForItem } from "../lib/mediaLocationVisibility.js";
import { approximateCell, approximatePointToStore } from "../services/hiddenGems/gemApproximatePoint.js";
import { replayGemSubmission } from "../services/hiddenGems/gemSubmissionReplay.js";
import { markSensitive } from "../services/hiddenGems/HiddenGemModerationService.js";
import { submitGem, updateGem, updateGemAsGuide } from "../services/hiddenGems/HiddenGemService.js";
import { makeFailClosedClient } from "./helpers/failClosedSupabase.js";

const GEM = "10000000-0000-4000-a000-000000000100";
const OWNER = "10000000-0000-4000-a000-000000000002";
const LEVELS = ["approximate", "reveal_after_save", "reveal_after_acceptance"] as const;

const EXACT = { lat: 16.06312, lng: 108.21457 };
const CELL = approximateCell(EXACT.lat, EXACT.lng);

/** A fixed sequence, so a failure can be repeated. */
function points(count: number): Array<{ lat: number; lng: number }> {
  let seed = 20261223;
  const next = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const random = Array.from({ length: count }, () => ({ lat: next() * 180 - 90, lng: next() * 360 - 180 }));
  const edges = [-90, -89.99, -0.02, 0, 0.02, 16.06, 89.98, 90].flatMap((lat) => [-180, -179.99, 0, 0.02, 108.2, 180].map((lng) => ({ lat, lng })));
  return [...edges, ...random];
}

describe("the derived point is a grid cell and nothing finer", () => {
  it("is the same for every point of a cell", () => {
    const seen = new Set<string>();
    for (let i = -9; i <= 9; i += 1) {
      for (let j = -9; j <= 9; j += 1) {
        const p = approximateCell(CELL.lat + i * 0.001, CELL.lng + j * 0.001);
        seen.add(`${p.lat},${p.lng}`);
      }
    }
    assert.deepEqual([...seen], [`${CELL.lat},${CELL.lng}`]);
  });

  it("never lies further from the point than half a cell, and stays on the map", () => {
    for (const p of points(3000)) {
      const c = approximateCell(p.lat, p.lng);
      assert.ok(Math.abs(c.lat - p.lat) <= 0.01001, `${p.lat} -> ${c.lat}`);
      assert.ok(Math.abs(c.lat) <= 90 && Math.abs(c.lng) <= 180);
      const eastWest = Math.abs(((c.lng - p.lng + 540) % 360) - 180) * Math.cos((p.lat * Math.PI) / 180);
      // Beyond 85 degrees the meridians run together within one row, and a cell is wider than that.
      assert.ok(eastWest <= 0.0102 || Math.abs(p.lat) > 85, `${JSON.stringify(p)} -> ${c.lng}`);
    }
  });

  it("answers the centre of a cell with that centre, so a second derivation changes nothing", () => {
    for (const p of points(3000)) {
      const c = approximateCell(p.lat, p.lng);
      assert.deepEqual(approximateCell(c.lat, c.lng), c);
    }
  });

  it("uses the grid that decides whether a post is near a gem, so the two answers do not narrow the place down", () => {
    for (const p of [EXACT, { lat: -33.8571, lng: 151.2153 }, { lat: 64.1466, lng: -21.9426 }, { lat: 0.0003, lng: -0.0004 }]) {
      const gem = { canonical_place_id: null, sensitivity_level: "protected", latitude: p.lat, longitude: p.lng, approx_latitude: null, approx_longitude: null };
      const near = (lat: number, lng: number) => gemCeilingForItem([gem], { lat, lng }) !== null;
      const c = approximateCell(p.lat, p.lng);
      // How far the answer "near" reaches from the derived centre, in each direction: one and a half cells.
      // Counted in steps of a ten-thousandth of a degree, so an edge may fall one step apart.
      const reach = (dLat: number, dLng: number) => { let n = 0; while (near(c.lat + n * dLat, c.lng + n * dLng)) n += 1; return n; };
      assert.ok(Math.abs(reach(0.0001, 0) - reach(-0.0001, 0)) <= 1, "north and south reach equally far");
      assert.ok(Math.abs(reach(0, 0.0001) - reach(0, -0.0001)) <= 1, "and so do east and west");
      assert.ok(Math.abs(reach(0.0001, 0) - 300) <= 1, "to the far edge of the next cell");
    }
  });
});

describe("which gem gets one", () => {
  const at = (sensitivity_level: string, over: object = {}) =>
    approximatePointToStore({ sensitivity_level, latitude: EXACT.lat, longitude: EXACT.lng, approx_latitude: null, approx_longitude: null, ...over });
  const derived = { approx_latitude: CELL.lat, approx_longitude: CELL.lng };

  for (const level of LEVELS) {
    it(`${level}: derived when none was sent, or when the exact point was sent as the approximate one`, () => {
      assert.deepEqual(at(level), derived);
      assert.deepEqual(at(level, { approx_latitude: EXACT.lat }), derived);
      assert.deepEqual(at(level, { approx_latitude: EXACT.lat, approx_longitude: EXACT.lng }), derived);
    });

    it(`${level}: a point that was sent is not kept, however near or far, and a right one is not written again`, () => {
      assert.deepEqual(at(level, { approx_latitude: 16.0987, approx_longitude: 108.2345 }), derived);
      assert.deepEqual(at(level, { approx_latitude: EXACT.lat + 0.00001, approx_longitude: EXACT.lng }), derived, "a metre beside the place");
      assert.equal(at(level, derived), null);
    });

    it(`${level}: a derived point follows the exact one into another cell`, () => {
      const old = approximateCell(16.2, 108.4);
      assert.deepEqual(at(level, { approx_latitude: old.lat, approx_longitude: old.lng }), derived);
    });
  }

  for (const level of ["protected", "public", "something new", ""]) {
    it(`never for ${level || "a gem without a level"}`, () => assert.equal(at(level), null));
  }

  it("a gem without a whole exact point: none, and what it has is put on the grid or emptied", () => {
    assert.equal(at("approximate", { latitude: null }), null);
    const own = approximateCell(16.0987, 108.2345);
    assert.deepEqual(at("approximate", { latitude: null, approx_latitude: 16.0987, approx_longitude: 108.2345 }), { approx_latitude: own.lat, approx_longitude: own.lng });
    assert.deepEqual(at("approximate", { longitude: null, approx_latitude: 16.0987 }), { approx_latitude: null, approx_longitude: null });
  });
});

const row = (over: object = {}) => ({
  id: GEM, name: "Quiet cove", category: "nature", city: "Da Nang", status: "active", submitted_by: OWNER,
  sensitivity_level: "public", visibility: "public", latitude: EXACT.lat, longitude: EXACT.lng,
  approx_latitude: null, approx_longitude: null, created_at: "2026-10-01T00:00:00Z", updated_at: "2026-10-01T00:00:00Z", ...over,
});

function database(gem: object, over: object = {}) {
  const spec: any = { rows: { hidden_gems: [gem] }, inserted: {}, updated: {}, ...over };
  return { spec, db: makeFailClosedClient(spec) };
}

describe("every door that stores or edits a gem", () => {
  const input = (sensitivityLevel: any) => ({ submittedBy: OWNER, name: "Quiet cove", category: "nature", city: "Da Nang", latitude: EXACT.lat, longitude: EXACT.lng, sensitivityLevel }) as any;

  for (const level of LEVELS) {
    it(`a new ${level} gem is stored with the derived point`, async () => {
      const { spec, db } = database(row());
      await submitGem(db, input(level));
      const stored = spec.inserted.hidden_gems[0];
      assert.deepEqual([stored.approx_latitude, stored.approx_longitude], [CELL.lat, CELL.lng]);
      assert.deepEqual([stored.latitude, stored.longitude], [EXACT.lat, EXACT.lng]);
    });

    it(`a new ${level} gem sent with a point beside the exact one is stored with the derived one`, async () => {
      const { spec, db } = database(row());
      await submitGem(db, { ...input(level), approxLatitude: EXACT.lat + 0.00001, approxLongitude: EXACT.lng - 0.00001 });
      const stored = spec.inserted.hidden_gems[0];
      assert.deepEqual([stored.approx_latitude, stored.approx_longitude], [CELL.lat, CELL.lng]);
    });

    it(`an edit of a ${level} gem that sends such a point leaves the derived one stored`, async () => {
      const { spec, db } = database(row({ sensitivity_level: level, approx_latitude: CELL.lat, approx_longitude: CELL.lng }));
      const gem: any = await updateGem(db, GEM, OWNER, { approxLatitude: EXACT.lat + 0.00001, approxLongitude: EXACT.lng } as any);
      assert.deepEqual([gem.approx_latitude, gem.approx_longitude], [CELL.lat, CELL.lng]);
      for (const written of spec.updated.hidden_gems) assert.equal("approx_latitude" in written || "approx_longitude" in written, false, "nothing but the derived point is ever written");
    });
  }

  for (const level of ["protected", "public"]) {
    it(`a new ${level} gem is stored without one`, async () => {
      const { spec, db } = database(row());
      await submitGem(db, input(level));
      assert.deepEqual([spec.inserted.hidden_gems[0].approx_latitude, spec.inserted.hidden_gems[0].approx_longitude], [null, null]);
    });
  }

  const edits: Array<[string, (db: any, level: string) => Promise<unknown>]> = [
    ["the submitter's edit", (db, level) => updateGem(db, GEM, OWNER, { sensitivityLevel: level } as any)],
    ["the administrator's", (db, level) => markSensitive(db, GEM, level, "10000000-0000-4000-a000-000000000009")],
  ];
  for (const [name, edit] of edits) {
    it(`${name}: a gem that becomes approximate gets the point, and its date is not touched for it`, async () => {
      const { spec, db } = database(row());
      await edit(db, "approximate");
      assert.deepEqual(spec.updated.hidden_gems.at(-1), { approx_latitude: CELL.lat, approx_longitude: CELL.lng });
    });

    it(`${name}: a gem that becomes protected gets none`, async () => {
      const { spec, db } = database(row());
      await edit(db, "protected");
      assert.equal(spec.updated.hidden_gems.length, 1);
      assert.equal("approx_latitude" in spec.updated.hidden_gems[0], false);
    });
  }

  it("a guide's edit of a gem stored without the point gives it one", async () => {
    const GUIDE = "10000000-0000-4000-a000-000000000003";
    const { spec, db } = database(row({ sensitivity_level: "approximate" }));
    spec.rows.local_guide_profiles = [{ user_id: GUIDE, status: "active", city_expertise: ["Da Nang"] }];
    await updateGemAsGuide(db, GEM, GUIDE, { safetyNotes: "Slippery when wet" });
    assert.deepEqual(spec.updated.hidden_gems.at(-1), { approx_latitude: CELL.lat, approx_longitude: CELL.lng });
  });

  it("a refused second write leaves the edit standing and does not claim the point", async () => {
    let writes = 0;
    const { db } = database(row(), { failWritesOn: () => (++writes === 2 ? { message: "refused" } : null) });
    const gem: any = await updateGem(db, GEM, OWNER, { sensitivityLevel: "approximate" } as any);
    assert.equal(writes, 2);
    assert.equal(gem.sensitivity_level, "approximate");
    assert.equal(gem.approx_latitude, null);
  });
});

describe("the same submission sent twice", () => {
  const sent = { name: "Quiet cove", category: "nature", city: "Da Nang", latitude: EXACT.lat, longitude: EXACT.lng, sensitivityLevel: "approximate" } as any;
  async function replay(gem: object, input: any): Promise<number> {
    let status = 200;
    const res: any = { status: (s: number) => { status = s; return res; }, json: () => res, setHeader: () => res };
    assert.equal(await replayGemSubmission(res, database(gem).db, OWNER, GEM, input), true);
    return status;
  }

  it("is answered with the gem although the server added the point", async () => {
    assert.equal(await replay(row({ sensitivity_level: "approximate", approx_latitude: CELL.lat, approx_longitude: CELL.lng }), sent), 200);
  });
  it("also for a gem stored before the server derived points", async () => {
    assert.equal(await replay(row({ sensitivity_level: "approximate" }), sent), 200);
  });
  it("a sent approximate point is not kept, so another one is no other gem; another exact point is", async () => {
    const stored = row({ sensitivity_level: "approximate", approx_latitude: CELL.lat, approx_longitude: CELL.lng });
    assert.equal(await replay(stored, { ...sent, approxLatitude: 16.0987, approxLongitude: 108.2345 }), 200);
    assert.equal(await replay(stored, { ...sent, latitude: 16.0987, longitude: 108.2345 }), 409);
  });
});

describe("the SQL proposed for the rows already stored", () => {
  const read = (name: string) => readFileSync(new URL(`./db/fixtures/${name}`, import.meta.url), "utf8");
  const forward = read("hiddenGemApproximatePointProposal.sql");
  const back = read("hiddenGemApproximatePointRollbackProposal.sql");
  const part = (sql: string, name: string) => {
    const m = new RegExp(`-- ${name}:begin\\n([\\s\\S]*?)-- ${name}:end`).exec(sql);
    assert.ok(m, `the ${name} part is marked`);
    return m[1]!.trim().replace(/,$/, "");
  };
  const expression = (sql: string, name: string, alias: string) => {
    const m = new RegExp(`^\\s*(.*) AS ${alias},?$`, "m").exec(part(sql, name));
    assert.ok(m, `${alias} is computed`);
    return m[1]!;
  };
  /** The SQL expression as JavaScript. Division and the functions mean the same on doubles; round(x, 5) becomes toFixed. */
  const asFunction = (sql: string, args: string[]) => {
    const js = sql
      .replace(/\bpoints\./g, "")
      .replace(/^round\((.*)::numeric, 5\)::float8$/, "Number(($1).toFixed(5))")
      .replace(/::float8/g, "")
      .replace(/\bleast\(/g, "Math.min(").replace(/\bgreatest\(/g, "Math.max(").replace(/\bfloor\(/g, "Math.floor(")
      .replace(/\babs\(/g, "Math.abs(").replace(/\bcos\(/g, "Math.cos(").replace(/\bpi\(\)/g, "Math.PI");
    assert.doesNotMatch(js, /::|\bround\(/);
    return new Function(...args, `return ${js};`) as (...values: number[]) => number;
  };

  for (const [name, sql] of [["the proposal", forward], ["its rollback", back]] as const) {
    it(`${name} computes the point the server computes`, () => {
      const rowOf = asFunction(expression(sql, "row", "cell_row"), ["latitude"]);
      const turnOf = asFunction(expression(sql, "row", "turn"), ["longitude"]);
      const columnsOf = asFunction(expression(sql, "columns", "cell_columns"), ["cell_row"]);
      const columnOf = asFunction(expression(sql, "column", "cell_column"), ["cell_columns", "turn"]);
      const latOf = asFunction(expression(sql, "centre", "lat"), ["cell_row"]);
      const lngOf = asFunction(expression(sql, "centre", "lng"), ["cell_column", "cell_columns"]);
      for (const p of points(3000)) {
        const cellRow = rowOf(p.lat);
        const columns = columnsOf(cellRow);
        assert.deepEqual({ lat: latOf(cellRow), lng: lngOf(columnOf(columns, turnOf(p.lng)), columns) }, approximateCell(p.lat, p.lng));
      }
    });

    it(`${name} touches only the three levels, waits briefly for its lock and is one transaction`, () => {
      const code = sql.replace(/--.*$/gm, "");
      assert.match(code, /sensitivity_level IN \('approximate', 'reveal_after_save', 'reveal_after_acceptance'\)/);
      assert.match(code, /^\s*BEGIN;\s*SET LOCAL lock_timeout = '3s';/);
      assert.match(code, /COMMIT;\s*$/);
      assert.doesNotMatch(code, /protected|updated_at/);
      assert.equal(code.match(/UPDATE/g)!.length, 1);
      assert.match(sql, /has never run against a database/);
    });
  }

  /** The proposal's own condition, as JavaScript. */
  const needed = new Function("gem", "cell", `return ${part(forward, "needed")
    .replace(/ IS DISTINCT FROM /g, " !== ").replace(/\bOR\b/g, "||")};`) as (gem: object, cell: object) => boolean;
  /** The point it derives the cell from: the exact one, or the approximate one of a gem without a whole exact one. */
  const base = (alias: string) => new Function("source", `return ${expression(forward, "base", alias)
    .replace(/CASE WHEN (.*) THEN (.*) ELSE (.*) END/, "($1) ? $2 : $3").replace(/ IS NOT NULL/g, " !== null").replace(/\bAND\b/g, "&&")};`) as (source: object) => number | null;

  it("the proposal changes the rows the server would change, and no other", () => {
    const chosen = { lat: 16.0987, lng: 108.2345 };
    let changed = 0;
    let kept = 0;
    for (const exact of points(300)) {
      const cell = approximateCell(exact.lat, exact.lng);
      const elsewhere = approximateCell(exact.lat > 0 ? exact.lat - 1 : exact.lat + 1, exact.lng);
      const approximates = [
        { lat: null, lng: null }, { lat: exact.lat, lng: null }, { lat: null, lng: cell.lng }, { lat: cell.lat, lng: null },
        exact, cell, elsewhere, chosen, { lat: exact.lat, lng: cell.lng }, { lat: cell.lat, lng: elsewhere.lng + 0.001 },
        { lat: exact.lat > 0 ? exact.lat - 0.00001 : exact.lat + 0.00001, lng: exact.lng },
      ];
      for (const a of approximates) {
        for (const half of [{}, { latitude: null }, { longitude: null }, { latitude: null, longitude: null }]) {
          const gem = { sensitivity_level: "approximate", latitude: exact.lat, longitude: exact.lng, approx_latitude: a.lat, approx_longitude: a.lng, ...half };
          const [lat, lng] = [base("latitude")(gem), base("longitude")(gem)];
          const joined = lat === null || lng === null ? { lat: null, lng: null } : approximateCell(lat, lng); // LEFT JOIN: no cell, no point
          const server = approximatePointToStore(gem);
          assert.equal(needed(gem, joined), server !== null, JSON.stringify(gem));
          if (server) { changed += 1; assert.deepEqual(server, { approx_latitude: joined.lat, approx_longitude: joined.lng }); } else kept += 1;
        }
      }
    }
    assert.ok(changed > 5000 && kept > 1500, `vacuity guard: ${changed} changed, ${kept} kept`);
  });

  it("the proposal reads no other condition on the approximate point, the rollback empties only rows with this one", () => {
    const outside = forward.replace(/--.*$/gm, (line) => (/needed:(begin|end)/.test(line) ? line : "")).replace(/-- needed:begin[\s\S]*-- needed:end/, "");
    assert.doesNotMatch(outside, /approx_\w+ (IS|=|<>) (?!cell\.l)/);
    // Every gem of the three levels is looked at, one without a cell included, unless it was edited meanwhile.
    assert.match(forward, /LEFT JOIN cells AS cell ON cell\.id = stored\.id\nWHERE gem\.id = stored\.id\n/);
    assert.match(forward, /AND \(gem\.latitude, gem\.longitude, gem\.approx_latitude, gem\.approx_longitude\)\n\s+IS NOT DISTINCT FROM \(stored\.latitude, stored\.longitude, stored\.approx_latitude, stored\.approx_longitude\)/);
    assert.match(back, /gem\.approx_latitude = cell\.lat AND gem\.approx_longitude = cell\.lng;/);
  });
});
