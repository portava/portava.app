/** Interruption harness for permanent account deletion. Every call the real
 * executor makes goes through one numbered gate, so a test can stop the process
 * or lose a reply at any of them. The database, the claim and the fences are real
 * (pressedLayoverDb). Only the Auth and Storage providers are in-process fakes.
 * Faults sit on the HTTP transport: a lost reply really has committed. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { _markPostgrestBackedForTest } from '../../lib/supabase.js';
import type { PressedDb } from '../db/pressedLayoverDb.js'; import { OBJECT_MISSING, storedKey } from './storageAddress.js'; import { withFolders } from './storageFolders.js';

export type Row = Record<string, any>;
/** stop-before: the process dies before the call. stop-after: it dies once the
 * call has committed. lost: the call committed and its reply became a 503.
 * refused: a 503 and nothing happened. `again`: each time `at` says so, not only once. */
export type Mode = 'stop-before' | 'stop-after' | 'lost' | 'refused';
export type Fault = { mode: Mode; at: (call: string, index: number) => boolean; again?: true };
/** Aim at the nth occurrence (from 1) of a call by name. */
export function nth(name: string, occurrence = 1): Fault['at'] { let seen = 0; return call => call === name && ++seen === occurrence; }

export function interruptionHarness(db: PressedDb, admin: string) {
  const objects = new Set<string>(), authDeletes: string[] = [], removals: string[] = [];
  const one = async (sql: string) => (await db.query<Row>(sql))[0];
  const receiptOf = (generation: string) => one(`SELECT deletion_request_id,user_id,status,failure_code,retry_count,execution_token,
    execution_subject_id,deleted_counts,tombstoned_counts,policy_version,worker_version FROM user_deletion_requests WHERE recovery_generation='${generation}'`) as Promise<Row>;
  const authPresent = async (user: string) => Boolean(await one(`SELECT id FROM auth.users WHERE id='${user}'`));

  /** One account with each kind of content whose count or bytes matter. */
  async function account() {
    const user = (await db.seedUser('interrupted-owner')).id, solo = randomUUID(), thread = randomUUID(), draft = randomUUID();
    const bytes = [`${user}/asset.jpg`, `${user}/1700000000001.jpg`, `${user}/draft.jpg`, `${user}/story.jpg`];
    for (const path of bytes) objects.add(`post-media/${path}`);
    await db.exec(`INSERT INTO media_assets(owner_user_id,uploader_user_id,storage_bucket,storage_path,media_type,mime_type,size_bytes,width,height,moderation_status,processing_status)
        VALUES('${user}','${user}','post-media','${bytes[0]}','image','image/jpeg',100,10,10,'approved','ready');
      INSERT INTO media_events(event_type,payload) SELECT 'impression',jsonb_build_object('viewer_id','${user}'::text) FROM generate_series(1,2);
      INSERT INTO posts(id,author_id,content,visibility,status,media_urls) VALUES('${solo}','${user}','Solo','private','active',ARRAY['post-media/${bytes[1]}']);
      INSERT INTO posts(id,author_id,content,visibility,status) VALUES('${thread}','${user}','Shared','private','active');
      INSERT INTO posts_comments(post_id,user_id,body) VALUES('${thread}','${admin}','Retained reply');
      INSERT INTO composer_upload_intents(id,owner_id,storage_paths,content_digest) VALUES('${draft}','${user}',ARRAY['${bytes[2]}'],'synthetic');
      INSERT INTO stories(owner_id,media_url,media_type) VALUES('${user}','post-media/${bytes[3]}','image')`);
    return { user, thread };
  }
  async function requested() {
    const { user, thread } = await account();
    const { data, error } = await db.client.rpc('request_recoverable_account_deletion', { p_user: user });
    assert.equal(data?.ok, true, JSON.stringify(error ?? data));
    // They asked an hour ago: a deletion does not start in the first minute (accountClosing.ts).
    await db.exec(`UPDATE user_deletion_requests SET requested_at=requested_at-interval '1 hour' WHERE user_id='${user}'`);
    const generation = String(data.generation);
    return { user, thread, generation, opts: { actorId: admin, generation, reason: 'Synthetic interrupted deletion' } };
  }
  const left = (user: string) => [...objects].filter(path => path.includes(`/${user}/`)).sort();
  const content = async (user: string): Promise<Row> => ({
    ...(await one(`SELECT (SELECT account_status FROM profiles WHERE id='${user}') AS account,
      (SELECT count(*)::int FROM auth.users WHERE id='${user}') AS auth, (SELECT count(*)::int FROM posts WHERE author_id='${user}') AS posts,
      (SELECT count(*)::int FROM media_assets WHERE owner_user_id='${user}') AS assets, (SELECT count(*)::int FROM stories WHERE owner_id='${user}') AS stories,
      (SELECT count(*)::int FROM composer_upload_intents WHERE owner_id='${user}') AS drafts,
      (SELECT count(*)::int FROM media_events WHERE payload->>'viewer_id'='${user}') AS events`))!, bytes: left(user),
  });

  /** A worker process. Every call it makes is numbered; `calls` holds effects and
   * reads alike, so a fault can be aimed at any of them. `writes` names the table
   * and the column by which each change picked this person's rows. */
  function worker(user: string, fault?: Fault, pause?: (call: string, index: number) => Promise<void> | void) {
    const calls: string[] = [], writes = new Set<string>(); let dead = false, hit: string | undefined;
    const unavailable = () => new Response(JSON.stringify({ code: 'synthetic', message: 'Synthetic 503' }), { status: 503, headers: { 'content-type': 'application/json' } });
    async function through<T>(call: string, apply: () => Promise<T>, gone: () => T): Promise<T> {
      if (dead) throw new Error('The synthetic process has stopped');
      const index = calls.push(call) - 1;
      await pause?.(call, index);
      if ((hit === undefined || fault?.again) && fault?.at(call, index)) {
        hit = call;
        if (fault.mode === 'stop-before') { dead = true; throw new Error('The synthetic process has stopped'); }
        if (fault.mode === 'refused') return gone();
        await apply();
        if (fault.mode === 'stop-after') { dead = true; throw new Error('The synthetic process has stopped'); }
        return gone();
      }
      return apply();
    }
    const transport = (db.client as any).rest.fetch as typeof fetch;
    const client: any = createClient('http://deletion-worker.invalid', 'synthetic', { auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: ((input: any, init: any = {}) => {
        const url = new URL(typeof input === 'string' ? input : input.url), target = url.pathname.replace('/rest/v1/', '');
        const method = String(init.method ?? 'GET').toUpperCase();
        if (method !== 'GET') for (const [column, value] of url.searchParams) if (value === `eq.${user}`) writes.add(`${method} ${target}.${column}`);
        return through(target.startsWith('rpc/') ? target : `${method} ${target}`, () => transport(input, init), unavailable);
      }) as typeof fetch } });
    _markPostgrestBackedForTest(client);
    const storage = withFolders({ from: (bucket: string) => ({
      info: (given: string) => through<any>('storage.info', async () => objects.has(`${bucket}/${storedKey(given)}`)
        ? { data: { id: randomUUID(), version: 'synthetic', bucketId: bucket, name: storedKey(given), size: 100 }, error: null }
        : { data: null, error: OBJECT_MISSING }, () => ({ data: null, error: { status: 503, message: 'Synthetic 503' } })),
      // Removing an absent key succeeds with an empty list, as the provider does.
      remove: (paths: string[]) => through<any>('storage.remove', async () => ({ data: paths.filter(path => {
        removals.push(`${bucket}/${path}`); return objects.delete(`${bucket}/${path}`);
      }).map(name => ({ name })), error: null }), () => ({ data: null, error: { status: 503, message: 'Synthetic 503' } })),
    }) }, () => objects);
    const auth = { admin: { deleteUser: (id: string) => through<any>('auth.deleteUser', async () => {
      assert.equal(id, user); authDeletes.push(id);
      await db.exec(`DELETE FROM auth.users WHERE id='${id}'`); return { data: {}, error: null };
    }, () => ({ data: null, error: { status: 503, message: 'Synthetic 503' } })) } };
    return { calls, writes, hit: () => hit, client: new Proxy(client, { get: (target, key) => {
      if (key === 'storage') return storage; if (key === 'auth') return auth;
      const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value;
    } }) };
  }
  const authCount = (user: string) => authDeletes.filter(id => id === user).length;
  return { objects, removals, one, receiptOf, authPresent, account, requested, content, worker, authCount };
}
