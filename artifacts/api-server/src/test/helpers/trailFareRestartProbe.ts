// A fresh API process with no payment-provider connection. Only the prior test's
// committed database and verified history are available after the interruption.
import assert from 'node:assert/strict';
import {Client} from 'pg';
import {type SupabaseClient} from '@supabase/supabase-js';
import {fareHistory,decideFare} from '../../services/payments/trailFareAuthority.js';
import {_setTestServiceClient} from '../../lib/supabase.js';

const [socket,actor,trip,request,instruction]=process.argv.slice(2);
assert.ok(socket?.startsWith('/') && actor && trip && request && instruction);
// A postgres:// URL (shared server) or a socket directory (private native cluster).
const db=new Client(/^postgres(ql)?:\/\//.test(socket!) ? {connectionString:socket} : {host:socket,port:55433,user:'postgres',database:'postgres'});
await db.connect();
try {
  await db.query('SET ROLE service_role');
  _setTestServiceClient({rpc:async(name:string,a:Record<string,unknown>)=>{
    assert.equal(name,'trail_fare_instruction');
    const result=await db.query('SELECT trail_fare_instruction($1,$2,$3,$4,$5) AS value',
      [a.actor,a.target,a.request_id,a.op,JSON.stringify(a.p)]);
    return {data:result.rows[0].value,error:null};
  }} as unknown as SupabaseClient);
  const [row]=await fareHistory(actor,trip,null);
  assert.ok(row && row.id===instruction && row.withdrawn);
  assert.equal(row.state,'reconciling');
  assert.equal(row.processorExposure,120);
  assert.equal(row.last_verified?.captured,120);
  assert.equal(row.last_verified.refunded,30);
  assert.deepEqual(await decideFare({actor,target:trip,request_id:request},{action:'withdraw',instruction}),{withdrawn:true});
  console.log('Restored original instruction and last confirmed amounts in fresh process',process.pid);
} finally {
  _setTestServiceClient(null);
  await db.end();
}
