import { strict as assert } from "node:assert";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { RELEASE_DIGEST, validateRelease, verifyHistory } from "../lib/betaStage.js";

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

const recorded = "e787adcca8c918219663533853864ba2c647e0382e4ad8cb454a6c09a8548d32";
test("unrecognized, incomplete and mismatched histories are refused", () => {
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

import { invitationRecoveryEnabled } from "../lib/betaStage.js";
import { scheduleInvitationRecovery } from "../lib/betaInvitationRecovery.js";

test("beta recovery requires explicit selection of the verified batch and its exact 4427 receipt", () => {
  const receipt = { filename: "4427_trip_record_invited_again.sql", checksum: "3426726b1251cfc1558f64a1812a7d72c55cf4e47c93bf39f4eec908c19b1a4e", applied_by: "manual" };
  const env = { BETA_INVITATION_RECOVERY: "true", BETA_RELEASE_LEDGER_SHA256: "588ee198320735668c3441a9b29f3407edb986df92211a66ee76e955d5dc8b79" };
  for (const setting of [undefined,"","false"]) assert.equal(invitationRecoveryEnabled({...env,BETA_INVITATION_RECOVERY:setting}, []), false);
  assert.equal(invitationRecoveryEnabled(env, [receipt]), true);
  assert.equal(invitationRecoveryEnabled(env, [{...receipt,applied_by:"ci"}]), true);
  for (const list of [[], [{...receipt,checksum:"wrong"}], [{...receipt,applied_by:"backfill"}]]) {
    assert.throws(() => invitationRecoveryEnabled(env,list));
  }
  assert.throws(() => invitationRecoveryEnabled({...env,BETA_RELEASE_LEDGER_SHA256:RELEASE_DIGEST},[receipt]));
  assert.throws(() => invitationRecoveryEnabled({...env,BETA_INVITATION_RECOVERY:"yes"},[receipt]));
});

test("the beta task never overlaps, recovers after failure and stops admitting work during drain", async t => {
  t.mock.timers.enable({apis:["setInterval"]});
  const stop = new AbortController();
  const pending: Promise<unknown>[] = [];
  const drain = { signal:stop.signal, job: (run: () => Promise<unknown>) => { pending.push(run()); } };
  let finish!: (n:number) => void;
  let count = 0;
  scheduleInvitationRecovery(async () => {
    count++;
    if (count === 1) throw new Error("offline");
    return new Promise<number>(ok => { finish=ok; });
  },drain);
  await assert.rejects(pending[0]!,/offline/);
  t.mock.timers.tick(3599999);
  assert.equal(count,1);
  t.mock.timers.tick(1);
  t.mock.timers.tick(3600000);
  assert.equal(count,2);
  stop.abort();
  finish(1);
  await pending[1];
  t.mock.timers.tick(7200000);
  scheduleInvitationRecovery(async () => ++count,drain);
  assert.equal(count,2);
  assert.equal(pending.length,2);
});
