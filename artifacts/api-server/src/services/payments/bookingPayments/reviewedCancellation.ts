import type { SupabaseClient } from '@supabase/supabase-js';

// Enable on all API workers before admitting a material change. The RPC is
// currently an unnumbered proposal. Never fall back after an uncertain write.
export const reviewedCancellationEnabled = () => process.env.RAB_REVIEWED_CANCELLATION === 'true';

type Terms = { changeId: string | null; step: number | null; basis: 'none' | 'full' | 'review' };
function valid(value: unknown): value is Terms {
  if (!value || typeof value !== 'object') return false;
  const t = value as Partial<Terms>;
  if (t.basis === 'none') return t.changeId === null && t.step === null;
  return (t.basis === 'full' || t.basis === 'review') &&
    typeof t.changeId === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(t.changeId) &&
    typeof t.step === 'number' && Number.isSafeInteger(t.step) && t.step > 0 && t.step <= 2147483647;
}

export async function cancellationPreview(db: SupabaseClient, booking: string, traveler: string) {
  try {
    const { data, error } = await db.rpc('rab_material_change_cancel_preview', { p_booking: booking, p_traveler: traveler });
    if (!error && valid(data)) return data;
  } catch {
    // A transport failure leaves the rest of the booking readable.
    return { basis: 'unavailable' } as const;
  }
  return { basis: 'unavailable' } as const;
}

// A lost reply can follow a committed cancellation. Read once, without a
// second write. A different reason may belong to a concurrent request.
async function confirmCancellation(db: SupabaseClient, booking: string, traveler: string, reason: string | null) {
  try {
    const { data, error } = await db.from('rent_buddy_bookings')
      .select('status,cancellation_reason').eq('id', booking).eq('traveler_id', traveler).maybeSingle();
    if (!error && data?.status === 'cancelled_by_traveler' && data.cancellation_reason === reason) return 'cancelled';
  } catch {
    return 'cancel_unconfirmed';
  }
  return 'cancel_unconfirmed';
}

export async function cancelReviewedBooking(db: SupabaseClient, booking: string, traveler: string, terms: unknown, reason: string | null) {
  if (!valid(terms)) return 'terms_changed';
  try {
    const { data, error } = await db.rpc('rab_material_change_cancel_booking', {
      p_booking: booking, p_traveler: traveler, p_change: terms.changeId, p_seen_step: terms.step,
      p_showed_review: terms.basis === 'review', p_reason: reason, p_queue_notice: true,
    });
    // A raised database exception rolled the statement back. Only expose known reasons.
    if (error?.code === 'P0001') return error.message === 'rescue_review_required' ? 'rescue_review_required' : 'cancel_refused';
    if (error) return confirmCancellation(db, booking, traveler, reason);
    switch (data) {
      case 'cancelled': case 'forbidden': case 'review_required': case 'invalid_transition': return data;
      case 'terms_changed': case 'no_such_change': return 'terms_changed';
      default: return confirmCancellation(db, booking, traveler, reason);
    }
  } catch { return confirmCancellation(db, booking, traveler, reason); }
}

export interface CancellationClaim { id: string; booking_id: string; lease: string; attempts: number }

export async function claimCancellations(db: SupabaseClient, booking: string | null): Promise<CancellationClaim[]> {
  const { data, error } = await db.rpc('rab_material_change_claim_cancel', { p_booking: booking });
  // The switch controls new cancellations. Already committed work must drain.
  if (!reviewedCancellationEnabled() && (error?.code === 'PGRST202' || error?.code === '42883')) return [];
  if (error || !Array.isArray(data) || data.some(row => !Number.isInteger(row?.attempts) || row.attempts < 1 || !row?.id || !row.lease || !row.booking_id ||
    (booking !== null && row.booking_id !== booking))) throw new Error('Could not claim cancellation notices');
  return data;
}

export async function finishCancellation(db: SupabaseClient, row: CancellationClaim) {
  const { data, error } = await db.rpc('rab_material_change_finish_cancel', { p_id: row.id, p_lease: row.lease });
  if (error || data !== true) throw new Error('Cancellation notice lease not confirmed');
}

export async function stuckCancellations(db: SupabaseClient, minimum: number): Promise<number> {
  // The draft owns the count as well as the claims. Never fetch individual
  // booking or delivery rows just to report queue health.
  const { data, error } = await db.rpc('rab_material_change_stuck_cancel', { p_minimum: minimum });
  if (!reviewedCancellationEnabled() && (error?.code === 'PGRST202' || error?.code === '42883')) return 0;
  if (error || typeof data !== 'number' || !Number.isSafeInteger(data) || data < 0)
    throw new Error('Could not count outstanding cancellation notices', { cause: error });
  return data;
}
