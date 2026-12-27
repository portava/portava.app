/**
 * `.map(cb)` payload resolution in scripts/lib/schemaReferenceExtract.ts.
 *
 * WHY THIS EXISTS
 * ---------------
 * Every batch writer in this tree builds its rows the same way:
 *
 *     const rows = items.map((it) => ({ a: …, b: … }));
 *     await sc.from("t").insert(rows);
 *
 * The array is variable-length, so it can never BE an array literal — and for
 * a long time the UNRESOLVED_ALLOWLIST in checkWritePathColumns.ts read that
 * fact as "not statically resolvable", which is a claim about the extractor
 * dressed up as a claim about the code. The row SHAPE is a literal, sitting in
 * the callback, and the columns a batch insert writes are exactly its keys.
 * Reading it moved 31 sites out of the blind-spot ledger and into the checked
 * set on 2026-09-15.
 *
 * WHAT THIS PINS
 * --------------
 * The extension is only worth having if it is CONSERVATIVE: a shape it cannot
 * fully read must come back marked, because the allowlist's two categories —
 * "not statically resolvable" and "partially resolvable" — are what tells a
 * reader whether a site is unchecked or half-checked. A map extension that
 * silently narrowed a payload to the keys it happened to see would turn
 * genuine blind spots into confident green, which is strictly worse than the
 * ledger entry it replaced.
 *
 * So each case below is a shape the extractor must get RIGHT, not merely
 * resolve: the union across branches, the refusal to read a nested function's
 * return, the refusal to guess at a callback passed by name, and the
 * `unresolved` flag on a spread it cannot follow.
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { extractSchemaReferences } from "../scripts/lib/schemaReferenceExtract.js";

const __dir = dirname(fileURLToPath(import.meta.url));
const API_ROOT = resolve(__dir, "../..");

let root = "";
let scanDir = "";

/** Extract from a one-file fixture tree and return that file's sites/skips. */
function extractFixture(name: string, source: string) {
  const file = join(scanDir, `${name}.ts`);
  writeFileSync(file, source, "utf8");
  const { sites, skipped } = extractSchemaReferences(root, [scanDir]);
  // Anchored on the separator: a bare endsWith would make "blockspread.ts"
  // answer for "spread", and fixtures accumulate in one scan dir.
  const rel = (p: string) => p.endsWith(`/${name}.ts`);
  return {
    sites: sites.filter((s) => rel(s.file)),
    skipped: skipped.filter((s) => rel(s.file)),
  };
}

before(() => {
  root = mkdtempSync(join(tmpdir(), "schema-ref-map-"));
  scanDir = join(root, "src", "fixtures");
  mkdirSync(scanDir, { recursive: true });
});

