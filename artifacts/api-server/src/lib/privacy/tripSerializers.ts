/**
 * Trip serializers — one function per authorization tier.
 *
 * toPrivateTripPreview — for non-members who can see a trip exists (e.g.
 *   public trips or "buddies"-visibility trips for mutual followers).
 *   Never exposes exact dates, accommodation, route, member list, budget,
 *   documents, itinerary, or invite codes.
 *
 * toAuthorizedTripView — for the owner, an accepted member, or an admin.
 *   Returns all trip fields.
 */

import { tripStatusAtRead } from "../../domain/trips/invariants/tripStatus.js";
import type { PrivateTripPreview, AuthorizedTripView, VisitorTripView } from "./dtos.js";
import {
  PRIVATE_TRIP_COVER_PLACEHOLDER,
} from "./coverPlaceholders.js";

/**
 * Stripped trip shape for non-member viewers.
 * Pending join requests grant NO additional access.
 *
 * When the owner has set show_header_publicly = false on a private trip the
 * cover URL is replaced with the generic branded placeholder so sensitive
 * images (tickets, hotel details, exact meeting points) are not leaked to
 * non-members.
 *
 * @param t                   Raw trips DB row
 * @param myJoinRequestStatus Viewer's pending join-request status, or null
 * @param opts.withholdFutureDates
 *   The §6.3 absence guard's decision (lib/privacy/absenceDisclosure.ts): true
 *   means the trip has not begun and the guard is on, so BOTH dates are null
 *   whatever show_exact_dates says, and `datesWithheld: "future_absence"`
 *   says so. The serializer does not decide this — it has no clock and no
 *   flag — it only renders the decision.
 */
export function toPrivateTripPreview(
  t: any,
  myJoinRequestStatus: string | null = null,
  opts: { withholdFutureDates?: boolean } = {},
): PrivateTripPreview {
  const showHeaderPublicly = Boolean(t.show_header_publicly);
  const withholdFutureDates = opts.withholdFutureDates === true;

  const preview: PrivateTripPreview = {
    id: t.id as string,
    title: t.title as string,
    // Destination city respects the host's show_destination_city toggle.
    destinationCity:
      t.show_destination_city !== false
        ? ((t.destination_city as string | null) ?? null)
        : null,
    destinationCountry: (t.destination_country as string | null) ?? null,
    status: tripStatusAtRead(t),
    visibility: t.visibility as string,
    // Respect show_header_publicly: replace the cover with a generic placeholder
    // when the owner has opted out of showing it to non-members.
    coverUrl: showHeaderPublicly
      ? ((t.cover_url as string | null) ?? null)
      : PRIVATE_TRIP_COVER_PLACEHOLDER,
    tripType: (t.trip_type as string) ?? "leisure",
    openToMeet: Boolean(t.open_to_meet),
    isPrivate: true,
    createdAt: t.created_at as string,
    updatedAt: t.updated_at as string,
    // Exact dates respect the host's show_exact_dates toggle — and, first, the
    // §6.3 absence guard: a trip that has not begun carries no dates at all.
    startDate:
      !withholdFutureDates && t.show_exact_dates !== false
        ? ((t.start_date as string | null) ?? null)
        : null,
    endDate:
      !withholdFutureDates && t.show_exact_dates !== false
        ? ((t.end_date as string | null) ?? null)
        : null,
    myJoinRequestStatus,
    showHeaderPublicly,
  };
  if (withholdFutureDates) preview.datesWithheld = "future_absence";

  // Coordinates only when the host has opted-in to sharing the precise location.
  if (t.precise_location_visible === true) {
    preview.destinationLat = (t.destination_lat as number | null) ?? null;
    preview.destinationLng = (t.destination_lng as number | null) ?? null;
  }

  return preview;
}

/**
 * Full trip shape for authorized viewers (owner, accepted member, admin).
 * All fields — including exact dates, notes, and privacy settings — are
 * included because the viewer has already passed authorization.
 */
