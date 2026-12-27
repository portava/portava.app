import type { Request, Response } from 'express';
import { z } from 'zod';
import { getServiceClient } from '../supabase.js';
import { sessionIdFromAccessToken } from '../deviceSessionGate.js';
import { requireUser, sendError } from '../http.js';

const uuid = z.string().uuid();
const device = (req: Request) => sessionIdFromAccessToken(req.headers.authorization?.slice(7).trim());
export const evidenceResponse = (req: Request) => uuid.safeParse(req.get('x-event-menu-response')).data;

// Direct event actions predate recommendations. A supplied receipt must
// never fall back to that independent path, even on an idempotent retry.
export function menuWriteContext(req: Request, res: Response) {
  if (req.get('x-event-menu-response') === undefined) return { batch: undefined, device: undefined };
  const batch = evidenceResponse(req);
  if (!batch) {
    sendError(res, 'invalid_payload', 'Invalid event list receipt');
    return null;
  }
  const session = device(req);
  if (!session) {
    sendError(res, 'unauthenticated', 'A verified device session is required');
    return null;
  }
  return { batch, device: session };
}

// Postgres preserves microseconds. Date.parse alone would equate two
// corrections made within the same millisecond.
function utcStamp(raw: unknown) {
  if (typeof raw !== 'string') return null;
  const match = /T\d{2}:\d{2}:\d{2}(?:\.(\d{1,6}))?(?:Z|[+-]\d{2}:\d{2})$/.exec(raw);
  const ms = Date.parse(raw);
  if (!match || !Number.isFinite(ms)) return null;
  return new Date(ms).toISOString().slice(0, 19) + '.' + (match[1] ?? '').padEnd(6, '0') + 'Z';
}

const issuedPage = z.object({
  response: uuid.nullable(),
  items: z.array(uuid).max(256),
  checked: z.record(uuid, z.tuple([uuid, z.string(), z.string(), z.string().nullable()])),
});

export async function legacyPage<T extends { id: string; host_id?: unknown; updated_at?: unknown; visibility?: unknown }>(
  req: Request,
  res: Response,
  viewer: string,
  surface: 'pulse' | 'trip_planning',
  trip: string | null,
  city: string | null,
  events: T[],
) {
  if (req.get('x-event-menu-evidence') !== '1' || req.method === 'HEAD') return { events };
  const db = getServiceClient();
  if (!db || !device(req) || !city) {
    sendError(res, 'degraded_unavailable', 'Event preferences could not be checked');
    return null;
  }
  const { data, error } = await db.rpc('event_menu_legacy_list', {
    v: viewer,
    d: device(req),
    s: surface,
    tr: trip,
    c: city,
    ids: events.map((e) => e.id),
  });
  const parsed = issuedPage.safeParse(data);
  if (error || !parsed.success) {
    sendError(res, 'degraded_unavailable', 'Event preferences could not be checked');
    return null;
  }
  res.set('Cache-Control', 'private, no-store');
  const shown = new Set(parsed.data.items);
  const retained = events.filter(e => shown.has(e.id));
  if (shown.size !== parsed.data.items.length || retained.length !== shown.size ||
      retained.some((event, index) => {
        const binding = parsed.data.checked[event.id];
        return !binding || parsed.data.items[index] !== event.id || binding[0] !== event.host_id ||
          binding[1] !== utcStamp(event.updated_at) || binding[2] !== event.visibility;
      })) {
    sendError(res, 'conflict', 'The event list changed. Refresh to check availability.');
    return null;
  }
  // Source bindings belong to the service, never the client or a shared plan.
  return { events: retained, evidenceResponse: parsed.data.response };
}

async function record(
  req: Request,
  viewer: string,
  batch: string,
  item: string,
  kind: string,
  trip: string | null,
  plan: string | null,
  at: string | null,
) {
  const db = getServiceClient();
  if (!db || !device(req)) return 'refused';
  const { data, error } = await db.rpc('event_menu_legacy_action', {
    v: viewer,
    d: device(req),
    b: batch,
    i: item,
    k: kind,
    target_trip: trip,
    plan_item: plan,
    action_at: at,
  });
  if (error?.code === '42501') return 'refused';
  if (error) throw new Error('Evidence store unavailable');
  return data;
}

export async function recordCardAction(req: Request, res: Response) {
  // A private hide changes the viewer's future menus. Ordinary
  // impressions keep the bounded read cache and the database's batch check.
  const auth = await requireUser(req, res, req.body?.kind === 'visible_impression' ? 'cached' : 'current');
  if (!auth) return;
  const input = z
    .object({ response: uuid, kind: z.enum(['visible_impression', 'hide']) })
    .strict()
    .safeParse(req.body);
  const id = uuid.safeParse(req.params.id);
  if (!input.success || !id.success) return sendError(res, 'invalid_payload', 'Invalid card action');
  const result = await record(
    req,
    auth.user.id,
    input.data.response,
    id.data,
    input.data.kind,
    null,
    null,
    null,
  );
  if (result !== 'accepted' && result !== 'replayed' && result !== 'private_hidden')
    return sendError(res, 'conflict', 'This event list is no longer available');
  return res.json({ status: result });
}

/**
 * The same page for a co-host or a viewer of the trip. The database issues a receipt to an owner or a member only
 * (event_menu_legacy_list, migration 4263), so there is none here, as when two contexts match: what they do with a card
 * is no evidence, and what they hid stays away.
 */
export async function pageWithoutReceipt<T extends { id: string }>(req: Request, res: Response, viewer: string, events: T[]) {
  if (req.get('x-event-menu-evidence') !== '1' || req.method === 'HEAD') return { events };
  const db = getServiceClient();
  const hidden = events.length === 0 ? { data: [], error: null }
    : await db?.from('event_menu_private_hides').select('event').eq('viewer', viewer).in('event', events.map((e) => e.id));
  if (!hidden || hidden.error || !Array.isArray(hidden.data)) {
    sendError(res, 'degraded_unavailable', 'Event preferences could not be checked');
    return null;
  }
  res.set('Cache-Control', 'private, no-store');
  const away = new Set((hidden.data as Array<{ event: string }>).map((h) => h.event));
  return { events: events.filter((e) => !away.has(e.id)), evidenceResponse: null };
}