after(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

describe("map/flatMap payload resolution", () => {
  it("reads the row literal out of a concise-body arrow", () => {
    const { sites, skipped } = extractFixture(
      "concise",
      `declare const sc: any; declare const events: any[];
       const rows = events.map((e) => ({ event_type: e.t, item_id: e.id, surface: "s" }));
       await sc.from("rank_events").insert(rows);`,
    );
    assert.equal(skipped.length, 0, "the site must not be skipped");
    assert.equal(sites.length, 1);
    assert.equal(sites[0].table, "rank_events");
    assert.deepEqual(
      [...sites[0].columns].sort(),
      ["event_type", "item_id", "surface"],
      "every key of the row shape is a column the batch writes",
    );
    assert.equal(sites[0].unresolved, false);
  });

  it("takes the UNION of every branch a block-bodied callback can return", () => {
    // A batch whose rows differ by branch writes the union of their columns:
    // reporting one branch would under-report what reaches the database.
    const { sites } = extractFixture(
      "branches",
      `declare const sc: any; declare const xs: any[];
       const rows = xs.map((x) => {
         if (x.kind === "a") return { shared_col: 1, only_a: 2 };
         return { shared_col: 1, only_b: 3 };
       });
       await sc.from("t").insert(rows);`,
    );
    assert.equal(sites.length, 1);
    assert.deepEqual(
      [...new Set(sites[0].columns)].sort(),
      ["only_a", "only_b", "shared_col"],
    );
    assert.equal(sites[0].unresolved, false);
  });

  it("does NOT harvest a nested function's return as if it were a row", () => {
    const { sites } = extractFixture(
      "nested",
      `declare const sc: any; declare const xs: any[];
       const rows = xs.map((x) => {
         const decorate = () => { return { not_a_column: 1 }; };
         decorate();
         return { real_col: x };
       });
       await sc.from("t").insert(rows);`,
    );
    assert.equal(sites.length, 1);
    assert.deepEqual(sites[0].columns, ["real_col"]);
    assert.ok(
      !sites[0].columns.includes("not_a_column"),
      "an inner arrow's return belongs to the inner arrow",
    );
  });

  it("flags the whole payload when ONE branch is unreadable", () => {
    // Half a row shape is not a row shape. If the readable branch were
    // reported clean, a site whose other branch writes anything at all would
    // read as fully checked — the precise failure this ledger exists to
    // prevent.
    const { sites } = extractFixture(
      "mixedbranch",
      `declare const sc: any; declare const xs: any[]; declare const toRow: any;
       const rows = xs.map((x) => {
         if (x.a) return { known_col: 1 };
         return toRow(x);
       });
       await sc.from("t").insert(rows);`,
    );
    assert.equal(sites.length, 1);
    assert.deepEqual(sites[0].columns, ["known_col"]);
    assert.equal(
      sites[0].unresolved,
      true,
      "an unreadable branch must mark the site, not be dropped",
    );
  });

  it("propagates a PARTIALLY resolved return out of a block body", () => {
    // The inner object literal resolves, but its spread does not. That
    // `unresolved` flag has to travel up through resolveFunctionReturn or the
    // site arrives on the ledger looking fully checked.
    const { sites } = extractFixture(
      "blockspread",
      `declare const sc: any; declare const xs: any[];
       const rows = xs.map((x) => {
         return { ...x, block_col: 1 };
       });
       await sc.from("t").insert(rows);`,
    );
    assert.equal(sites.length, 1);
    assert.deepEqual(sites[0].columns, ["block_col"]);
    assert.equal(sites[0].unresolved, true);
  });

  it("handles flatMap the same way", () => {
    const { sites } = extractFixture(
      "flat",
      `declare const sc: any; declare const xs: any[];
       const rows = xs.flatMap((x) => ({ flat_col: x }));
       await sc.from("t").insert(rows);`,
    );
    assert.equal(sites.length, 1);
    assert.deepEqual(sites[0].columns, ["flat_col"]);
  });

  it("marks a spread of the callback PARAMETER partially resolvable, not resolved", () => {
    // This is the surviving rank_events shape: `...r` reaches a value no
    // same-file lookup can see, so the visible key is reported AND the site
    // stays flagged. Silently returning just `recommendation_id` would claim
    // coverage the extractor does not have.
    const { sites } = extractFixture(
      "spread",
      `declare const sc: any; declare const bare: any[];
       const rows = bare.map((r, idx) => ({ ...r, recommendation_id: idx }));
       await sc.from("rank_events").insert(rows);`,
    );
    assert.equal(sites.length, 1);
    assert.deepEqual(sites[0].columns, ["recommendation_id"]);
    assert.equal(
      sites[0].unresolved,
      true,
      "the unread spread must keep the site on the partially-resolvable ledger",
    );
  });

  it("refuses a callback passed by NAME rather than written inline", () => {
    // Following an identifier to a mapper in another module is exactly the
    // inference this extension does not attempt; it must skip, not guess.
    const { sites, skipped } = extractFixture(
      "byname",
      `declare const sc: any; declare const xs: any[]; declare const toRow: any;
       const rows = xs.map(toRow);
       await sc.from("t").insert(rows);`,
    );
    assert.equal(sites.length, 0);
    assert.equal(skipped.length, 1);
    assert.equal(skipped[0].reason, "payload not statically resolvable");
    assert.equal(skipped[0].method, "insert");
  });

  it("refuses a callback whose return is a CALL, not a literal", () => {
    // The creator-ledger mapper shape. Still a blind spot, still ledgered.
    const { sites, skipped } = extractFixture(
      "callret",
      `declare const sc: any; declare const xs: any[]; declare const toRow: any;
       const rows = xs.map((x) => toRow(x));
       await sc.from("t").insert(rows);`,
    );
    assert.equal(sites.length, 0);
    assert.equal(skipped.length, 1);
    assert.equal(skipped[0].reason, "payload not statically resolvable");
  });

  it("refuses a callback body with no return at all", () => {
    const { sites, skipped } = extractFixture(
      "noreturn",
      `declare const sc: any; declare const xs: any[]; declare const sink: any;
       const rows = xs.map((x) => { sink(x); });
       await sc.from("t").insert(rows);`,
    );
    assert.equal(sites.length, 0);
    assert.equal(skipped.length, 1);
    assert.equal(skipped[0].reason, "payload not statically resolvable");
  });
});

describe("shared column lists and row builders", () => {
  it("follows a direct import without executing it, including both branches of a nested spread", () => {
    writeFileSync(join(scanDir, "columns.ts"), `
      throw Error("must never execute");
      export const fields = "id," + "owner_id";
      function timing() { return live ? { live_at: now } : { delayed_until: later }; }
      export function row() { return { ...timing(), radius: meters }; }
    `);
    const { sites, skipped } = extractFixture("consumer", `
      import { fields as list, row } from "./columns.js";
      db.from("posts" as never).select(list);
      db.from("posts").insert({ id, ...(enabled ? { ...row() } : null) });
    `);
    assert.deepEqual(skipped, []);
    assert.ok(sites.every(s => !s.unresolved));
    assert.deepEqual(sites.map(s => s.columns), [["id", "owner_id"], ["id", "live_at", "delayed_until", "radius"]]);
  });

  it("does not certify dynamic imports, shadowed names, mutable builders or unknown alternatives", () => {
    writeFileSync(join(scanDir, "unsafe.ts"), `
      export const list = "id", computed = getColumns();
      export function unknown() { const patch = {}; patch.x = 1; return patch; }
      function nested() { return { x: 1 }; }
      export function shadow(nested) { return { ...nested() }; }
      export function mixed() { return ok ? { y: 1 } : unknown(); }
    `);
    const { sites, skipped } = extractFixture("unknownInputs", `
      import { list, computed, unknown, shadow, mixed } from "./unsafe.js";
      import { missing } from "./not-present.js";
      function read(list) { db.from("posts").select(list); }
      db.from("posts").select(computed);
      db.from("posts").select(missing);
      db.from(table as never).select("id");
      db.from("posts").update({ id, ...unknown() });
      db.from("posts").update({ id, ...shadow() });
      db.from("posts").update({ id, ...mixed() });
      db.from("posts").insert(ok ? { id } : null);
      db.from("posts").update({ id, ...(ok ? {lat, lng} : dynamic()) });
    `);
    assert.equal(skipped.length, 4);
    assert.equal(sites.length, 5);
    assert.ok(sites.every(s => s.unresolved));
    assert.deepEqual(sites.at(-1)?.columns, ["id", "lat", "lng"]);
  });
});

describe("the real tree, so the ledger's claims stay true", () => {
  const SCAN_DIRS = ["routes", "services", "domain", "server"].map((d) =>
    resolve(API_ROOT, "src", d),
  );

  SCAN_DIRS.push(resolve(API_ROOT, "src/lib/inputAssistance/searchCandidates.ts"));
  const { sites, skipped } = extractSchemaReferences(API_ROOT, SCAN_DIRS);

  it("extracts the optional columns from the release queries, including the fallback writes", () => {
    function check(file: string, table: string, method: string, columns: string, minimum = 1) {
      const matches = sites.filter(s => s.file === "src/" + file + ".ts" && s.table === table &&
        s.method === method && !s.unresolved && columns.split(" ").every(c => s.columns.includes(c)));
      assert.ok(matches.length >= minimum, file + " " + method + " " + table + " should check " + columns);
    }
    for (const file of ["TripCloseoutService", "TripCrewSharingStanding"]) {
      check("domain/trips/services/" + file, "trip_crew_location_sessions", "select", "id trip_id user_id expires_at");
    }
    check("lib/inputAssistance/searchCandidates", "profiles", "select", "id account_status");
    check("routes/airport", "trip_plan_items", "insert", "privacy_scope visibility notes lock_type sort_order");
    check("routes/contentStamps", "hidden_gems", "select", "id submitted_by status visibility moderation_status");
    for (const op of ["update", "insert"]) check("routes/geofence", "plan_geofences", op, "lat lng check_in_radius_m");
    const delay = "post_status publish_after_exit publish_eligible_at location_privacy_mode location_sensitivity_level geofence_radius_meters";
    check("routes/hiddenGems", "posts", "insert", delay + " location_lat location_lng");
    check("routes/postcardDrafts", "posts", "update", delay + " published_at");
    check("routes/highlights", "messages", "insert", "thread_id idempotency_key", 2);
    check("routes/notifications", "notification_devices", "upsert", "auth_session_id auth_session_at");
    check("routes/postcards", "posts", "select", "canonical_location_id postcard_draft_state location_place_id add_to_passport");
    check("routes/postcards", "canonical_locations", "select", "kind");
    check("routes/rentABuddy", "rent_buddy_saved", "select", "buddy_id");
    check("routes/rentABuddy", "rent_buddy_bookings", "insert", "rab_meeting_label", 2);
    check("routes/rentABuddy", "rent_buddy_bookings", "insert",
      "rab_quote_version rab_terms_digest rab_provider_version rab_rescue_of rab_rescue_revision rab_supersedes rab_expected_quote rab_expected_generation rab_settlement_terms rab_market_offer_terms");
    check("routes/rentABuddySpec", "rent_buddy_bookings", "insert", "rab_meeting_label");
    check("routes/tripReservations", "trip_reservations", "update", "starts_at ends_at updated_at", 2);
    check("routes/tripReservations", "trip_reservations", "update", "starts_at ends_at extraction");
    check("services/hiddenGems/gemApproximatePoint", "hidden_gems", "update", "approx_latitude approx_longitude");
    check("services/moderation/returningAccounts", "ban_return_matches", "update", "state start_score trust_event_id", 2);
    check("services/moderation/returningAccounts", "ban_return_matches", "upsert", "user_id offence matched_on");
  });

  it("the rank_events batch insert is checked, not ledgered as unreadable", () => {
    const media = sites.filter(s=>s.file === "src/routes/mediaFeed.ts" && s.table === "posts" &&
      s.method === "select" && s.columns.includes("published_at"));
    assert.ok(media.length >= 4, "check initial and continuation reads on both media surfaces");
    for (const site of media) {
      assert.ok(!site.unresolved);
      for (const column of ["author_id","age_min","geo_restriction","location_privacy_mode","visibility"]) {
        assert.ok(site.columns.includes(column), "missing visibility column " + column);
      }
    }
    const analytics = sites.filter(s => s.table === "rank_events" &&
      s.file === "src/services/ranking/DiscoveryRankingService.ts" && s.method === "insert");
    assert.ok(analytics.length > 0);
    for (const site of analytics) {
      assert.ok(!site.unresolved, "every ranking analytics branch must resolve completely");
      assert.deepEqual([...site.columns].sort(), [
        "content_type", "event_type", "item_id", "outcome", "served_at", "session_id", "surface", "user_id",
      ]);
    }
    const batch = sites.filter(
      (s) =>
        s.file === "src/routes/rankEvents.ts" &&
        s.method === "insert" &&
        s.table === "rank_events",
    );
    assert.ok(
      batch.length >= 2,
      `expected the batch insert and its retry to resolve, got ${batch.length}`,
    );
    const fully = batch.filter((s) => !s.unresolved);
    assert.ok(fully.length >= 2, "the two insert(bare) statements resolve in full");
    for (const col of [
      "event_type",
      "item_id",
      "surface",
      "user_id",
      "served_at",
      "outcome",
    ]) {
      assert.ok(
        fully.some((s) => s.columns.includes(col)),
        `${col} must be a checked column of the batch insert`,
      );
    }
    assert.equal(
      skipped.filter(
        (s) =>
          s.file === "src/routes/rankEvents.ts" &&
          s.reason === "payload not statically resolvable",
      ).length,
      0,
      "no rank_events insert is a total blind spot any more",
    );
  });

  it("the gem-observation reads name their tables literally", () => {
    // MediaGemStateService passed the table by parameter; three tables and
    // nine columns were invisible to both schema checks because of it.
    assert.equal(
      skipped.filter((s) => s.file === "src/services/media/MediaGemStateService.ts")
        .length,
      0,
      "no read in this file may go back to a dynamic table name",
    );
    for (const table of [
      "hidden_gem_verifications",
      "hidden_gem_visits",
      "hidden_gem_contributions",
    ]) {
      const read = sites.find(
        (s) =>
          s.file === "src/services/media/MediaGemStateService.ts" &&
          s.method === "select" &&
          s.table === table,
      );
      assert.ok(read, `${table} must be read through a literal .from()`);
      assert.ok(read!.columns.includes("gem_id"), `${table}.gem_id is checked`);
    }
  });
});

describe("conditional select projections", () => {
  it("checks columns in both alternatives, including an explicit column beside a wildcard", () => {
    const { sites, skipped } = extractFixture("projection", `
      const base = "id, name";
      sc.from("items").select(full ? base + ", details" : "id, summary");
      sc.from("items").select(head ? "id" : "*");
    `);
    assert.deepEqual(skipped, []);
    assert.deepEqual(sites.map(s => s.columns), [["id", "name", "details", "summary"], ["id"]]);
    assert.ok(sites.every(s => !s.unresolved));
  });

  it("retains the blind spot when either whole projection is unknown", () => {
    const { sites, skipped } = extractFixture("unknownProjection", `
      sc.from("items").select(full ? dynamic() : "*");
      sc.from("items").select(full ? "id" : dynamic());
    `);
    assert.equal(sites.length, 0);
    assert.equal(skipped.length, 2);
  });
});
