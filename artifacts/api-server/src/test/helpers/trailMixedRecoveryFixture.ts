import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { runMixedRecovery } from '../../server/trips/roamCoordinator.js';


type Database = {exec(sql:string):Promise<unknown>;query(sql:string,params?:unknown[]):Promise<{rows: any[]}>};
type Stop={booking_service?:unknown;stop:string;place:string;start:number;duration:number;price:number};

// Supply native service records in the disposable Trips database. Funding,
// recovery, readiness, authorization and their migrations all run unmodified.
export async function prepareMixedOwners(db:Database,trip:string,organizer:string,request:string,version:string,carrier:Pick<Database,'query'>,fareOwners?:Parameters<typeof runMixedRecovery>[3]) {
  await db.exec(`RESET ROLE;
    CREATE TABLE rab_trip_projections(request_id uuid,offer_id uuid,trip_id uuid,generation int,active boolean,plan_item_id uuid);
    CREATE TABLE rab_owner_operations(id uuid,issuer uuid,payer uuid,booking_id uuid,review text,quote int,generation int,buddy uuid,amount_minor bigint,state text,receipt jsonb);
    CREATE TABLE rent_buddy_bookings(id uuid,trip_id uuid,traveler_id uuid,buddy_id uuid,rab_starts_at timestamptz,duration_h numeric,rab_generation int,rab_quote_version int,group_size int,status text,payment_status text);
    CREATE TABLE rent_buddy_booking_payments(booking_id uuid,state text,currency text,amount_minor bigint,amount_captured_minor bigint,amount_refunded_minor bigint);
    CREATE TABLE roam_core_jobs(operation uuid,link uuid,principal uuid,review text,state text,due timestamptz,lease uuid);
    ALTER TABLE roam_core_jobs ADD COLUMN receipt jsonb;
    CREATE TABLE roam_trip_links(id uuid,stop_id uuid,outing_id uuid,checkpoint int,booker uuid,people uuid[],consented uuid[],receipt jsonb);
    ALTER TABLE rent_buddy_bookings ADD COLUMN reviewed_total_minor bigint,ADD COLUMN rab_quote_retired boolean DEFAULT false,ADD COLUMN rab_meeting_label text DEFAULT 'North entrance';
    ALTER TABLE roam_occurrences ADD COLUMN meeting text DEFAULT 'North entrance';
    CREATE FUNCTION roam_trip_scope(l roam_trip_links) RETURNS boolean LANGUAGE sql AS 'SELECT l.people<@l.consented';
    CREATE TABLE fixture_enqueue_attempts(link uuid);
    CREATE FUNCTION roam_core_enqueue(actor uuid,link_key uuid,terms jsonb) RETURNS jsonb LANGUAGE plpgsql AS $$
      BEGIN INSERT INTO fixture_enqueue_attempts VALUES(link_key);
      RETURN (SELECT jsonb_build_object('operation',operation) FROM roam_core_jobs WHERE link=link_key); END;$$;
    CREATE TABLE roam_coord_operations(operation uuid,link uuid,principal uuid,review text,state text,receipt jsonb,PRIMARY KEY(principal,operation));`);
  const plan=(await db.query('SELECT trail_reviewed_job($1,$2,$3,$4) v',[organizer,trip,request,version])).rows[0].v;
  assert.ok(plan?.binding?.stops);
  const principal=randomUUID(), review='5'.repeat(64);
  const pairs:{id:string;stop:string;version:string;generation:number;rab:string;roam:string;rabReview:string;roamReview:string;previous:string|null}[]=[];
  for(const [i,s] of (plan.binding.stops as Stop[]).entries()){
    if(s.booking_service) continue; // independently confirmed by the service owner
    const booking=randomUUID(), rab=randomUUID(), buddy=randomUUID(), outing=randomUUID(), link=randomUUID(), anchor=randomUUID(), roam=randomUUID();
    const people:string[]=plan.binding.stop_attendees[i];
    await db.query("INSERT INTO rent_buddy_bookings VALUES($1,$2,$3,$4,to_timestamp($5),$6::numeric/3600,1,1,$7,'scheduled','paid')",
      [booking,trip,organizer,buddy,s.start,s.duration,people.length]);
    await db.query("UPDATE rent_buddy_bookings SET reviewed_total_minor=$1 WHERE id=$2",[s.price,booking]);
    await db.query("INSERT INTO rab_owner_operations VALUES($1,$2,$3,$4,$5,1,1,$6,$7,'held',NULL)",[rab,principal,organizer,booking,review,buddy,s.price]);
    await db.query("INSERT INTO rent_buddy_booking_payments VALUES($1,'succeeded','USD',$2,$2,0)",[booking,s.price]);
    await db.query("INSERT INTO trip_plan_items(id,trip_id,creator_id,place_id) VALUES($1,$2,$3,$4)",[anchor,trip,organizer,s.place]);
    await db.query("INSERT INTO roam_occurrences(id,venue,checkpoint,starts_at,ends_at,active) VALUES($1,$2,1,to_timestamp($3),to_timestamp($4),true)",[outing,s.place,s.start,s.start+s.duration]);
    await db.query("INSERT INTO roam_trip_links VALUES($1,$2,$3,1,$4,$5,$5)",[link,anchor,outing,organizer,people]);
    await db.query("INSERT INTO roam_core_jobs VALUES($1,$2,$3,$4,'queued',now(),NULL)",[roam,link,principal,review]);
    await db.query("INSERT INTO roam_coord_operations VALUES($1,$2,$3,$4,'reserved',NULL)",[roam,link,principal,review]);
    await db.query("INSERT INTO roam_parties(outing_id,booker_id,request_id,party,state,checkpoint) VALUES($1,$2,$3,$4,'pending',1)",[outing,organizer,link,people.length]);
    pairs.push({id:randomUUID(),stop:s.stop,version,generation:plan.generation,rab,roam,rabReview:review,roamReview:review,previous:null});
  }
  for(const pair of pairs) {
    const result=(await db.query(`WITH x AS (SELECT jsonb_populate_record(NULL::trail_mixed_recoveries,$1) r)
      SELECT trail_mixed_matches(r,$2,trail_mixed_native(r)) ok,trail_mixed_native(r) n FROM x`,
      [JSON.stringify({...pair,trip,request,organizer,principal}),plan])).rows[0];
    assert.equal(result.ok,true,JSON.stringify([result.n,plan.binding.stops,plan.binding.stop_attendees]));
  }
  // A separately committed owner database can survive a coordinator transaction or lost reply.
  await carrier.query('CREATE TABLE fixture_buddy_acceptance(op uuid PRIMARY KEY, booking uuid NOT NULL, receipt jsonb NOT NULL)');
  await carrier.query('CREATE TABLE fixture_roam_acceptance(op uuid PRIMARY KEY, link uuid NOT NULL, review text NOT NULL, receipt jsonb NOT NULL)');
  let rabExecutes=0,roamExecutes=0;
  async function submission(link:string) {
    const {rows}=await db.query('SELECT outing_id,booker,checkpoint,cardinality(people) AS party FROM roam_trip_links WHERE id=$1',[link]);
    const {outing_id,booker,checkpoint,party}=rows[0];
    // Admission uses the link as request/action ID, not Core's operation UUID.
    return {action:'request',actionKey:link,outingId:outing_id,bookerId:booker,requestId:link,checkpoint,party,outcome:'pending'};
  }
  async function publish(receipt:Awaited<ReturnType<typeof submission>>) {
    await db.query(`INSERT INTO roam_admission_receipts(outing_id,actor_id,action_key,command,outcome) VALUES($1,$2,$3,$4,$5)
      ON CONFLICT DO NOTHING`,[receipt.outingId,receipt.bookerId,receipt.actionKey,
      {action:'request',checkpoint:receipt.checkpoint,party:receipt.party},receipt]);
    await db.query('UPDATE roam_trip_links SET receipt=$2 WHERE id=$1 AND receipt IS NULL',[receipt.actionKey,receipt]);
  }
  async function work(interruption:boolean|'before_accept'|'delay_projection'|'mismatched_receipt'|'lost_roam_reply'|'failed_roam_projection'){
    const client={rpc:async(name:string,args:Record<string,unknown>)=>{
      const {rows}=name==='trail_mixed_claim'?await db.query('SELECT trail_mixed_claim($1,$2) v',[principal,args.claim]):
        await db.query('SELECT trail_mixed_effect_permit($1,$2,$3,$4,$5,$6) v',[principal,args.key,args.claim,args.plan,args.effect,args.rab_receipt]);
      return {data:rows[0].v,error:null};
    }};
    const owner={
      rabCommand:async(booking:string,action:string,op:string)=>{
        if(action==='execute'){
          if(interruption==='before_accept') throw new Error('interrupted before owner acceptance');
          const accepted=await carrier.query(`INSERT INTO fixture_buddy_acceptance VALUES($1,$2,jsonb_build_object('operation',$1::uuid))
            ON CONFLICT DO NOTHING RETURNING op`,[op,booking]);
          rabExecutes+=accepted.rows.length;
          if(interruption===true) throw new Error('lost RAB reply after independent commit');
        }
        const durable=(await carrier.query('SELECT receipt FROM fixture_buddy_acceptance WHERE op=$1 AND booking=$2',[op,booking])).rows[0];
        if(!durable) return {operation:op,state:'held',receipt:null};
        if(interruption==='delay_projection') return {operation:op,state:'confirmed',receipt:durable.receipt};
        const written=await db.query("UPDATE rab_owner_operations SET state='confirmed',receipt=$2 WHERE id=$1 AND state='held' RETURNING id",[op,durable.receipt]);
        if(written.rows.length) {
          const id=randomUUID(),request=randomUUID();
          await db.query("INSERT INTO trip_plan_items(id,trip_id,creator_id,privacy_scope,starts_at,ends_at,source_type,source_id,status) SELECT $1,b.trip_id,b.traveler_id,'private',b.rab_starts_at,b.rab_starts_at+b.duration_h*interval '1 hour','rent_buddy',$2,'confirmed' FROM rent_buddy_bookings b JOIN rab_owner_operations a ON a.booking_id=b.id WHERE a.id=$3",[id,request,op]);
          await db.query('INSERT INTO rab_trip_projections SELECT $1,booking_id,$2,generation,true,$3 FROM rab_owner_operations WHERE id=$4',[request,trip,id,op]);
        }
        return {operation:op,state:'confirmed',receipt:interruption==='mismatched_receipt'?{operation:randomUUID()}:durable.receipt};
      },
      command:async(link:string,action:string,op:{operation:string;review:string;claim?:string})=>{
        const key=[op.operation,link,op.review];
        if(action==='execute'){
          assert.ok(op.claim);
          const permitted=async(claim=op.claim)=>(await db.query(
            "SELECT trail_dispatch_current($1,$2,$3,$4,'execute') ok",[principal,link,op.operation,claim])).rows[0].ok;
          assert.equal(await permitted(),true,'worker must pass the current reviewed lease');
          assert.equal(await permitted(randomUUID()),false,'another lease cannot inherit the permit');
          for(const change of [
            "UPDATE trail_itinerary_contributions SET revision=revision+1 WHERE version=$1",
            "UPDATE trail_party_funding SET valid_until=0 WHERE version=$1",
            "UPDATE rab_owner_operations SET receipt='{}' WHERE id IN (SELECT rab FROM trail_mixed_recoveries WHERE version=$1)",
          ]) {
            await db.exec('SAVEPOINT dispatch_change');
            try {
              await db.query(change,[version]);
              assert.equal(await permitted(),false,change);
            } finally { await db.exec('ROLLBACK TO dispatch_change; RELEASE SAVEPOINT dispatch_change'); }
          }
          assert.equal(await permitted(),true);
          const created=await carrier.query(`INSERT INTO fixture_roam_acceptance
            VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING op`,[...key,await submission(link)]);
          assert.equal(created.rows.length,1,'reconciliation must not dispatch Roam again');
          roamExecutes++;
          if(interruption==='lost_roam_reply') throw Error('lost Roam reply after independent commit');
        }
        const recorded=await carrier.query('SELECT receipt FROM fixture_roam_acceptance WHERE op=$1 AND link=$2 AND review=$3',key);
        if(recorded.rows[0]){
          if(interruption==='failed_roam_projection') throw Error('Roam publication interrupted');
          await publish(recorded.rows[0].receipt);
          await db.query("UPDATE roam_coord_operations SET state='submitted',receipt=$4 WHERE operation=$1 AND link=$2 AND review=$3 AND state='reserved'",
            [...key,recorded.rows[0].receipt]);
        }
        const {rows}=await db.query('SELECT state,receipt FROM roam_coord_operations WHERE operation=$1',[op.operation]);
        return {...rows[0],operation:op.operation};
      }
    };
    return runMixedRecovery(client as unknown as Parameters<typeof runMixedRecovery>[0],principal,owner,fareOwners);
  }
  async function due(id:string){await db.query("UPDATE trail_mixed_recoveries SET due=clock_timestamp()-interval '1 minute' WHERE id=$1",[id]);}
  async function admit(op:string){await db.query("UPDATE roam_parties SET state='approved' WHERE request_id=(SELECT link FROM roam_core_jobs WHERE operation=$1)",[op]);}
  await db.exec('SET ROLE service_role');
  async function original(stop:string,priorVersion:string){
    const prior=randomUUID(), rab=randomUUID(),roam=randomUUID(),booking=randomUUID(),link=randomUUID(),outing=randomUUID();
    const first=pairs.find(p=>p.stop===stop)!;
    await db.exec('RESET ROLE');
    // Use the previous, fully reviewed allocation and its superseded quote.
    // Never invent an unrelated request or rewrite the current request history.
    const originalTerms=async()=> (await db.query(`SELECT v.id,v.generation,v.allocations,q.id quote,q.legs,
      (SELECT jsonb_agg(to_jsonb(c) ORDER BY person) FROM trail_itinerary_contributions c WHERE c.version=v.id) contributions
      FROM trail_itinerary_versions v JOIN trail_itinerary_quotes q ON q.id=v.quote
      WHERE v.id=$1 AND q.request=$2 AND NOT q.current`,[priorVersion,request])).rows[0];
    const priorTerms=await originalTerms();
    assert.ok(priorTerms?.contributions?.length);
    assert.notEqual(priorTerms.quote,plan.quote);
    await db.query(`INSERT INTO rent_buddy_bookings SELECT $1,b.trip_id,b.traveler_id,b.buddy_id,b.rab_starts_at,b.duration_h,1,1,b.group_size,'cancelled_by_traveler','paid',b.reviewed_total_minor,true,b.rab_meeting_label
      FROM rent_buddy_bookings b JOIN rab_owner_operations a ON a.booking_id=b.id WHERE a.id=$2`,[booking,first.rab]);
    await db.query("INSERT INTO rab_owner_operations SELECT $1,issuer,payer,$2,review,quote,generation,buddy,amount_minor,'confirmed',jsonb_build_object('original',id) FROM rab_owner_operations WHERE id=$3",[rab,booking,first.rab]);
    await db.query('INSERT INTO roam_occurrences(id,checkpoint,active) VALUES($1,1,true)',[outing]);
    await db.query('INSERT INTO roam_trip_links SELECT $1,l.stop_id,$2,checkpoint,booker,people,consented FROM roam_trip_links l JOIN roam_core_jobs j ON j.link=l.id WHERE j.operation=$3',[link,outing,first.roam]);
    await db.query("INSERT INTO roam_core_jobs VALUES($1,$2,$3,$4,'submitted',now(),NULL)",[roam,link,principal,review]);
    const priorReceipt=await submission(link);
    await publish(priorReceipt);
    await db.query("INSERT INTO roam_coord_operations VALUES($1,$2,$3,$4,'submitted',$5)",[roam,link,principal,review,priorReceipt]);
    await db.query("UPDATE roam_core_jobs SET receipt=$2 WHERE operation=$1",[roam,priorReceipt]);
    await db.query("INSERT INTO roam_parties(outing_id,booker_id,request_id,party,state,checkpoint) VALUES($1,$2,$3,2,'approved',1)",[outing,organizer,link]);
    await db.query("INSERT INTO trail_mixed_recoveries(id,trip,request,version,generation,stop,organizer,principal,rab,roam,status) VALUES($1,$2,$3,$4,$10,$5,$6,$7,$8,$9,'completed')",[prior,trip,request,priorVersion,stop,organizer,principal,rab,roam,priorTerms.generation]);
    const originalEvidence=async()=> (await db.query(`SELECT a.booking_id,a.receipt buddy,l.outing_id,l.id link,z.receipt roam
      FROM rab_owner_operations a CROSS JOIN roam_coord_operations z JOIN roam_trip_links l ON l.id=z.link
      WHERE a.id=$1 AND z.operation=$2`,[rab,roam])).rows[0];
    const evidence=await originalEvidence();
    assert.ok(evidence.buddy && evidence.roam);
    const checkHistory=async()=>{
      assert.deepEqual(await originalEvidence(),evidence);
      assert.deepEqual(await originalTerms(),priorTerms);
    };
    const checkBinding=async()=>{
      const candidate=JSON.stringify({...first,previous:prior,trip,request,organizer,principal});
      const matches=async()=> (await db.query(`WITH x AS (SELECT jsonb_populate_record(NULL::trail_mixed_recoveries,$1) r)
        SELECT trail_mixed_matches(r,$2,trail_mixed_native(r)) ok FROM x`,[candidate,plan])).rows[0].ok;
      assert.equal(await matches(),true);
      // Mutate one identity at a time inside the test transaction, keeping
      // operation IDs and all other reviewed terms identical.
      const mutate=async(sql:string,args:unknown[],why:string)=>{
        await db.exec('SAVEPOINT identity_check');
        try {
          await db.query(sql,args);
          assert.equal(await matches(),false,why);
        } finally {await db.exec('ROLLBACK TO identity_check; RELEASE SAVEPOINT identity_check');}
      };
      await mutate('UPDATE trail_itinerary_versions SET quote=$1,current=false WHERE id=$2',[plan.quote,priorVersion],'same quote, different allocation');
      await mutate('UPDATE rab_owner_operations SET booking_id=(SELECT booking_id FROM rab_owner_operations WHERE id=$1) WHERE id=$2',[first.rab,rab],'same Buddy booking');
      await mutate('UPDATE roam_trip_links SET outing_id=(SELECT t.outing_id FROM roam_trip_links t JOIN roam_core_jobs j ON j.link=t.id WHERE j.operation=$1) WHERE id=$2',[first.roam,link],'same Roam occurrence');
      await checkHistory();
    };
    await db.exec('SET ROLE service_role');
    return {prior,checkBinding,checkHistory,withdraw:()=>db.query("UPDATE roam_parties SET state='withdrawn' WHERE request_id=$1",[link])};
  }
  async function checkPublishedAdmission(id:string,roam:string) {
    // The other owner has already committed. A partial or unrelated local
    // copy of Roam's receipt must not close the job or authorize departure.
    const broken=[
      "UPDATE roam_coord_operations SET receipt=receipt||jsonb_build_object('actionKey',gen_random_uuid()) WHERE operation=$1",
      "UPDATE roam_trip_links SET receipt=NULL WHERE id=(SELECT link FROM roam_core_jobs WHERE operation=$1)",
      "UPDATE roam_core_jobs SET state='submitted',receipt=NULL WHERE operation=$1",
      "UPDATE roam_coord_operations SET receipt=receipt||jsonb_build_object('outingId',gen_random_uuid()) WHERE operation=$1",
      "UPDATE roam_admission_receipts SET actor_id=gen_random_uuid() WHERE action_key=(SELECT link FROM roam_core_jobs WHERE operation=$1)",
      "UPDATE roam_core_jobs SET state='submitted',receipt=jsonb_build_object('actionKey',link) WHERE operation=$1",
      "DELETE FROM roam_admission_receipts WHERE action_key=(SELECT link FROM roam_core_jobs WHERE operation=$1)",
    ];
    for(const statement of broken){
      await db.exec('SAVEPOINT mismatched_admission');
      try {
        await db.query(statement,[roam]);
        const original=(await db.query('SELECT state,receipt FROM roam_core_jobs WHERE operation=$1',[roam])).rows;
        const [state]=(await db.query('SELECT trail_mixed_status($1,$2,$3) v',[organizer,trip,request])).rows;
        const pair=state.v.items.find((item:{id:string})=>item.id===id);
        assert.deepEqual([pair.rab_confirmed,pair.roam_admitted,pair.state],[true,false,'partial'],statement);
        await due(id);
        const [claim]=(await db.query('SELECT trail_mixed_claim($1,$2) v',[principal,randomUUID()])).rows;
        assert.equal(claim.v.id,id);
        assert.equal(claim.v.native.admitted,false);
        assert.deepEqual((await db.query('SELECT state,receipt FROM roam_core_jobs WHERE operation=$1',[roam])).rows,
          original);
      } finally { await db.exec('ROLLBACK TO SAVEPOINT mismatched_admission; RELEASE SAVEPOINT mismatched_admission'); }
    }
  }
  async function checkCompleted(roam:string) {
    const durable=(await carrier.query('SELECT link,receipt FROM fixture_roam_acceptance WHERE op=$1',[roam])).rows;
    assert.equal(durable.length,1);
    const {link,receipt}=durable[0];
    assert.equal(receipt.actionKey,link);
    const published=await db.query(`SELECT j.link,j.receipt,roam_seats_used(l.outing_id,now())::int AS seats
      FROM roam_core_jobs j JOIN roam_trip_links l ON l.id=j.link
      JOIN roam_admission_receipts r ON r.outing_id=l.outing_id AND r.actor_id=l.booker AND r.action_key=l.id
      JOIN roam_coord_operations z USING (operation)
      WHERE j.operation=$1 AND j.state='submitted' AND j.receipt=r.outcome AND j.receipt=l.receipt
        AND j.receipt=z.receipt AND z.state='submitted'`,[roam]);
    assert.deepEqual(published.rows,[{link,receipt,seats:receipt.party}]);
  }
  return {pairs,work,due,admit,original,checkPublishedAdmission,checkCompleted,counts:()=>[rabExecutes,roamExecutes]};
}
