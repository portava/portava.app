import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { test } from "node:test";
import { currentDatabaseUrl, deleteUser, exec, HAVE_DB, scalar, seedUser } from "./localDb.js";

const run = promisify(execFile);

test("map popularity counts distinct travelers across card saves, lists and bulk removal", { skip: !HAVE_DB }, async () => {
  const osmId = "node/" + BigInt("0x" + randomUUID().replaceAll("-", "").slice(0, 14)).toString();
  const users: string[] = [];
  const sync = (user: string) => `SELECT public.sync_discovery_osm_bookmark('${user}','${osmId}','{"name":"QA pier"}',NULL)`;
  const insert = (user: string, place: string, list: string) =>
    `INSERT INTO public.wishlist_places(user_id,place_id,place_data,list_id) VALUES('${user}','${place}','{}','${list}')`;
  const total = () => scalar(`SELECT saved_count FROM public.discovery_places WHERE osm_id='${osmId}'`);
  const votes = () => scalar(`SELECT count(*) FROM public.discovery_place_saves s JOIN public.discovery_places p ON p.id=s.place_id WHERE p.osm_id='${osmId}'`);
  try {
    const a = seedUser("mapbooka"); users.push(a);
    const b = seedUser("mapbookb"); users.push(b);
    assert.equal(scalar(sync(a)), null);
    exec(insert(a, osmId, "global"));
    exec(insert(a, "osm/" + osmId, "trip"));
    exec(insert(b, osmId, "global"));
    await Promise.all([a, b, a, b].map(user =>
      run("psql", ["-XqAt", "-v", "ON_ERROR_STOP=1", currentDatabaseUrl(), "-c", "SET ROLE service_role; " + sync(user)])));
    assert.deepEqual([total(), votes()], ["2", "2"]);
    exec(`DELETE FROM public.wishlist_places WHERE user_id='${a}' AND list_id='global'`);
    assert.deepEqual([total(), votes()], ["2", "2"]);

    exec(insert(a, osmId, "__portava_collection_place_ref_v1__"));
    exec(`BEGIN; DELETE FROM public.wishlist_places WHERE user_id IN ('${a}','${b}'); ROLLBACK;`);
    assert.deepEqual([total(), votes()], ["2", "2"]);
    exec(`DELETE FROM public.wishlist_places WHERE user_id IN ('${a}','${b}') AND list_id <> '__portava_collection_place_ref_v1__'`);
    assert.deepEqual([total(), votes()], ["0", "0"]);
    assert.equal(scalar(sync(a)), "0", "late save callback does not recreate a removed vote");
    assert.equal(votes(), "0");
    for (const role of ["anon", "authenticated"]) {
      assert.equal(scalar(`SELECT has_function_privilege('${role}', 'public.sync_discovery_osm_bookmark(uuid,text,jsonb,uuid)', 'EXECUTE')`), "f");
    }
  } finally {
    for (const user of users) deleteUser(user);
    exec(`DELETE FROM public.discovery_places WHERE osm_id='${osmId}'`);
  }
});
