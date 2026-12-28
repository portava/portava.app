// From the repository root, run via the API's tsx loader. The SDK never has
// network access in this test. Only the fetch transport is replaced.
import { createRequire } from 'node:module';
import { performance } from 'node:perf_hooks';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { withV2SchemaCapability } from '../../../artifacts/api-server/src/lib/capability/v2SchemaCapability.ts';
import { migrationContracts } from '../../../artifacts/api-server/src/lib/capability/v2MigrationContracts.ts';
const require = createRequire(new URL('../../../artifacts/api-server/package.json',import.meta.url));
const { createClient } = require('@supabase/supabase-js');
const endpoint = 'https://test.invalid';
const ledger = migrationContracts.map(([filename,checksum])=>({filename,checksum}));
const protectedCalls = ['rab_decide_booking_change','rab_raise_booking_change','friend_request_decide','rab_set_public_rating','rab_review_receipts','rab_review_right'];
const methods = new Map(migrationContracts.flatMap(([file,,objects]) =>
  objects.filter(n=>n.endsWith('()')).map(n=>[n.slice(0,-2),file])));
function client(mode, selected) {
  const stats = { reads: 0, sent: 0, mode };
  const transport = async (input, init) => {
    const url = new URL(input.url ?? String(input));
    assert.equal(url.origin, endpoint);
    if (url.pathname.endsWith('/schema_migration_ledger')) {
      stats.reads++;
      const current = stats.mode;
      if (current === 'timeout') {
        await delay(6000, null, { signal: init.signal });
        throw Error('timeout missed');
      }
      await delay(12);
      if (current === 'offline') throw Error('synthetic offline');
      if (current === 'unreadable') return new Response('',{status:503});
      if (current === 'invalid') return Response.json({ invalid: true });
      const rows = ledger.flatMap(row => {
        if (!selected.includes(row.filename)) return [row];
        const wrong = {...row, checksum:'wrong'};
        if (current === 'missing') return [];
        if (current === 'wrong') return [wrong];
        if (current === 'conflict') return [row,wrong];
        if (current === 'wrong-first') return [wrong,row];
        if (current === 'duplicate') return [row,row];
        if (current === 'triple') return [row,wrong,row];
        return [row];
      });
      return Response.json(rows);
    }
    const op = url.pathname.split('/').at(-1);
    assert.ok(protectedCalls.includes(op));
    stats.sent++;
    return Response.json({op});
  };
  const sdk = createClient(endpoint, 'local-fixture-only', {
    auth: { persistSession:false, autoRefreshToken:false, detectSessionInUrl:false },
    global:{fetch:withV2SchemaCapability(endpoint,transport)},
  });
  return {stats, rpc: n=>sdk.rpc(n,{})};
}
const buddy = (await import('../../../artifacts/api-server/src/lib/capability/v2SchemaCapability.ts')).v2Capabilities().rent_buddy_enabled;
for (const name of ['rab_decide_booking_change','rab_raise_booking_change','rab_review_receipts','rab_review_right']) {
  assert.ok(buddy.requires.functions.includes(name), name);
  assert.ok(buddy.providedBy.includes(methods.get(name)), methods.get(name));
}
const summary=[];
const faults=[];
async function burst(mode,n,scope=protectedCalls) {
  const selected = [...new Set(scope.map(op=>methods.get(op)))];
  assert.ok(selected.every(Boolean));
  const {stats,rpc} = client(mode,selected);
  const start = performance.now();
  const results = await Promise.all(Array.from({length:n},(_,i)=>rpc(scope[i%scope.length])));
  const elapsed = Math.round(performance.now()-start);
  const expected = mode==='ok' ? 200 : 503;
  const row={mode,requests:n,elapsedMs:elapsed,probes:stats.reads,forwarded:stats.sent,
    statuses:[...new Set(results.map(r=>r.status))]};
  summary.push(row);
  if (stats.reads!==1 || stats.sent!==(expected===200?n:0) || results.some(r=>r.status!==expected)) faults.push(row);
  if (['offline','unreadable','invalid','timeout'].includes(mode)) {
    stats.mode='ok';
    const recovery=await rpc(scope[0]);
    assert.equal(recovery.status,200);
    assert.equal(stats.reads,2);
    assert.equal(stats.sent,1);
    row.recovered=true;
  }
}
for (const n of [5,32,128]) {
  for (const mode of ['ok','missing','wrong','offline','unreadable','invalid','conflict','wrong-first','duplicate','triple']) await burst(mode,n);
}
await burst('timeout',32);
// One mismatched receipt cannot interrupt independent verified functions.
for (const mode of ['missing','conflict']) for (const file of new Set(protectedCalls.map(name=>methods.get(name)))) {
  const {stats,rpc}=client(mode,[file]);
  const results=await Promise.all(protectedCalls.map(rpc));
  assert.equal(stats.reads,1);
  assert.deepEqual(results.map(r=>r.status),protectedCalls.map(n=>methods.get(n)===file?503:200));
}
console.log(JSON.stringify({summary,isolatedMismatchCases:2*new Set(protectedCalls.map(n=>methods.get(n))).size,faults},null,2));
if (faults.length) process.exitCode=1;
