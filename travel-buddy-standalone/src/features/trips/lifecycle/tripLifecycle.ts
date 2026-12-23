/**
 * TRIP-F23 — cancel, complete, archive and delete a trip, and the §3.1
 * lifecycle read (WP-10).
 *
 * Every one of these writes is the kernel's: the routes issue CANCEL_TRIP,
 * COMPLETE_TRIP and ARCHIVE_TRIP (DELETE is ARCHIVE_TRIP with
 * `soft_delete: true`) through `trip_kernel_execute` when
 * `trip_kernel_enabled` is on, with a flag-off twin otherwise
 * (routes/trips-expansion.ts, "Lifecycle routes"). This client sends the
 * intent and its Idempotency-Key; it never writes `trips.status` itself, and
 * it no longer reaches COMPLETE through a PATCH of the status field — POST
 * /complete is the route that also runs the §20.2 closeout.
 *
 * WHICH ACTIONS ARE OFFERED is the status registry's arrows
 * (lib/stateMachines/registry.ts TRIPS_STATUS), narrowed by product sense:
 * a completed trip is archived, not cancelled, although the registry would
 * allow it. The kernel re-checks every arrow; a refusal is shown by name.
 */
import { readTripJson, sendTripWrite, type ApiRead, type ApiWrite } from '../shared/tripApi.ts';

export type LifecycleAction = 'cancel' | 'complete' | 'archive' | 'delete' | 'leave';

const OPEN_STATUSES = new Set(['draft', 'planning', 'upcoming', 'active']);

/** The actions the owner may take from `storedStatus`, in display order. Anybody else may at most leave, when the server says so. */
export function lifecycleActions(storedStatus: string | null | undefined, isOwner: boolean, canLeave = false): LifecycleAction[] {
  if (!isOwner) return canLeave ? ['leave'] : [];
  const s = storedStatus ?? 'planning';
  if (s === 'archived') return [];
  if (OPEN_STATUSES.has(s)) return ['cancel', 'complete', 'archive', 'delete'];
  return ['archive', 'delete'];
}

export const ACTION_COPY: Record<LifecycleAction, { label: string; confirmTitle: string; confirmBody: string; done: string }> = {
  cancel: {
    label: 'Cancel trip',
    confirmTitle: 'Cancel this trip?',
    confirmBody: 'The crew is told the trip is cancelled. Anyone still sharing their location with the crew stops sharing. You can still archive it later.',
    done: 'Trip cancelled',
  },
  complete: {
    label: 'Mark trip as complete',
    confirmTitle: 'Mark trip as complete?',
    confirmBody: 'Completing the trip runs its closeout: plans are reconciled and memory candidates are prepared. Anyone still sharing their location with the crew stops sharing.',
    done: 'Trip completed',
  },
  archive: {
    label: 'Archive trip',
    confirmTitle: 'Archive this trip?',
    confirmBody: 'Archived trips leave your active lists. Anyone still sharing their location with the crew stops sharing. Archiving cannot be undone from the app.',
    done: 'Trip archived',
  },
  delete: {
    label: 'Delete trip',
    confirmTitle: 'Delete this trip?',
    confirmBody: 'The trip is removed from your lists (it is archived, so its history is kept). Anyone still sharing their location with the crew stops sharing. This cannot be undone from the app.',
    done: 'Trip deleted',
  },
  leave: {
    label: 'Leave trip',
    confirmTitle: 'Leave this trip?',
    confirmBody: "You will no longer see this trip's plan or chat, and the crew will no longer see your location. Bookings and payments you made are not cancelled or refunded. The organizer can invite you again.",
    done: 'You left the trip',
  },
};

export function runLifecycleAction(tripId: string, action: LifecycleAction, idempotencyKey: string): Promise<ApiWrite<unknown>> {
  if (action === 'delete') return sendTripWrite('DELETE', `/api/trips/${tripId}`, undefined, { idempotencyKey });
  return sendTripWrite('POST', `/api/trips/${tripId}/${action}`, undefined, { idempotencyKey });
}

/** Whether this person is on the trip now, and may leave it. The app cannot read a membership's status itself. */
export function readTripPlace(tripId: string): Promise<ApiRead<{ member: boolean; canLeave: boolean }>> {
  return readTripJson(`/api/trips/${tripId}/leave`, (b) => typeof b?.member === 'boolean' && typeof b?.canLeave === 'boolean');
}

export interface TripLifecycleRead {
  tripId: string;
  lifecycle: string;
  reason: string | null;
  unread: string[];
  storedStatus: string | null;
}

export function fetchTripLifecycle(tripId: string): Promise<ApiRead<TripLifecycleRead>> {
  return readTripJson<TripLifecycleRead>(
    `/api/trips/${tripId}/lifecycle`,
    (b) => typeof b?.lifecycle === 'string' && Array.isArray(b?.unread),
  );
}

/** "Planning", with the unread facts counted when there are any. */
export function lifecycleLabel(l: TripLifecycleRead): string {
  const words = l.lifecycle.toLowerCase().replace(/_/g, ' ');
  const head = words.charAt(0).toUpperCase() + words.slice(1);
  if (l.unread.length === 0) return head;
  return `${head} — ${l.unread.length} fact${l.unread.length === 1 ? '' : 's'} could not be read`;
}
