/** Restrictions that a person of the team decides, and how the person can object, also when signed out
 * (services/moderation/safetyRestrictions.ts).
 *
 *   POST /safety-review                { caseNumber, code, statement }              an objection
 *                                      { kind: 'contact'|'danger', contact, statement, market? }   without a case number
 *   POST /safety-review/status         { caseNumber, code }                         where it stands
 *   POST /admin/safety-restrictions                 imposes one
 *   POST /admin/safety-restrictions/:id/extend      by somebody else
 *   GET  /admin/safety-reviews?state=open|decided&page=1
 *   POST /admin/safety-reviews/:id/look             somebody is on it
 *   POST /admin/safety-reviews/:id/delay            a new date, agreed to by somebody else
 *   POST /admin/safety-reviews/:id/decide           by somebody else than who imposed it
 *   POST /admin/account-ending-notices              before an account ends for good
 *   POST /admin/account-ending-notices/withdraw     takes it back
 *   GET  /me/safety-restrictions                    one's own, with the words of the notice
 *   POST /me/safety-restrictions/object             { id, statement }        without the code
 *   POST /me/safety-restrictions/explain            { id, statement }        answers a question about a match
 *
 * THE THREE UNDER /me are open to a held account as well (lib/restrictedAccountAccess.ts).
 *
 * THE FIRST TWO NEED NO SIGN-IN: somebody who cannot sign in must be able to object and to report danger. They answer the same
 * way whether an account exists or not, and for one case number and one address only ten times an hour. While this is switched off a request without a case number
 * is refused. An objection to a restriction that exists is always taken. */
import { Router, type Request } from 'express';
import { z } from 'zod';
import { accessReason, logAdminAccess } from '../lib/adminAudit.js';
import { asyncHandler } from '../lib/asyncHandler.js';
import { sendError } from '../lib/http.js';
import { MARKETS } from '../lib/markets/markets.js';
import { emergencyNumbers } from '../lib/markets/notices.js';
import { parseListPage } from '../lib/moderationCounts.js';
import { clientAddressKey, isPublicAddress } from '../lib/clientIp.js';
import { checkRateLimit, sweepRateLimitBuckets } from '../lib/rateLimit.js';
import { requireAdmin } from '../lib/requireAdmin.js';
import { requireUser } from '../lib/http.js';
import { getServiceClient } from '../lib/supabase.js';
import { marketFeatureState } from '../services/markets/activation.js';
import { askWithoutCase, decideReview, delayReview, explainMatch, extendRestriction, giveEndingNotice, imposeRestriction, mineOf, objectTo, objectToMine, RESTRICTED_FEATURES, statusOf, withdrawEndingNotice } from '../services/moderation/safetyRestrictions.js';
import type { RestrictedFeature } from '../lib/markets/notices.js';
import { refuse } from './returningAccounts.js';

const router = Router(), HOUR = 3_600_000;
export const CASE_HOURLY = 10, CASE_HOURLY_ALL = 200, OPEN_HOURLY = 30;
const uuid = z.string().uuid(), statement = z.string().trim().min(10).max(3000);
const ours = z.object({ caseNumber: z.string().trim().min(5).max(40), code: z.string().trim().min(5).max(40) });
const askSchema = z.union([ours.extend({ statement }).strict(), z.object({ kind: z.enum(['contact', 'danger']), contact: z.string().trim().min(5).max(200), statement, market: z.enum(MARKETS).optional() }).strict()]);
let sweptAt = 0;
/** Tries for one case number count for the address they come from, ten an hour, and for all addresses together, 200. So somebody
 * else who tries codes does not shut out the person. A code has 58 bits, and 200 tries an hour find none.
 * Requests without a case number count for the address they come from. Behind a proxy that hides it nobody is counted, because
 * then one budget would shut out everybody (lib/publicRateLimit.ts). */
