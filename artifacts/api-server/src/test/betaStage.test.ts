import { strict as assert } from "node:assert";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { validateRelease } from "../lib/betaStage.js";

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
