/** Drafts of pictures and videos that an AI provider made for this person (4025).
 *
 * The owner is no foreign key there, so nothing cascades: a row that is left stays for
 * good, with the person's id and the words of the request. The row is also all that names
 * the file here and the copy at the provider. So it goes last, once both are settled.
 * Whatever is not settled keeps its row, and the next attempt goes on with it.
 *
 * A provider that never confirms does not hold the deletion for good. Every request told it
 * to delete by itself. Once that time is over a draft goes without a yes, and the receipt
 * says so. One that says for a week that it is still at work holds it no longer either.
 *
 * Each draft is taken away from the generation worker with the worker's own lease, and
 * given back if it cannot go yet. Nothing that leaves this file says which draft it was. */
import type { SupabaseClient } from '@supabase/supabase-js';
import { logger } from '../../lib/logger.js';
import { GENERATION_BUCKET, GenerationError, HiggsfieldProvider, type ProviderReceipt } from '../../lib/media/generation/higgsfield.js';
import { generationJobGone, leaseGenerationJob } from '../../lib/media/generation/lease.js';
import type { GenerationJob } from '../../lib/media/generation/service.js';
import { removeObjects } from '../../lib/media/objectRemoval.js';
import { withMediaCleanup } from '../media/MediaCleanupTransport.js';
import { whoseFile } from './accountFiles.js';
import { GENERATED_DRAFT_MADE, isAbsentTable } from './erasureHolds.js';

const PAGE = 200;
/** Every request tells the provider to delete what it made three hours after it was finished
 * (Hf-Expires-After). How long a request may wait for its turn there is published nowhere.
 * A day is meant to cover the waiting, the making and those three hours. */
export const PROVIDER_KEEPS_MS = 24 * 60 * 60 * 1000;
/** A provider that says it is still at work has nothing to delete yet, so its word counts for
 * longer. The app gives a draft up after seven days (worker.ts), and so does the deletion. */
export const PROVIDER_MAKES_MS = 7 * 24 * 60 * 60 * 1000;
/** After this no other draft is started: one request of an administrator lasts only so long. */
const STARTS_FOR_MS = 45_000;

/** Why something is left, for the administrator who started the attempt. */
const WHY = {
  leased: 'The server is working on one of these drafts, or an attempt that was cut off still holds it. Start the next attempt in a few minutes.',
  running: 'The AI provider is still making one of these drafts, and deletes nothing before it is done. Start the next attempt later.',
  lost: 'The answer to a request for a draft was lost, so nothing here names the copy that the AI provider may have.',
  unusable: 'What was stored of the answer to a request for a draft cannot be used, so nothing here names the copy that the AI provider has.',
  not_set_up: 'The AI provider is not set up on this server, so nobody could ask it to delete its copy of a draft. Whoever runs the server has to set it up, and then the next attempt asks.',
  key: 'The AI provider refused the key of this server (HIGGSFIELD_CREDENTIALS) when it was asked to delete its copy of a draft. Whoever runs the server has to put it right, and then the next attempt asks again.',
  unknown: 'The AI provider does not know the request for a draft, or it belongs to another account there. If this server had another key when the draft was made, only that one can ask for it.',
  silent: 'The AI provider did not answer when it was asked to delete its copy of a draft. Start the next attempt later, which asks again.',
  refused: 'The AI provider did not confirm that it deleted its copy of a draft. Start the next attempt later, which asks again.',
  unmarked: 'The AI provider never confirmed that it deleted its copy of a draft, and that could not be written on the receipt. The record of the draft was kept. Start the next attempt, which tries again.',
  strange_file: 'The record of a draft names a file that is not where drafts are stored, so that file was left. Somebody with database access has to correct the record first.',
  file: 'Storage did not confirm that the file of a draft is gone. Start the next attempt, which tries again.',
  row: 'The record of a draft was not confirmed removed. Start the next attempt, which tries again.',
  more: 'There are more drafts than one attempt takes, which is no fault. Continue: start the next attempt, which goes on with the rest.',
  added: 'A draft was added in the meantime. Start the next attempt, which takes it as well.',
  unread: 'A draft, or the list of them, could not be read. Start the next attempt, which goes on.',
} as const;
type Stop = keyof typeof WHY;
const goesOnAfter = (until: number) => `After ${new Date(until).toUTCString()} an attempt goes on even if the AI provider has confirmed nothing: every request told it to delete what it made by itself, three hours after it was finished.`;

