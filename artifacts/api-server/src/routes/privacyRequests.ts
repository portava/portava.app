/** Requests about one's own personal data (services/markets/privacyRequests.ts), and the restricted records of the team.
 *
 *   POST /me/privacy-requests          { kind, statement?, thirdParty? }
 *   GET  /me/privacy-requests          one's own, with both deadlines and what was kept
 *   GET  /admin/privacy-requests       the open ones, the most urgent first
 *   POST /admin/privacy-requests/:id   { step: 'answer' } | { step: 'extend', days, reason } | { step: 'close', outcome, reasons, kept }
 *   GET  /admin/legal-holds            without what is held
 *   POST /admin/legal-holds            holds particular records, and copies them
 *   POST /admin/legal-holds/:id        { what: 'keep' | 'renew' | 'release', reason, days? }. Letting go needs two people
 *   POST /admin/legal-holds/:id/copy   copies the files that are missing
 *   POST /admin/legal-holds/:id/read   { recordId, purpose, handedTo? } the copy, for people on the list only, and written down
 *   GET  /admin/market-readiness       what is missing for the five countries. It says NO-GO until nothing is
 *   GET  /admin/retention-plan         what would be over. It counts and takes nothing out */
import { Router } from 'express';
import { z } from 'zod';
import { accessReason, logAdminAccess } from '../lib/adminAudit.js';
import { asyncHandler } from '../lib/asyncHandler.js';
import { requireUser, sendError } from '../lib/http.js';
import { REQUEST_KINDS } from '../lib/markets/clocks.js';
import { MARKETS } from '../lib/markets/markets.js';
import { FEATURE_FLAG, FEATURES, REQUIREMENTS, requirementsOf } from '../lib/markets/requirements.js';
import { parseListPage } from '../lib/moderationCounts.js';
import { requireAdmin } from '../lib/requireAdmin.js';
import { getServiceClient } from '../lib/supabase.js';
import { marketFeatureState } from '../services/markets/activation.js';
import { openRequest } from '../services/markets/privacyRequests.js';
import { copyAgain, copyFilesOfHold } from '../services/retention/legalHolds.js';
import { planRetention } from '../services/retention/retentionPlan.js';
import { namesSomebody } from '../lib/markets/notices.js';

const router = Router(), uuid = z.string().uuid();
const WORDS: ReadonlyArray<[string, string]> = [['privacy_request_no_extension', 'It can be longer only once, with a reason, and never longer than the law of the country allows.'], ['privacy_request_not_allowed', 'You cannot decide this about yourself, and only an administrator can.'],
  ['privacy_request_not_erased', 'The account is still there. Pick "in part" and say what stays, or delete it first.'],
  ['legal_hold_not_allowed', 'You cannot do this: it is about yourself, or your name is not on the list for it.'], ['legal_hold_needs_words', 'Say why, in at least 20 letters.'], ['legal_hold_needs_second_person', 'You have asked for it. Somebody else has to agree.'], ['legal_hold_too_long', 'A preservation request holds for 90 days, and once more for 90.'], ['legal_hold_record_missing', 'One of these records does not exist. Nothing was held.'], ['violates check constraint', 'Something is missing, too short, or longer than allowed.']];
const refused = (res: any, error: any) => { const known = WORDS.find(([word]) => String(error?.message ?? '').includes(word)); if (known) sendError(res, 'conflict', known[1]); else sendError(res, 'db_error', 'It was not carried out. Nothing has changed.', { exposeDetail: true }); };

router.post("/me/privacy-requests", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res); if (!auth) return;
  const parsed = z.object({ kind: z.enum(REQUEST_KINDS), statement: z.string().trim().max(3000).optional(), thirdParty: z.boolean().optional() }).safeParse(req.body);
  if (!parsed.success) { sendError(res, 'invalid_payload', 'Say what you want to ask for.'); return; }
  const sc = getServiceClient(); if (!sc) { sendError(res, 'server_not_configured', 'Service client not ready'); return; }
  const done = await openRequest(sc, { userId: auth.user.id, kind: parsed.data.kind, statement: parsed.data.statement || null, thirdParty: parsed.data.thirdParty });
  if (done.ok) { const { ok: _ok, ...rest } = done; res.status(201).json(rest); return; }
  if (done.why === 'failed') sendError(res, 'db_error', done.message, { exposeDetail: true }); else sendError(res, done.why === 'off' ? 'feature_disabled' : 'conflict', done.message);
}));
router.get("/me/privacy-requests", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res); if (!auth) return;
  const sc = getServiceClient(); if (!sc) { sendError(res, 'server_not_configured', 'Service client not ready'); return; }
  const available = await marketFeatureState(sc, 'privacy_requests') === 'on';
  const { data, error } = await sc.from('privacy_requests').select('reference, kind, received_at, answer_due_at, done_due_at, answered_at, extended_at, extension_reason, outcome, outcome_reasons, kept, closed_at').eq('user_id', auth.user.id).order('received_at', { ascending: false }).limit(50);
  if (error) { if (!available) { res.json({ available: false, requests: [] }); return; } sendError(res, 'db_error', error.message); return; }
  res.setHeader('Cache-Control', 'no-store'); res.json({ available, requests: data });
}));

