import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { openNativeTrailFixture } from './helpers/nativeTrailFixture.js';

const bin=process.env.TRIPS_NATIVE_RACE_BIN;
test('competing Trail requests reserve all named payer budgets exactly once', {skip:!bin}, async()=>{
  const db=await openNativeTrailFixture(bin!);
  try {
    // Stub the reviewed read models on two independent Trail requests to hold all
    // non-concurrent facts constant. Reservation and locking use the production migration.
    await db.exec(`CREATE ROLE service_role; CREATE ROLE anon; CREATE ROLE authenticated;
      CREATE TABLE trail_itinerary_requests(id uuid PRIMARY KEY,active boolean,binding jsonb);
      CREATE TABLE trail_itinerary_quotes(id uuid PRIMARY KEY,request uuid,current boolean);
      CREATE TABLE trail_itinerary_contributions(version uuid,approved int);
      CREATE TABLE trail_itinerary_versions(id uuid PRIMARY KEY,quote uuid,current boolean,generation int,plan jsonb);
      CREATE TABLE trail_fare_intent_links(instruction uuid,processor text,intent text,charge_model text,recipient text);
      CREATE TABLE trail_fare_instructions(id uuid,payer uuid,trip_id uuid);
      CREATE FUNCTION trail_fare_plan(actor uuid,target uuid,request_id uuid,version_id uuid) RETURNS jsonb LANGUAGE sql AS
      'SELECT plan FROM trail_itinerary_versions v JOIN trail_itinerary_quotes q ON q.id=v.quote WHERE v.id=version_id AND q.request=request_id AND v.current AND q.current';
      CREATE FUNCTION trail_fare_instruction(actor uuid,target uuid,request_id uuid,op text,p jsonb) RETURNS jsonb LANGUAGE sql AS 'SELECT jsonb_build_object(''prior'',0)';
      CREATE FUNCTION trail_review_action(actor uuid,device uuid,target uuid,request_id uuid,op text,p jsonb) RETURNS jsonb LANGUAGE sql AS
      'SELECT jsonb_build_object(''payment_approved'',true,''version'',v.id,''generation'',v.generation,''currency'',''USD'',''my_amount'',v.plan #> ARRAY[''allocations'',''0'',actor::text])
      FROM trail_itinerary_versions v JOIN trail_itinerary_quotes q ON q.id=v.quote WHERE q.request=request_id';`);
    await db.exec(await readFile(new URL('../migrations/4104_trail_party_funding.sql',import.meta.url),'utf8'));
    const trip=randomUUID(),shared=randomUUID(), args:unknown[][]=[], versions:string[]=[];
    for(let i=0;i<2;i++){
      const request=randomUUID(), quote=randomUUID(),version=randomUUID(), other=randomUUID();
      versions.push(version);
      const plan={generation:1,binding:{until:Math.floor(Date.now()/1000)+1000},allocations:[{[other]:10,[shared]:80}]};
      await db.query("INSERT INTO trail_itinerary_requests VALUES($1,true,jsonb_build_object('until',floor(extract(epoch FROM now()))+1000))",[request]);
      await db.query("INSERT INTO trail_itinerary_quotes VALUES($1,$2,true)",[quote,request]);
      await db.query("INSERT INTO trail_itinerary_versions VALUES($1,$2,true,1,$3)",[version,quote,plan]);
      const budget=(cost:number,available:number)=>({snapshot:{prior:0},service:{known:'0',selected:'0'},extra:String(cost),remaining:String(available-cost),currency:'USD'});
      args.push([other,trip,request,{version,generation:1},plan,{[other]:budget(10,100),[shared]:budget(80,100)}]);
    }
    const sql='SELECT trail_claim_funded_fare($1,$2,$3,$4,$5,$6) v';
    const result=await db.concurrent(sql,args);
    assert.equal(result.filter(x=>x.v.reserved).length,1);
    assert.equal(result.filter(x=>x.v.error==='budget').length,1);
    const winner=result.findIndex(x=>x.v.reserved), loser=1-winner;
    const count=async()=>(await db.query<{version:string;n:number}>('SELECT version,count(*)::int n FROM trail_party_funding WHERE closed_at IS NULL GROUP BY version')).rows;
    assert.deepEqual(await count(),[{version:versions[winner],n:2}]);
    assert.ok((await db.concurrent(sql,[args[winner]!]))[0]!.v.reserved);
    await db.query('UPDATE trail_itinerary_versions SET current=false WHERE id=$1',[versions[winner]]);
    assert.ok((await db.concurrent(sql,[args[loser]!]))[0]!.v.reserved);
    assert.deepEqual(await count(),[{version:versions[loser],n:2}]);
    assert.equal((await db.query<{n:number}>('SELECT count(*)::int n FROM trail_party_funding WHERE closed_at IS NOT NULL')).rows[0]!.n,2);
    await db.query('INSERT INTO trail_itinerary_contributions VALUES($1,1)',[versions[loser]]);
    await db.query('UPDATE trail_itinerary_contributions SET approved=NULL WHERE version=$1',[versions[loser]]);
    assert.deepEqual(await count(),[]);
    await db.query('UPDATE trail_itinerary_contributions SET approved=1 WHERE version=$1',[versions[loser]]);
    assert.deepEqual(await count(),[]);
    assert.ok((await db.concurrent(sql,[args[loser]!]))[0]!.v.reserved);
    assert.equal((await db.query<{n:number}>('SELECT count(*)::int n FROM trail_party_funding_releases')).rows[0]!.n,4);
  }finally{await db.close();}
});

