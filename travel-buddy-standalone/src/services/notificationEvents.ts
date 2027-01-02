import type { MessagingOwnerRequest } from './messagingOwnerRequest.ts';

/**
 * In-app notification event bus.
 *
 * The SSE notification stream (useNotificationStream) emits every parsed
 * `notification.created` payload here so interested surfaces (e.g. the
 * Compass Live card) can react in the moment instead of waiting for their
 * next poll tick. Purely in-process; no network, no persistence.
 */

export interface NotificationCreatedEvent {
  id?: string;
  userId?: string;
  expiresAt?: string | null;
  category?: string;
  eventType?: string;
  title?: string;
  body?: string;
  actionUrl?: string | null;
  createdAt?: string;
}

type Listener = (event: NotificationCreatedEvent) => void;

const listeners = new Set<Listener>();

/** Subscribe to notification.created events. Returns an unsubscribe fn. */
export function subscribeNotificationEvents(listener: Listener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Emit a notification.created event to all subscribers (errors swallowed). */
export function emitNotificationEvent(event: NotificationCreatedEvent): void {
  for (const listener of Array.from(listeners)) {
    try { listener(event); } catch { /* listener errors must not break the stream */ }
  }
}

// Separate invalidations so readers such as Compass never treat a dismissal as a new alert.
type Change = { kind: 'read' | 'dismiss' | 'refresh'; id?: string };
const changes = new Set<(change: Change) => void>();
export function subscribeNotificationChanges(fn: (change: Change) => void) {
  changes.add(fn);
  return () => { changes.delete(fn); };
}
export function notifyInboxChange(change: Change) {
  for (const fn of [...changes]) fn(change);
}

const listenersForAccess = new Set<() => void>();
let access: { denied: MessagingOwnerRequest | null } = { denied: null };
export const notificationAccess = () => access;
export function subscribeNotificationAccess(fn: () => void) {
  listenersForAccess.add(fn);
  return () => { listenersForAccess.delete(fn); };
}
function changeAccess(denied: MessagingOwnerRequest | null) {
  access = { denied };
  for (const fn of [...listenersForAccess]) fn();
}
export function denyNotifications(owner: MessagingOwnerRequest) {
  if (owner.isCurrent() && !access.denied?.isCurrent()) changeAccess(owner);
}
export function resumeNotifications() {
  if (access.denied) changeAccess(null);
}
