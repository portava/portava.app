import type { MessagingOwnerRequest } from './messagingOwnerRequest.ts';

// A fast tap can reach the server before its card's measured impression does.
// The server credits a Discovery outcome only on an exposure it recorded as
// seen (rank_events.first_visible_at), so an outcome for a stamp waits for that
// stamp's visible report when one is already in flight for the same login. It
// never invents one: the same rule eventMenuEvidence.postAttributedEvent applies
// to event menus. The wait is bounded by the report's own transport deadline.
type Pending = { owner: MessagingOwnerRequest; request: Promise<unknown> };
const pending = new Map<string, Pending>();
const keyOf = (surface: string, stamp: string) => JSON.stringify([surface, stamp]);

/** Remember a visible report while it is in flight; hand the request back unchanged. */
export function trackVisibleReport<T>(surface: string, stamp: string, owner: MessagingOwnerRequest, request: Promise<T>): Promise<T> {
  const key = keyOf(surface, stamp);
  pending.set(key, { owner, request });
  const settle = () => { if (pending.get(key)?.request === request) pending.delete(key); };
  request.then(settle, settle);
  return request;
}

/** Resolve once this login's in-flight visible report for the stamp settles (at once when there is none). */
export async function visibleReportSettled(surface: string, stamp: string | null | undefined, owner: MessagingOwnerRequest): Promise<void> {
  if (!stamp) return;
  const entry = pending.get(keyOf(surface, stamp));
  if (!entry || entry.owner.ownerId !== owner.ownerId || entry.owner.sessionId !== owner.sessionId) return;
  await entry.request.catch(() => undefined);
}