function often(res: any, what: 'case' | 'all' | 'open', key: string | null, budget: number): boolean {
  const now = Date.now(), id = `safety-review-${what}`;
  if (now - sweptAt > HOUR / 6) { sweptAt = now; for (const each of ['case', 'all', 'open']) sweepRateLimitBuckets(`safety-review-${each}`, HOUR, now); }
  const limit = key ? checkRateLimit(id, key, budget, HOUR) : { allowed: true, retryAfterMs: 0 };
  if (limit.allowed) return false;
  res.setHeader('Retry-After', String(Math.ceil(limit.retryAfterMs / 1000))); sendError(res, 'rate_limited', 'Too many tries. Please wait. If somebody is in danger now, call the emergency services.'); return true;
}
const addressKey = (req: Request) => (req.ip && isPublicAddress(req.ip) ? clientAddressKey(req.ip) : null);
function triedOften(req: Request, res: any, caseNumber: string): boolean {
  const number = caseNumber.trim().toUpperCase(), from = addressKey(req);
  return (from !== null && often(res, 'case', `${number} ${from}`, CASE_HOURLY)) || often(res, 'all', number, CASE_HOURLY_ALL);
}
function client(res: any): any {
  const sc = getServiceClient();
  if (!sc) sendError(res, 'server_not_configured', 'Service client not ready'); return sc;
}

router.post('/safety-review', asyncHandler(async (req, res) => {
  const parsed = askSchema.safeParse(req.body);
  if (!parsed.success) { sendError(res, 'invalid_payload', 'Send the case number, the code and what you want to say, or how we can reach you.'); return; }
  if ('caseNumber' in parsed.data ? triedOften(req, res, parsed.data.caseNumber) : often(res, 'open', addressKey(req), OPEN_HOURLY)) return;
  const sc = client(res); if (!sc) return;
  res.setHeader('Cache-Control', 'no-store');
  if ('caseNumber' in parsed.data) {
    const done = await objectTo(sc, parsed.data);
    if (done.ok) { res.status(201).json({ received: true, ...done.value }); return; }
    if (done.why === 'no_such_case') { sendError(res, 'not_found', done.message); return; }
    refuse(res, done); return;
  }
  const { kind, contact, statement: words, market } = parsed.data;
  const numbers = kind === 'danger' && market ? emergencyNumbers(market) : null;
  if (await marketFeatureState(sc, 'safety_review') !== 'on') { res.status(503).json({ error: 'feature_disabled', message: 'This is not available yet. If somebody is in danger now, call the emergency services.', call: numbers }); return; }
  const done = await askWithoutCase(sc, { kind, contact, statement: words, market: market ?? null });
  if (!done.ok) { refuse(res, done); return; }
  res.status(201).json({ received: true, ...done.value, ...(numbers && { call: numbers }) });
}));
router.post('/safety-review/status', asyncHandler(async (req, res) => {
  const parsed = ours.safeParse(req.body); if (!parsed.success) { sendError(res, 'invalid_payload', 'Send the case number and the code.'); return; }
  if (triedOften(req, res, parsed.data.caseNumber)) return;
  const sc = client(res); if (!sc) return;
  res.setHeader('Cache-Control', 'no-store');
  const found = await statusOf(sc, parsed.data.caseNumber, parsed.data.code);
  if (found.found) { res.json(found.status); return; }
  if (found.failed) { sendError(res, 'db_error', 'It could not be read. Try again.', { exposeDetail: true }); return; }
  sendError(res, 'not_found', 'The case number and the code do not fit together.');
}));

