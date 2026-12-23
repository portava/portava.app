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

export async function cancelReviewedBooking(db: SupabaseClient, booking: string, traveler: string, terms: unknown, reason: string | null) {
  if (!valid(terms)) return 'terms_changed';
  try {
    const { data, error } = await db.rpc('rab_material_change_cancel_booking', {
      p_booking: booking, p_traveler: traveler, p_change: terms.changeId, p_seen_step: terms.step,
      p_showed_review: terms.basis === 'review', p_reason: reason,
    });
    // A raised database exception rolled the statement back. Only expose known reasons.
    if (error?.code === 'P0001') return error.message === 'rescue_review_required' ? 'rescue_review_required' : 'cancel_refused';
    if (error) return 'cancel_unconfirmed';
    switch (data) {
      case 'cancelled': case 'forbidden': case 'review_required': case 'invalid_transition': return data;
      case 'terms_changed': case 'no_such_change': return 'terms_changed';
      default: return 'cancel_unconfirmed';
    }
  } catch { return 'cancel_unconfirmed'; }
}