export function toAuthorizedTripView(t: any): AuthorizedTripView {
  return toAuthorizedTripViewAt(t, new Date());
}

export function toAuthorizedTripViewAt(t: any, now: Date): AuthorizedTripView {
  return {
    id: t.id as string,
    ownerId: t.owner_id as string,
    title: t.title as string,
    destinationCity: (t.destination_city as string | null) ?? null,
    destinationCountry: (t.destination_country as string | null) ?? null,
    destinationLat: (t.destination_lat as number | null) ?? null,
    destinationLng: (t.destination_lng as number | null) ?? null,
    destinationPlaceId: (t.destination_place_id as string | null) ?? null,
    neighborhoods: (t.neighborhoods as string[]) ?? [],
    startDate: (t.start_date as string | null) ?? null,
    endDate: (t.end_date as string | null) ?? null,
    status: tripStatusAtRead(t, now),
    visibility: t.visibility as string,
    tripType: (t.trip_type as string) ?? "leisure",
    timezone: (t.timezone as string | null) ?? null,
    travelStyle: (t.travel_style as string | null) ?? null,
    openToMeet: Boolean(t.open_to_meet),
    coverUrl: (t.cover_url as string | null) ?? null,
    coverMediaType: (t.cover_media_type as 'image' | 'video' | null) ?? null,
    progress: (t.progress as number) ?? 0,
    planEditPermission:
      (t.plan_edit_permission as string) ?? "all_members",
    tripNotes: (t.trip_notes as string | null) ?? null,
    showOnProfile: t.show_on_profile !== false,
    showInDiscovery: Boolean(t.show_in_discovery),
    allowFriendSuggestions: t.allow_friend_suggestions !== false,
    allowTripCrewInvites: t.allow_trip_crew_invites !== false,
    allowJoinRequests: Boolean(t.allow_join_requests),
    showExactDates: t.show_exact_dates !== false,
    showDestinationCity: t.show_destination_city !== false,
    delayedPostingDefault: Boolean(t.delayed_posting_default),
    preciseLocationVisible: Boolean(t.precise_location_visible),
    showHeaderPublicly: Boolean(t.show_header_publicly),
    createdAt: t.created_at as string,
    updatedAt: t.updated_at as string,
  };
}

/**
 * A trip that is open to this visitor (public, or buddies with a mutual
 * follow), as GET /trips/:tripId answers it. An allowlist: the preview above
 * plus the cover's kind, whether requests to join are open, and who organises
 * it. Never notes, areas, members, route, progress or the host's other switches.
 *
 * `visitorView` is the marker for apps that can show an open trip. `isPrivate`
 * stays true beside it only for the apps installed before: with any other value
 * they say "Trip not found". Do not read it as "this trip is private".
 */
export function toVisitorTripView(
  t: any,
  myJoinRequestStatus: string | null,
  opts: { withholdFutureDates: boolean; host: { id: string; handle: string | null; name: string | null } | null },
): VisitorTripView {
  const { destinationLat, destinationLng, ...preview } = toPrivateTripPreview(t, myJoinRequestStatus, opts);
  const cityShown = t.show_destination_city !== false;
  return {
    ...preview,
    visitorView: true,
    // The stand-in picture says "private trip"; an open trip has no picture instead.
    coverUrl: preview.showHeaderPublicly ? preview.coverUrl : null,
    coverMediaType: preview.showHeaderPublicly ? ((t.cover_media_type as "image" | "video" | null) ?? null) : null,
    // A point on the map would give away a city that the host hides.
    ...(cityShown && destinationLat !== undefined ? { destinationLat, destinationLng } : {}),
    allowJoinRequests: Boolean(t.allow_join_requests),
    ownerId: opts.host?.id ?? null,
    ownerHandle: opts.host?.handle ?? null,
    ownerDisplayName: opts.host?.name ?? null,
  };
}
