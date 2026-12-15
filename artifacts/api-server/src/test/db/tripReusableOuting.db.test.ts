import {it} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {HAVE_DB,exec,scalar,command,kernel,seedUser,deleteUser} from './localDb.ts';
it('copies a public Roam occurrence without seats or meeting details and rechecks withdrawn sharing',{skip:!HAVE_DB},()=>{
 const actor=seedUser('outing_copy'), place=randomUUID(),post=randomUUID(),outing=randomUUID(),trip=randomUUID();
 const issue=(type:string,payload:object)=>kernel(command({actor_user_id:actor,trip_id:trip,type,payload}));
 try{
  exec(`INSERT INTO feature_flags(flag,enabled) VALUES('roam_activity_enabled',true),('roam_public_live_plans_enabled',true) ON CONFLICT(flag) DO UPDATE SET enabled=true;
   INSERT INTO places(id,name,normalized_name,city,status) VALUES('${place}','Public park','public park','Lisbon','active');
   UPDATE profiles SET is_private=false WHERE id='${actor}';
   INSERT INTO posts(id,author_id,canonical_place_id) VALUES('${post}','${actor}','${place}')`);
  assert.equal(scalar(`SELECT roam_public_source('${post}','${place}','${actor}','${actor}')`),'t');
  const date=(n:number)=>new Date(Date.now()+n*60000).toISOString();
  const terms={meeting:'private meeting text',activity:'walk',zone:'UTC',capacity:3,holdSeconds:60,reconfirmSeconds:60,
    waitlistEnabled:true,allowLate:false,startsAt:date(60),endsAt:date(120),requestUntil:date(25),decisionUntil:date(45),meetUntil:date(65)};
  const published=JSON.parse(scalar(`SELECT roam_publish_plan('${actor}','${outing}','${post}','${place}','${JSON.stringify(terms)}')`)!);
  assert.equal(published.outcome,'published',JSON.stringify(published));
  assert.equal(issue('CREATE_TRIP',{title:'Itinerary',destination_city:'Lisbon'}).ok,true);
  const item=issue('ADD_PLAN',{title:'My notes',source_type:'roam',source_id:outing,location_is_private:false}).result.id;
  const snapshot=(cmd:string|null)=>JSON.parse(scalar(`SELECT trip_place_snapshot('${actor}','${trip}',(SELECT version FROM trips WHERE id='${trip}'),ARRAY['${item}']::uuid[],${cmd?"'"+cmd+"'":'NULL'})`)!);
  const doc=snapshot(null);
  assert.equal(doc.places[0].name,'Outing at Public park');
  assert.ok(!JSON.stringify(doc).includes(terms.meeting));
  const copy=snapshot(randomUUID());assert.ok(copy.trip);
  assert.equal(scalar(`SELECT count(*) FROM trip_plan_items WHERE trip_id='${copy.trip}' AND source_type='roam' AND source_id='${outing}' AND status='tentative' AND starts_at IS NULL`),'1');
  assert.equal(scalar(`SELECT count(*) FROM roam_parties WHERE outing_id='${outing}'`),'0');
  exec(`UPDATE posts SET sharing_disabled=true WHERE id='${post}'`);
  assert.equal(snapshot(null).error,'conflict');
 }finally{exec(`DELETE FROM roam_occurrences WHERE id='${outing}'; DELETE FROM posts WHERE id='${post}'`);deleteUser(actor);exec(`DELETE FROM places WHERE id='${place}'`);}
});
