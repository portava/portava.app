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
    void Promise.resolve().then(() => compareEventMenu(shadow, scope(), digest))
      .catch(() => res.req.log?.warn('Master ranking shadow observer unavailable'));
  }
  return res;
}
