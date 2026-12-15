import {it} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {HAVE_DB,exec,scalar,seedUser,deleteUser} from './localDb.ts';
it('accepts only the visible served identity, preserves its first observation through corrections', {skip:!HAVE_DB},()=>{
  const viewer=seedUser('visible'),other=seedUser('outsider'),session=randomUUID(),item=randomUUID(),id=randomUUID();
  const token=randomUUID().replaceAll('-','').slice(0,22);
  const record=(who=viewer,load=session,entity=item,surface='discovery')=>scalar(`SELECT discovery_note_visible('${who}','${entity}','${surface}','${token}','${load}')`);
  try{
    exec(`INSERT INTO rank_events(id,user_id,item_id,item_kind,position,surface,session_id,recommendation_id) VALUES('${id}','${viewer}','${item}','place',0,'discovery','${session}','${token}')`);
    assert.equal(record(other),'f');assert.equal(record(viewer,randomUUID()),'f');assert.equal(record(viewer,session,randomUUID()),'f');
    assert.equal(record(viewer,session,item,'compass'),'f');
    assert.equal(scalar(`SELECT first_visible_at IS NULL FROM rank_events WHERE id='${id}'`),'t');
    assert.equal(record(),'t');const first=scalar(`SELECT first_visible_at FROM rank_events WHERE id='${id}'`);
    exec(`UPDATE rank_events SET outcome='save' WHERE id='${id}'`);assert.equal(record(),'t');
    assert.equal(scalar(`SELECT first_visible_at FROM rank_events WHERE id='${id}'`),first);
    assert.equal(scalar(`SELECT outcome FROM rank_events WHERE id='${id}'`),'save');
    const conflict=randomUUID();
    exec(`INSERT INTO rank_events(id,user_id,item_id,item_kind,position,surface,session_id,recommendation_id)
      VALUES(gen_random_uuid(),'${viewer}','${conflict}','place',0,'discovery','${session}','${token}')`);
    assert.equal(record(),'f');assert.equal(record(viewer,session,conflict),'f');
    assert.equal(scalar(`SELECT first_visible_at FROM rank_events WHERE id='${id}'`),first);
  }finally{deleteUser(viewer);deleteUser(other);}
});

it('retains the first visible signed Compass pick under its own viewer and item', {skip:!HAVE_DB},()=>{
  const viewer=seedUser('visible_compass'),other=seedUser('other_compass'),item=randomUUID(),token=randomUUID();
  try {
    exec(`INSERT INTO compass_served_recommendations(user_id,item_id,recommendation_id,explanation_key,item_type)
      VALUES('${viewer}','${item}','${token}','fixture','place')`);
    const mark=(actor:string,id:string)=>scalar(`SELECT compass_note_visible('${actor}','${id}','${token}')`);
    assert.equal(mark(other,item),'f');assert.equal(mark(viewer,'other'),'f');assert.equal(mark(viewer,item),'t');
    const seen=()=>scalar(`SELECT first_visible_at FROM compass_served_recommendations WHERE recommendation_id='${token}'`);
    const first=seen();assert.ok(first);assert.equal(mark(viewer,item),'t');assert.equal(seen(),first);
  } finally {deleteUser(viewer);deleteUser(other);}
});
