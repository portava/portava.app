import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import express from 'express';
import { Client } from 'pg';
import router from '../../routes/visuals.js';
import { _setTestClient } from '../../lib/http.js';
import { logger } from '../../lib/logger.js';
import { loadEntity } from '../../lib/visuals/service.js';
import { openPressedLayoverDb, PRESSED_SKIP_REASON, PRESSED_BACKEND } from './pressedLayoverDb.js';

const signature = 'public.accept_generated_visual(uuid,uuid,text,text,timestamptz)';
describe('4379 generated header authority', { skip: PRESSED_SKIP_REASON }, () => {
  let db: Awaited<ReturnType<typeof openPressedLayoverDb>>, server: Server, base: string;
  let host: { id: string; token: string }, successor: typeof host, admin: typeof host;
  before(async () => {
    db = await openPressedLayoverDb();
    host = await db.seedUser('visual_host');
    successor = await db.seedUser('visual_next');
    admin = await db.seedUser('visual_admin');
    await db.exec(`UPDATE public.profiles SET role='admin' WHERE id='${admin.id}'`);
    _setTestClient(db.client, true);
    const app = express();
    app.use((req, _res, next) => { req.log = logger; next(); });
    app.use(router);
    server = createServer(app);
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    base = 'http://127.0.0.1:' + (server.address() as {port: number}).port;
  });
  after(async () => {
    if (server) await new Promise<void>(r => server.close(() => r()));
    _setTestClient(null, false);
    await db?.close();
  });
  async function fixture(kind: 'event' | 'trip' | 'place') {
    const id = randomUUID(), entity = kind === 'place' ? 'local:park:' + id : randomUUID();
    if (kind === 'event') await db.exec(`INSERT INTO public.events(id,host_id,title,state) VALUES ('${entity}','${host.id}','Visual','waitlist')`);
    if (kind === 'trip') await db.exec(`INSERT INTO public.trips(id,owner_id,title,destination_city) VALUES ('${entity}','${host.id}','Visual','Fixture')`);
    await db.exec(`INSERT INTO public.generated_visuals(id,entity_type,entity_id,purpose,provider,prompt_version,prompt_hash,status)
      VALUES ('${id}','${kind}','${entity}','${kind}_header','category_fallback','v1','${id}','ready')`);
    return { id, entity };
  }
  async function accept(id: string, token: string) {
    const reply = await fetch(base + '/visuals/' + id + '/accept', {method:'POST', headers:{authorization:'Bearer ' + token}});
    const body = await reply.json() as { ok?: boolean };
    assert.equal(body.ok === true, reply.status === 200);
    return reply.status;
  }
  async function receipt(id: string) {
    const [row] = await db.query<{accepted_at: string | null; status: string}>(`SELECT accepted_at, status FROM public.generated_visuals WHERE id='${id}'`);
    assert.ok(row);
    return row;
  }

  it('only the service may invoke acceptance, and it can record the current owner', async () => {
    const {id, entity} = await fixture('event');
    assert.deepEqual(await db.query(`SELECT has_function_privilege('anon','${signature}','EXECUTE') AS anon,
      has_function_privilege('authenticated','${signature}','EXECUTE') AS member,
      has_function_privilege('service_role','${signature}','EXECUTE') AS service`), [{anon:false,member:false,service:true}]);
    await db.exec(`BEGIN; SET LOCAL ROLE service_role; SELECT public.accept_generated_visual('${host.id}','${id}','event','${entity}',now()); COMMIT;`);
    assert.ok((await receipt(id)).accepted_at);
  });

  for (const kind of ['event', 'trip', 'place'] as const) {
    it(kind + ' admits only the current editor through the mounted route', async () => {
      const {id} = await fixture(kind);
      assert.equal(await accept(id, successor.token), 403);
      assert.equal((await receipt(id)).accepted_at, null);
      assert.equal(await accept(id, kind === 'place' ? admin.token : host.token), 200);
      assert.ok((await receipt(id)).accepted_at);
    });

    it(kind + ' waits for a pending change of editor and refuses the former editor', { skip: PRESSED_BACKEND !== 'psql' }, async () => {
      const {id, entity} = await fixture(kind);
      const writer = new Client({connectionString:db.databaseUrl!});
      await writer.connect();
      try {
        await writer.query('BEGIN');
        await writer.query(kind === 'place' ? `UPDATE profiles SET role='user' WHERE id='${admin.id}'`
          : kind === 'event' ? `UPDATE events SET host_id='${successor.id}' WHERE id='${entity}'`
          : `UPDATE trips SET owner_id='${successor.id}' WHERE id='${entity}'`);
        // A normal SELECT still sees the previous editor while the handover is pending.
        let finished = false, blocked = false;
        const attempt = accept(id, kind === 'place' ? admin.token : host.token).finally(() => { finished = true; });
        for (let i = 0; i < 200 && !finished; i++) {
          const {rows} = await writer.query(`SELECT 1 FROM pg_stat_activity
            WHERE datname=current_database() AND pg_backend_pid()=ANY(pg_blocking_pids(pid))`);
          if (rows.length) { blocked = true; break; }
          await delay(10);
        }
        await writer.query('COMMIT');
        assert.equal(await attempt, 403);
        assert.ok(blocked, 'the write must serialize with the authority change');
        assert.equal((await receipt(id)).accepted_at, null);
        if (kind !== 'place') assert.equal(await accept(id, successor.token), 200);
      } finally {
        await writer.end();
        if (kind === 'place') await db.exec(`UPDATE public.profiles SET role='admin' WHERE id='${admin.id}'`);
      }
    });
  }

  // The cases above use a visual without a picture. These have one, and an item that already shows a cover.
  const PICTURE = 'https://files.example.test/generated.webp', OWN = 'https://files.example.test/own.jpg';
  const COVER = {
    event: `SELECT cover_url AS cover, header_image_source AS source, header_image_generated_id AS made FROM public.events WHERE id=`,
    trip: `SELECT cover_url AS cover, NULL AS source, NULL AS made FROM public.trips WHERE id=`,
    place: `SELECT header_image_url AS cover, header_image_source AS source, header_image_generated_id AS made FROM public.discovery_places WHERE id=`,
  };
  const cover = async (kind: keyof typeof COVER, row: string) => (await db.query<{cover: string; source: string; made: string}>(`${COVER[kind]}'${row}'`))[0]!;
  async function placeRow(osmId: string | null) {
    const row = randomUUID();
    await db.exec(`INSERT INTO public.discovery_places(id,osm_id,name,city,place_type,category,header_image_url)
      VALUES ('${row}',${osmId ? `'${osmId}'` : 'NULL'},'Park','Fixture','place','nature','${OWN}')`);
    return row;
  }

  for (const kind of ['event', 'trip'] as const) {
    it(kind + ' shows the picture once it is accepted, and keeps its cover when there is none', async () => {
      const {id, entity} = await fixture(kind);
      await db.exec(`UPDATE public.${kind}s SET cover_url='${OWN}' WHERE id='${entity}'`);
      assert.equal(await accept(id, host.token), 200);
      assert.equal((await cover(kind, entity)).cover, OWN);
      await db.exec(`UPDATE public.generated_visuals SET source_image_url='${PICTURE}' WHERE id='${id}'`);
      assert.equal(await accept(id, host.token), 200);
      assert.deepEqual(await cover(kind, entity), {cover:PICTURE, ...(kind === 'event' ? {source:'category_fallback', made:id} : {source:null, made:null})});
    });
  }

  it('a place shows it under every id that a client sends for it', async () => {
    const number = () => String(Math.floor(Math.random() * 1e12));
    const node = 'node/' + number(), way = 'way/' + number(), park = 'local:park:' + randomUUID();
    const rows = [await placeRow(node), await placeRow(way), await placeRow(park), await placeRow(null), await placeRow(null)] as const;
    const other = await placeRow('node/' + number());
    for (const [row, sent] of [[rows[0], node], [rows[1], 'osm/' + way], [rows[2], park], [rows[3], rows[3]], [rows[4], 'db/' + rows[4]]] as const) {
      const {id} = await fixture('place');
      await db.exec(`UPDATE public.generated_visuals SET entity_id='${sent}', source_image_url='${PICTURE}' WHERE id='${id}'`);
      assert.equal(await accept(id, admin.token), 200, sent);
      assert.equal((await loadEntity(db.client, 'place', sent))?.id, row, 'and a generation finds it: ' + sent);
      assert.deepEqual(await cover('place', row), {cover:PICTURE, source:'category_fallback', made:id}, sent);
    }
    assert.equal((await cover('place', other)).cover, OWN, 'no other place changes');
  });

  it('the acceptance for a place that has no row is recorded, and no retry is asked for', async () => {
    for (const sent of ['node/0', 'db/' + randomUUID()]) {
      const {id} = await fixture('place');
      await db.exec(`UPDATE public.generated_visuals SET entity_id='${sent}', source_image_url='${PICTURE}' WHERE id='${id}'`);
      assert.equal(await accept(id, admin.token), 200, sent);
      assert.ok((await receipt(id)).accepted_at);
    }
  });

  it('a removed header leaves the event and the place that show it, and no other cover', async () => {
    const remove = async (id: string, token: string) =>
      (await fetch(base + '/visuals/' + id, {method:'DELETE', headers:{authorization:'Bearer ' + token}})).status;
    const node = 'node/' + Math.floor(Math.random() * 1e12), row = await placeRow(node);
    const shown = await fixture('event'), kept = await fixture('event'), place = await fixture('place');
    await db.exec(`UPDATE public.generated_visuals SET source_image_url='${PICTURE}' WHERE id IN ('${shown.id}','${kept.id}','${place.id}');
      UPDATE public.generated_visuals SET entity_id='${node}' WHERE id='${place.id}'`);
    for (const v of [shown, kept]) assert.equal(await accept(v.id, host.token), 200);
    assert.equal(await accept(place.id, admin.token), 200);
    await db.exec(`UPDATE public.events SET cover_url='${OWN}' WHERE id='${kept.entity}'`);
    for (const [v, token] of [[shown, host.token], [kept, host.token], [place, admin.token]] as const) assert.equal(await remove(v.id, token), 200);
    assert.deepEqual(await cover('event', shown.entity), {cover:null, source:null, made:null});
    assert.deepEqual(await cover('place', row), {cover:null, source:null, made:null});
    assert.equal((await cover('event', kept.entity)).cover, OWN);
  });

  it('osm_id names at most one place', async () => {
    const osmId = 'node/' + Math.floor(Math.random() * 1e12);
    await placeRow(osmId);
    await assert.rejects(placeRow(osmId), /osm_id/);
  });

  it('a retired or retargeted visual cannot be confirmed for the reviewed entity', async () => {
    const {id, entity} = await fixture('event');
    const call = `SELECT public.accept_generated_visual('${host.id}','${id}','event','${entity}',now()) AS receipt`;
    await db.exec(`UPDATE generated_visuals SET entity_id='${randomUUID()}' WHERE id='${id}'`);
    assert.deepEqual(await db.query(call), [{receipt:null}]);
    await db.exec(`UPDATE generated_visuals SET entity_id='${entity}',status='replaced' WHERE id='${id}'`);
    assert.deepEqual(await db.query(call), [{receipt:null}]);
    assert.deepEqual(await receipt(id), {accepted_at:null,status:'replaced'});
  });

  it('rollback preserves previous receipts and refuses new writes until reapplication', async () => {
    const saved = await fixture('event'), other = await fixture('event');
    assert.equal(await accept(saved.id, host.token), 200);
    const previous = await receipt(saved.id);
    const up = readFileSync(new URL('../../migrations/4379_visual_acceptance.sql', import.meta.url), 'utf8');
    const down = readFileSync(new URL('../../../../../db/rollback/2026-12-18-4379-visual-acceptance-rollback.sql', import.meta.url), 'utf8');
    await db.exec(down);
    try {
      assert.equal(await accept(other.id, host.token), 500);
      assert.equal((await receipt(other.id)).accepted_at, null);
    } finally { await db.exec(up); }
    assert.deepEqual(await receipt(saved.id), previous);
    assert.equal(await accept(other.id, host.token), 200);
  });
});
