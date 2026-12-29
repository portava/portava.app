import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const root = new URL("../../../", import.meta.url);
const files = dir => readdirSync(new URL(dir, root));

/**
 * The files of "Present rollback order" in coordinator-recovery.md that come off before `last`, newest first, with their
 * paths for psql in artifacts/api-server. A file that is not installed is left out, as the page says.
 */
export function comesOffBefore(last, sql) {
  const page = readFileSync(new URL("coordinator-recovery.md", import.meta.url), "utf8").split("\n## Present rollback order\n")[1].split("\n## ")[0];
  const order = [...page.matchAll(/^\| \d+ \| \[(\d{4})\]/gm)].map(m => m[1]);
  assert.ok(order.indexOf("4434") >= 0 && order.indexOf("4434") < order.indexOf(last), `the page has 4434 before ${last}`);
  const kernel = n => `position('${n}' in (select prosrc from pg_proc where oid='public.trip_kernel_execute(jsonb)'::regprocedure))>0`;
  const installed = {
    4474: kernel("4474"), 4473: kernel("4473"), 4471: kernel("4471"),
    4441: "to_regprocedure('public.queue_trip_departure_notice()') is not null",
    4440: "to_regprocedure('public.trip_apply_departure(uuid,uuid,timestamptz)') is not null",
  };
  const only = (dir, name) => {
    const found = files(dir).filter(f => name.test(f));
    assert.equal(found.length, 1, `one file ${name}`);
    return found[0];
  };
  return order.slice(0, order.indexOf(last)).filter(n => !installed[n] || sql(`select ${installed[n]}`) === "t").map(n => ({
    n,
    down: "../../db/rollback/" + only("db/rollback/", new RegExp(`-${n}-.*-rollback\\.sql$`)),
    up: "src/migrations/" + only("artifacts/api-server/src/migrations/", new RegExp(`^${n}_.*\\.sql$`)),
  }));
}
