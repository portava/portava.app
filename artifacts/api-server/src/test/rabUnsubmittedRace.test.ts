import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { openNativeTrailFixture } from './helpers/nativeTrailFixture.js';

const bin=process.env.TRIPS_NATIVE_RACE_BIN;
test('payer withdrawal races native RAB reservation on the original booking', {skip:!bin}, async()=>{
  const db=await openNativeTrailFixture(bin!);
  try {
    // Hold the reviewed offer and the source grant constant. The competing
    // reservation, withdrawal, access grants, locks and triggers are the app migrations.
    await db.exec(`CREATE ROLE service_role BYPASSRLS; CREATE ROLE anon; CREATE ROLE authenticated;
      CREATE TABLE rent_buddy_bookings(id uuid PRIMARY KEY,traveler_id uuid,buddy_id uuid,city text,category text,
        status text,payment_status text,rab_quote_version int,rab_generation int,reviewed_total_minor int,expires_at timestamptz);
      CREATE TABLE rab_source_contracts(kind text CHECK(kind IN ('coordinator')),subject uuid,principal uuid,market text,services text[],enabled boolean);
      CREATE TABLE rent_buddy_booking_payments(booking_id uuid); CREATE TABLE rab_action_receipts(booking_id uuid,action text);
      CREATE FUNCTION rab_rescue_now() RETURNS timestamptz LANGUAGE sql AS 'SELECT now()';
      GRANT SELECT,UPDATE ON rent_buddy_bookings TO service_role;`);
    for (const file of ['4218_rab_coordinator_owner','4232_rab_payer_reservation_evidence','4287_rab_unsubmitted_reservation'])
      await db.exec(await readFile(new URL('../migrations/'+file+'.sql',import.meta.url),'utf8'));
    await db.exec(`CREATE OR REPLACE FUNCTION rab_owner_review(p_issuer uuid,p_booking uuid) RETURNS jsonb LANGUAGE sql AS
      'SELECT jsonb_build_object(''review'',repeat(''a'',64),''accepted'',true)';
      CREATE FUNCTION fixture_compete(withdraw boolean, booking uuid, op uuid, issuer uuid, coordinator uuid, expiry timestamptz)
      RETURNS text LANGUAGE plpgsql AS $$
      BEGIN
        IF withdraw THEN RETURN rab_withdraw_unsubmitted(issuer,booking,op,'approval',repeat('a',64))->>'state'; END IF;
        RETURN rab_owner_reserve(coordinator,op,booking,op::text,repeat('a',64),op::text,'approval',100,'USD',expiry);
      EXCEPTION WHEN raise_exception THEN RETURN SQLERRM;
      END $$;`);
    const payer=randomUUID(),issuer=randomUUID(),coordinator=randomUUID(),review='a'.repeat(64);
    await db.query("INSERT INTO rab_source_contracts VALUES('central_payer',$1,$2,'fixture',ARRAY['walk'],true)",[payer,issuer]);
    for(let i=0;i<8;i++){
      const booking=randomUUID(),op=randomUUID(),expiry=new Date(Date.now()+600_000).toISOString();
      await db.query("INSERT INTO rent_buddy_bookings VALUES($1,$2,$3,'fixture','walk','requested','not_required',1,0,100,$4)",[booking,payer,randomUUID(),expiry]);
      await db.query("SELECT rab_attest_payer_reservation($1,$2,$3,$4,$5,$6,$7,$6,'approval',100,'USD',$8)",[issuer,booking,op,coordinator,payer,op,review,expiry]);
      const sql='SELECT fixture_compete($1,$2,$3,$4,$5,$6) outcome', args=[booking,op,issuer,coordinator,expiry];
      const order=i%2===0?[true,false]:[false,true];
      const outcomes=(await db.concurrent(sql,order.map(withdraw=>[withdraw,...args]))).map(r=>r.outcome);
      if(outcomes.includes('held')) {
        assert.equal(outcomes[order.indexOf(true)],'unsubmitted_absence_not_proved');
        assert.equal((await db.query('SELECT 1 FROM rab_unsubmitted_releases WHERE booking_id=$1',[booking])).rows.length,0);
      } else {
        assert.deepEqual(outcomes,['no_effect','no_effect']);
        assert.equal((await db.query('SELECT 1 FROM rab_owner_operations WHERE booking_id=$1',[booking])).rows.length,0);
      }
    }
  } finally {await db.close();}
});