// ── One's own, signed in ────────────────────────────────────────────────────
router.get("/me/safety-restrictions", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res); if (!auth) return; const sc = client(res); if (!sc) return;
  res.setHeader('Cache-Control', 'no-store');
  const mine = await mineOf(sc, auth.user.id); if (mine.failed) { sendError(res, 'db_error', 'It could not be read. Try again.', { exposeDetail: true }); return; }
  res.json({ restrictions: mine.restrictions, questions: mine.questions });
}));
const mineSchema = z.object({ id: uuid, statement });
router.post("/me/safety-restrictions/object", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res); if (!auth) return; const parsed = mineSchema.safeParse(req.body);
  if (!parsed.success) { sendError(res, 'invalid_payload', 'Say what is wrong, in at least 10 letters.'); return; }
  const sc = client(res); if (!sc) return; const done = await objectToMine(sc, auth.user.id, parsed.data.id, parsed.data.statement);
  if (!done.ok) { refuse(res, done); return; } res.status(201).json({ received: true, ...done.value });
}));
router.post("/me/safety-restrictions/explain", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res); if (!auth) return; const parsed = mineSchema.safeParse(req.body);
  if (!parsed.success) { sendError(res, 'invalid_payload', 'Say what we should know, in at least 10 letters.'); return; }
  const sc = client(res); if (!sc) return; const done = await explainMatch(sc, auth.user.id, parsed.data.id, parsed.data.statement);
  if (!done.ok) { refuse(res, done); return; } res.json({ ok: true });
}));

// ── The team ────────────────────────────────────────────────────────────────
const imposeSchema = z.object({ userId: uuid, matchId: uuid.optional(), features: z.array(z.enum(RESTRICTED_FEATURES as [RestrictedFeature, ...RestrictedFeature[]])).min(1), hours: z.number().int().min(1).max(336), reasons: z.string().trim().min(20).max(2000), facts: z.string().trim().min(20).max(2000),
  urgent: z.boolean().default(false), corroboration: z.string().trim().max(2000).optional(), earlierRulingRead: z.boolean().optional() });
