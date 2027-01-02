import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { eventMenuOwnerSchema, discoveryMenuOwnerSchema } from './helpers/eventMenuOwnerSchema.js';

const id = (n: number) => 'a0000000-0000-4000-8000-' + String(n).padStart(12, '0');
const actor = id(1),
  other = id(2),
  device = id(3),
  otherDevice = id(4),
  trip = id(5),
  first = id(6),
  second = id(7);
test('legacy event evidence binds actual actions to the served item, actor and device', async () => {
  const db = new PGlite();
  try {
    await db.exec(eventMenuOwnerSchema);
    for (const file of [
      '4260_event_menu_owner_read',
      '4261_event_menu_publication',
      '4262_event_menu_session_editor',
      '4263_event_menu_legacy_evidence',
    ]) {
      await db.exec(readFileSync(new URL('../migrations/' + file + '.sql', import.meta.url), 'utf8'));
    }
    await db.exec(`INSERT INTO profiles(id) VALUES ('${actor}'),('${other}');
      INSERT INTO event_menu_evidence_actors VALUES ('${actor}',true);
      INSERT INTO trips VALUES ('${trip}','Tokyo');
      INSERT INTO trip_members VALUES ('${trip}','${actor}','accepted','member');
      INSERT INTO events(id) VALUES ('${first}'),('${second}');`);
    async function list(surface: string, viewer = actor, items = [first, second]) {
      const q = await db.query<{ page: { response: string; items: string[] } }>(
        'SELECT event_menu_legacy_list($1,$2,$3,$4,$5,$6) page',
        [viewer, device, surface, surface === 'pulse' ? null : trip, 'Tokyo', items],
      );
      return q.rows[0]!.page;
    }
    const received = Math.floor(Date.now() / 1000),
      issued = received - 120,
      expires = received - 30;
    const transcript: unknown[] = [];
    for (const [index, surface] of ['pulse', 'trip_planning'].entries()) {
      const page = await list(surface);
      assert.deepEqual(page.items, [first, second]);
      assert.equal(
        (await db.query('SELECT * FROM event_menu_legacy_actions WHERE response=$1', [page.response])).rows
          .length,
        0,
      );
      const rows: unknown[] = [];
      await db.query(
        'UPDATE event_menu_legacy_responses SET issued=to_timestamp($1),expires=to_timestamp($2) WHERE id=$3',
        [issued, expires, page.response],
      );
      async function act(
        k: string,
        item: string,
        at: number,
        expected: string,
        viewer = actor,
        dev = device,
      ) {
        const plan = k === 'trip_add' ? id(21 + index) : null;
        const q = await db.query<{ status: string }>(
          'SELECT event_menu_legacy_action($1,$2,$3,$4,$5,$6,$7,to_timestamp($8)) status',
          [viewer, dev, page.response, item, k, plan ? trip : null, plan, at],
        );
        const status = q.rows[0]!.status;
        assert.equal(status, expected, k);
        rows.push({ kind: k, item, actor: viewer, device: dev, at, status });
      }
      await act('save', first, issued + 1, 'visible_required');
      await act('visible_impression', first, issued - 1, 'expired');
      await act('visible_impression', first, issued, 'refused', other);
      await act('visible_impression', first, issued, 'refused', actor, otherDevice);
      await act('visible_impression', id(99), issued, 'refused');
      await act('visible_impression', first, issued + 2, 'accepted');
      await act('visible_impression', first, issued + 2, 'replayed');
      await act('save', first, issued + 1, 'visible_required');
      await act('save', first, issued + 3, 'accepted');
      await act('trip_add', second, issued + 4, 'visible_required');
      await act('trip_add', first, expires - 1, 'accepted');
      await act('visible_impression', second, expires, 'expired');
      await act('visible_impression', second, expires + 1, 'expired');
      await act('hide', second, expires - 1, 'accepted');
      await act('hide', second, expires - 1, 'replayed');
      assert.deepEqual((await list(surface)).items, [first]);
      assert.deepEqual((await list('pulse', other)).items, [first, second]);
      // Separate the two independent reference runs.
      transcript.push({
        surface,
        response: page.response,
        actor,
        device,
        items: page.items,
        issued,
        expires,
        received,
        rows,
      });
      await db.exec('DELETE FROM event_menu_private_hides');
      await db.query('DELETE FROM event_menu_legacy_responses WHERE id=$1', [page.response]);
    }
    const unqualified = await list('pulse', other);
    const personal = async (kind: string) =>
      (
        await db.query<{ s: string }>('SELECT event_menu_legacy_action($1,$2,$3,$4,$5,NULL,NULL,NULL) s', [
          other,
          device,
          unqualified.response,
          first,
          kind,
        ])
      ).rows[0]!.s;
    assert.equal(await personal('visible_impression'), 'refused');
    assert.equal(await personal('hide'), 'private_hidden');
    assert.deepEqual((await list('pulse', other)).items, [second]);
    assert.deepEqual((await list('pulse')).items, [first, second]);
    assert.equal((await db.query('SELECT * FROM event_menu_legacy_actions')).rows.length, 0);
    // Exercise the private wrapper with a transactional kernel contract double.
    // The original command and its duplicate/refusal result remain owned by Trips.
    await db.exec(`CREATE FUNCTION trip_kernel_execute(p_command jsonb) RETURNS jsonb LANGUAGE plpgsql AS $$
      DECLARE added uuid;
      BEGIN
        IF p_command#>>'{payload,title}'='refuse' THEN RETURN '{"ok":false,"reason":"refused"}'::jsonb; END IF;
        INSERT INTO trip_plan_items(id,trip_id,creator_id,source_type,source_id)
          VALUES('${id(70)}','${trip}','${actor}','event','${first}') ON CONFLICT DO NOTHING RETURNING id INTO added;
        RETURN jsonb_build_object('ok',true,'duplicate',added IS NULL,'result',jsonb_build_object('id','${id(70)}'));
      END; $$`);
    const foreign = await list('pulse');
    await assert.rejects(
      db.query('SELECT event_menu_owned_save($1,$2,$3,$4)', [other, device, foreign.response, first]),
      /unavailable/,
    );
    assert.equal((await db.query('SELECT * FROM event_saves')).rows.length, 0);
    const kp = await list('trip_planning');
    const cmd = {
      type: 'ADD_PLAN',
      trip_id: trip,
      actor_user_id: actor,
      payload: { source_type: 'event', source_id: first, title: 'visit' },
    };
    async function apply(title: string) {
      return (
        await db.query<{ result: { ok: boolean; duplicate: boolean } }>(
          'SELECT event_menu_kernel_add($1,$2,$3,clock_timestamp()) result',
          [JSON.stringify({ ...cmd, payload: { ...cmd.payload, title } }), device, kp.response],
        )
      ).rows[0]!.result;
    }
    await db.query("SELECT event_menu_legacy_action($1,$2,$3,$4,'visible_impression',NULL,NULL,NULL)", [
      actor,
      device,
      kp.response,
      first,
    ]);
    assert.equal((await apply('refuse')).ok, false);
    await db.exec('BEGIN');
    assert.equal((await apply('visit')).duplicate, false);
    await db.exec('ROLLBACK');
    assert.equal(
      (await db.query("SELECT * FROM event_menu_legacy_actions WHERE kind='trip_add'")).rows.length,
      0,
    );
    assert.equal((await apply('visit')).duplicate, false);
    assert.equal((await apply('visit')).duplicate, true);
    assert.equal(
      (await db.query("SELECT * FROM event_menu_legacy_actions WHERE kind='trip_add'")).rows.length,
      1,
    );
    const p = await list('trip_planning');
    await db.exec('UPDATE trip_members SET permissions=\'{ "access":"retained_record_only" }\'');
    assert.equal(await list('trip_planning'), null);
    const invoke = () =>
      db.query<{ s: string }>("SELECT event_menu_legacy_action($1,$2,$3,$4,'hide',NULL,NULL,NULL) s", [
        actor,
        device,
        p.response,
        first,
      ]);
    assert.equal((await invoke()).rows[0]!.s, 'refused');
    await db.exec(
      "UPDATE trip_members SET permissions='{}'; UPDATE profiles SET account_status='deactivated'",
    );
    assert.equal((await invoke()).rows[0]!.s, 'refused');
    const rights = await db.query<{
      ok: boolean;
    }>(`SELECT bool_or(has_table_privilege(r,'event_menu_legacy_actions','SELECT') OR
      has_function_privilege(r,'event_menu_legacy_action(uuid,uuid,uuid,uuid,text,uuid,uuid,timestamptz)','EXECUTE')) ok FROM unnest(ARRAY['anon','authenticated']) r`);
    assert.equal(rights.rows[0]!.ok, false);
    if (process.env.EVENT_MENU_EVIDENCE_EXPORT)
      writeFileSync(process.env.EVENT_MENU_EVIDENCE_EXPORT, JSON.stringify(transcript));
  } finally {
    await db.close();
  }
});