/** A draft that is left. After `until` this reason does not keep it any longer. */
interface Left { stop: Stop; until?: number }
/** `unconfirmed` is gone as well, but the provider never said that its copy is. */
type Outcome = 'erased' | 'unconfirmed' | 'gone' | Left;
/** Called before a draft goes whose copy nobody confirmed deleted. If it throws, the draft stays. */
type MarkUnconfirmed = (sc: SupabaseClient) => Promise<void>;
/** `silent`: the provider has left a question of this attempt without an answer. */
interface Attempt { userId: string; mark: MarkUnconfirmed; provider: HiggsfieldProvider; silent: boolean }

/** Only the code is logged. The text of an error can hold an id. */
const note = (error: any, what: string) => logger.warn({ code: error?.code ?? error?.name }, `account deletion: ${what}`);
const unread = (error: unknown): Stop => { note(error, 'generated drafts could not be read'); return 'unread'; };

/** Returns how many went. Throws the reasons why something is left, in words for the
 * administrator. Every draft is tried, so one that cannot go does not keep the others. */
export async function eraseGeneratedMedia(client: SupabaseClient, userId: string, mark: MarkUnconfirmed, provider = new HiggsfieldProvider()): Promise<number> {
  const left: Left[] = [], began = performance.now(); let tried = 0, went = 0;
  try {
    for await (const id of everyDraft(client, userId)) {
      if (tried++ > 0 && performance.now() - began > STARTS_FOR_MS) { left.push({ stop: 'more' }); break; }
      const outcome = await eraseDraft(client, id, { userId, mark, provider, silent: left.some(({ stop }) => stop === 'silent') });
      if (typeof outcome === 'object') left.push(outcome); else if (outcome !== 'gone') went++;
    }
    if (tried > 0 && left.length === 0 && (await draftsOf(client, userId)).length > 0) left.push({ stop: 'added' });
  } catch (error) { left.push({ stop: unread(error) }); }
  if (left.length === 0) return went;
  const until = Math.max(...left.map(draft => draft.until ?? 0));
  throw new Error([...new Set(left.map(({ stop }) => WHY[stop])), ...(until > 0 ? [goesOnAfter(until)] : [])].join(' '));
}

/** Asked again just before the identity goes. A request that was under way may have added a
 * draft since, and no cascade would take it. */
export async function assertNoGeneratedMedia(client: SupabaseClient, userId: string): Promise<void> {
  const none = await draftsOf(client, userId).then(ids => ids.length === 0, error => { unread(error); return false; });
  if (!none) throw new Error(GENERATED_DRAFT_MADE);
}

async function draftsOf(sc: any, userId: string, after?: string): Promise<string[]> {
  const query = sc.from('media_generation_jobs').select('id').eq('owner_user_id', userId).order('id', { ascending: true }).limit(PAGE);
  const { data, error } = await (after ? query.gt('id', after) : query);
  if (isAbsentTable(error)) return []; // without 4025 nobody has one
  if (error || !Array.isArray(data)) throw Object.assign(new Error('Generated media could not be read'), { code: error?.code ?? 'no rows' });
  return data.map(({ id }) => id);
}
async function* everyDraft(sc: any, userId: string): AsyncGenerator<string> {
  for (let ids = await draftsOf(sc, userId); ids.length > 0; ids = await draftsOf(sc, userId, ids.at(-1))) yield* ids;
}

/** The generation worker waits for a draft that somebody holds, and serves nobody else in
 * the meantime. So none is held for long here: withMediaCleanup ends a call to the database
 * or to Storage after five seconds and the whole after a minute, and a draft that stays is
 * given back at once. If that fails, the lease ends by itself after two minutes. */
async function eraseDraft(client: SupabaseClient, id: string, attempt: Attempt): Promise<Outcome> {
  const draft = await withMediaCleanup(client, sc => leaseGenerationJob(sc, id)).catch(unread);
  if (typeof draft === 'string') return draft === 'gone' ? draft : { stop: draft };
  const outcome = await withMediaCleanup(client, sc => clearDraft(sc, draft, attempt)).catch((error): Left => ({ stop: unread(error) }));
  if (typeof outcome === 'object') await withMediaCleanup(client, sc => giveBack(sc, draft)).catch(error => note(error, 'a generated draft was not given back'));
  return outcome;
}
async function giveBack(sc: any, { id, lease_token }: GenerationJob): Promise<void> {
  const { error } = await sc.from('media_generation_jobs').update({ lease_until: null, lease_token: null }).eq('id', id).eq('lease_token', lease_token);
  if (error) throw error;
}

