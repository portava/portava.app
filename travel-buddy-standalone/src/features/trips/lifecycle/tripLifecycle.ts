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
import { readTripJson, sendTripWrite, type ApiRead, type ApiWrite } from '../shared/tripApi.ts'; import { codeLabel, tr } from '../../../i18n/index.ts';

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
    label: tr('itinerary.cancelTrip'),
    confirmTitle: tr('itinerary.cancelThisTrip'),
    confirmBody: tr('itinerary.theCrewToldTripCancelledAnyoneStill'),
    done: tr('itinerary.tripCancelled'),
  },
  complete: {
    label: tr('itinerary.markTripAsComplete'),
    confirmTitle: tr('itinerary.markTripAsComplete2'),
    confirmBody: tr('itinerary.completingTripRunsCloseoutPlansReconciled'),
    done: tr('itinerary.tripCompleted'),
  },
  archive: {
    label: tr('itinerary.archiveTrip'),
    confirmTitle: tr('itinerary.archiveThisTrip'),
    confirmBody: tr('itinerary.archivedTripsLeaveActiveListsAnyone'),
    done: tr('itinerary.tripArchived'),
  },
  delete: {
    label: tr('itinerary.deleteTrip'),
    confirmTitle: tr('itinerary.deleteThisTrip'),
    confirmBody: tr('itinerary.theTripRemovedFromListsArchivedSo'),
    done: tr('itinerary.tripDeleted'),
  },
  leave: {
    label: tr('itinerary.leaveTrip'),
    confirmTitle: tr('itinerary.leaveThisTrip'),
    confirmBody: tr('itinerary.youWillNoLongerSeeTripsPlan'),
    done: tr('itinerary.youLeftTheTrip'),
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
  // One this version does not know is shown in its own words.
  const head = LIFECYCLE_LABEL[l.lifecycle] ?? codeLabel(l.lifecycle.toLowerCase());
  if (l.unread.length === 0) return head;
  return tr('itinerary.factsCouldNotRead', { count: l.unread.length, head });
}

/** The states of the server's TripLifecycle.ts. */
const LIFECYCLE_LABEL: Record<string, string> = {
  IDEA: tr('itinerary.lifeIdea'), PLANNING: tr('itinerary.lifePlanning'), BOOKED: tr('itinerary.lifeBooked'), PRE_DEPARTURE: tr('itinerary.lifePreDeparture'),
  TRAVELING: tr('itinerary.lifeTraveling'), IN_DESTINATION: tr('itinerary.lifeInDestination'), RETURNING: tr('itinerary.lifeReturning'),
  COMPLETED: tr('itinerary.lifeCompleted'), MEMORY: tr('itinerary.lifeMemory'), DISRUPTED: tr('itinerary.lifeDisrupted'),
  CANCELLED: tr('itinerary.lifeCancelled'), ABANDONED: tr('itinerary.lifeAbandoned'), ARCHIVED: tr('itinerary.lifeArchived'),
};