// Keep the original 4263 corpus above independent of the audience regression.
test('retained Pulse and Trips cards cannot bind new actions after audience or source changes', async t => {
  const db = new PGlite();
  const host = id(31), replacement = id(32);
  try {
    await db.exec(eventMenuOwnerSchema + discoveryMenuOwnerSchema);
    for (const file of ['4260_event_menu_owner_read','4261_event_menu_publication','4262_event_menu_session_editor',
      '4263_event_menu_legacy_evidence','4336_event_menu_audience']) {
      await db.exec(readFileSync(new URL('../migrations/' + file + '.sql', import.meta.url), 'utf8'));
    }
    await db.exec(`INSERT INTO profiles(id) VALUES ('${actor}'),('${other}'),('${host}'),('${replacement}');
      INSERT INTO event_menu_evidence_actors VALUES ('${actor}',true);
      INSERT INTO trips VALUES ('${trip}','Tokyo');
      INSERT INTO trip_members VALUES ('${trip}','${actor}','accepted','member');
      INSERT INTO events(id,host_id,visibility,state,updated_at) VALUES
       ('${first}','${host}','friends_only','open',now()),('${second}','${replacement}','public','open',now());
      INSERT INTO user_friendships VALUES ('${host}','${actor}');`);
    const changes = {
      unfriend: 'DELETE FROM user_friendships',
      blocked: `INSERT INTO blocks VALUES ('${host}','${actor}')`,
      blocking: `INSERT INTO blocks VALUES ('${actor}','${host}')`,
      banned: `INSERT INTO event_roles VALUES ('${first}','${actor}','banned')`,
      suspended: `INSERT INTO user_account_states VALUES ('${host}','suspended',NULL)`,
      private: `UPDATE events SET visibility='private' WHERE id='${first}'`,
      cancelled: `UPDATE events SET state='cancelled' WHERE id='${first}'`,
      corrected: `UPDATE events SET updated_at=updated_at+interval '1 microsecond' WHERE id='${first}'`,
      reassigned: `UPDATE events SET host_id='${replacement}',visibility='public' WHERE id='${first}'`,
    };
    for (const surface of ['pulse','trip_planning']) {
      const list = async () => (await db.query<{page:{items:string[];response:string}}>(
        'SELECT event_menu_legacy_list($1,$2,$3,$4,$5,$6) page',
        [actor,device,surface,surface==='pulse'?null:trip,'Tokyo',[first,second]])).rows[0]!.page;
      for (const [label,change] of Object.entries(changes)) await t.test(surface+' '+label, async () => {
        await db.exec('BEGIN; SET LOCAL ROLE service_role');
        try {
          const page = await list();
          const otherPage = await list();
          assert.deepEqual(page.items,[first,second]);
          const act = async (batch:string,item:string,kind:string) => (await db.query<{s:string}>(
            'SELECT event_menu_legacy_action($1,$2,$3,$4,$5,NULL,NULL,NULL) s',
            [actor,device,batch,item,kind])).rows[0]!.s;
          assert.equal(await act(page.response,first,'visible_impression'),'accepted');
          await db.exec('RESET ROLE; '+change+'; SET LOCAL ROLE service_role');
          assert.equal(await act(otherPage.response,first,'visible_impression'),'refused');
          assert.equal(await act(page.response,first,'save'),'refused');
          assert.equal(await act(page.response,second,'visible_impression'),'accepted');
          assert.deepEqual((await list()).items,['corrected','reassigned'].includes(label)?[first,second]:[second]);
          assert.equal((await db.query('SELECT * FROM event_menu_legacy_actions WHERE event=$1',[first])).rows.length,1);
          await db.exec('SAVEPOINT before_save');
          await assert.rejects(db.query('SELECT event_menu_owned_save($1,$2,$3,$4)',[actor,device,page.response,first]),/unavailable/);
          await db.exec('ROLLBACK TO before_save');
          assert.equal((await db.query('SELECT * FROM event_saves')).rows.length,0);
          await assert.rejects(db.query('SELECT event_menu_legacy_add($1,$2,$3,now(),$4)',
            [actor,device,page.response,JSON.stringify({trip_id:trip,source_id:first,source_type:'event',title:'stale'})]),/unavailable/);
          await db.exec('ROLLBACK TO before_save');
          assert.equal((await db.query('SELECT * FROM trip_plan_items')).rows.length,0);
        } finally { await db.exec('ROLLBACK'); }
      });
    }
  } finally { await db.close(); }
});

