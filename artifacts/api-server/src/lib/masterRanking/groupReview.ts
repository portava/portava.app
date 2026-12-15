// Authenticated Trips-owner inputs for proposal-only evaluations.
import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../asyncHandler.js';
import { requireUser, sendError } from '../http.js';
import { sessionIdFromAccessToken } from '../deviceSessionGate.js';
import { getServiceClient } from '../supabase.js';

const id = z.string().uuid().toLowerCase();
const n = z.number().int().nonnegative().safe();
const timestamp = n.max(253402300799);
const currency = z.string().regex(/^[A-Z]{3}$/);
const name = z.string().trim().min(1).max(128);
const access = z.record(name, z.enum(['yes','no','unknown']));
const people = z.array(id).min(1).max(16).refine(xs => new Set(xs).size === xs.length);
const native = {kind:z.enum(['place','roam','trail']), item:id};
const terms = z.union([z.object({context:id,event:id}).strict(), z.object({context:id,...native}).strict()
  .transform(({item,...scope})=>({...scope,event:item}))]);
const openReview = z.object({
  request: id, replaces: id.nullable(), context: id, event: id, attendees: people,
  shares: z.record(id, n.positive()).refine(x => Object.keys(x).length <= 16),
  currency, price_minor: n, fare_minor: n, source_revision: n.positive(), quote: id,
}).strict();
const createReview = z.union([openReview, openReview.omit({event:true}).extend(native).strict()
  .transform(({item,...review})=>({...review,event:item}))]);
const commitment = z.object({
  id: name, place: name, end_place: name.optional(), start: timestamp, end: timestamp,
  prep: n.optional(), walking: n.optional(), travel_seconds: n.optional(),
  access: access.optional(), in_progress: z.boolean().optional(),
}).strict().refine(x => x.start < x.end);
export const participantFields = z.object({
  calendar_complete: z.boolean().default(false), recurrence_complete: z.boolean().default(false),
  commitments: z.array(commitment).max(128), origin_confirmed: z.boolean(),
  ready_at: timestamp, deadline: timestamp, endpoint_prep: n, endpoint_access: access,
  budget_minor: n, reserve_minor: n, walk_limit: n, modes: z.array(name).max(12),
  requirements: z.array(name).max(32), goals: z.record(name,z.object({ target:n.positive(),weight:n }).strict()),
}).strict();
const facts = participantFields.extend({
  coverage: z.record(name,n), use_group_route: z.boolean(),
  outward_walking: n, return_walking: n, outward_access: access, return_access: access,
}).strict().refine(x => x.ready_at < x.deadline && x.reserve_minor <= x.budget_minor &&
  Object.keys(x.goals).length <= 32 && Object.values(x.goals).some(g => g.weight > 0));
const revision = n.max(2147483647);
const decision = z.discriminatedUnion('action', [
  z.object({action:z.literal('share'),expected:revision,facts}).strict(),
  z.object({action:z.literal('approve_amount'),expected:revision,generation:revision,currency,amount_minor:n.positive()}).strict(),
  z.object({action:z.literal('withdraw_participant'),expected:revision}).strict(),
  z.object({action:z.literal('withdraw_amount'),expected:revision}).strict(),
]);

type ReviewOperation = 'terms' | 'open' | 'respond' | 'read';

function handleReview(operation: ReviewOperation, schema?: z.ZodType) {
  return asyncHandler(async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    const auth = await requireUser(req, res, "current");
    if (!auth) return;
    const trip = id.safeParse(req.params.tripId);
    const request = id.optional().safeParse(req.params.reviewId);
    if (!trip.success || !request.success) return sendError(res, 'invalid_payload', 'Invalid Trips review request');

    const payload = schema?.safeParse(operation === 'terms' ? req.query : req.body);
    if (payload && !payload.success) return sendError(res, 'invalid_payload', 'Invalid review terms');
    const device = sessionIdFromAccessToken(req.headers.authorization?.slice(7).trim());
    if ((operation === 'terms' || operation === 'open') && !device) {
      return sendError(res, 'unauthenticated', 'A verified planning session is required');
    }
    const db = getServiceClient();
    if (!db) return sendError(res, 'degraded_unavailable', 'Trips review storage is unavailable');
    const { data, error } = await db.rpc('trip_group_review_action', {
      actor: auth.user.id, target: trip.data, device, request_key: request.data ?? null,
      operation, p: payload?.data ?? {},
    });
    if (error) return sendError(res, 'degraded_unavailable', 'Trips review storage is unavailable');
    if (!data || data.error === 'forbidden') return sendError(res, 'forbidden', 'This review is unavailable');
    if (data.error) return sendError(res, 'conflict', 'The review or its source terms have changed');
    res.json(data);
  });
}

export const tripGroupReviews = Router({ mergeParams: true });
tripGroupReviews.get('/terms', handleReview('terms', terms));
tripGroupReviews.get('/', handleReview('read'));
tripGroupReviews.post('/', handleReview('open', createReview));
tripGroupReviews.get('/:reviewId', handleReview('read'));
tripGroupReviews.post('/:reviewId', handleReview('respond', decision));
