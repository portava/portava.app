import type { MessagingOwnerRequest } from './messagingOwnerRequest.ts';

// Only measurements in flight live here. The server owns accepted receipts.
export const discoveryViewKey = (item: string, recommendation: string) =>
  JSON.stringify(['discovery', recommendation, item]);
export const isLivePulseSession = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value);
export const livePulseViewKey = (item: string, recommendation: string, session: string) =>
  JSON.stringify(['live_pulse', session, recommendation, item]);
type PendingView = { owner: MessagingOwnerRequest; request: Promise<boolean>; awaitingAction?: boolean };
const pendingViews = new Map<string, PendingView>();

export function pendingFor(key: string, owner: MessagingOwnerRequest, purpose?: 'confirmed-action') {
  const entry = pendingViews.get(key);
  if (!entry || entry.owner.ownerId !== owner.ownerId || entry.owner.sessionId !== owner.sessionId
      || !owner.isCurrent() || !entry.owner.isCurrent()) return;
  if (purpose === 'confirmed-action') entry.awaitingAction = true;
  return entry.request;
}

// A successful action refreshes the rail. Let only the observation that
// action already joined finish under its original sign-in and deadline.
export function retireLivePulseView(key: string, owner: MessagingOwnerRequest) {
  const entry = pendingViews.get(key);
  if (entry?.owner !== owner || !entry.awaitingAction) return owner.invalidate();
  const retire = () => owner.invalidate();
  void entry.request.then(retire, retire);
}

export function publishView(key: string, owner: MessagingOwnerRequest, send: () => Promise<boolean>) {
  const existing = pendingFor(key, owner);
  if (existing) return existing;
  const request = send().finally(() => {
    // The previous session can settle after a fresh view reused this item key.
    if (pendingViews.get(key)?.request === request) pendingViews.delete(key);
  });
  pendingViews.set(key, { owner, request });
  return request;
}
