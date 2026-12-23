import { isExactObjectPath } from '../../lib/mediaUrl.js';
import { removeObjects } from '../../lib/media/objectRemoval.js';
import type { SupabaseClient } from '@supabase/supabase-js';
/** Called by the existing pending-upload maintenance pass, never a new timer.
 * Explicit discard is irreversible; rows preserve paths until every byte delete
 * acknowledges. The caller supplies the existing transport-expiry cutoff. */
export async function cleanupCancelledComposerUploads(sc: SupabaseClient, cutoff: string, limit: number): Promise<{
    cleaned: number;
    errors: number;
}> {
    try {
        const result = await sc.from('composer_upload_intents').select('id,owner_id,storage_paths,updated_at').eq('state', 'cancelled').eq('cleanup_pending', true).lt('updated_at', cutoff).order('updated_at', { ascending: true }).limit(limit);
        if (result.error) {
            if (['42P01', 'PGRST205'].includes(result.error.code))
                return { cleaned: 0, errors: 0 };
            return { cleaned: 0, errors: 1 };
        }
        let cleaned = 0, errors = 0;
        for (const row of (result.data ?? []) as unknown as Array<{
            id: string;
            owner_id: string;
            updated_at: string;
            storage_paths: string[];
        }>) {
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
        return { cleaned, errors };
    }
    catch {
        return { cleaned: 0, errors: 1 };
    }
}

/** The caller has checked ownership and cancellation. A successful HTTP response
 * can omit keys, so require a removal receipt or confirmed absence for each. */
export async function removeComposerObjects(sc: SupabaseClient, paths: string[]): Promise<boolean> {
    if (!paths.length) return true;
    const result = await removeObjects(sc, 'post-media', paths);
    return !result.refused && result.inDoubt.length === 0;
}