// ── The team ────────────────────────────────────────────────────────────────
router.get('/admin/privacy-requests', asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res); if (!admin) return;
  const works = await marketFeatureState(admin.sc, 'privacy_requests') === 'on', { page, limit } = parseListPage(req.query, 50, 100);
  const { data, error } = await admin.sc.from('privacy_requests').select('id, reference, user_id, kind, market, statement, third_party, received_at, answer_due_at, done_due_at, longest_extension_days, answered_at, extended_at').is('outcome', null).order('done_due_at', { ascending: true }).order('id').range((page - 1) * limit, page * limit);
  if (error) { if (!works) { res.json({ enabled: false, requests: [], page: 1, more: false }); return; } sendError(res, 'db_error', error.message); return; }
  const now = Date.now(); void logAdminAccess(admin.sc, admin.userId, 'profile', 'list', 'view', accessReason(req));
  res.json({ enabled: works, page, more: (data as any[]).length > limit, requests: (data as any[]).slice(0, limit).filter(row => row.user_id !== admin.userId).map(row => ({ ...row, overdue: Date.parse(row.answered_at ? row.done_due_at : row.answer_due_at) <= now })) });
}));
const keptSchema = z.object({ what: z.string().trim().min(3).max(300), why: z.string().trim().min(5).max(500), until: z.string().trim().min(4).max(60) });
const stepSchema = z.discriminatedUnion('step', [z.object({ step: z.literal('answer') }), z.object({ step: z.literal('extend'), days: z.number().int().min(1).max(60), reason: z.string().trim().min(20).max(1000) }),
  z.object({ step: z.literal('close'), outcome: z.enum(['done', 'partly', 'refused']), reasons: z.string().trim().min(20).max(3000), kept: z.array(keptSchema).max(30).default([]) })]);
router.post('/admin/privacy-requests/:id', asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res); if (!admin) return;
  const id = uuid.safeParse(req.params.id), parsed = stepSchema.safeParse(req.body);
  if (!id.success || !parsed.success) { sendError(res, 'invalid_payload', 'Pick a step. A refusal, an extension and what is kept need reasons.'); return; }
  // The person reads all of it. It must not lead to who reported them or who had their number before.
  const read = parsed.data.step === 'close' ? [parsed.data.reasons, ...parsed.data.kept.flatMap(({ what, why }) => [what, why])] : parsed.data.step === 'extend' ? [parsed.data.reason] : [];
  for (const text of read) { const found = namesSomebody(text); if (found) { sendError(res, 'conflict', `The person reads this. It holds ${found}. Take it out, so that nobody else can be recognised.`); return; } }
  const { data, error } = await admin.sc.rpc('privacy_request_step', { p_id: id.data, p_by: admin.userId, p: parsed.data });
  if (error) { refused(res, error); return; }
  if (data !== true) { sendError(res, 'conflict', 'This request is closed already.'); return; }
  res.json({ ok: true });
}));
router.get('/admin/legal-holds', asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res); if (!admin) return;
  const { data, error } = await admin.sc.from('legal_holds').select('id, table_name, record_ids, kind, market, legal_reason, reference, owner_name, starts_at, expires_at, renewals, review_due_at, files_missing, release_asked_by, release_reason').is('released_at', null).order('review_due_at').limit(200);
  if (error && ['PGRST205', '42P01'].includes(error.code)) { res.json({ holds: [] }); return; }
  if (error) { sendError(res, 'db_error', error.message); return; }
  const now = Date.now(); res.json({ holds: (data as any[]).filter(row => Date.parse(row.expires_at) > now).map(({ release_asked_by, ...row }) => ({ ...row, release_asked: release_asked_by !== null, release_asked_by_me: release_asked_by === admin.userId, review_overdue: Date.parse(row.review_due_at) <= now })) });
}));
/** What can be held, in words for the page of the team. The names of the tables stay here. */
const HOLDABLE: Readonly<Record<string, string>> = { member_reports: 'moderation_reports', older_reports: 'reports', messages: 'messages', posts: 'posts', uploads: 'media_assets', events: 'events', bookings: 'rent_buddy_bookings', payments: 'rent_buddy_booking_payments' };
const holdSchema = z.object({ table: z.string().max(60), recordIds: z.array(uuid).min(1).max(200), kind: z.enum(['preservation_request', 'order', 'claim', 'duty']), market: z.enum(MARKETS), legalReason: z.string().trim().min(20).max(2000), reference: z.string().trim().min(3).max(300), ownerName: z.string().trim().min(2).max(200), days: z.number().int().min(1).max(730) });
router.post('/admin/legal-holds', asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res); if (!admin) return;
  const parsed = holdSchema.safeParse(req.body); if (!parsed.success) { sendError(res, 'invalid_payload', parsed.error.issues.map(issue => `${issue.path.join('.')}: ${issue.message}`).join('; ')); return; }
  const { recordIds, kind, market, legalReason, reference, ownerName, days } = parsed.data, table = HOLDABLE[parsed.data.table] ?? parsed.data.table;
  const { data, error } = await admin.sc.rpc('legal_hold_place', { p: { table_name: table, record_ids: recordIds, kind, market, legal_reason: legalReason, reference, owner_id: admin.userId, owner_name: ownerName, days } });
  if (error) { refused(res, error); return; }
  res.status(201).json({ id: data, filesMissing: await copyFilesOfHold(admin.sc, data, table, recordIds) });
}));
router.post('/admin/legal-holds/:id', asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res); if (!admin) return;
  const id = uuid.safeParse(req.params.id), parsed = z.object({ what: z.enum(['keep', 'renew', 'release']), reason: z.string().trim().min(20).max(1000), days: z.number().int().min(1).max(365).optional() }).safeParse(req.body);
  if (!id.success || !parsed.success) { sendError(res, 'invalid_payload', 'Pick keep, renew or release, and say why, in at least 20 letters.'); return; }
  const { data, error } = await admin.sc.rpc('legal_hold_review', { p_hold: id.data, p_by: admin.userId, p_what: parsed.data.what, p_days: parsed.data.days ?? null, p_reason: parsed.data.reason });
  if (error) { refused(res, error); return; }
  if (data !== true) { sendError(res, 'conflict', 'This hold is over.'); return; }
  res.json({ ok: true });
}));