router.post('/admin/safety-restrictions', asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res); if (!admin) return;
  const parsed = imposeSchema.safeParse(req.body);
  if (!parsed.success) { sendError(res, 'invalid_payload', parsed.error.issues.map(issue => `${issue.path.join('.')}: ${issue.message}`).join('; ')); return; }
  const done = await imposeRestriction(admin.sc, { ...parsed.data, by: admin.userId });
  if (!done.ok) { refuse(res, done); return; }
  res.status(201).json(done.value);
}));
router.post('/admin/safety-restrictions/:id/extend', asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res); if (!admin) return;
  const id = uuid.safeParse(req.params.id), parsed = z.object({ hours: z.number().int().min(1).max(336), reason: z.string().trim().min(20).max(1000) }).safeParse(req.body);
  if (!id.success || !parsed.success) { sendError(res, 'invalid_payload', 'Say how many hours and why, in at least 20 letters.'); return; }
  const done = await extendRestriction(admin.sc, id.data, parsed.data.hours, parsed.data.reason, admin.userId);
  if (!done.ok) { refuse(res, done); return; }
  res.json(done.value);
}));
router.get('/admin/safety-reviews', asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res); if (!admin) return;
  const state = req.query.state ?? 'open'; if (state !== 'open' && state !== 'decided') { sendError(res, 'invalid_payload', 'state is open or decided'); return; }
  const works = await marketFeatureState(admin.sc, 'safety_review'), { page, limit } = parseListPage(req.query, 50, 100);
  // Nobody sees an objection against their own restriction here.
  const ask = admin.sc.from('safety_reviews').select('id, reference, kind, restriction_id, contact, statement, market, received_at, look_due_at, decide_due_at, first_look_at, first_look_by, delay_reason, outcome, outcome_reasons, decided_at');
  const { data, error } = await (state === 'open' ? ask.is('outcome', null).order('decide_due_at', { ascending: true }) : ask.not('outcome', 'is', null).order('decided_at', { ascending: false })).order('id', { ascending: true }).range((page - 1) * limit, page * limit);
  if (error) { if (works !== 'on') { res.json({ enabled: false, reviews: [], page: 1, more: false }); return; } sendError(res, 'db_error', error.message); return; }
  const rows = (data as any[]).slice(0, limit), ids = rows.flatMap(row => row.restriction_id ?? []);
  const about = ids.length === 0 ? { data: [], error: null } : await admin.sc.from('safety_restrictions').select('id, case_number, user_id, features, reasons, facts, automation, urgent, starts_at, ends_at, state, imposed_by').in('id', ids);
  if (about.error) { sendError(res, 'db_error', about.error.message); return; }
  const of = new Map((about.data as any[]).map(row => [row.id, row])), now = Date.now();
  void logAdminAccess(admin.sc, admin.userId, 'profile', 'list', 'view', accessReason(req));
  res.json({ enabled: works === 'on', page, more: (data as any[]).length > limit, reviews: rows.filter(row => of.get(row.restriction_id)?.user_id !== admin.userId).map(({ restriction_id, first_look_by, ...row }) => {
    const { imposed_by, id: restrictionId, ...restriction } = of.get(restriction_id) ?? {};
    return { ...row, overdue: row.outcome === null && Date.parse(row.first_look_at ? row.decide_due_at : row.look_due_at) <= now, looked_at_by_me: first_look_by === admin.userId, i_imposed_it: imposed_by === admin.userId, restriction: restrictionId ? { id: restrictionId, ...restriction } : null };
  }) });
}));
router.post('/admin/safety-reviews/:id/look', asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res); if (!admin) return;
  const id = uuid.safeParse(req.params.id); if (!id.success) { sendError(res, 'invalid_payload', 'id'); return; }
  const { data, error } = await admin.sc.from('safety_reviews').update({ first_look_at: new Date().toISOString(), first_look_by: admin.userId }).eq('id', id.data).is('first_look_at', null).is('outcome', null).select('id');
  if (error) { sendError(res, 'db_error', error.message); return; }
  if ((data as any[]).length === 0) { sendError(res, 'conflict', 'Somebody is on it already.'); return; }
  res.json({ ok: true });
}));
router.post('/admin/safety-reviews/:id/delay', asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res); if (!admin) return;
  const id = uuid.safeParse(req.params.id), parsed = z.object({ until: z.string().datetime({ offset: true }), reason: z.string().trim().min(20).max(1000) }).safeParse(req.body);
  if (!id.success || !parsed.success) { sendError(res, 'invalid_payload', 'Say until when and why, in at least 20 letters.'); return; }
  const done = await delayReview(admin.sc, { id: id.data, by: admin.userId, ...parsed.data }); if (!done.ok) { refuse(res, done); return; }
  res.json({ ok: true });
}));
router.post('/admin/safety-reviews/:id/decide', asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res); if (!admin) return;
  const id = uuid.safeParse(req.params.id), parsed = z.object({ outcome: z.enum(['lifted', 'kept', 'answered']), reasons: z.string().trim().min(20).max(3000), mistaken: z.boolean().default(false) }).safeParse(req.body);
  if (!id.success || !parsed.success) { sendError(res, 'invalid_payload', 'Pick an outcome and give the reasons, in at least 20 letters.'); return; }
  const done = await decideReview(admin.sc, { id: id.data, by: admin.userId, ...parsed.data });
  if (!done.ok) { refuse(res, done); return; }
  res.json({ ok: true });
}));
const endingSchema = z.object({ userId: uuid, reasons: z.string().trim().min(20).max(2000), days: z.number().int().min(0).max(90), exception: z.string().trim().min(20).max(1000).optional() });
router.post('/admin/account-ending-notices', asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res); if (!admin) return;
  const parsed = endingSchema.safeParse(req.body); if (!parsed.success) { sendError(res, 'invalid_payload', parsed.error.issues.map(issue => `${issue.path.join('.')}: ${issue.message}`).join('; ')); return; }
  const done = await giveEndingNotice(admin.sc, { ...parsed.data, by: admin.userId }); if (!done.ok) { refuse(res, done); return; }
  res.status(201).json(done.value);
}));
router.post('/admin/account-ending-notices/withdraw', asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res); if (!admin) return;
  const who = uuid.safeParse(req.body?.userId); if (!who.success) { sendError(res, 'invalid_payload', 'userId'); return; }
  const done = await withdrawEndingNotice(admin.sc, who.data, admin.userId); if (!done.ok) { refuse(res, done); return; }
  res.json({ ok: true });
}));

export default router;
