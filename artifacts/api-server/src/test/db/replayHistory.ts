import { existsSync, readdirSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Select the fixture from the planned history. Never infer it from privileges
// or tables being tested. The comparison workflow also runs the earlier tree.
const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../../migrations");
const external = process.env["CROSSWALK_PR827_MIGRATIONS"];
const oldRelease = process.env["CROSSWALK_RELEASE_ONLY"];
if (external && oldRelease) throw new Error("Ambiguous crosswalk history");
export const pr827Root = oldRelease ? undefined : external ??
  (existsSync(join(repo, "4044_rent_buddy_package_itineraries.sql")) ? repo : undefined);

// The release control omits the other branch's files even after integration.
// Compare full names because the histories share two migration numbers.
const omitted = new Set(oldRelease ? readdirSync(oldRelease).filter(f => f >= "4044" && f.endsWith(".sql")) : []);
if (oldRelease && !omitted.has("4044_rent_buddy_package_itineraries.sql")) {
  throw new Error("Missing pinned PR 827 history for release control");
}
// That control also ends at 4406: 4407 and later need both histories (FOLLOWUPS in the crosswalk's trees.mjs).
export const installedRepoFiles = readdirSync(repo).filter(f => f.endsWith(".sql") && !omitted.has(f) && !(oldRelease && f >= "4407"));
