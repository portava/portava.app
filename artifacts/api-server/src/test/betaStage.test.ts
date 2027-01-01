import { strict as assert } from "node:assert";
import { test } from "node:test";
import { BETA_SUPABASE_URL } from "../lib/deploymentEnvironment.js";
import { createHash } from "node:crypto";
import { checkStage, RELEASE_DIGEST, validateRelease, verifyHistory } from "../lib/betaStage.js";

const rows = ["4387_notification_cutover.sql","4395_trail_payment_cancellation.sql","4423_event_lists_lookup.sql",
  ...Array.from({length:1167},(_,i)=>"test_"+i)].map(filename=>({filename,checksum:"1".repeat(64),applied_by:"manual"}));
rows.push({filename:"4383_restore_service_grants.sql",checksum:"backfill",applied_by:"backfill"});
const ok = [{enabled:false}];
const hash = createHash("sha256").update(rows.map(r=>r.filename+","+r.checksum).sort().join("\n")).digest("hex");
test("missing, duplicated, modified or unproven receipts block startup", () => {
  verifyHistory(rows,ok,hash,1171);
  assert.throws(()=>verifyHistory(rows.slice(1),ok,hash,1171));
  assert.throws(()=>verifyHistory([...rows.slice(1),rows[1]!],ok,hash,1171));
  for (const i of [0,1,2,1170]) assert.throws(()=>verifyHistory(rows.map((r,j)=>i===j?{...r,applied_by:"unknown"}:r),ok,hash,1171));
  assert.throws(()=>verifyHistory(rows.map((r,i)=>i===10?{...r,checksum:"wrong"}:r),ok,hash,1171));
});
test("trial commission must be explicitly off", () => {
  for (const setting of [[],[{enabled:true}], [...ok,...ok]]) assert.throws(()=>verifyHistory(rows,setting,hash,1171));
});

const beta = {
  RENDER_EXTERNAL_HOSTNAME: "rumazi-staging.onrender.com", NODE_ENV: "production",
  PORTAVA_DEPLOYMENT_ENV: "beta", SUPABASE_URL: BETA_SUPABASE_URL, EXPO_PUBLIC_SUPABASE_URL: BETA_SUPABASE_URL,
};
const recorded = "e787adcca8c918219663533853864ba2c647e0382e4ad8cb454a6c09a8548d32";
test("only an explicitly selected beta history is eligible, including the 4466 transition", () => {
  assert.equal(checkStage(beta), "maintenance");
  for (const pin of [RELEASE_DIGEST, recorded]) {
    const env = {...beta,BETA_RELEASE_LEDGER_SHA256:pin};
    assert.equal(checkStage(env), "api");
    assert.throws(()=>checkStage({...env,PAYMENTS_ALLOW_LIVE:"true"}));
    assert.throws(()=>checkStage({...env,ACCOUNT_DELETION_ENABLED:"true"}));
    assert.throws(()=>checkStage({...env,PORTAVA_DEPLOYMENT_ENV:"production"}));
  }
  assert.throws(()=>checkStage({...beta,BETA_RELEASE_LEDGER_SHA256:hash}));
  assert.throws(()=>validateRelease(rows,ok,hash), /Invalid release digest/);
  assert.throws(()=>validateRelease(rows,ok,recorded), /Incomplete release/);
  assert.throws(()=>validateRelease(rows,ok,RELEASE_DIGEST), /Unverified release history/);
});
test("a proof of execution is required even when the added bytes and count match", () => {
  const receipt = {filename:"4466_discovery_osm_catalog.sql",checksum:"2".repeat(64),applied_by:"manual"};
  const added = [...rows,receipt];
  const pin = createHash("sha256").update(added.map(r=>r.filename+","+r.checksum).sort().join("\n")).digest("hex");
  verifyHistory(added,ok,pin,1172);
  assert.throws(()=>verifyHistory([...rows,{...receipt,applied_by:"backfill"}],ok,pin,1172), /Unproven/);
  assert.throws(()=>validateRelease(added,ok,recorded), /Unverified release history/);
  assert.throws(()=>validateRelease(added,ok,RELEASE_DIGEST), /Incomplete release/);
});
