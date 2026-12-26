import { strict as assert } from "node:assert";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { checkStage, validateRelease, RELEASE_DIGEST } from "../lib/betaStage.js";
import { BETA_SUPABASE_URL } from "../lib/deploymentEnvironment.js";

const env = { NODE_ENV: "production", RENDER_EXTERNAL_HOSTNAME: "rumazi-staging.onrender.com",
  PORTAVA_DEPLOYMENT_ENV: "beta", SUPABASE_URL: BETA_SUPABASE_URL, EXPO_PUBLIC_SUPABASE_URL: BETA_SUPABASE_URL };
test("only the staging host on beta can enter maintenance or open the API", () => {
  assert.equal(checkStage(env), "maintenance");
  assert.equal(checkStage({...env, BETA_RELEASE_LEDGER_SHA256: RELEASE_DIGEST}), "api");
  assert.throws(() => checkStage({...env, BETA_RELEASE_LEDGER_SHA256:"0".repeat(64)}));
  for (const key of Object.keys(env)) assert.throws(() => checkStage({...env,[key]:"other"}));
  for (const key of ["ACCOUNT_DELETION_ENABLED","PAYMENTS_ALLOW_LIVE","BETA_RELEASE_LEDGER_SHA256"])
    assert.throws(() => checkStage({...env,[key]:"true"}));
});
const rows = ["4387_notification_cutover.sql","4395_trail_payment_cancellation.sql","4423_event_lists_lookup.sql",
  ...Array.from({length:1167},(_,i)=>"test_"+i)].map(filename=>({filename,checksum:"1".repeat(64),applied_by:"manual"}));
rows.push({filename:"4383_restore_service_grants.sql",checksum:"backfill",applied_by:"backfill"});
const ok = [{enabled:false}];
const hash = createHash("sha256").update(rows.map(r=>r.filename+","+r.checksum).sort().join("\n")).digest("hex");
test("missing, duplicated, modified or unproven receipts block startup", () => {
  validateRelease(rows,ok,hash);
  assert.throws(()=>validateRelease(rows.slice(1),ok,hash));
  assert.throws(()=>validateRelease([...rows.slice(1),rows[1]!],ok,hash));
  for (const i of [0,1,2,1170]) assert.throws(()=>validateRelease(rows.map((r,j)=>i===j?{...r,applied_by:"unknown"}:r),ok,hash));
  assert.throws(()=>validateRelease(rows.map((r,i)=>i===10?{...r,checksum:"wrong"}:r),ok,hash));
});
test("trial commission must be explicitly off", () => {
  for (const setting of [[],[{enabled:true}], [...ok,...ok]]) assert.throws(()=>validateRelease(rows,setting,hash));
});
