/** Drafts of pictures and videos that an AI provider made for this person (4025).
 *
 * The owner is no foreign key there, so nothing cascades: a row that is left stays for
 * good, with the person's id and the words of the request. The row is also all that names
 * the file here and the copy at the provider. So it goes last, once both are settled.
 * Whatever is not confirmed keeps its row, and the next attempt goes on with it.
 *
 * Each draft is taken away from the generation worker with the worker's own lease, and
 * given back if it cannot go yet. Nothing that leaves this file says which draft it was. */
import type { SupabaseClient } from '@supabase/supabase-js';
import { logger } from '../../lib/logger.js';
import { GENERATION_BUCKET, GenerationError, HiggsfieldProvider } from '../../lib/media/generation/higgsfield.js';
import { generationJobGone, leaseGenerationJob } from '../../lib/media/generation/lease.js';
import type { GenerationJob } from '../../lib/media/generation/service.js';
import { removeObjects } from '../../lib/media/objectRemoval.js';
import { withMediaCleanup } from '../media/MediaCleanupTransport.js';
import { whoseFile } from './accountFiles.js';
import { isAbsentTable } from './erasureHolds.js';

const PAGE = 200;
/** Every request tells the provider to delete what it made after three hours
 * (Hf-Expires-After). Whether that counts from the request or from the finished picture is
 * not known here. The fourth hour is for that, and for clocks that differ. */
export const PROVIDER_KEEPS_MS = 4 * 60 * 60 * 1000;

type Stop = 'leased' | 'running' | 'not_set_up' | 'silent' | 'refused' | 'strange_file' | 'file' | 'row' | 'added' | 'unread';
/** For the administrator who started the attempt. */
const WHY: Readonly<Record<Stop, string>> = {
  leased: 'The server is working on one of these drafts, or an attempt that was cut off still holds it. Start the next attempt in a few minutes.',
  running: 'The AI provider is still making one of these drafts, and deletes nothing before it is done. Start the next attempt later.',
  not_set_up: 'The AI provider is not set up on this server, so nobody could ask it to delete its copy of a draft. Whoever runs the server has to set it up before the next attempt.',
  silent: 'The AI provider did not answer when it was asked to delete its copy of a draft. Start the next attempt later, which asks again.',
  refused: 'The AI provider did not confirm that it deleted its copy of a draft. The next attempt asks again. If it stops here again, somebody has to find out from the provider why.',
  strange_file: 'The record of a draft names a file that is not where drafts are stored, so that file was left. Somebody with database access has to correct the record first.',
  file: 'Storage did not confirm that the file of a draft is gone. Start the next attempt, which tries again.',
  row: 'The record of a draft was not confirmed removed. Start the next attempt, which tries again.',
  added: 'A draft was added in the meantime. Start the next attempt, which takes it as well.',
  unread: 'The list of drafts could not be read to the end. Start the next attempt, which goes on.',
};
const answerLost = (until: number) => `The answer to a request for a draft was lost, so nothing here names the copy that the AI provider may have. The provider was told to delete everything after three hours. Start the next attempt after ${new Date(until).toUTCString()}.`;
const notAsked = (drafts: number) => `The AI provider could not be asked to delete its copy of ${drafts} draft(s), because the answer that names it was lost. It was told to delete everything after three hours, and that time is over`;

/** What became of one draft. `unasked` is gone as well, but nobody could ask the provider.
 * A number is the time after which the provider has nothing any more. */
type Outcome = 'erased' | 'unasked' | 'gone' | Stop | number;
const settled = (outcome: Outcome): outcome is 'erased' | 'unasked' => outcome === 'erased' || outcome === 'unasked';
/** Only the code is logged. The text of an error can hold an id. */
const unread = (error: any): Stop => { logger.warn({ code: error?.code ?? error?.name }, 'account deletion: generated drafts could not be read'); return 'unread'; };

/** Returns how many went, and calls `warn` for those nobody could ask the provider about.
 * Throws the reasons why something is left, in words for the administrator. Every draft is
 * tried, so one that cannot go does not keep the others. */
export async function eraseGeneratedMedia(client: SupabaseClient, userId: string, warn: (text: string) => void, provider = new HiggsfieldProvider()): Promise<number> {
  const outcomes: Outcome[] = [], times = (what: Outcome) => outcomes.filter(outcome => outcome === what).length;
  const open = () => outcomes.filter(outcome => outcome !== 'gone' && !settled(outcome));
  try {
    for (let ids = await draftsOf(client, userId); ids.length > 0; ids = await draftsOf(client, userId, ids.at(-1))) {
      // A provider that does not answer would let every other draft wait as well.
      for (const id of ids) outcomes.push(await eraseDraft(client, userId, id, outcomes.includes('silent') ? null : provider));
    }
    if (outcomes.length > 0 && open().length === 0 && (await draftsOf(client, userId)).length > 0) outcomes.push('added');
  } catch (error) { outcomes.push(unread(error)); }
  if (times('unasked') > 0) warn(notAsked(times('unasked')));
  const waits = open().filter(outcome => typeof outcome === 'number'), stops = new Set(open().filter(outcome => typeof outcome === 'string'));
  if (waits.length + stops.size > 0) throw new Error([...[...stops].map(stop => WHY[stop as Stop]), ...(waits.length > 0 ? [answerLost(Math.max(...waits))] : [])].join(' '));
  return times('erased') + times('unasked');
}

