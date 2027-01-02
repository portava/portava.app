/** Takes a generated draft (4025) for whoever works on it: the generation worker, or the
 * deletion of its owner's account.
 *
 * `media_generation_claim` answers with no row in two cases that need opposite reactions.
 * Somebody else has the lease, and whoever asked has to come back. Or the row is gone,
 * because an account deletion took it, and there is nothing left to come back for. So an
 * empty answer is followed by a look at the row. An answer that cannot be read says
 * neither, and throws. */
import { GenerationError } from './higgsfield.js';
import type { GenerationJob } from './service.js';

const unreadable = () => new GenerationError('generation_queue_unavailable', true);

export async function generationJobGone(sc: any, id: string): Promise<boolean> {
  const { data, error } = await sc.from('media_generation_jobs').select('id').eq('id', id).limit(1);
  if (error || !Array.isArray(data)) throw unreadable();
  return data.length === 0;
}

export async function leaseGenerationJob(sc: any, id: string): Promise<GenerationJob | 'leased' | 'gone'> {
  const { data, error } = await sc.rpc('media_generation_claim', { p_job: id });
  if (error) throw unreadable();
  return data?.[0] ?? (await generationJobGone(sc, id) ? 'gone' : 'leased');
}
