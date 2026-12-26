/** Trips and events whose organizer or host deleted the account, and asking somebody who is part of one to take over.
 *   GET  /api/admin/trips/without-organizer?after=<trip>       GET  /api/admin/events/without-host?after=<event>
 *   POST /api/admin/trips/:tripId/organizer-offer              POST /api/admin/events/:eventId/host-offer             { successor, reason, command }
 *   POST /api/admin/trips/:tripId/organizer-offer/withdraw     POST /api/admin/events/:eventId/host-offer/withdraw    { successor, offer, reason }, for a trip also { command } */
import { z } from 'zod';
import { adminGet, adminPost, type AdminApiResult, type AdminRequestOptions } from './adminApi.ts';

const id = z.string().uuid(), text = z.string().nullable();
const person = z.object({ id, name: text, handle: text, role: z.string() });
const trips = z.object({ available: z.boolean(), deserted: z.number(), next: id.nullable(), trips: z.array(z.object({
  id, title: z.string(), destination_city: text, start_date: text, end_date: text, people: z.array(person), asked: z.object({ offer: id, successor: id }).nullable(),
})) });
const events = z.object({ available: z.boolean(), deserted: z.number(), next: id.nullable(), events: z.array(z.object({
  id, title: z.string(), city: text, starts_at: text, ends_at: text, state: z.string(), people: z.array(person), others: z.number(),
  asked: z.object({ offer: id, successor: id, name: text, handle: text }).nullable(),
})) });
export type TakeoverPerson = Pick<z.infer<typeof person>, 'id' | 'name' | 'handle'> & { role?: string };
export interface LeftBehind {
  id: string; title: string; place: string | null;
  /** The days of a trip, or the start of an event as an instant. */
  from: string | null; to: string | null; postponed: boolean;
  people: TakeoverPerson[]; /** How many more could be asked. */ others: number; asked: { offer: string; person: TakeoverPerson } | null;
}
export interface LeftBehindPage { available: boolean; deserted: number; next: string | null; rows: LeftBehind[] }
export type TakeoverKind = 'trip' | 'event';
type Session = AdminRequestOptions['session'];
const UNCONFIRMED = 'This could not be confirmed. Refresh the list before you try again.';
const LIST = { trip: '/api/admin/trips/without-organizer', event: '/api/admin/events/without-host' };
const questionOf = (kind: TakeoverKind, id: string) => kind === 'trip' ? `/api/admin/trips/${encodeURIComponent(id)}/organizer-offer` : `/api/admin/events/${encodeURIComponent(id)}/host-offer`;

export async function listLeftBehind(kind: TakeoverKind, after: string | null, session: Session): Promise<AdminApiResult<LeftBehindPage>> {
  const result = await adminGet<unknown>(LIST[kind] + (after ? '?after=' + encodeURIComponent(after) : ''), { session });
  if (!result.ok) return result;
  const read = kind === 'trip' ? trips.safeParse(result.data) : events.safeParse(result.data);
  if (!read.success) return { ok: false, error: 'The list could not be read.' };
  const { available, deserted, next } = read.data;
  const rows: LeftBehind[] = 'trips' in read.data
    ? read.data.trips.map(row => ({ id: row.id, title: row.title, place: row.destination_city, from: row.start_date, to: row.end_date, postponed: false, people: row.people, others: 0,
        asked: row.asked && { offer: row.asked.offer, person: row.people.find(one => one.id === row.asked!.successor) ?? { id: row.asked.successor, name: null, handle: null } } }))
    : read.data.events.map(row => ({ id: row.id, title: row.title, place: row.city, from: row.starts_at, to: row.ends_at, postponed: row.state === 'draft', people: row.people, others: row.others,
        asked: row.asked && { offer: row.asked.offer, person: { id: row.asked.successor, name: row.asked.name, handle: row.asked.handle } } }));
  return { ok: true, data: { available, deserted, next, rows } };
}

/** `command` stays the same when the same question is sent again, so that nobody is asked twice. */
export async function askToTakeOver(kind: TakeoverKind, id: string, successor: string, reason: string, command: string, session: Session): Promise<AdminApiResult<{ told: boolean }>> {
  const result = await adminPost<{ offer?: unknown; successor?: unknown; told?: unknown }>(questionOf(kind, id), { successor, reason, command }, { session });
  if (!result.ok) return result;
  return result.data?.offer === command && result.data.successor === successor ? { ok: true, data: { told: result.data.told === true } } : { ok: false, uncertain: true, error: UNCONFIRMED };
}

export async function askNoLonger(kind: TakeoverKind, id: string, asked: { offer: string; successor: string }, reason: string, command: string, session: Session): Promise<AdminApiResult<true>> {
  const result = await adminPost<{ withdrawn?: unknown }>(questionOf(kind, id) + '/withdraw', { ...asked, reason, ...(kind === 'trip' ? { command } : {}) }, { session });
  if (!result.ok) return result;
  return result.data?.withdrawn === true ? { ok: true, data: true } : { ok: false, uncertain: true, error: UNCONFIRMED };
}
