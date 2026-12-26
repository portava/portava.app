/** What the team sees and decides about somebody who was banned and signed up again (services/moderation/returningAccounts.ts).
 *
 *   GET  /admin/returning-accounts?state=open|decided&page=1
 *   POST /admin/returning-accounts/:id/decide      { decision: 'not_them' | 'no_action', reason }
 *   POST /admin/returning-accounts/:id/ask         asks the person before anybody decides
 *   GET  /admin/safety-cases?state=proposed|active|ended&page=1
 *   POST /admin/safety-cases                       makes a case from a ban that is in force, one by one
 *   POST /admin/safety-cases/:ref/confirm          { note } by a second person, and again at the latest after six months
 *   POST /admin/safety-cases/:ref/end              { why: 'overturned' | 'mistaken_identity' }
 *
 *   GET  /admin/bans-to-review                     bans in force that nobody has looked at for six months
 *   POST /admin/bans-to-review/:userId             { note } it is still right. Somebody else than who set it
 *
 * A match changes nothing for the person. If it needs a restriction, that is POST /admin/safety-restrictions with the match
 * (routes/safetyReview.ts). While this is switched off nothing about a person is read, and the answer says so. */
import { Router, type Response } from 'express';
import { z } from 'zod';
import { accessReason, logAdminAccess } from '../lib/adminAudit.js';
import { asyncHandler } from '../lib/asyncHandler.js';
import { sendError } from '../lib/http.js';
import { MARKETS } from '../lib/markets/markets.js';
import { parseListPage } from '../lib/moderationCounts.js';
import { requireAdmin } from '../lib/requireAdmin.js';
import { banReturnKey, banReturnState } from '../services/moderation/returningAccounts.js';
import { marketFeatureState } from '../services/markets/activation.js';
import { askAboutMatch, said, type Refusal } from '../services/moderation/safetyRestrictions.js';

const router = Router();
export function refuse(res: Response, { why, message }: { why: Refusal; message: string }): void {
  if (why === 'off' || why === 'not_ready') sendError(res, 'feature_disabled', message);
  else if (why === 'failed') sendError(res, 'db_error', message, { exposeDetail: true });
  else sendError(res, 'conflict', message);
}
const OFF = { why: 'off' as const, message: 'This is switched off until everything is confirmed for all five countries.' };
const MATCH = 'id, user_id, case_ref, matched_on, review_priority, state, look_due_at, expires_at, decided_at, created_at, asked_at, explanation, explained_at';

router.get('/admin/returning-accounts', asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc, userId } = admin, state = req.query.state ?? 'open';
  if (state !== 'open' && state !== 'decided') { sendError(res, 'invalid_payload', 'state is open or decided'); return; }
  const works = await banReturnState(sc);
  if (works === 'unknown') { sendError(res, 'db_error', 'The switch could not be read.', { exposeDetail: true }); return; }
  // `ready`: switched on and with its key. Without the key nobody is recognised, and an empty list would look like good news.
  if (works !== 'on') { res.json({ enabled: false, ready: false, accounts: [], page: 1, more: false }); return; }
  const { page, limit } = parseListPage(req.query, 50, 100);
  // One's own account is a colleague's work.
  const { data, error } = await sc.from('safety_matches').select(MATCH).in('state', state === 'open' ? ['review'] : ['not_them', 'no_action', 'restricted']).neq('user_id', userId)
    .order(state === 'open' ? 'look_due_at' : 'created_at', { ascending: state === 'open' }).order('id', { ascending: true }).range((page - 1) * limit, page * limit);
  if (error) { sendError(res, 'db_error', error.message); return; }
  const rows = (data as any[]).slice(0, limit), people = rows.length === 0 ? { data: [], error: null } : await sc.from('profiles').select('id, handle, display_name').in('id', rows.map(row => row.user_id));
  if (people.error) { sendError(res, 'db_error', people.error.message); return; }
  // The case stands beside the match only here, where somebody decides. Whose account it was before is not said.
  const cases = rows.length === 0 ? { data: [], error: null } : await sc.from('safety_cases').select('case_ref, offence, finding, authority, evidence_ref, decided_at, appeal_status, expires_at').in('case_ref', rows.map(row => row.case_ref));
  if (cases.error) { sendError(res, 'db_error', cases.error.message); return; }
  const named = new Map((people.data as any[]).map(person => [person.id, person])), ruled = new Map((cases.data as any[]).map(each => [each.case_ref, each])), now = Date.now();
  void logAdminAccess(sc, userId, 'profile', 'list', 'view', accessReason(req));
  res.json({ enabled: true, ready: banReturnKey() !== null, page, more: (data as any[]).length > limit,
    accounts: rows.map(row => ({ ...row, overdue: row.state === 'review' && Date.parse(row.look_due_at) <= now, handle: named.get(row.user_id)?.handle ?? null, display_name: named.get(row.user_id)?.display_name ?? null, case: ruled.get(row.case_ref) ?? null })) });
}));

