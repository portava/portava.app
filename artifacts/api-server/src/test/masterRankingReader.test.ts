import assert from 'node:assert/strict';
import { before, after, beforeEach, afterEach, describe, it } from 'node:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { createEventMenuShadow } from '../lib/masterRanking/reader.js';
import { compareEventMenu, type MasterRankingShadow } from '../lib/masterRanking/shadow.js';
import { _setTestServiceClient } from '../lib/supabase.js';
import type { SupabaseClient } from '@supabase/supabase-js';

const id = (n: number) => '10000000-0000-4000-8000-' + String(n).padStart(12,'0');
const viewer = id(1), host = id(2), trip = id(3), origin = id(4), place = id(5), event = id(6);
const now = 1800000000;
const version = new Date((now-300)*1000).toISOString();
const migration = readFileSync(new URL('../migrations/4083_event_menu_owner_read.sql', import.meta.url), 'utf8');
const schema = `
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
CREATE TABLE profiles(id uuid PRIMARY KEY);
CREATE TABLE places(id uuid PRIMARY KEY);
CREATE TABLE trips(id uuid PRIMARY KEY, destination_city text);
CREATE TABLE trip_members(trip_id uuid,user_id uuid,status text,role text);
CREATE TABLE events(id uuid PRIMARY KEY, host_id uuid, updated_at timestamptz, city text, starts_at timestamptz, ends_at timestamptz,
  state text, rsvp_closed boolean, visibility text, price_type text, max_attendees int, going_count int);
CREATE TABLE event_rsvps(event_id uuid,status text);
CREATE TABLE event_waitlist(event_id uuid,offer_expires_at timestamptz);
CREATE TABLE event_roles(event_id uuid,user_id uuid,role text);
CREATE TABLE blocks(blocker_id uuid,blocked_id uuid);
CREATE TABLE user_friendships(user_a uuid,user_b uuid);
CREATE TABLE compass_settings(user_id uuid PRIMARY KEY,use_history boolean);
CREATE TABLE route_plans(id uuid PRIMARY KEY, owner_user_id uuid, trip_id uuid, status text,is_approximated boolean,updated_at timestamptz);
CREATE TABLE route_stops(id uuid PRIMARY KEY,route_plan_id uuid,source_type text,source_id text);
CREATE TABLE route_legs(id uuid PRIMARY KEY,route_plan_id uuid,from_stop_id uuid,to_stop_id uuid,duration_seconds integer,is_approximated boolean,provider text,mode text);
GRANT SELECT ON ALL TABLES IN SCHEMA public TO service_role;
`;
type Surface = 'pulse'|'trip_planning';
type Snapshot = Awaited<ReturnType<MasterRankingShadow['read']>>;
const exportsForReference: unknown[] = [];
let db: PGlite;
let snapshot: Snapshot;

async function read(surface: Surface = 'pulse', versionOverride = version, clock = now, eventIds = [event]) {
  let observed: Parameters<MasterRankingShadow['observe']>[0] | undefined;
  const reader = createEventMenuShadow(value => { observed = value; }, undefined, () => clock);
  snapshot = null;
  await compareEventMenu(reader, {viewerId:viewer, surface, city:'Tokyo', tripId:surface==='pulse'?null:trip,
    deviceSession:id(80),eventIds,eventVersions:Object.fromEntries(eventIds.map(key => [key,versionOverride]))});
  assert.ok(observed);
  return observed;
}
async function ranked(name: string, surface: Surface = 'pulse', clock = now, eventIds = [event]) {
  const result = await read(surface,version,clock,eventIds);
  assert.equal(result.status,'ranked',JSON.stringify(result));
  assert.ok(snapshot);
  exportsForReference.push({ name: surface + '/' + name, candidates:snapshot.candidates, context:snapshot.context, shadow:result.menu });
  return result.menu;
}

