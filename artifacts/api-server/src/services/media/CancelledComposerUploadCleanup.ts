import { isExactObjectPath } from '../../lib/mediaUrl.js';
import { removeObjects } from '../../lib/media/objectRemoval.js';
import type { SupabaseClient } from '@supabase/supabase-js';
type CancelledRow = { id: string; owner_id: string; updated_at: string; storage_paths: string[] };

/** How long a pass may go on reading further pages past rows it had to keep. The first page is always finished. */
export const CANCELLED_UPLOAD_CLEANUP_BUDGET_MS = 2 * 60 * 1000;

/**
 * Where the last pass of this process stopped before the end, so that slow rows it has to keep cannot use up the time
 * of every pass (as in PendingUploadSweep). It only says where to start reading: the checks on each row stay. So another
 * server, with a position of its own, or a restart, which begins with the oldest, changes nothing.
 */
let resumeAfter: PagePosition | null = null;
type PagePosition = Pick<CancelledRow, 'id' | 'updated_at'>;

/** @internal Only call from tests. */
export function _resetCancelledUploadCleanupPosition(): void { resumeAfter = null; }

/** Called by the existing pending-upload maintenance pass, never a new timer.
 * Explicit discard is irreversible; rows preserve paths until every byte delete
 * acknowledges. The caller supplies the existing transport-expiry cutoff.
 *
 * `limit` bounds what a pass cleans. A row it has to keep stays the oldest, so it
 * must not use up a place: the pass reads on after it, by (updated_at, id), until
 * the limit is cleaned, no row is left or `budgetMs` is over. A pass that stops
 * before the end is continued by the next one, which returns to the oldest after
 * the end and looks at no row twice. */
export async function cleanupCancelledComposerUploads(sc: SupabaseClient, cutoff: string, limit: number, budgetMs = CANCELLED_UPLOAD_CLEANUP_BUDGET_MS): Promise<{
    cleaned: number;
    errors: number;
}> {
    const until = performance.now() + budgetMs;
    let cleaned = 0, errors = 0;
    const seen = new Set<string>();
    let fromOldest = resumeAfter === null;
    let last = resumeAfter; // the next page, or the next pass, starts after it; null: with the oldest
    let complete = false;
    try {
        for (;;) {
            let query = sc.from('composer_upload_intents').select('id,owner_id,storage_paths,updated_at').eq('state', 'cancelled').eq('cleanup_pending', true).lt('updated_at', cutoff);
            if (last) query = query.or(`updated_at.gt."${last.updated_at}",and(updated_at.eq."${last.updated_at}",id.gt."${last.id}")`);
            const result = await query.order('updated_at', { ascending: true }).order('id', { ascending: true }).limit(limit);
            if (result.error) {
                if (['42P01', 'PGRST205'].includes(result.error.code))
                    return { cleaned, errors };
                return { cleaned, errors: errors + 1 };
            }
            const page = (result.data ?? []) as unknown as CancelledRow[];
            for (const row of page) {
                if (seen.has(row.id)) { // back where this pass began
                    complete = true;
                    return { cleaned, errors };
                }
                if (cleaned >= limit)
                    return { cleaned, errors };
                seen.add(row.id);
                last = { id: row.id, updated_at: row.updated_at };
                try {
                    if (!Array.isArray(row.storage_paths) || row.storage_paths.some(path => !path.startsWith(`${row.owner_id}/`) || !isExactObjectPath('post-media', path))) {
                        errors++;
                        continue;
                    }
                    const version = row.updated_at;
                    if (!await removeComposerObjects(sc, row.storage_paths)) {
                        errors++;
                        continue;
                    }
                    // A new cancellation or a late write can renew the cleanup while Storage responds.
                    const updated = await sc.from('composer_upload_intents').update({ cleanup_pending: false })
                        .eq('id', row.id).eq('owner_id', row.owner_id).eq('state', 'cancelled')
                        .eq('cleanup_pending', true).eq('updated_at', version).select('id').maybeSingle();
                    if (updated.error)
                        errors++;
                    else if (updated.data?.id === row.id)
                        cleaned++;
                }
                catch {
                    errors++;
                }
            }
            if (page.length < limit) {
                complete = fromOldest;
                if (complete)
                    return { cleaned, errors };
                fromOldest = true;
                last = null;
            }
            // A position past every row must not cost a pass, so a pass that has looked at none goes on.
            if (seen.size > 0 && (cleaned >= limit || performance.now() >= until))
                return { cleaned, errors };
        }
    }
    catch {
        return { cleaned, errors: errors + 1 };
    }
    finally {
        resumeAfter = complete ? null : last;
    }
}

/** The caller has checked ownership and cancellation. A successful HTTP response
 * can omit keys, so require a removal receipt or confirmed absence for each. */
export async function removeComposerObjects(sc: SupabaseClient, paths: string[]): Promise<boolean> {
    if (!paths.length) return true;
    const result = await removeObjects(sc, 'post-media', paths);
    return !result.refused && result.inDoubt.length === 0;
}