const decisionSchema = z.object({ decision: z.enum(['not_them', 'no_action']), reason: z.string().trim().min(20).max(2000) });
router.post('/admin/returning-accounts/:id/decide', asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const parsed = decisionSchema.safeParse(req.body), id = z.string().uuid().safeParse(req.params.id);
  if (!parsed.success || !id.success) { sendError(res, 'invalid_payload', 'Pick a decision and say why, in at least 20 letters.'); return; }
  if (await banReturnState(admin.sc) !== 'on') { refuse(res, OFF); return; }
  const { data, error } = await admin.sc.rpc('safety_match_decide', { p_match: id.data, p_state: parsed.data.decision, p_by: admin.userId, p_reasons: parsed.data.reason });
  if (error) { refuse(res, said(error)); return; }
  if (data !== true) { sendError(res, 'conflict', 'Somebody has decided this already.'); return; }
  res.json({ ok: true, state: parsed.data.decision });
}));

router.post('/admin/returning-accounts/:id/ask', asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const id = z.string().uuid().safeParse(req.params.id); if (!id.success) { sendError(res, 'invalid_payload', 'id'); return; }
  if (await banReturnState(admin.sc) !== 'on') { refuse(res, OFF); return; }
  const done = await askAboutMatch(admin.sc, id.data, admin.userId); if (!done.ok) { refuse(res, done); return; }
  res.json({ ok: true });
}));

// ── Cases ───────────────────────────────────────────────────────────────────
router.get('/admin/safety-cases', asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const state = z.enum(['proposed', 'active', 'ended']).safeParse(req.query.state ?? 'proposed');
  if (!state.success) { sendError(res, 'invalid_payload', 'state is proposed, active or ended'); return; }
  if (await banReturnState(admin.sc) !== 'on') { res.json({ enabled: false, cases: [], page: 1, more: false }); return; }
  const { page, limit } = parseListPage(req.query, 50, 100);
  const { data, error } = await admin.sc.from('safety_cases').select('case_ref, subject_user_id, market, offence, severity, finding, authority, evidence_ref, appeal_status, decided_at, expires_at, review_due_at, reviews, proposed_by, state, ended_why')
    .eq('state', state.data).order('expires_at', { ascending: true }).order('case_ref', { ascending: true }).range((page - 1) * limit, page * limit);
  if (error) { sendError(res, 'db_error', error.message); return; }
  void logAdminAccess(admin.sc, admin.userId, 'profile', 'list', 'view', accessReason(req));
  res.json({ enabled: true, page, more: (data as any[]).length > limit, cases: (data as any[]).slice(0, limit).map(({ proposed_by, reviews, ...each }) => ({ ...each, reviews: (reviews as any[]).map(({ at, note }) => ({ at, note })), proposed_by_me: proposed_by === admin.userId })) });
}));
const caseSchema = z.object({ userId: z.string().uuid(), market: z.enum(MARKETS), offence: z.string().max(40), finding: z.string().trim().min(20).max(2000), authority: z.string().trim().min(5).max(500),
  evidenceRef: z.string().trim().min(3).max(300), noticeGivenAt: z.string().datetime({ offset: true }), days: z.number().int().min(1).max(730).optional() });
