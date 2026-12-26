/** What the team checked about a Buddy's permission to work and to guide in one of the five countries (market_sellers.sql).
 *
 *   GET  /admin/guide-eligibility/:userId   every check, the latest first, and whether they may be booked today
 *   POST /admin/guide-eligibility           { userId, market, decision, services, basis, validUntil, reason }
 *
 * Whether a service is guiding is not entered here. In Thailand and Vietnam every service counts as guiding until an adviser has
 * said otherwise and the owner of the database has written it down.
 *
 * The document itself is looked at elsewhere. Neither it nor its number is taken here. */
import { Router } from 'express';
import { z } from 'zod';
import { accessReason, logAdminAccess } from '../lib/adminAudit.js';
import { asyncHandler } from '../lib/asyncHandler.js';
import { sendError } from '../lib/http.js';
import { MARKET, MARKETS } from '../lib/markets/markets.js';
import { requireAdmin } from '../lib/requireAdmin.js';
import { guideMayWork } from '../services/markets/sellers.js';

const router = Router(), uuid = z.string().uuid();
router.get('/admin/guide-eligibility/:userId', asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res); if (!admin) return;
  const id = uuid.safeParse(req.params.userId); if (!id.success) { sendError(res, 'invalid_payload', 'userId'); return; }
  const { data, error } = await admin.sc.from('guide_eligibility').select('id, market, decision, services, basis, guiding, valid_until, reason, checked_at').eq('user_id', id.data).order('id', { ascending: false }).limit(100);
  if (error) { sendError(res, 'db_error', error.message); return; }
  void logAdminAccess(admin.sc, admin.userId, 'profile', id.data, 'view', accessReason(req));
  // The route is the one the brief names for the country. Whether a single person can be paid through it, the provider has to say.
  res.json({ mayWork: await guideMayWork(admin.sc, id.data), checks: data, payout: Object.fromEntries(MARKETS.map(market => [market, { currency: MARKET[market].currency, routes: MARKET[market].payoutRoutes }])) });
}));
const schema = z.object({ userId: uuid, market: z.enum(MARKETS), decision: z.enum(['eligible', 'not_eligible', 'withdrawn']), services: z.array(z.string().trim().min(1).max(60)).min(1).max(40), basis: z.enum(['thai_national_licence', 'vn_guide_card', 'work_permission']), validUntil: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), reason: z.string().trim().min(20).max(1000) });
router.post('/admin/guide-eligibility', asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res); if (!admin) return;
  const parsed = schema.safeParse(req.body); if (!parsed.success) { sendError(res, 'invalid_payload', parsed.error.issues.map(issue => `${issue.path.join('.')}: ${issue.message}`).join('; ')); return; }
  const { userId, market, decision, services, basis, validUntil, reason } = parsed.data;
  const { data, error } = await admin.sc.rpc('guide_eligibility_decide', { p: { user_id: userId, market, decision, services, basis, valid_until: validUntil, reason, by: admin.userId } });
  if (!error) { res.status(201).json({ id: data }); return; }
  const text = String(error.message);
  if (text.includes('guide_eligibility_not_allowed')) sendError(res, 'conflict', 'You cannot decide this about yourself.');
  else if (/guide_eligibility_(thailand|vietnam|basis)/.test(text)) sendError(res, 'conflict', 'Guiding in Thailand is for Thai nationals with a licence, and in Vietnam it needs the guide card.');
  else if (text.includes('violates check constraint')) sendError(res, 'conflict', 'A check holds for one year at most, and the number of a document does not belong here.');
  else sendError(res, 'db_error', 'It was not stored.', { exposeDetail: true });
}));
export default router;
