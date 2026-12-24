/**
 * Circles service — typed wrappers over supabase-js for the circles table.
 * Each user owns one circle (their inner travel circle). Circles have their own
 * UUID and name; the owner_id links back to the user's profile.
 */
import { supabase, isSupabaseConfigured } from '../lib/supabase.ts'; import { tr } from '../i18n/index.ts';

export interface CircleRow {
  id: string;
  name: string;
  ownerId: string;
}

function mapCircle(r: any): CircleRow {
  return { id: r.id, name: r.name, ownerId: r.owner_id };
}

/**
 * Returns all circles the current user owns or belongs to.
 * RLS on the circles table filters to rows the user can see.
 */
export async function getMyCircles(options: { strict?: boolean; signal?: AbortSignal } = {}): Promise<CircleRow[]> {
  function unavailable(): CircleRow[] {
    // Event creation historically treats an unavailable picker as empty.
    // A memory draft must retain its audience when access cannot be checked.
    if (options.strict) throw new Error(tr('circle.couldNotLoadCircles'));
    return [];
  }
  if (!isSupabaseConfigured) return unavailable();
  const query = supabase.from('circles').select('id, name, owner_id');
  if (options.signal) query.abortSignal(options.signal);
  const { data, error } = await query.order('name', { ascending: true });
  if (error || !Array.isArray(data)) return unavailable();
  const rows = data.map(mapCircle);
  if (options.strict && (rows.some(row => !row.ownerId?.trim() || !row.name?.trim())
    || new Set(rows.map(row => row.ownerId)).size !== rows.length)) return unavailable();
  return rows;
}