router.post('/admin/safety-cases', asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const parsed = caseSchema.safeParse(req.body);
  if (!parsed.success) { sendError(res, 'invalid_payload', parsed.error.issues.map(issue => `${issue.path.join('.')}: ${issue.message}`).join('; ')); return; }
  if (await banReturnState(admin.sc) !== 'on') { refuse(res, OFF); return; }
  const { userId, market, offence, finding, authority, evidenceRef, noticeGivenAt, days } = parsed.data;
  const { data, error } = await admin.sc.rpc('safety_case_propose', { p_user: userId, p_by: admin.userId, p_market: market, p_offence: offence, p_finding: finding, p_authority: authority, p_evidence_ref: evidenceRef, p_notice_given_at: noticeGivenAt, p_days: days ?? null });
  if (error) { refuse(res, said(error)); return; }
  res.status(201).json({ caseRef: data });
}));
router.post('/admin/safety-cases/:ref/confirm', asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  if (await banReturnState(admin.sc) !== 'on') { refuse(res, OFF); return; }
  const note = z.string().trim().min(20).max(1000).safeParse(req.body?.note); if (!note.success) { sendError(res, 'invalid_payload', 'Say what you looked at, in at least 20 letters.'); return; }
  const { data, error } = await admin.sc.rpc('safety_case_confirm', { p_case: String(req.params.ref), p_by: admin.userId, p_note: note.data });
  if (error) { refuse(res, said(error)); return; }
  if (data !== true) { sendError(res, 'conflict', 'This case is over, or there is none.'); return; }
  res.json({ ok: true });
}));
// Ending one works also after a stop: what was wrong must not wait for a switch.
router.post('/admin/safety-cases/:ref/end', asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const why = z.enum(['overturned', 'mistaken_identity']).safeParse(req.body?.why);
  if (!why.success) { sendError(res, 'invalid_payload', 'why is overturned or mistaken_identity'); return; }
  const { data, error } = await admin.sc.rpc('safety_case_end', { p_case: String(req.params.ref), p_why: why.data });
  if (error) { refuse(res, said(error)); return; }
  if (data !== true) { sendError(res, 'conflict', 'This case is over already, or there is none.'); return; }
  res.json({ ok: true });
}));

// ── Every ban is looked at again, matched or not ────────────────────────────
router.get('/admin/bans-to-review', asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  if (await marketFeatureState(admin.sc, 'safety_review') !== 'on') { res.json({ enabled: false, bans: [] }); return; }
  const { data, error } = await admin.sc.rpc('bans_to_review', { p_by: admin.userId, p_limit: 100 });
  if (error) { sendError(res, 'db_error', error.message); return; }
  void logAdminAccess(admin.sc, admin.userId, 'profile', 'list', 'view', accessReason(req));
  res.json({ enabled: true, bans: data });
}));
router.post('/admin/bans-to-review/:userId', asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const id = z.string().uuid().safeParse(req.params.userId), note = z.string().trim().min(20).max(1000).safeParse(req.body?.note);
  if (!id.success || !note.success) { sendError(res, 'invalid_payload', 'Say what you looked at, in at least 20 letters.'); return; }
  const { data, error } = await admin.sc.rpc('ban_review_note', { p_user: id.data, p_by: admin.userId, p_note: note.data });
  if (error) { refuse(res, said(error)); return; }
  if (data !== true) { sendError(res, 'conflict', 'There is no ban in force.'); return; }
  res.json({ ok: true });
}));

export default router;
