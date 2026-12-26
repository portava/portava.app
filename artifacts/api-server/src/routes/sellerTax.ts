/** What tax rules need about a Buddy (records_and_requests.sql). The number is sealed here before it is stored, and no answer ever
 * holds it: whoever files a form opens it on the server.
 *
 *   GET  /me/seller-tax                      which countries have a record, and whether it is verified. Never the number
 *   POST /me/seller-tax                      { market, legalName, taxResidence, taxId? }
 *   POST /admin/seller-tax/:userId/read      { market, use: 'operations'|'tax', purpose }. Written down every time
 *   POST /admin/seller-tax/:userId/step      { market, step: 'verified'|'settled'|'reopened', reference? }
 *
 * Storing needs everything that payments need. Reading and closing work also after a stop. */
import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../lib/asyncHandler.js';
import { requireUser, sendError } from '../lib/http.js';
import { MARKET, MARKETS } from '../lib/markets/markets.js';
import { usFederalForm } from '../lib/markets/sellerTax.js';
import { requireAdmin } from '../lib/requireAdmin.js';
import { getServiceClient } from '../lib/supabase.js';
import { marketFeatureState } from '../services/markets/activation.js';
import { sealTaxNumber } from '../services/markets/taxNumber.js';

const router = Router(), uuid = z.string().uuid(), market = z.enum(MARKETS);
router.get("/me/seller-tax", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res); if (!auth) return; const sc = getServiceClient(); if (!sc) { sendError(res, 'server_not_configured', 'Service client not ready'); return; }
  const available = await marketFeatureState(sc, 'payments') === 'on', { data, error } = await sc.rpc('seller_tax_mine', { p_seller: auth.user.id });
  if (error) { if (!available) { res.json({ available: false, records: [] }); return; } sendError(res, 'db_error', error.message); return; }
  res.setHeader('Cache-Control', 'no-store'); res.json({ available, records: data });
}));
router.post("/me/seller-tax", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res); if (!auth) return;
  const parsed = z.object({ market, legalName: z.string().trim().min(2).max(200), taxResidence: z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/), taxId: z.string().trim().min(4).max(40).optional() }).safeParse(req.body);
  if (!parsed.success) { sendError(res, 'invalid_payload', 'Give your name as in your tax papers, and the country where you pay tax.'); return; }
  const sc = getServiceClient(); if (!sc) { sendError(res, 'server_not_configured', 'Service client not ready'); return; }
  if (await marketFeatureState(sc, 'payments') !== 'on') { sendError(res, 'feature_disabled', 'This is not available yet.'); return; }
  let sealed: string | null = null; try { if (parsed.data.taxId) sealed = sealTaxNumber(parsed.data.taxId, auth.user.id, parsed.data.market); } catch { req.log.error('seller tax: the key is missing or the number is none, so nothing was stored'); sendError(res, 'db_error', 'It could not be stored. Nothing has changed.', { exposeDetail: true }); return; }
  const { error } = await sc.rpc('seller_tax_write', { p_seller: auth.user.id, p_market: parsed.data.market, p_name: parsed.data.legalName, p_residence: parsed.data.taxResidence, p_sealed: sealed });
  if (error) { if (/violates check constraint/.test(String(error.message))) sendError(res, 'conflict', 'That is no name. Do not enter an account or a card number here.'); else sendError(res, 'db_error', 'It could not be stored. Nothing has changed.', { exposeDetail: true }); return; }
  res.status(201).json({ stored: true });
}));
const refused = (res: any, error: any) => { const text = String(error?.message ?? ''); if (text.includes('restricted_not_allowed')) sendError(res, 'forbidden', 'Your name is not on the list for this, or it is about yourself.'); else if (text.includes('seller_tax_settled')) sendError(res, 'conflict', 'The last payment is done. Only a purpose of tax opens it now.'); else sendError(res, 'db_error', 'It was not carried out.', { exposeDetail: true }); };
router.post('/admin/seller-tax/:userId/read', asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res); if (!admin) return;
  const id = uuid.safeParse(req.params.userId), parsed = z.object({ market, use: z.enum(['operations', 'tax']), purpose: z.string().trim().min(10).max(400),
    year: z.object({ filer: z.enum(['platform', 'provider', 'undecided']), how: z.enum(['third_party_network', 'direct_card', 'direct_pay']), grossCents: z.number().int().min(0), transactions: z.number().int().min(0) }).optional() }).safeParse(req.body);
  if (!id.success || !parsed.success) { sendError(res, 'invalid_payload', 'Say for which country and what for, in at least ten letters.'); return; }
  const { data, error } = await admin.sc.rpc('seller_tax_read', { p_seller: id.data, p_market: parsed.data.market, p_by: admin.userId, p_use: parsed.data.use, p_purpose: parsed.data.purpose });
  if (error) { refused(res, error); return; } if (data === null) { sendError(res, 'not_found', 'There is no record.'); return; }
  const { tax_id_sealed, earlier, ...record } = data as any; res.setHeader('Cache-Control', 'no-store');
  // Who files is decided by the contract and by the way the money goes (requirement `us_1099k_filer`). This only applies the threshold.
  const form = parsed.data.market === 'US' && parsed.data.year ? usFederalForm(parsed.data.year) : undefined;
  res.json({ ...record, currency: MARKET[parsed.data.market].currency, ...(parsed.data.use === 'tax' && { has_tax_id: tax_id_sealed !== null, earlier: (earlier as any[]).map(({ tax_id_sealed: sealed, ...before }) => ({ ...before, has_tax_id: sealed !== null })) }), ...(form !== undefined && { form }) });
}));
router.post('/admin/seller-tax/:userId/step', asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res); if (!admin) return;
  const id = uuid.safeParse(req.params.userId), parsed = z.object({ market, step: z.enum(['verified', 'settled', 'reopened']), reference: z.string().trim().max(200).optional() }).safeParse(req.body);
  if (!id.success || !parsed.success) { sendError(res, 'invalid_payload', 'step is verified, settled or reopened'); return; }
  const { data, error } = await admin.sc.rpc('seller_tax_step', { p_seller: id.data, p_market: parsed.data.market, p_by: admin.userId, p_step: parsed.data.step, p_reference: parsed.data.reference ?? null });
  if (error) { refused(res, error); return; } if (data !== true) { sendError(res, 'conflict', 'There is no such record, or this step was taken already.'); return; } res.json({ ok: true });
}));
export default router;
