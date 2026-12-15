import type { Request, Response } from 'express';
import { z } from 'zod';
import { getServiceClient } from '../supabase.js';
import { sessionIdFromAccessToken } from '../deviceSessionGate.js';
import { requireUser, sendError } from '../http.js';

const uuid = z.string().uuid();
const device = (req: Request) => sessionIdFromAccessToken(req.headers.authorization?.slice(7).trim());
export const evidenceResponse = (req: Request) => uuid.safeParse(req.get('x-event-menu-response')).data;

export async function legacyPage<T extends { id: string }>(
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
  const parsed = z.object({ response: uuid.nullable(), items: z.array(uuid) }).safeParse(data);
  if (error || !parsed.success) {
    sendError(res, 'degraded_unavailable', 'Event preferences could not be checked');
    return null;
  }
  res.set('Cache-Control', 'private, no-store');
  const shown = new Set(parsed.data.items);
  return { events: events.filter((e) => shown.has(e.id)), evidenceResponse: parsed.data.response };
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
