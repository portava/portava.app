import assert from 'node:assert/strict';

// The HTTP owner fixture contains only the Trip Kernel facts read by the Trail review.
// Production writes the event and command receipt together with the version increment.
export const titleHistoryTables = `
  CREATE TABLE trip_events(event_id uuid PRIMARY KEY, trip_id uuid, aggregate_version bigint,
    type text, actor_user_id uuid, actor_role text, causation_id uuid, payload_json jsonb, schema_version integer);
  CREATE TABLE trip_command_receipts(trip_id uuid, event_id uuid, command_id uuid, command_type text,
    actor_user_id uuid, actor_role text, result_version bigint);
  REVOKE ALL ON trip_events,trip_command_receipts FROM PUBLIC,anon,authenticated,service_role;`;

type Database = {
  exec(sql:string):Promise<unknown>;
  query(sql:string, params?:unknown[]):Promise<unknown>;
};

export async function recordTitle(db:Database, trip:string, actor:string, fields=['title']) {
  await db.exec('RESET ROLE');
  await db.query(`WITH edit AS (
      UPDATE trips SET version=version+1 WHERE id=$1 RETURNING id,version,status
    ), event AS (
      INSERT INTO trip_events
      SELECT gen_random_uuid(),id,version,'trip.updated',$2,'user',gen_random_uuid(),
        jsonb_build_object('family','trip','command_type','UPDATE_TRIP',
          'payload',jsonb_build_object('changed',$3::jsonb,'status_from',status,'status_to',status)),1
      FROM edit RETURNING *
    ) INSERT INTO trip_command_receipts
      SELECT trip_id,event_id,causation_id,'UPDATE_TRIP',actor_user_id,actor_role,aggregate_version FROM event`,
    [trip,actor,JSON.stringify(fields)]);
  await db.exec('SET ROLE service_role');
}

export async function verifyTitleHistory(db:Database, trip:string, actor:string, current:()=>Promise<boolean>,
  replay:(status:number)=>Promise<unknown>) {
  await db.exec('SAVEPOINT title_history');
  try {
    assert.equal(await current(),true);
    await recordTitle(db,trip,actor);
    // The PATCH route also sends the status it derives from dates and destination.
    await recordTitle(db,trip,actor,['status','title']);
    assert.equal(await current(),true,'only the trip title changed');
    await replay(200);
    for (const [label,sql] of [
      ['missing version','UPDATE trips SET version=version+1'],
      ['missing event','DELETE FROM trip_events WHERE aggregate_version=(SELECT min(aggregate_version) FROM trip_events)'],
      ['missing receipt','DELETE FROM trip_command_receipts'],
      ['another trip','UPDATE trip_events SET trip_id=gen_random_uuid()'],
      ['another actor','UPDATE trip_command_receipts SET actor_user_id=gen_random_uuid()'],
      ['duplicate receipt','INSERT INTO trip_command_receipts SELECT * FROM trip_command_receipts LIMIT 1'],
      ['duplicate version','INSERT INTO trip_events SELECT gen_random_uuid(),trip_id,aggregate_version,type,actor_user_id,actor_role,causation_id,payload_json,schema_version FROM trip_events LIMIT 1'],
      ['unknown event schema','UPDATE trip_events SET schema_version=2'],
      ['wrong command',"UPDATE trip_command_receipts SET command_type='ADD_PLAN'"],
      ['out of order receipt','UPDATE trip_command_receipts SET result_version=result_version+1'],
      ['new permissions',`UPDATE trip_events SET payload_json=jsonb_set(payload_json,'{payload,changed}','["title","visibility"]')`],
      ['no rename',`UPDATE trip_events SET payload_json=jsonb_set(payload_json,'{payload,changed}','["status"]')`],
      ['missing field list',"UPDATE trip_events SET payload_json=payload_json #- '{payload,changed}'"],
      ['lifecycle change',`UPDATE trip_events SET payload_json=jsonb_set(payload_json,'{payload,status_from}','"archived"')`],
    ] as const) {
      await db.exec('SAVEPOINT bad_proof; RESET ROLE; '+sql+'; SET ROLE service_role');
      assert.equal(await current(),false,label);
      await db.exec('ROLLBACK TO SAVEPOINT bad_proof; RELEASE SAVEPOINT bad_proof');
    }
    await recordTitle(db,trip,actor,['start_date','title']);
    await recordTitle(db,trip,actor);
    assert.equal(await current(),false,'a rename cannot revive an approval after a schedule change');
    await replay(409);
  } finally { await db.exec('ROLLBACK TO SAVEPOINT title_history; RELEASE SAVEPOINT title_history'); }
}
