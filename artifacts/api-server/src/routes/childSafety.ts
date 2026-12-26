/** The desk for child safety (services/safety/childSafety.ts). Nothing here sends a report or shows content.
 *
 *   POST /admin/child-safety               opens an incident and blocks the upload. Any administrator
 *   GET  /admin/child-safety               what is open, danger first. Trained people only, as everything below
 *   GET  /admin/child-safety/:id           one, written into its log
 *   POST /admin/child-safety/:id           { step: 'decide' | 'blocked' | 'complete' | 'order' | 'done' | 'close', ... }
 *   POST /admin/child-safety/:id/preserve  { evidence? } moves the files out of the account into the restricted place */
import { Router, type Response } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../lib/asyncHandler.js';
import { sendError } from '../lib/http.js';
import { DUTIES } from '../lib/markets/childSafetyDuties.js';
import { MARKETS } from '../lib/markets/markets.js';
import { requireAdmin } from '../lib/requireAdmin.js';
import { marketFeatureState } from '../services/markets/activation.js';
import { openIncident, openOne, preserveEvidence, readIncidents, takeStep } from '../services/safety/childSafety.js';

const router = Router(), uuid = z.string().uuid(), WHAT = new Map(DUTIES.map(duty => [duty.id, duty.what]));
function refuse(res: Response, { why, message }: { why: 'off' | 'not_trained' | 'refused' | 'failed'; message: string }): void {
  sendError(res, why === 'off' ? 'feature_disabled' : why === 'not_trained' ? 'forbidden' : why === 'refused' ? 'conflict' : 'db_error', message, why === 'failed' ? { exposeDetail: true } : undefined);
}
const shown = (incident: any) => ({ ...incident, duties: (incident.duties as any[]).map(duty => ({ ...duty, what: WHAT.get(duty.duty_id) ?? null, overdue: duty.kind === 'do' && duty.done_at === null && !(duty.duty_id === 'block' && incident.blocked_at) && Date.parse(duty.due_at) <= Date.now() })) });

router.post('/admin/child-safety', asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res); if (!admin) return;
  const parsed = z.object({ subjectType: z.enum(['media_asset', 'post', 'message', 'user', 'event', 'other']), subjectId: uuid, accountId: uuid.optional(), markets: z.array(z.enum(MARKETS)).max(5).optional(), dangerNow: z.boolean().optional(), upload: z.boolean().optional() }).safeParse(req.body);
  if (!parsed.success) { sendError(res, 'invalid_payload', 'Say what it is about, by its number. Do not describe it.'); return; }
  const { upload, ...input } = parsed.data, done = await openIncident(admin.sc, { ...input, source: upload ? 'upload_review' : 'staff', by: admin.userId });
  if (!done.ok) { refuse(res, done); return; } res.status(done.value.again ? 200 : 201).json(done.value);
}));
router.get('/admin/child-safety', asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res); if (!admin) return;
  const enabled = await marketFeatureState(admin.sc, 'child_safety') === 'on', done = await readIncidents(admin.sc, admin.userId);
  if (!done.ok) { if (!enabled && done.why === 'failed') { res.json({ enabled, incidents: [], contacts: [] }); return; } refuse(res, done); return; }
  const { data: contacts } = await admin.sc.from('child_safety_contacts').select('market, authority, channel, checked_on').order('market');
  res.setHeader('Cache-Control', 'no-store'); res.json({ enabled, incidents: done.value.map(shown), contacts: contacts ?? [] });
}));
router.get('/admin/child-safety/:id', asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res); if (!admin) return;
  const id = uuid.safeParse(req.params.id); if (!id.success) { sendError(res, 'invalid_payload', 'id'); return; }
  const done = await openOne(admin.sc, admin.userId, id.data); if (!done.ok) { refuse(res, done); return; }
  if (!done.value[0]) { sendError(res, 'not_found', 'There is no such incident.'); return; } res.setHeader('Cache-Control', 'no-store'); res.json(shown(done.value[0]));
}));
const stepSchema = z.discriminatedUnion('step', [z.object({ step: z.literal('decide'), known: z.boolean(), note: z.string().trim().min(10).max(1000), markets: z.array(z.enum(MARKETS)).max(5).optional() }), z.object({ step: z.literal('blocked') }), z.object({ step: z.literal('complete'), account_id: uuid.optional(), nobody: z.boolean().optional() }), z.object({ step: z.literal('order') }),
  z.object({ step: z.literal('done'), duty: z.enum(DUTIES.filter(duty => duty.kind === 'do').map(duty => duty.id) as [string, ...string[]]), reference: z.string().trim().min(3).max(300).optional() }), z.object({ step: z.literal('close') })]);
router.post('/admin/child-safety/:id', asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res); if (!admin) return;
  const id = uuid.safeParse(req.params.id), parsed = stepSchema.safeParse(req.body); if (!id.success || !parsed.success) { sendError(res, 'invalid_payload', 'Pick a step, and say why without describing what is to be seen.'); return; }
  const done = await takeStep(admin.sc, id.data, admin.userId, parsed.data); if (!done.ok) { refuse(res, done); return; } res.json({ ok: true });
}));
router.post('/admin/child-safety/:id/preserve', asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res); if (!admin) return;
  const id = uuid.safeParse(req.params.id); if (!id.success) { sendError(res, 'invalid_payload', 'id'); return; }
  const evidence = z.string().trim().min(10).max(300).optional().safeParse(req.body?.evidence); if (!evidence.success) { sendError(res, 'invalid_payload', 'Say where the evidence is, in at least ten letters, and without describing it.'); return; }
  const done = await preserveEvidence(admin.sc, id.data, admin.userId, evidence.data); if (!done.ok) { refuse(res, done); return; } res.json({ ok: true });
}));
export default router;
