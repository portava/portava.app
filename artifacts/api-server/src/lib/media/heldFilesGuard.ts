/** The service client removes, moves or replaces no file that a child safety incident holds (child_safety.sql).
 *
 * Files are removed in about twenty places: when an upload is rejected, when a story runs out, when an account goes. So it is
 * asked here, at the last step before the request, for every caller at once, as storageAddressGuard.ts does for the names. The
 * caller gets the `{ error }` that it already handles, and tries again later.
 *
 * While child_safety.sql is not installed there is nothing that could be held, and the answer "no such function" is remembered
 * for five minutes. Every other failure is no answer, and then nothing is removed. */
import type { SupabaseClient } from '@supabase/supabase-js';
import { isExactObjectPath } from '../mediaUrl.js';

type Bucket = Record<string, (...args: any[]) => any>;
const REMEMBER_MS = 5 * 60_000, ABSENT = new Set(['PGRST202', '42883']);
const refusal = (message: string) => ({ data: null, error: Object.assign(new Error(message), { name: 'StorageApiError', status: 423, statusCode: 'Held' }) });
/** The one move that is meant for a held file: into the restricted place, and back when that failed halfway. */
const toEvidence = (from: unknown, to: unknown) => [from, to].filter(path => /^_retained\/child-safety\/[0-9a-f-]{36}\/\d+$/.test(String(path))).length === 1;

export function guardHeldFiles<Client extends Pick<SupabaseClient, 'storage' | 'rpc'>>(client: Client, now: () => number = Date.now): Client {
  const storage = client.storage as unknown as { from(bucket: string): Bucket }, from = storage.from.bind(storage); let absentUntil = 0;
  async function held(bucket: string, paths: readonly unknown[]): Promise<ReturnType<typeof refusal> | null> {
    const names = paths.filter((path): path is string => typeof path === 'string'); if (names.length === 0 || now() < absentUntil) return null;
    let answer: { data: unknown; error: any }; try { answer = await client.rpc('child_safety_paths_held', { p_bucket: bucket, p_paths: names }) as any; } catch (error) { answer = { data: null, error }; }
    if (answer.error && ABSENT.has(answer.error.code)) { absentUntil = now() + REMEMBER_MS; return null; }
    if (!answer.error && answer.data === false) return null;
    return refusal(answer.error || answer.data !== true ? 'It could not be checked whether this file is held, so it stays' : 'This file is held until a safety check is finished');
  }
  storage.from = bucket => {
    const api = from(bucket), own: Bucket = {}, call = (name: string) => api[name]!.bind(api);
    const guarded = (name: string, paths: (args: any[]) => readonly unknown[]) => { if (typeof api[name] !== 'function') return; const original = call(name); own[name] = async (...args) => {
      // A name that does not mean exactly one file is refused by the guard behind this one, and nobody has to be asked.
      const asked = paths(args); if (name !== 'remove' && !asked.every(path => isExactObjectPath(bucket, path))) return original(...args);
      return await held(bucket, asked) ?? original(...args); }; };
    guarded('remove', args => args[0] ?? []); guarded('update', args => [args[0]]); guarded('move', args => (toEvidence(args[0], args[1]) ? [] : [args[0], args[1]]));
    // An upload replaces something only when it says so.
    guarded('upload', args => (args[2]?.upsert === true ? [args[0]] : [])); guarded('copy', args => (args[2]?.upsert === true ? [args[1]] : []));
    return Object.assign(api, own);
  };
  return client;
}
