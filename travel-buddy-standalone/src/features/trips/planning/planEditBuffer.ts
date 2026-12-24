import type { TripPlanItem, TripPlanLockType } from '../../../types/models.ts';

// Owned by one mounted trip read scope. Never persisted or shared across viewers.
export type PlanEditDraft = Pick<TripPlanItem, 'id' | 'tripId' | 'updatedAt' | 'title' | 'category' | 'status'> & {
  viewer: string;
  dayDate: Date | null;
  startsAt: Date | null;
  locationName: string;
  lockType: TripPlanLockType;
  notes: string;
  /** What the server said about its time (planTimeKey): that can change while updatedAt stays, and the hour typed would mean another one. */
  time: string;
};
export type PlanEditBuffer = { current: PlanEditDraft | null };
