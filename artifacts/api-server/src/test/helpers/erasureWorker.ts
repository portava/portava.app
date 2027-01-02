/** One API process that executes account deletions, for erasureWorkers.ts. Not a
 * test file. It runs the real executor over the real supabase-js client. Its
 * only state worth losing is in memory, so SIGKILL is a genuine crash: committed
 * rows and the provider's own record are all that survive.
 *
 * The HTTP handlers are installed here, in every worker, because a handler set
 * in the parent does not exist in a child. They send each call to the database,
 * to the synthetic providers, or nowhere: any other host is refused. */
import { AsyncLocalStorage } from 'node:async_hooks'; import { createClient } from '@supabase/supabase-js'; import './withoutRulings.js';
import pg from 'pg';
import { _markPostgrestBackedForTest } from '../../lib/supabase.js';
import { executeAccountDeletion, reconcileAccountDeletion } from '../../services/accountDeletion/AccountDeletionService.js';
import { readDeletionReconciliation } from '../../services/accountDeletion/DeletionReconciliation.js';
import { retryFailedMediaPurges } from '../../services/media/MediaLifecycleService.js';
import { lit, makeBridge, type BridgeEngine } from '../db/postgrestSqlBridge.js';

const [databaseUrl, providerUrl, name] = process.argv.slice(2) as [string, string, string];
if (!process.send) throw new Error('erasureWorker runs only as a child of its test');
for (const url of [databaseUrl, providerUrl]) if (!['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname)) throw new Error('erasureWorker reaches loopback only');
Object.assign(process.env, { ACCOUNT_DELETION_ENABLED: 'true', IDENTITY_PROVIDER: 'stripe', STRIPE_IDENTITY_SECRET_KEY: 'sk_test_synthetic' });

const pool = new pg.Pool({ connectionString: databaseUrl, max: 4, application_name: `erasure-worker-${name}` });
pool.on('error', () => {});
const last = (result: pg.QueryResult | pg.QueryResult[]) => (Array.isArray(result) ? result.at(-1)! : result);
const engine: BridgeEngine = {
  query: async sql => last(await pool.query(sql)).rows,
  async request(statements, role, claims) {
    const db = await pool.connect();
    try {
      await db.query(`BEGIN; SET LOCAL ROLE ${role}; SET LOCAL TIME ZONE 'UTC'; SELECT set_config('request.jwt.claims', ${lit(JSON.stringify(claims))}, true)`);
      let result: pg.QueryResult | undefined;
      for (const statement of statements) result = last(await db.query(statement));
      await db.query('COMMIT');
      const value = result?.rows[0] ? Object.values(result.rows[0])[0] : null;
      return typeof value === 'string' ? value : JSON.stringify(value ?? null);
    } catch (error) { await db.query('ROLLBACK'); throw error; } finally { db.release(); }
  },
};
const database = (makeBridge(engine, { url: 'http://erasure-database.invalid', tokens: () => ({}) }).client as any).rest.fetch as typeof fetch;
const loopback = globalThis.fetch;

/** Where this process is interrupted. `before`: the call is never made. `after`:
 * it was made and answered, and this process never acted on the answer.
 * `die` is SIGKILL, `pause` waits for the test, `fail` turns the reply into
 * a 500, because the client quietly repeats a read that gets a 503. */
export interface Stop { call: string; nth?: number; at: 'before' | 'after'; then: 'die' | 'pause' | 'fail' }
const stopsOf = new AsyncLocalStorage<Array<Stop & { seen: number }>>(); let resume: (() => void) | undefined; // of one run: one that ended on an error can leave calls behind it, and they do not count for the next
const unavailable = () => new Response(JSON.stringify({ code: 'synthetic', message: 'Synthetic 500' }), { status: 500, headers: { 'content-type': 'application/json' } });
async function through(call: string, send: () => Promise<Response>): Promise<Response> {
  const mine = (stopsOf.getStore() ?? []).filter(stop => stop.call === call && ++stop.seen === (stop.nth ?? 1));
  const gate = async (at: Stop['at']): Promise<boolean> => {
    const then = mine.find(stop => stop.at === at)?.then;
    if (then === 'die') process.kill(process.pid, 'SIGKILL');
    if (then === 'pause') await new Promise<void>(go => { resume = go; process.send!({ paused: call }); });
    return then === 'fail';
  };
  if (await gate('before')) return unavailable();
  const response = await send();
  return await gate('after') ? unavailable() : response;
}

/** Calls are named by what they do: `rpc/x`, `DELETE posts`, `storage.remove`, `storage.list`. */
const handler = (async (input: any, init: any = {}) => {
  const url = new URL(typeof input === 'string' ? input : input.url ?? input), method = String(init.method ?? 'GET').toUpperCase();
  const forward = (path: string, call: string) => {
    const headers = new Headers(init.headers); headers.set('x-synthetic-worker', name);
    return through(call, () => loopback(providerUrl + path, { ...init, headers }));
  };
  if (url.host === 'api.stripe.com') return forward(`/vendor${url.pathname}`, 'vendor.redact');
  if (url.host === 'api.higgsfield.ai') {
    // Its adapter refuses an answer from any other address, so it does not see this one.
    const { body, status, headers } = await forward(`/generation${url.pathname}`, method === 'DELETE' ? 'generation.remove' : 'generation.other');
    return new Response(body, { status, headers });
  }
  if (url.host !== 'erasure-worker.invalid') throw new Error(`The synthetic worker refuses ${url.host}`);
  if (url.pathname.startsWith('/storage/v1/')) return forward(url.pathname, method === 'DELETE' ? 'storage.remove' : url.pathname.startsWith('/storage/v1/object/list/') ? 'storage.list' : 'storage.read');
  if (url.pathname.startsWith('/auth/v1/')) return forward(url.pathname, 'auth.delete');
  const target = url.pathname.replace('/rest/v1/', ''), body = typeof init.body === 'string' ? init.body : '';
  // Two calls write several phases; the phase is what an interruption is aimed at.
  const phase = /"(?:p_phase|phase)":"(\w+)"/.exec(body)?.[1];
  return through(`${target.startsWith('rpc/') ? target : `${method} ${target}`}${phase ? `:${phase}` : ''}`, () => database(url.href.replace(url.origin, 'http://erasure-database.invalid'), init));
}) as typeof fetch;
globalThis.fetch = handler;
const client = createClient('http://erasure-worker.invalid', 'synthetic', { auth: { persistSession: false, autoRefreshToken: false }, global: { fetch: handler } });
_markPostgrestBackedForTest(client);

const commands: Record<string, (...args: any[]) => Promise<unknown>> = {
  execute: (user, opts) => executeAccountDeletion(client, user, opts),
  reconcile: (request, opts) => reconcileAccountDeletion(client, request, opts),
  report: (request, generation) => readDeletionReconciliation(client, request, generation),
  allowDeletion: async (value: string | null) => {
    if (value === null) delete process.env.ACCOUNT_DELETION_ENABLED;
    else process.env.ACCOUNT_DELETION_ENABLED = value;
  },
  /** Settings of this process from now on. Null takes one away. */
  settings: async (changes: Record<string, string | null>) => { for (const [name, value] of Object.entries(changes)) if (value === null) Reflect.deleteProperty(process.env, name); else process.env[name] = value; },
  /** One event of the generation queue. Loaded only when it is asked for. */
  deliver: async (id: string) => (await import('../../lib/media/generation/worker.js')).deliver(client, id),
  rpc: async (fn, args) => (await client.rpc(fn, args)).data,
  upload: async path => {
    const sent = await client.storage.from('post-media').upload(path, 'synthetic');
    if (sent.error) throw sent.error;
    return sent.data.fullPath;
  },
  retryMediaPurges: limit => retryFailedMediaPurges(client, { limit, env: {} }),
};
process.on('message', async (message: { run?: number; command?: string; args?: unknown[]; stops?: Stop[]; resume?: true }) => {
  if (message.resume) { resume?.(); return; }
  const stops = (message.stops ?? []).map(stop => ({ ...stop, seen: 0 }));
  try { process.send!({ done: message.run, value: await stopsOf.run(stops, () => commands[message.command!]!(...message.args!)) ?? null }); }
  catch (error) { process.send!({ done: message.run, error: String((error as Error)?.stack ?? error) }); }
});
process.on('disconnect', () => process.exit(0));
process.send({ ready: true });
