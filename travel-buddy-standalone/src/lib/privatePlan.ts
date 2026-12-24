/**
 * Who may change a plan of the trip. A private plan is changed, finished and removed by the person who added it, and by
 * nobody else: running the trip gives no right over it, and neither does being shown it. The server refuses such a change
 * whatever a screen does; this is so that no screen offers it.
 *
 * One exception: when the person who added a private plan has left the trip, its owner may finish it or take it out. What the
 * plan says stays its maker's, so there is still nothing to edit. Only the server knows who is on the trip, and it says of
 * somebody else's private plan whether this person may change it (`mayChange`). An older server does not. Then it goes by
 * what else the server says of the plan, never by its title, and the exception is left out.
 */
import { isLayoverPlanSource } from './layoverPlanSource.ts';

type PlanRow = { creatorId: string; sourceType: string; locationIsPrivate?: boolean; locationWithheld?: boolean; privacyScope?: string | null; mayChange?: boolean };
type Viewer = { id: string; isOwner: boolean; canEdit: boolean };

/** The scopes that let the trip's crew see a plan, as the server has them (CREW_VISIBLE_PRIVACY_SCOPES). Any other is its maker's. */
const FOR_THE_CREW: readonly string[] = ['crew', 'trip', 'friends_nearby', 'public'];

/**
 * Private by its place, by who may see it, or because it is withheld from this viewer. A layover always is: it is its
 * traveller's alone, also when the whole trip can see it. A scope the server did not send or did not read decides nothing.
 */
function isPrivate(item: PlanRow): boolean {
  return item.locationIsPrivate === true || item.locationWithheld === true || isLayoverPlanSource(item.sourceType) || (typeof item.privacyScope === 'string' && !FOR_THE_CREW.includes(item.privacyScope));
}

/** Whether the viewer may edit what this plan says, its day and its hour too. */
export function mayEditPlanItem(item: PlanRow, viewer: Viewer): boolean {
  return viewer.canEdit && typeof item.mayChange !== 'boolean' && (item.creatorId === viewer.id || (viewer.isOwner && !isPrivate(item)));
}

/** Whether the viewer may give this plan another status, or remove it. Its place in the list is not part of that. */
export function mayChangePlanItem(item: PlanRow, viewer: Viewer): boolean {
  return typeof item.mayChange === 'boolean' ? viewer.canEdit && item.mayChange : mayEditPlanItem(item, viewer);
}