test('concurrent carrier credits reserve only the remaining original payer capture', {skip:!bin}, async()=>{
  const db=await openNativeTrailFixture(bin!);
  try {
    await db.exec(`CREATE ROLE service_role; CREATE ROLE anon; CREATE ROLE authenticated;
      CREATE TABLE trail_fare_instructions(id uuid PRIMARY KEY,payer uuid,trip_id uuid,request_id uuid,material jsonb,issuer text,booking text,native_receipt text);
      CREATE TABLE trail_fare_observations(instruction uuid,state text,captured bigint,refunded bigint,provider_time timestamptz,state_rank smallint,capturable bigint);
      CREATE TABLE trail_posted_fare_movements(instruction uuid,kind text,operation text,minor bigint);`);
    await db.exec(await readFile(new URL('../migrations/4108_trail_fare_commands.sql',import.meta.url),'utf8'));
    const payer=randomUUID(),trip=randomUUID(),request=randomUUID(),instruction=randomUUID();
    const material={settlement:{processor:'fake',chargeModel:'platform'},amount_minor:100,currency:'USD',locator:{line:0}};
    const original={instruction,payer,issuer:'carrier',booking:'original',native_receipt:'receipt',currency:'USD',locator:material.locator};
    await db.query("INSERT INTO trail_fare_instructions VALUES($1,$2,$3,$4,$5,'carrier','original','receipt')",[instruction,payer,trip,request,material]);
    // Ten minor units were refunded outside this workflow before either caller arrived.
    await db.query("INSERT INTO trail_fare_observations VALUES($1,'succeeded',100,10,now(),4,0)",[instruction]);
    const claim=(credit:string,amount_minor:number)=>[payer,trip,request,{...original,credit,amount_minor,command_key:'trail-fare-credit:'+createHash('sha256').update(credit).digest('hex')}];
    const args=[claim('credit-a',60),claim('credit-b',60)],sql='SELECT trail_fare_credit($1,$2,$3,$4) v';
    const results=await db.concurrent(sql,args);
    assert.equal(results.filter(r=>r.v?.reserved).length,1);
    const winner=results.findIndex(r=>r.v?.reserved);
    assert.ok((await db.concurrent(sql,[args[winner]!]))[0]!.v.reserved);
    assert.equal((await db.concurrent(sql,[claim('over',31)]))[0]!.v,null);
    assert.ok((await db.concurrent(sql,[claim('exact',30)]))[0]!.v.reserved);
    assert.equal((await db.concurrent(sql,[claim('after',1)]))[0]!.v,null);
  } finally {await db.close();}
});
