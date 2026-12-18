// messagingOwnerToken: the same acceptance rule as src/services/messagingOwnerRequest.ts:92 (owner current,
// token's user and session equal the captured ones, else invalidate). Also the lab's "before dispatch"
// barrier: every API request asks for its token first, so holding here means no byte has left the device.
import { post } from './bridge.ts';
import { session } from './session-state.ts';
export type { MessagingOwnerRequest } from '../../../../../src/services/observedOwnerSnapshot.ts';
let barrier: { id: string; remaining: number } | null = null;
export function armPreDispatch(id: string, skip = 0) { barrier = { id, remaining: skip }; }
export async function messagingOwnerToken(request: { ownerId: string; sessionId: string; isCurrent(): boolean; invalidate(): void }): Promise<string | null> {
  if (barrier) {
    if (barrier.remaining-- <= 0) { const id = barrier.id; barrier = null; post({ type: 'barrier', id, where: 'before-dispatch' }); await new Promise(() => {}); }
  }
  if (!request.isCurrent()) return null;
  const s = session();
  if (request.isCurrent() && s && s.userId === request.ownerId && s.sessionId === request.sessionId) return s.token;
  request.invalidate();
  return null;
}
