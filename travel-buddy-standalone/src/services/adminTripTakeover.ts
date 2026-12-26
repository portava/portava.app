/** Trips whose organizer deleted the account, and asking somebody on them to take over.
 *   GET  /api/admin/trips/without-organizer?after=<trip>
 *   POST /api/admin/trips/:tripId/organizer-offer           { successor, reason, command }
 *   POST /api/admin/trips/:tripId/organizer-offer/withdraw  { successor, offer, reason, command } */
import { z } from 'zod';
import { adminGet, adminPost, type AdminApiResult, type AdminRequestOptions } from './adminApi.ts';

const id = z.string().uuid();
const trip = z.object({
  id, title: z.string(), destination_city: z.string().nullable(), start_date: z.string().nullable(), end_date: z.string().nullable(),
  people: z.array(z.object({ id, name: z.string().nullable(), handle: z.string().nullable(), role: z.string() })),
  asked: z.object({ offer: id, successor: id }).nullable(),
});
const page = z.object({ available: z.boolean(), deserted: z.number(), trips: z.array(trip), next: id.nullable() });
export type LeftTrip = z.infer<typeof trip>;
export type LeftTrips = z.infer<typeof page>;
type Session = AdminRequestOptions['session'];
const UNCONFIRMED = 'This could not be confirmed. Refresh the list before you try again.';

export async function listLeftTrips(after: string | null, session: Session): Promise<AdminApiResult<LeftTrips>> {
  const result = await adminGet<unknown>('/api/admin/trips/without-organizer' + (after ? '?after=' + encodeURIComponent(after) : ''), { session });
  if (!result.ok) return result;
  const parsed = page.safeParse(result.data);
  return parsed.success ? { ok: true, data: parsed.data } : { ok: false, error: 'The list could not be read.' };
}

/** `command` stays the same when the same question is sent again, so that nobody is asked twice. */
export async function askToOrganize(tripId: string, successor: string, reason: string, command: string, session: Session): Promise<AdminApiResult<{ told: boolean }>> {
  const result = await adminPost<{ offer?: unknown; successor?: unknown; told?: unknown }>(`/api/admin/trips/${encodeURIComponent(tripId)}/organizer-offer`, { successor, reason, command }, { session });
  if (!result.ok) return result;
  return result.data?.offer === command && result.data.successor === successor ? { ok: true, data: { told: result.data.told === true } } : { ok: false, uncertain: true, error: UNCONFIRMED };
}

export async function askNoLonger(tripId: string, asked: { offer: string; successor: string }, reason: string, command: string, session: Session): Promise<AdminApiResult<true>> {
  const result = await adminPost<{ withdrawn?: unknown }>(`/api/admin/trips/${encodeURIComponent(tripId)}/organizer-offer/withdraw`, { ...asked, reason, command }, { session });
  if (!result.ok) return result;
  return result.data?.withdrawn === true ? { ok: true, data: true } : { ok: false, uncertain: true, error: UNCONFIRMED };
}
