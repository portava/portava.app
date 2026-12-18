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