async function clearDraft(sc: any, draft: GenerationJob, attempt: Attempt): Promise<Outcome> {
  // The worker writes to no other place. A draft the person deleted has lost its path, and
  // the file may still be there: the worker takes every 200 of Storage for a removal.
  const places = ['webp', 'mp4'].map(ending => `${draft.owner_user_id}/${draft.id}/output.${ending}`), file = draft.storage_path ?? places[draft.kind === 'video' ? 1 : 0]!;
  if (!places.includes(file) || whoseFile(file, attempt.userId) !== 'theirs') return { stop: 'strange_file' };
  const { inDoubt } = await removeObjects(sc, GENERATION_BUCKET, [file]);
  if (inDoubt.length > 0 && !await bucketMissing(sc).catch(() => false)) return { stop: 'file' };
  const copy = await settleProviderCopy(draft, attempt);
  if (typeof copy === 'object') return copy;
  // First the mark and then the row, so a process that dies in between leaves the mark.
  if (copy === 'unconfirmed') try { await attempt.mark(sc); } catch (error) { note(error, 'the receipt was not marked for a generated draft'); return { stop: 'unmarked' }; }
  const { data, error } = await sc.from('media_generation_jobs').delete().eq('id', draft.id).eq('owner_user_id', attempt.userId).eq('lease_token', draft.lease_token).select('id');
  // Without a clear answer the table decides.
  return !error && data?.length === 1 || await generationJobGone(sc, draft.id) ? copy : { stop: 'row' };
}

/** A database without the bucket has no file in it. Whoever may not see a bucket is told
 * the same, so this counts only from a client that is shown another one. */
async function bucketMissing(sc: any): Promise<boolean> {
  const { error } = await sc.storage.getBucket(GENERATION_BUCKET);
  if (error?.statusCode !== '404' || error.message !== 'Bucket not found') return false;
  const { data } = await sc.storage.getBucket('post-media');
  return data?.id === 'post-media';
}

/** The provider's copy. It is asked for with the receipt of the request, and there is none if
 * the answer to it was lost. Sending the request again would tell, but it would also send
 * the words of somebody who is leaving once more. `provider_cleaned` says nothing there: the
 * worker sets it for a draft it gives up, too.
 *
 * Without a yes the draft stays until the provider has deleted by itself, and then goes with
 * a mark. A request that the provider does not know needs none: it has no copy to doubt.
 * One that it is still making stays for a week, and then goes with a mark as well. */
async function settleProviderCopy({ provider_receipt: receipt, provider_cleaned, submission_started_at, created_at }: GenerationJob, { provider, silent }: Attempt): Promise<Outcome> {
  if (receipt ? provider_cleaned : !submission_started_at) return 'erased';
  const sent = Date.parse(submission_started_at ?? created_at), until = sent + PROVIDER_KEEPS_MS, early = Date.now() < until;
  // One that stays in any case does not wait for a provider that has just been silent.
  const stop = !receipt ? 'lost' : early && silent ? 'silent' : await askToDelete(provider, receipt);
  if (!stop) return 'erased';
  if (stop === 'running' && Date.now() < sent + PROVIDER_MAKES_MS) return { stop };
  return early ? { stop, until } : stop === 'unknown' ? 'erased' : 'unconfirmed';
}
/** What keeps a draft, by the provider's answer. Any other answer is a refusal. */
const STOPS: Readonly<Record<string, Stop>> = { provider_http_409: 'running', provider_http_404: 'unknown', provider_http_401: 'key', provider_http_403: 'key', provider_not_configured: 'not_set_up',
  provider_invalid_receipt: 'unusable', provider_timeout: 'silent', provider_transport_failed: 'silent' };
/** Null is a yes. */
async function askToDelete(provider: HiggsfieldProvider, receipt: ProviderReceipt): Promise<Stop | null> {
  try { await provider.remove(receipt); return null; }
  catch (error) {
    const answer = error instanceof GenerationError ? error.code : 'unknown';
    logger.warn({ answer }, 'account deletion: the provider did not confirm that it deleted its copy of a generated draft');
    return STOPS[answer] ?? 'refused';
  }
}
