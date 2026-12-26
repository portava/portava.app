/** What the team sees and decides about somebody who was banned and signed up again (services/moderation/returningAccounts.ts).
 *
 *   GET  /admin/returning-accounts?state=open|decided&page=1
 *   POST /admin/returning-accounts/:id/decide   { decision: 'let_in' | 'not_them' | 'keep_out', reason }
 *
 * The answer never says which account it was before: that is gone, or somebody else's business. While the switch is off
 * nothing is read, and the answer says so. */
import { Router } from 'express';
import { z } from 'zod';
import { accessReason, logAdminAccess } from '../lib/adminAudit.js';
import { asyncHandler } from '../lib/asyncHandler.js';
import { sendError } from '../lib/http.js';
import { parseListPage } from '../lib/moderationCounts.js';
import { requireAdmin } from '../lib/requireAdmin.js';
import { banReturnKey, banReturnSwitch, DECISIONS, decideMatch } from '../services/moderation/returningAccounts.js';

const router = Router();
const FIELDS = 'id, user_id, offence, matched_on, state, hold, start_score, decided_at, created_at';
const DECIDED = ['started', 'let_in', 'not_them', 'kept_out'];

router.get('/admin/returning-accounts', asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc, userId } = admin, state = req.query.state ?? 'open';
  if (state !== 'open' && state !== 'decided') { sendError(res, 'invalid_payload', 'state is open or decided'); return; }
  const flag = await banReturnSwitch(sc);
  if (flag === 'unknown') { sendError(res, 'db_error', 'The switch could not be read.', { exposeDetail: true }); return; }
  // `ready`: switched on and with its key. Without the key nobody is recognised, and an empty list would look like good news.
  if (flag === 'off') { res.json({ enabled: false, ready: false, accounts: [], page: 1, more: false }); return; }
  const { page, limit } = parseListPage(req.query, 50, 100);
  // One's own account is a colleague's work.
  const { data, error } = await sc.from('ban_return_matches').select(FIELDS).in('state', state === 'open' ? ['open'] : DECIDED).neq('user_id', userId)
    .order('created_at', { ascending: state === 'open' }).order('id', { ascending: true }).range((page - 1) * limit, page * limit);
  if (error) { sendError(res, 'db_error', error.message); return; }
  const rows = (data as any[]).slice(0, limit), people = rows.length === 0 ? { data: [], error: null } : await sc.from('profiles').select('id, handle, display_name').in('id', rows.map(row => row.user_id));
  if (people.error) { sendError(res, 'db_error', people.error.message); return; }
  const named = new Map((people.data as any[]).map(person => [person.id, person]));
  void logAdminAccess(sc, userId, 'profile', 'list', 'view', accessReason(req));
  res.json({ enabled: true, ready: banReturnKey() !== null, page, more: (data as any[]).length > limit,
    accounts: rows.map(row => ({ ...row, handle: named.get(row.user_id)?.handle ?? null, display_name: named.get(row.user_id)?.display_name ?? null })) });
}));

const decisionSchema = z.object({ decision: z.enum(DECISIONS), reason: z.string().trim().min(3).max(1000) });
router.post('/admin/returning-accounts/:id/decide', asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const parsed = decisionSchema.safeParse(req.body), id = z.string().uuid().safeParse(req.params.id);
  if (!parsed.success || !id.success) { sendError(res, 'invalid_payload', 'Pick a decision and say why.'); return; }
  if (await banReturnSwitch(admin.sc) !== 'on') { sendError(res, 'feature_disabled', 'Recognising returning accounts is switched off.'); return; }
  const done = await decideMatch(admin.sc, id.data, parsed.data.decision, admin.userId, parsed.data.reason);
  if (done.ok) { res.json({ ok: true, state: parsed.data.decision === 'keep_out' ? 'kept_out' : parsed.data.decision }); return; }
  if (done.why === 'not_open') { sendError(res, 'conflict', 'Somebody has decided this already, or it is about your own account.'); return; }
  if (done.why === 'held_for_more') { sendError(res, 'conflict', 'This account is held for another reason as well. Lift that first.'); return; }
  sendError(res, 'db_error', 'The decision was not carried out. Nothing is decided. Try again.', { exposeDetail: true });
}));

export default router;
