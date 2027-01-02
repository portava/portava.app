import type { Request, Response } from 'express';
import { sessionIdFromAccessToken } from '../deviceSessionGate.js';
import { getServiceClient } from '../supabase.js';
import type { MasterRankingShadow } from './shadow.js';

type Detail = { kind: 'place' | 'trail'; item: string; version: string }
  | { kind: 'roam'; item: string; checkpoint: number };

/** Only an authorized foreground detail response can turn a shortlisted visit into a selection. */
export function observeNativeDetail(req: Request, res: Response, viewer: string, detail: Detail) {
  const host: MasterRankingShadow | undefined = req.app.locals.masterRankingShadow;
  if (host?.catalog !== 'discovery' || !host.reviewSelection || req.method !== 'GET' || req.query.planningOpen !== '1') return;
  const device = sessionIdFromAccessToken(req.headers.authorization?.slice(7).trim());
  if (!device) return;
  res.once('finish', () => {
    if (res.statusCode !== 200) return;
    void claim().catch(() => req.log?.warn('Native Trips shadow review unavailable'));
  });

  const claim = async () => {
    await host.pendingForDevice?.(viewer, device);
    const db = getServiceClient();
    if (!db) return;
    const { data: response, error } = await db.rpc('claim_native_trips_detail', {
      v: viewer, d: device, k: detail.kind, i: detail.item,
      version: 'version' in detail ? detail.version : null,
      checkpoint: 'checkpoint' in detail ? detail.checkpoint : null, at_s: host.nowSeconds(),
    });
    if (error) throw new Error('Native detail owner unavailable');
    if (typeof response !== 'string') return;
    const result = await host.reviewSelection!({ viewer, device, response, item: detail.item });
    req.log?.info({ mode: 'SHADOW', served: false, kind: detail.kind,
      outcome: 'status' in result ? result.status : result.error }, 'Native Trips proposal review');
  };
}
