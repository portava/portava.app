/** The service client removes, moves or replaces no file that a child safety incident holds, and signs or reads none that is closed
 * (child_safety.sql).
 *
 * Files are removed in about twenty places: when an upload is rejected, when a story runs out, when an account goes. So it is
 * asked here, at the last step before the request, for every caller at once, as storageAddressGuard.ts does for the names. The
 * caller gets the `{ error }` that it already handles, and tries again later.
 *
 * Signing happens hundreds of times for one page. So the closed files are read as one list, at most every ten seconds, and a file
 * that was hidden a moment ago can still be signed for that long. The records that name it are hidden in the same step as the
 * incident is opened. When the list cannot be read, the last one counts, and before the first one nothing is signed.
 *
 * While child_safety.sql is not installed there is nothing that could be held, and the answer "no such function" is remembered
 * for five minutes. Every other failure is no answer, and then nothing is removed. */
import type { SupabaseClient } from '@supabase/supabase-js';
import { logger } from '../logger.js';
import { isExactObjectPath } from '../mediaUrl.js';

type Bucket = Record<string, (...args: any[]) => any>;
const REMEMBER_MS = 5 * 60_000, LIST_MS = 10_000, ABSENT = new Set(['PGRST202', '42883']);
const refusal = (message: string) => ({ data: null, error: Object.assign(new Error(message), { name: 'StorageApiError', status: 423, statusCode: 'Held' }) });
/** The one move that is meant for a held file: into the restricted place, and back when that failed halfway. */
const toEvidence = (from: unknown, to: unknown) => [from, to].filter(path => /^_retained\/child-safety\/[0-9a-f-]{36}\/\d+$/.test(String(path))).length === 1;

type Asks = (client: Pick<SupabaseClient, 'rpc'>, bucket: string, paths: readonly string[]) => Promise<{ data: unknown; error: any }>;
const askDatabase: Asks = async (client, bucket, paths) => await client.rpc('child_safety_paths_held', { p_bucket: bucket, p_paths: paths });
type Lists = (client: Pick<SupabaseClient, 'rpc'>) => Promise<{ data: unknown; error: any }>;
const listFromDatabase: Lists = async client => await client.rpc('child_safety_closed_files');

/** `ask` is handed in and not called by its name. Every client goes through here, also the one with which a helper reads nothing but
 * a switch. A question of this file must not count as something that this switch turns on (checkFlagSchemaPrerequisites.ts). */
export function guardHeldFiles<Client extends Pick<SupabaseClient, 'storage' | 'rpc'>>(client: Client, now: () => number = Date.now, ask: Asks = askDatabase, list: Lists = listFromDatabase): Client {
  const storage = client.storage as unknown as { from(bucket: string): Bucket }, from = storage.from.bind(storage); let absentUntil = 0;
  async function held(bucket: string, paths: readonly unknown[]): Promise<ReturnType<typeof refusal> | null> {
    const names = paths.filter((path): path is string => typeof path === 'string'); if (names.length === 0 || now() < absentUntil) return null;
    let answer: { data: unknown; error: any }; try { answer = await ask(client, bucket, names); } catch (error) { answer = { data: null, error }; }
    if (answer.error && ABSENT.has(answer.error.code)) { absentUntil = now() + REMEMBER_MS; return null; }
    if (!answer.error && answer.data === false) return null;
    return refusal(answer.error || answer.data !== true ? 'It could not be checked whether this file is held, so it stays' : 'This file is held until a safety check is finished');
  }
  let closed: Set<string> | null = null, nextList = 0, reading: Promise<void> | null = null;
  const place = (bucket: string, path: unknown) => `${bucket}/${path}`;
  async function readList(): Promise<void> {
    let answer: { data: unknown; error: any }; try { answer = await list(client); } catch (error) { answer = { data: null, error }; }
    if (answer.error && ABSENT.has(answer.error.code)) { closed = new Set(); nextList = now() + REMEMBER_MS; return; }
    nextList = now() + LIST_MS; if (answer.error || !Array.isArray(answer.data)) { logger.error({ code: answer.error?.code }, 'child safety: the list of closed files could not be read. The last one counts, and without one nothing is signed'); return; }
    closed = new Set((answer.data as [string, string][]).map(([bucket, path]) => place(bucket, path)));
  }
  async function isClosed(bucket: string, path: unknown): Promise<boolean> { if (!isExactObjectPath(bucket, path)) return false; /* the guard behind this one refuses it */ if (now() >= nextList) await (reading ??= readList().finally(() => { reading = null; })); return closed === null || closed.has(place(bucket, path)); }
  storage.from = bucket => {
    const api = from(bucket), own: Bucket = {}, call = (name: string) => api[name]!.bind(api);
    const guarded = (name: string, paths: (args: any[]) => readonly unknown[]) => { if (typeof api[name] !== 'function') return; const original = call(name); own[name] = async (...args) => {
      // A name that does not mean exactly one file is refused by the guard behind this one, and nobody has to be asked.
      const asked = paths(args); if (name !== 'remove' && !asked.every(path => isExactObjectPath(bucket, path))) return original(...args);
      return await held(bucket, asked) ?? original(...args); }; };
    guarded('remove', args => args[0] ?? []); guarded('update', args => [args[0]]); guarded('move', args => (toEvidence(args[0], args[1]) ? [] : [args[0], args[1]]));
    // A trained person moves evidence and never opens it here, so there is no exception for anybody.
    const SHUT = 'This file is closed', unless = async <T>(path: unknown, run: () => T) => (await isClosed(bucket, path) ? refusal(SHUT) : run());
    if (typeof api.createSignedUrl === 'function') { const original = call('createSignedUrl'); own.createSignedUrl = (...args) => unless(args[0], () => original(...args)); }
    if (typeof api.download === 'function') { const original = call('download'); own.download = (...args) => {
      // As the library does it: nothing is sent before somebody waits for it, and it can be asked for as a stream instead.
      let sent: Promise<any> | null = null; const whole = () => (sent ??= unless(args[0], () => original(...args)) as Promise<any>);
      return { then: (done: any, failed: any) => whole().then(done, failed), catch: (failed: any) => whole().catch(failed), finally: (last: any) => whole().finally(last), asStream: () => unless(args[0], () => original(...args).asStream()) }; }; }
    if (typeof api.createSignedUrls === 'function') { const original = call('createSignedUrls'); own.createSignedUrls = async (paths, ...rest) => {
      const shut = Array.isArray(paths) ? await Promise.all(paths.map(path => isClosed(bucket, path))) : []; if (!shut.includes(true)) return original(paths, ...rest);
      const open = (paths as string[]).filter((_path, at) => !shut[at]), answer = open.length === 0 ? { data: [], error: null } : await original(open, ...rest); if (answer.error || !Array.isArray(answer.data)) return answer;
      let next = 0; return { data: (paths as string[]).map((path, at) => (shut[at] ? { path, error: SHUT, signedUrl: null } : answer.data[next++])), error: null }; }; }
    // An upload replaces something only when it says so.
    guarded('upload', args => (args[2]?.upsert === true ? [args[0]] : [])); // Nor is a second copy made of what is held: a copy would be outside of what holds it.
    guarded('copy', args => (args[2]?.upsert === true ? [args[0], args[1]] : [args[0]]));
    return Object.assign(api, own);
  };
  return client;
}
