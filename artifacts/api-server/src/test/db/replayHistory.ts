import { existsSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Select the fixture from the planned history. Never infer it from privileges
// or tables being tested. The comparison workflow also runs the earlier tree.
const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../../migrations");
const external = process.env["CROSSWALK_PR827_MIGRATIONS"];
const oldRelease = process.env["CROSSWALK_RELEASE_ONLY"] === "1";
if (external && oldRelease) throw new Error("Ambiguous crosswalk history");
export const pr827Root = oldRelease ? undefined : external ??
  (existsSync(join(repo, "4044_rent_buddy_package_itineraries.sql")) ? repo : undefined);