/** Asked again just before the identity goes. A request that was under way may have added a
 * draft since, and no cascade would take it. */
export async function assertNoGeneratedMedia(client: SupabaseClient, userId: string): Promise<void> {
  if ((await draftsOf(client, userId)).length > 0) throw new Error('Generated media remains');
}

async function draftsOf(sc: any, userId: string, after?: string): Promise<string[]> {
  const query = sc.from('media_generation_jobs').select('id').eq('owner_user_id', userId).order('id', { ascending: true }).limit(PAGE);
  const { data, error } = await (after ? query.gt('id', after) : query);
  if (isAbsentTable(error)) return []; // without 4025 nobody has one
  if (error || !Array.isArray(data)) throw Object.assign(new Error('Generated media could not be read'), { code: error?.code ?? 'no rows' });
  return data.map(({ id }) => id);
}

/** The generation worker tries a draft that somebody holds for a minute and a half, and
 * then stops for everybody. So none is held for long here: withMediaCleanup ends a call to
 * the database or to Storage after five seconds and the whole after a minute, and a draft
 * that stays is given back at once. */
async function eraseDraft(client: SupabaseClient, userId: string, id: string, provider: HiggsfieldProvider | null): Promise<Outcome> {
  const draft = await withMediaCleanup(client, sc => leaseGenerationJob(sc, id));
  if (typeof draft === 'string') return draft;
  const outcome = await withMediaCleanup(client, sc => clearDraft(sc, userId, draft, provider)).catch(unread);
  if (!settled(outcome)) await withMediaCleanup(client, sc => giveBack(sc, draft)).catch(() => {});
  return outcome;
}

/** If this fails, the lease ends by itself after two minutes. */
async function giveBack(sc: any, { id, lease_token }: GenerationJob): Promise<void> {
  const { error } = await sc.from('media_generation_jobs').update({ lease_until: null, lease_token: null }).eq('id', id).eq('lease_token', lease_token);
  if (error) logger.warn({ code: error.code }, 'account deletion: a generated draft was not given back');
}

async function clearDraft(sc: any, userId: string, draft: GenerationJob, provider: HiggsfieldProvider | null): Promise<Outcome> {
  // The worker writes to no other place. A draft the person deleted has lost its path, and
  // the file may still be there: the worker takes every 200 of Storage for a removal.
  const places = ['webp', 'mp4'].map(ending => `${draft.owner_user_id}/${draft.id}/output.${ending}`), file = draft.storage_path ?? places[draft.kind === 'video' ? 1 : 0]!;
  if (!places.includes(file) || whoseFile(file, userId) !== 'theirs') return 'strange_file';
  const { inDoubt } = await removeObjects(sc, GENERATION_BUCKET, [file]);
  if (inDoubt.length > 0 && !await bucketMissing(sc).catch(() => false)) return 'file';
  const copy = await settleProviderCopy(draft, provider);
  if (!settled(copy)) return copy;
  const { data, error } = await sc.from('media_generation_jobs').delete().eq('id', draft.id).eq('owner_user_id', userId).eq('lease_token', draft.lease_token).select('id');
  // Without a clear answer the table decides.
  return !error && data?.length === 1 || await generationJobGone(sc, draft.id) ? copy : 'row';
}

/** A database without the bucket has no file in it. Whoever may not see a bucket is told
 * the same, so this counts only from a client that is shown another one. */
async function bucketMissing(sc: any): Promise<boolean> {
  const { error } = await sc.storage.getBucket(GENERATION_BUCKET);
  if (error?.statusCode !== '404' || error.message !== 'Bucket not found') return false;
  const { data } = await sc.storage.getBucket('post-media');
  return data?.id === 'post-media';
}

/** The provider's copy, asked for by the receipt of the request. Without a receipt the
 * request may have arrived and its answer been lost. Sending it again would tell the
 * reference, and would also make the picture again, so this waits until the provider has
 * deleted it by itself. `provider_cleaned` says nothing there: the worker sets it for a
 * draft it gives up, too. */
async function settleProviderCopy({ provider_receipt: receipt, provider_cleaned, submission_started_at }: GenerationJob, provider: HiggsfieldProvider | null): Promise<Outcome> {
  if (!receipt) {
    if (!submission_started_at) return 'erased';
    const until = Date.parse(submission_started_at) + PROVIDER_KEEPS_MS;
    return Date.now() >= until ? 'unasked' : until;
  }
  if (provider_cleaned) return 'erased';
  if (!provider) return 'silent';
  try {
    // A yes can come without a readable body. Asked again, the provider answers 404 for
    // what is gone, which `remove` takes for a yes.
    await provider.remove(receipt).catch(error => ['provider_empty_response', 'provider_invalid_json'].includes(error?.code) ? provider.remove(receipt) : Promise.reject(error));
    return 'erased';
  } catch (error) {
    const answer = error instanceof GenerationError ? error.code : 'unknown';
    logger.warn({ answer }, 'account deletion: the provider did not delete its copy of a generated draft');
    return answer === 'provider_http_409' ? 'running' : answer === 'provider_not_configured' ? 'not_set_up' : ['provider_timeout', 'provider_transport_failed'].includes(answer) ? 'silent' : 'refused';
  }
}