test('qualified community signals use actual event receipts across both shadow menus', async () => {
  const { verifyQualifiedSignals } = await import('./helpers/eventMenuSignals.js');
  await verifyQualifiedSignals();
});

test('D12-1: an open card still saves, adds and hides after the event only filled up or freed a seat', async t => {
  const db = new PGlite(), host = id(31);
  try {
    await db.exec(eventMenuOwnerSchema + discoveryMenuOwnerSchema);
    for (const file of ['4260_event_menu_owner_read','4261_event_menu_publication','4262_event_menu_session_editor',
      '4263_event_menu_legacy_evidence','4336_event_menu_audience'])
      await db.exec(readFileSync(new URL('../migrations/' + file + '.sql', import.meta.url), 'utf8'));
    await db.exec(`INSERT INTO profiles(id) VALUES ('${actor}'),('${host}');
      INSERT INTO event_menu_evidence_actors VALUES ('${actor}',true);
      INSERT INTO trips VALUES ('${trip}','Tokyo');
      INSERT INTO trip_members VALUES ('${trip}','${actor}','accepted','member');
      INSERT INTO events(id,host_id,visibility,state,updated_at,max_attendees,going_count) VALUES ('${first}','${host}','public','open',now(),10,9);`);
    const set = (to: string) => `UPDATE events SET ${to} WHERE id='${first}';`;
    const capacity = { full: set("state='full'"), waitlist: set("state='waitlist'"), 'full and open again': set("state='full'") + set("state='open'"), limit: set('going_count=10,max_attendees=12') };
    const changed = { 'full, and edited': set("state='full',updated_at=updated_at+interval '1 microsecond'"), cancelled: set("state='cancelled'") };
    for (const surface of ['pulse','trip_planning']) for (const [label, change] of Object.entries({ ...capacity, ...changed })) await t.test(surface + ' ' + label, async () => {
      await db.exec('BEGIN; SET LOCAL ROLE service_role');
      try {
        const page = (await db.query<{page:{items:string[];response:string}}>('SELECT event_menu_legacy_list($1,$2,$3,$4,$5,$6) page',
          [actor,device,surface,surface==='pulse'?null:trip,'Tokyo',[first]])).rows[0]!.page;
        const act = async (kind: string) => (await db.query<{s:string}>('SELECT event_menu_legacy_action($1,$2,$3,$4,$5,NULL,NULL,NULL) s',[actor,device,page.response,first,kind])).rows[0]!.s;
        assert.equal(await act('visible_impression'),'accepted');
        await db.exec('RESET ROLE; ' + change + ' SET LOCAL ROLE service_role');
        const save = () => db.query<{s:string}>('SELECT event_menu_owned_save($1,$2,$3,$4) s',[actor,device,page.response,first]);
        const count = async (table: string) => (await db.query(`SELECT 1 FROM ${table}`)).rows.length;
        if (label in changed) {
          await db.exec('SAVEPOINT s'); await assert.rejects(save(),/unavailable/); await db.exec('ROLLBACK TO s');
          assert.equal(await count('event_saves'),0);
          assert.equal(await act('hide'),'refused');
          return;
        }
        await save();
        assert.equal(await count('event_saves'),1);
        await db.query('SELECT event_menu_legacy_add($1,$2,$3,now(),$4)',
          [actor,device,page.response,JSON.stringify({trip_id:trip,source_id:first,source_type:'event',title:'Quiz'})]);
        assert.equal(await count('trip_plan_items'),1);
        assert.equal(await act('hide'),'accepted');
      } finally { await db.exec('ROLLBACK'); }
    });
  } finally { await db.close(); }
});
