// The seven reads once needed exceptions for an imported projection.
// Check each use against the same public list that the map reader uses.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { extractSchemaReferences } from "../scripts/lib/schemaReferenceExtract.js";
import { BUDDY_PUBLIC_COLUMNS } from "../lib/buddyMapRead.js";

const root = fileURLToPath(new URL("../../", import.meta.url));
const publicColumns = BUDDY_PUBLIC_COLUMNS.split(",").map(c => c.trim()).filter(c => !c.includes("("));

for (const [name, count] of [["rentABuddy", 4], ["rentABuddyMarketplace", 3], ["buddyMapRead", 1]] as const) {
  test(name + " resolves the full public buddy projection", () => {
    const dir = name === "buddyMapRead" ? "lib" : "routes";
    const file = resolve(root, "src", dir, name + ".ts");
    const { sites } = extractSchemaReferences(root, [file]);
    const reads = sites.filter(s => s.table === "rent_buddy_profiles" && s.method === "select" &&
      s.columns.includes("new_buddy_max_hours"));
    assert.equal(reads.length, count);
    for (const read of reads) {
      assert.equal(read.unresolved, false);
      assert.deepEqual(read.columns, publicColumns);
    }
  });
}
