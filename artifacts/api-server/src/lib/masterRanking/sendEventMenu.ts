import { createHash } from 'node:crypto';
import type { Response } from 'express';
import { compareEventMenu, type MasterRankingShadow, type SurfaceRead } from './shadow.js';

/** Express serializes the public body once, applying the app's JSON settings.
 * Capture that serialized string for this response only, before compression.
 * A HEAD or conditional 304 response carries no event menu. */
export function sendEventMenu(
  res: Response, body: object, shadow: MasterRankingShadow | undefined, scope: () => SurfaceRead,
) {
  if (!shadow || res.req.method === 'HEAD') return res.json(body);
  const send = res.send;
  let serialized: string | undefined;
  res.send = function (payload) {
    if (typeof payload === 'string') serialized = payload;
    return send.call(this, payload);
  };
  try {
    res.json(body);
  } finally {
    res.send = send;
  }
  if (serialized !== undefined && res.statusCode === 200) {
    const digest = createHash('sha256').update(serialized, 'utf8').digest('hex');
    const responseId = 'evidenceResponse' in body && typeof body.evidenceResponse === 'string'
      ? body.evidenceResponse : undefined;
    let read: SurfaceRead;
    try {
      read = { ...scope(), responseId };
    } catch {
      res.req.log?.warn('Master ranking shadow scope unavailable');
      return res;
    }
    const completion = Promise.resolve().then(() => compareEventMenu(shadow, read, digest))
      .catch(() => { res.req.log?.warn('Master ranking shadow observer unavailable'); });
    if (responseId) shadow.trackResponse?.(responseId, completion, read);
  }
  return res;
}
