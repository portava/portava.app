import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { migrations, localUrl, fixtureKeys, checkProbe } from "./post-media-disposable.mjs";

const wf = readFileSync(new URL("../workflows/live-db.yml", import.meta.url), "utf8");
const client = fileURLToPath(new URL("./post-media-disposable.mjs", import.meta.url));
test("the runner-local test is mandatory and cannot read environment credentials", () => {
  const fixture = wf.split("\n  isolated-media-proof:\n")[1].split("\n  post-media-revocation-rehearsal:\n")[0];
  assert.doesNotMatch(fixture, /secrets\.|^    environment:|continue-on-error|\|\| true/m);
  assert.match(fixture, /node \.github\/scripts\/post-media-disposable\.mjs/);
  assert.match(fixture, /persist-credentials: false/);
  const shared = wf.split("\n  post-media-revocation-rehearsal:\n")[1].split("\n  live-db-security-suites:\n")[0];
  assert.match(shared, /needs: \[preflight, live-db-slot, schema-drift, isolated-media-proof\]/);
  assert.match(shared, /audit:post-media-public-read/);
  assert.match(shared, /"\$RC" -ne 3/);
  assert.doesNotMatch(wf, /rehearse:post-media-revocation|CREATE POLICY/i);
  const verdict = wf.split("\n  live-db-verdict:\n")[1];
  assert.match(verdict, /- isolated-media-proof\n/);
  assert.match(verdict, /isolated-media-proof=\$\{\{ needs\['isolated-media-proof'\]\.result/);
});
test("refuses inherited credentials and external Docker contexts before stack startup", () => {
  for (const key of ["SUPABASE_URL","SUPABASE_ACCESS_TOKEN","EXPO_PUBLIC_SUPABASE_ANON_KEY","PGHOST","DOCKER_HOST","DOCKER_CONTEXT","DATABASE_URL"]) {
    const p = spawnSync(process.execPath, [client], {
      env: { GITHUB_ACTIONS: "true", RUNNER_ENVIRONMENT: "github-hosted", [key]: "synthetic" }, encoding: "utf8"
    });
    assert.equal(p.status, 1);
    assert.match(p.stderr, /Requires a fresh GitHub-hosted runner/);
  }
});
test("checks the original policy and exact 2089 bytes", () => {
  const [before, after] = migrations();
  assert.match(before, /FOR SELECT TO public/);
  assert.match(after, /DROP POLICY IF EXISTS "post_media_storage_public_read" ON storage.objects/);
});
test("requires local credentials and a loopback endpoint", () => {
  const fields = 'API_URL="http://127.0.0.1:54321"\nANON_KEY="guest"\nSERVICE_ROLE_KEY="admin"';
  assert.deepEqual(fixtureKeys(fields), { anon:"guest", service:"admin" });
  assert.throws(() => fixtureKeys(fields.replace("127.0.0.1","example.invalid")));
  assert.throws(() => fixtureKeys(fields.replace("admin","guest")));
  assert.throws(() => fixtureKeys(fields.replace("ANON_KEY","other")));
  assert.equal(localUrl("/object/post-media/before.png").origin, "http://127.0.0.1:54321");
  assert.throws(() => localUrl("/../../redirect"));
});
test("each phase requires GET, LIST, positive, negative and signed controls", () => {
  for(const open of [true, false]) {
    const good = {open, read:open ? 200 : 404, count:open ? 1 : 0, negative:403, positive:200, signed:200};
    checkProbe(good);
    for (const delta of [{read:500},{count:-1},{read:open?403:200},{count:open?0:1},{negative:200},{negative:500},{positive:404},{signed:500}]) {
      assert.throws(() => checkProbe({...good,...delta}));
    }
  }
});