describe('event menu owner read over PostgreSQL', {concurrency:false}, () => {
  before(async () => {
    db = new PGlite();
    await db.exec(schema);
    await db.exec(migration);
    await db.exec(`
    INSERT INTO profiles VALUES ('${viewer}'), ('${host}');
    INSERT INTO places VALUES ('${origin}'), ('${place}');
    INSERT INTO trips VALUES ('${trip}','Tokyo');
    INSERT INTO trip_members VALUES ('${trip}','${viewer}','accepted','member');
    INSERT INTO events VALUES ('${event}','${host}','${version}','Tokyo',to_timestamp(${now+600}),to_timestamp(${now+1200}),
      'open',false,'public','external',4,999);
    INSERT INTO event_rsvps VALUES ('${event}','going'), ('${event}','maybe');
    INSERT INTO event_waitlist VALUES ('${event}',to_timestamp(${now+10})), ('${event}',to_timestamp(${now}));
    INSERT INTO event_menu_source_terms VALUES ('${event}','${version}','${place}',3,${now-120},${now+120},
      'PASS','{food}','{}',8100,50,20,2500,600,'USD',2,'local-source');
    INSERT INTO compass_settings VALUES ('${viewer}',true);
    INSERT INTO event_menu_history_grants VALUES ('${viewer}','pulse',${now-10},${now+40},null,'local-grant','{"nature":2000}');
    `);
    for (const [i,surface] of (['pulse','trip_planning'] as const).entries()) {
      const context = id(10+i), plan = id(20+i), start = id(30+i), end = id(40+i), out = id(50+i), back = id(60+i);
      const scopeTrip = surface==='pulse' ? 'NULL' : "'"+trip+"'";
      await db.exec(`
      INSERT INTO event_menu_contexts VALUES ('${context}','${id(70+i)}','${id(80)}','${viewer}','${surface}',${scopeTrip},'Tokyo',
        '${origin}',${now},${now+2000},${now-60},${now+200},950,'USD',2,1,'{"food":5000}','{}','{}','{}');
      INSERT INTO route_plans VALUES ('${plan}','${viewer}',${scopeTrip},'active',false,'${version}');
      INSERT INTO route_stops VALUES ('${start}','${plan}','place','${origin}'), ('${end}','${plan}','place','${place}');
      INSERT INTO route_legs VALUES ('${out}','${plan}','${start}','${end}',200,false,'local-directions','transit'),
        ('${back}','${plan}','${end}','${start}',350,false,'local-directions','transit');
      INSERT INTO event_menu_route_terms VALUES ('${context}','${place}','${out}','${back}','local-directions','local-directions','transit','transit','${version}',200,350,300,'USD',2,${now-20},${now+90},'local-return-fare');
      `);
    }
    _setTestServiceClient({ rpc: async (fn: string, args: Record<string,unknown>) => {
      assert.equal(fn,'read_event_menu_shadow');
      const { p_viewer,p_device,p_surface,p_trip,p_city,p_events,p_versions,p_now } = args;
      const {rows} = await db.query<{value:Snapshot}>('SELECT read_event_menu_shadow($1,$2,$3,$4,$5,$6,$7,$8) AS value',
        [p_viewer,p_device,p_surface,p_trip,p_city,p_events,JSON.stringify(p_versions),p_now]);
      snapshot = rows[0]!.value;
      return {data:snapshot,error:null};
    }} as unknown as SupabaseClient);
  });
  beforeEach(async () => { await db.exec('BEGIN; SET LOCAL ROLE service_role'); });
  afterEach(async () => { await db.exec('ROLLBACK'); });
  after(async () => {
    _setTestServiceClient(null);
    await db.close();
    if (process.env.EVENT_MENU_TEST_EXPORT) writeFileSync(process.env.EVENT_MENU_TEST_EXPORT,JSON.stringify(exportsForReference)+'\n');
  });
  const update = async (sql:string) => {
    await db.exec('RESET ROLE');
    await db.exec(sql);
    await db.exec('SET LOCAL ROLE service_role');
  };
  for (const surface of ['pulse','trip_planning'] as const) {
    it('assembles the '+surface+' snapshot from scoped rows',async () => {
      const answer = await ranked('complete',surface);
      assert.equal(answer.result.items[0]?.candidate_id,event);
      const input = snapshot as unknown as {context:{ personalization_consent:boolean; history_interests:object; routes:Record<string,{cost_minor:number;out_s:number;return_s:number}>}; candidates:{capacity:number;cost_minor:number}[]};
      assert.equal(input.candidates[0]!.capacity,2);
      assert.equal(input.candidates[0]!.cost_minor,600);
      assert.equal(input.context.routes[place]?.out_s,200);
      assert.equal(input.context.routes[place]?.return_s,350);
      assert.equal(input.context.routes[place]?.cost_minor,300);
      assert.equal(input.context.personalization_consent,surface==='pulse');
      assert.deepEqual(input.context.history_interests,surface==='pulse'?{nature:2000}:{});
    });
  }
  for (const surface of ['pulse','trip_planning'] as const) {
    it('ranks competing event sources on '+surface,async () => {
      const other = id(7);
      await update(`
        INSERT INTO events SELECT (jsonb_populate_record(e,jsonb_build_object('id','${other}','price_type','free',
          'starts_at',to_timestamp(${now+300}),'ends_at',to_timestamp(${now+600})))).* FROM events e;
        INSERT INTO event_menu_source_terms SELECT (jsonb_populate_record(s,jsonb_build_object('event_id','${other}','trend_bp',0))).*
          FROM event_menu_source_terms s;
        UPDATE event_menu_source_terms SET trend_bp=10000 WHERE event_id='${event}';
      `);
      const menu = await ranked('competing-events',surface,now,[event,other]);
      assert.equal(menu.result.eligible_count,2);
      assert.equal(menu.result.items.length,1);
    });
  }
  it('rechecks restricted visibility independently of the initial candidate list',async () => {
    await update("UPDATE events SET visibility='friends_only'");
    assert.deepEqual((await ranked('private-no-friend')).rejections,{NOT_VISIBLE:1});
    await update(`INSERT INTO user_friendships VALUES ('${host}','${viewer}')`);
    assert.equal((await ranked('private-friend')).result.items.length,1);
  });
  const refusals = [
    ['unpriced-ticket','UPDATE event_menu_source_terms SET quoted_minor=NULL'],
    ['unknown-admission','UPDATE events SET price_type=NULL'],
    ['wrong-ticket-party','UPDATE event_menu_source_terms SET quoted_party=1'],
    ['changed-event',"UPDATE events SET updated_at=updated_at+interval '1 second'"],
    ['missing-source','DELETE FROM event_menu_source_terms'],
    ['expired-context',`UPDATE event_menu_contexts SET until_s=${now}`],
    ['future-context',`UPDATE event_menu_contexts SET observed_s=${now+1}`],
    ['different-viewer',`UPDATE event_menu_contexts SET viewer='${host}'`],
    ['different-device',`UPDATE event_menu_contexts SET device_session='${id(81)}'`],
    ['ambiguous-context',`INSERT INTO event_menu_contexts SELECT (jsonb_populate_record(c,jsonb_build_object('id','${id(99)}'))).* FROM event_menu_contexts c WHERE c.surface='pulse'`],
  ];
  for (const [name,sql] of refusals) it('withholds '+name,async () => {
    await update(sql!); assert.deepEqual(await read(),{status:'unavailable',reason:'MISSING_OWNER_FACTS'});
  });
  it('requires the revision from the authorized route read',async () => {
    assert.equal((await read('pulse', new Date(now*1000).toISOString())).status,'unavailable');
  });
  it('rechecks accepted trip membership',async () => {
    await update("UPDATE trip_members SET status='left'");
    assert.equal((await read('trip_planning')).status,'unavailable');
  });
  const rejections = [
    ['different-plan-owner',`UPDATE route_plans SET owner_user_id='${host}'`,'ROUTE_UNKNOWN'],
    ['reversed-return',`UPDATE route_legs SET from_stop_id=to_stop_id WHERE duration_seconds=350`,'ROUTE_UNKNOWN'],
    ['unknown-route-cost','DELETE FROM event_menu_route_terms','ROUTE_UNKNOWN'],
    ['changed-plan',"UPDATE route_plans SET updated_at=updated_at+interval '1 second'",'ROUTE_UNKNOWN'],
    ['changed-mode',"UPDATE route_legs SET mode='taxi'",'ROUTE_UNKNOWN'],
    ['missing-provider','UPDATE route_legs SET provider=NULL','ROUTE_UNKNOWN'],
    ['unreviewed-duration','UPDATE route_legs SET duration_seconds=1','ROUTE_UNKNOWN'],
    ['approximated-route','UPDATE route_legs SET is_approximated=true','ROUTE_UNKNOWN'],
    ['wrong-route-currency',"UPDATE event_menu_route_terms SET currency='CAD'",'ROUTE_UNKNOWN'],
    ['route-expiry',`UPDATE event_menu_route_terms SET until_s=${now}`,'ROUTE_NOT_CURRENT'],
    ['source-expiry',`UPDATE event_menu_source_terms SET until_s=${now}`,'SOURCE_NOT_CURRENT'],
    ['party-capacity',`INSERT INTO event_rsvps VALUES ('${event}','going')`,'CAPACITY_UNAVAILABLE'],
    ['unknown-capacity','UPDATE events SET max_attendees=NULL','CAPACITY_UNAVAILABLE'],
    ['closed-rsvp','UPDATE events SET rsvp_closed=true','REQUIRED_FACT_NOT_PASS'],
    ['roundtrip-budget','UPDATE event_menu_contexts SET budget_minor=899','BUDGET_EXCEEDED'],
    ['hard-return','UPDATE event_menu_contexts SET ends_s=starts_s+1549','TIME_INFEASIBLE'],
    ['reverse-block',`INSERT INTO blocks VALUES ('${host}','${viewer}')`,'PERSONAL_EXCLUSION'],
    ['unknown-safety',"UPDATE event_menu_source_terms SET safety='UNKNOWN'",'REQUIRED_FACT_NOT_PASS'],
  ];
  for (const [name,sql,reason] of rejections) it('passes '+name+' to the master gate',async () => {
    await update(sql!); assert.deepEqual((await ranked(name!)).rejections,{[reason!]:1});
  });
  it('accepts explicit free admission and exact hard return',async () => {
    await update("UPDATE events SET price_type='free'; UPDATE event_menu_source_terms SET quoted_minor=NULL; UPDATE event_menu_contexts SET budget_minor=300, ends_s=starts_s+1550");
    assert.equal((await ranked('free-exact-return')).result.items.length,1);
  });
  for (const [name,sql] of [
    ['withdrawal','UPDATE event_menu_history_grants SET revoked_at=now()'],
    ['grant-expiry',`UPDATE event_menu_history_grants SET until_s=${now}`],
    ['privacy-setting','UPDATE compass_settings SET use_history=false'],
  ]) it('removes history on '+name,async () => {
    await update(sql!); await ranked(name!);
    assert.deepEqual((snapshot!.context as unknown as {history_interests:object}).history_interests,{});
  });
  it('keeps authenticated and anonymous clients out of the reader and its declarations',async () => {
    const {rows} = await db.query<{ok:boolean}>(`SELECT bool_and(NOT has_function_privilege(r,'read_event_menu_shadow(uuid,uuid,text,uuid,text,uuid[],jsonb,bigint)','EXECUTE')
      AND NOT has_table_privilege(r,t,'SELECT') AND NOT has_table_privilege(r,t,'INSERT')) AS ok FROM unnest(ARRAY['anon','authenticated']) r
      CROSS JOIN unnest(ARRAY['event_menu_contexts','event_menu_source_terms','event_menu_route_terms','event_menu_history_grants']) t`);
    assert.equal(rows[0]?.ok,true);
  });
});
