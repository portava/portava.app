// Supplemental D6 experiment. Never substitute these results for the pinned suites.
import { localDatabase } from "./local-database.mjs";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const api = fileURLToPath(new URL("../../../artifacts/api-server/", import.meta.url));
const revision = "6417cb3cceb2af4a8c5bdc19c330153d2cf5c524";
const read = file => execFileSync("git", ["show", revision + ":artifacts/api-server/src/test/db/" + file],
  { cwd: api, encoding: "utf8" });

const target = localDatabase().url;
assert.match(target, /^postgresql:\/\/postgres@127\.0\.0\.1:\d+\/(crosswalk|portava_local)$/, "requires a disposable replay");
const cluster = execFileSync("psql", ["-XAt", target, "-c", "SELECT system_identifier FROM pg_control_system()"], { encoding: "utf8" }).trim();
assert.match(cluster, /^\d+$/);
assert.equal(cluster, process.env.PORTAVA_TEST_CLUSTER_ID, "wrong disposable cluster");
const mode = process.argv[2];
assert.ok(["pr827", "mixed"].includes(mode), "supply pr827 or mixed");

function separateDates(name, source) {
  if (name === "verifiedTourUse") {
    return source.replace("pkg,current_date,1,", "pkg,current_date-2*(n::int-1),1,")
      .replace("ARRAY[accepted,stale,ordinary]) u;", "ARRAY[accepted,stale,ordinary]) WITH ORDINALITY AS slots(u,n);");
  }
  // The first three bookings share a helper. Keep admission times and rate clocks intact.
  return source.replace("CREATE FUNCTION pg_temp.assert_launch_booking", "CREATE TEMP SEQUENCE booking_days START 7 INCREMENT 2;\n    CREATE FUNCTION pg_temp.assert_launch_booking")
    .replace("current_date+7", "current_date+nextval('pg_temp.booking_days')::int")
    .replace("current_date+7", "current_date+13")
    .replace("current_date+7", "current_date+15");
}

const dir = mkdtempSync(join(api, ".booking-dates-"));
try {
  writeFileSync(join(dir, "localDb.ts"), read("localDb.ts"));
  for (const name of ["verifiedTourUse", "creatorBookingRates"]) {
    const file = name + ".db.test.ts";
    const source = read(file);
    const spaced = separateDates(name, source);
    assert.notEqual(spaced, source);
    for (const [label, contents] of [["original", source], ["separate", spaced]]) {
      writeFileSync(join(dir, file), contents);
      const run = spawnSync(process.execPath, ["--import", "tsx/esm", "--test", "--test-reporter=tap", join(dir, file)],
        { cwd: api, encoding: "utf8", timeout: 60000 });
      if (run.error) throw run.error;
      const log = run.stdout + run.stderr;
      const overlap = mode === "mixed" && label === "original";
      assert.equal(run.status, overlap ? 1 : 0, log);
      assert.match(log, /^# tests 1$/m);
      assert.match(log, /^# skipped 0$/m);
      if (overlap) assert.match(log, /conflicting key value violates exclusion constraint "rab_active_booking_no_overlap"/);
      else assert.match(log, /^# pass 1$/m);
      console.log(mode, name, label, overlap ? "rejected by rab_active_booking_no_overlap" : "passed");
    }
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