router.post('/admin/legal-holds/:id/copy', asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res); if (!admin) return;
  const id = uuid.safeParse(req.params.id); if (!id.success) { sendError(res, 'invalid_payload', 'id'); return; }
  const done = await copyAgain(admin.sc, id.data); if (!done.ok) { sendError(res, 'conflict', 'This hold is over, or it could not be read.'); return; } res.json({ ok: true, filesMissing: done.missing });
}));
router.post('/admin/legal-holds/:id/read', asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res); if (!admin) return;
  const id = uuid.safeParse(req.params.id), parsed = z.object({ recordId: uuid, purpose: z.string().trim().min(10).max(500), handedTo: z.string().trim().min(3).max(300).optional() }).safeParse(req.body);
  if (!id.success || !parsed.success) { sendError(res, 'invalid_payload', 'Say which record and what for, in at least ten letters.'); return; }
  const { data, error } = await admin.sc.rpc('legal_hold_read', { p_hold: id.data, p_record: parsed.data.recordId, p_by: admin.userId, p_purpose: parsed.data.purpose, p_handed_to: parsed.data.handedTo ?? null });
  if (error) { refused(res, error); return; } if (data === null) { sendError(res, 'not_found', 'There is no such copy, or the hold is over.'); return; }
  res.setHeader('Cache-Control', 'no-store'); res.json({ original: data });
}));

router.get('/admin/market-readiness', asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res); if (!admin) return;
  const what = new Map(REQUIREMENTS.map(each => [each.id, each.what])), features = [];
  for (const feature of FEATURES) {
    const state = await marketFeatureState(admin.sc, feature), { data, error } = await admin.sc.rpc('market_feature_missing', { p_feature: feature });
    // Without an answer everything counts as missing.
    const missing = error || !Array.isArray(data) ? MARKETS.flatMap(market => requirementsOf(feature, market).map(each => ({ requirement_id: each.id, market, confirmed_by: each.by, why: 'unknown' }))) : (data as any[]);
    features.push({ feature, flag: FEATURE_FLAG[feature], state, missing: missing.map(row => ({ id: row.requirement_id, market: row.market, by: row.confirmed_by, why: row.why, what: what.get(row.requirement_id) ?? null })) });
  }
  res.json({ status: features.every(each => each.state === 'on') ? 'ACTIVE' : 'NO-GO', features });
}));
router.get('/admin/retention-plan', asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res); if (!admin) return;
  const state = await marketFeatureState(admin.sc, 'retention'), plan = await planRetention(admin.sc), counts: Record<string, number> = {};
  for (const { table, action } of plan.due) counts[`${table}.${action}`] = (counts[`${table}.${action}`] ?? 0) + 1;
  res.json({ carriedOut: state === 'on', counts, unreadable: plan.unreadable, more: plan.more });
}));

export default router;
