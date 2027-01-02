/** GET /admin/deletion-requests/:id/reconciliation — what the stored evidence says
 * about one deletion request. `:id` is the deletion request id, not the person's.
 * Read-only: it grants no authority, calls no provider and erases nothing.
 *
 * GET  /admin/deletion-receipts            finished deletions somebody has to look at
 * POST /admin/deletion-receipts/:id/close  somebody has looked. It erases nothing. */
import { Router } from 'express';
import { z } from 'zod';
import { accessReason, logAdminAccess } from '../lib/adminAudit.js';
import { asyncHandler } from '../lib/asyncHandler.js';
import { sendError } from '../lib/http.js';
import { requireAdmin } from '../lib/requireAdmin.js';
import { readDeletionReconciliation } from '../services/accountDeletion/DeletionReconciliation.js';
import { closeReceipt, openReceipts } from '../services/accountDeletion/openReceipts.js';

const router = Router();
const selection = z.object({ id: z.string().uuid(), generation: z.string().uuid().optional() });

router.get('/admin/deletion-requests/:id/reconciliation', asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res); if (!admin) return;
  res.setHeader('Cache-Control', 'private, no-store');
  const selected = selection.safeParse({ id: req.params.id, generation: req.query.generation });
  if (!selected.success) { sendError(res, 'invalid_payload', 'Select a deletion request.'); return; }
  const result = await readDeletionReconciliation(admin.sc, selected.data.id, selected.data.generation);
  if (result.kind === 'not_found') { sendError(res, 'not_found', 'That deletion request was not found.'); return; }
  if (result.kind === 'moved_on') { sendError(res, 'conflict', 'That request has a newer deletion cycle. Refresh the list.'); return; }
  if (result.kind === 'changing') { sendError(res, 'conflict', 'The request changed while it was being read. Try again.'); return; }
  if (result.kind === 'unavailable') { sendError(res, 'degraded_unavailable', 'The deletion evidence could not be read. Nothing was changed.'); return; }
  void logAdminAccess(admin.sc, admin.userId, 'profile', selected.data.id, 'view', accessReason(req));
  res.json(result.report);
}));

router.get('/admin/deletion-receipts', asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res); if (!admin) return;
  res.setHeader('Cache-Control', 'private, no-store');
  const open = await openReceipts(admin.sc, 100);
  if (!open) { sendError(res, 'degraded_unavailable', 'The finished deletions could not be read. Nothing was changed.'); return; }
  void logAdminAccess(admin.sc, admin.userId, 'profile', 'list', 'view', accessReason(req));
  res.json({ receipts: open.receipts, more: open.more });
}));

const closing = z.object({ id: z.string().uuid(), generation: z.string().uuid(), reason: z.string().trim().min(3).max(1000), files: z.number().int().min(0) });
router.post('/admin/deletion-receipts/:id/close', asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res); if (!admin) return;
  const body = closing.safeParse({ ...req.body, id: req.params.id });
  if (!body.success) { sendError(res, 'invalid_payload', 'Select the finished deletion and enter what was checked.'); return; }
  const result = await closeReceipt(admin.sc, body.data.id, { actorId: admin.userId, generation: body.data.generation, reason: body.data.reason, files: body.data.files });
  if (result.kind === 'refused') { sendError(res, 'conflict', result.message); return; }
  if (result.kind === 'unavailable') { sendError(res, 'degraded_unavailable', 'The kept file names could not be read. Nothing was changed.'); return; }
  if (result.kind === 'unconfirmed') { sendError(res, 'db_error', 'Closing could not be confirmed. Refresh the list before trying again.'); return; }
  res.json({ ok: true, closed: true, alreadyClosed: result.alreadyClosed, deletionRequestId: body.data.id, generation: body.data.generation });
}));

export default router;
