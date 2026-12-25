/**
 * NotificationTemplateService
 *
 * Single source of truth for all notification templates.
 * 13 categories · ~80 event types.
 *
 * Each template declares:
 *   - category: one of the 13 feature categories
 *   - defaultPriority: urgent | important | normal | low
 *   - defaultChannels: which channels to use by default
 *   - title/body: formatter functions that accept typed params and the reader's language; every text is in src/i18n/catalogs
 */

export type NotificationCategory =
  | 'plans' | 'trips' | 'telegraph' | 'safe_return' | 'location' | 'trip_crew'
  | 'compass' | 'pulse' | 'passport' | 'hidden_gems' | 'trust' | 'airport' | 'admin'
  | 'rent_buddy';

export type NotificationPriority = 'urgent' | 'important' | 'normal' | 'low';

export type NotificationChannel = 'in_app' | 'push' | 'email' | 'sms' | 'telegraph';

export interface NotificationTemplate {
  eventType: string;
  category: NotificationCategory;
  defaultPriority: NotificationPriority;
  defaultChannels: NotificationChannel[];
  title: (params: Record<string, string>, locale?: ServerLocale) => string;
  body: (params: Record<string, string>, locale?: ServerLocale) => string;
  actionUrl?: (params: Record<string, string>) => string;
}

const tpl = (t: WrittenTemplate): NotificationTemplate => ({ ...t, title: (params, l = SOURCE_LOCALE) => t.title(params, l), body: (params, l = SOURCE_LOCALE) => t.body(params, l) });

/**
 * The Find Your Circle screen for one trip or event. The app has no
 * /circle/:type/:id screen (only /circle, /circle-presence and
 * /circle-context-settings), so the old `/circle/${contextType}/${contextId}`
 * opened "This screen doesn't exist." for every circle notification, the
 * urgent safety alert included. circle-presence reads both as query params.
 */
export function circlePresenceUrl({ contextType, contextId }: Record<string, string | undefined>): string {
  if (!contextType || !contextId) return '/circle';
  return `/circle-presence?contextType=${encodeURIComponent(contextType)}&contextId=${encodeURIComponent(contextId)}`;
}

export const TEMPLATES: NotificationTemplate[] = [
  // ── Plans ──────────────────────────────────────────────────────────────────
  tpl({
    eventType: 'plan.item_added',
    category: 'plans',
    defaultPriority: 'normal',
    defaultChannels: ['in_app', 'push'],
    title: ({ actor }, l) => tr(l, 'notifications.planItemAddedTitle', { actor: who(actor, l) }),
    body: ({ location, tripTitle: trip }, l) => tr(l, oneOf(location, trip, 'notifications.planItemAddedBody', 'notifications.planItemAddedBodyAt', 'notifications.planItemAddedBodyFor', 'notifications.planItemAddedBodyAtFor'), { location, trip }),
    actionUrl: ({ tripId }) => `/trip/${tripId}`,
  }),
  tpl({
    eventType: 'plan.item_updated',
    category: 'plans',
    defaultPriority: 'normal',
    defaultChannels: ['in_app'],
    title: ({ actor }, l) => tr(l, 'notifications.planItemUpdatedTitle', { actor: who(actor, l) }),
    body: ({ location, tripTitle: trip }, l) => tr(l, oneOf(location, trip, 'notifications.planItemUpdatedBody', 'notifications.planItemUpdatedBodyAt', 'notifications.planItemUpdatedBodyIn', 'notifications.planItemUpdatedBodyAtIn'), { location, trip }),
    actionUrl: ({ tripId }) => `/trip/${tripId}`,
  }),
  tpl({
    eventType: 'plan.item_removed',
    category: 'plans',
    defaultPriority: 'normal',
    defaultChannels: ['in_app'],
    title: ({ actor }, l) => tr(l, 'notifications.planItemRemovedTitle', { actor: who(actor, l) }),
    body: ({ location, tripTitle: trip }, l) => tr(l, trip ? 'notifications.planItemRemovedBodyFrom' : 'notifications.planItemRemovedBody', { location: location || tr(l, 'notifications.aStopFirst'), trip }),
    actionUrl: ({ tripId }) => `/trip/${tripId}`,
  }),
  tpl({
    eventType: 'plan.approval_requested',
    category: 'plans',
    defaultPriority: 'important',
    defaultChannels: ['in_app', 'push'],
    title: ({ actor }, l) => tr(l, 'notifications.planApprovalRequestedTitle', { actor: who(actor, l) }),
    body: ({ tripTitle: trip }, l) => tr(l, trip ? 'notifications.planApprovalRequestedBodyIn' : 'notifications.planApprovalRequestedBody', { trip }),
    actionUrl: ({ tripId }) => `/trip/${tripId}`,
  }),
  tpl({
    eventType: 'plan.approved',
    category: 'plans',
    defaultPriority: 'normal',
    defaultChannels: ['in_app', 'push'],
    title: (_, l) => tr(l, 'notifications.planApprovedTitle'),
    body: ({ location, actor }, l) => tr(l, location ? 'notifications.planApprovedBodyNamed' : 'notifications.planApprovedBody', { actor: who(actor, l), location }),
    actionUrl: ({ tripId }) => `/trip/${tripId}`,
  }),
  tpl({
    eventType: 'plan.permission_changed',
    category: 'plans',
    defaultPriority: 'normal',
    defaultChannels: ['in_app'],
    title: (_, l) => tr(l, 'notifications.planPermissionChangedTitle'),
    body: ({ tripTitle, permission }, l) => tr(l, 'notifications.planPermissionChangedBody', { trip: tripTitle || tr(l, 'notifications.yourTripFirst'), permission: permission || tr(l, 'notifications.restricted') }),
    actionUrl: ({ tripId }) => `/trip/${tripId}`,
  }),
  tpl({
    eventType: 'plan.checkin',
    category: 'plans',
    defaultPriority: 'normal',
    defaultChannels: ['in_app', 'push'],
    title: ({ actor }, l) => tr(l, 'notifications.planCheckinTitle', { actor: who(actor, l) }),
    body: ({ actor, location, tripTitle: trip }, l) => tr(l, trip ? 'notifications.planCheckinBodyTrip' : 'notifications.planCheckinBody', { actor: who(actor, l), location: location || tr(l, 'notifications.aPlanStop'), trip }),
    actionUrl: ({ tripId }) => `/trip/${tripId}`,
  }),

  // ── Trips ──────────────────────────────────────────────────────────────────
  tpl({
    eventType: 'trip.invite_received',
    category: 'trips',
    defaultPriority: 'important',
    defaultChannels: ['in_app', 'push'],
    title: ({ actor }, l) => tr(l, 'notifications.tripInviteReceivedTitle', { actor: who(actor, l) }),
    // Privacy: do not include the trip name or destination — the invitee has
    // not accepted yet and the content may be private.  Full detail is available
    // only after the user opens the app and the mobile client re-fetches from
    // the API with their authenticated session.
    body: (_, l) => tr(l, 'notifications.tripInviteReceivedBody'),
    actionUrl: ({ tripId }) => `/trip/${tripId}`,
  }),
  tpl({
    eventType: 'event.invite_received',
    category: 'trip_crew',
    defaultPriority: 'important',
    defaultChannels: ['in_app', 'push'],
    title: ({ actor }, l) => tr(l, actor ? 'notifications.eventInviteReceivedTitle' : 'notifications.eventInviteReceivedTitleNobody', { actor }),
    // Privacy: do not include the event name on the lock screen or in the stored
    // notification row — the invitee has not yet accepted and the event may be
    // invite-only.  Full detail loads after the user opens the app.
    body: (_, l) => tr(l, 'notifications.eventInviteReceivedBody'),
    actionUrl: ({ eventId }) => eventId ? `/event/${eventId}` : '/notifications',
  }),
  tpl({
    eventType: 'trip.join_approved',
    category: 'trips',
    defaultPriority: 'important',
    defaultChannels: ['in_app', 'push'],
    title: (_, l) => tr(l, 'notifications.tripJoinApprovedTitle'),
    // Privacy: do not expose the trip name in the stored notification row.
    // Full details load after the user opens the app with their session.
    body: (_, l) => tr(l, 'notifications.tripJoinApprovedBody'),
    actionUrl: ({ tripId }) => tripId ? `/trip/${tripId}` : '/notifications',
  }),
  tpl({
    eventType: 'trip.join_declined',
    category: 'trips',
    defaultPriority: 'normal',
    defaultChannels: ['in_app'],
    title: (_, l) => tr(l, 'notifications.tripJoinDeclinedTitle'),
    // Privacy: do not expose the trip name in the stored notification row.
    body: (_, l) => tr(l, 'notifications.tripJoinDeclinedBody'),
    actionUrl: ({ tripId }) => tripId ? `/trip/${tripId}` : '/notifications',
  }),
  tpl({
    eventType: 'trip.invite_accepted',
    category: 'trips',
    defaultPriority: 'normal',
    defaultChannels: ['in_app', 'push'],
    title: ({ actor }, l) => tr(l, 'notifications.tripInviteAcceptedTitle', { actor: who(actor, l) }),
    body: ({ actor, tripTitle }, l) => tr(l, 'notifications.tripInviteAcceptedBody', { actor: who(actor, l), trip: tripTitle || tr(l, 'notifications.yourTrip') }),
    actionUrl: ({ tripId }) => `/trip/${tripId}`,
  }),
  tpl({
    eventType: 'trip.invite_declined',
    category: 'trips',
    defaultPriority: 'low',
    defaultChannels: ['in_app'],
    title: ({ actor }, l) => tr(l, 'notifications.tripInviteDeclinedTitle', { actor: who(actor, l) }),
    body: ({ actor, tripTitle }, l) => tr(l, 'notifications.tripInviteDeclinedBody', { actor: who(actor, l), trip: tripTitle || tr(l, 'notifications.yourTrip') }),
    actionUrl: ({ tripId }) => `/trip/${tripId}`,
  }),
  tpl({
    eventType: 'trip.member_removed',
    category: 'trips',
    defaultPriority: 'important',
    defaultChannels: ['in_app', 'push'],
    title: (_, l) => tr(l, 'notifications.tripMemberRemovedTitle'),
    body: ({ tripTitle }, l) => tr(l, 'notifications.tripMemberRemovedBody', { trip: tripTitle || tr(l, 'notifications.aTrip') }),
  }),
  tpl({
    eventType: 'trip.upcoming_reminder',
    category: 'trips',
    defaultPriority: 'normal',
    defaultChannels: ['in_app', 'push'],
    title: (_, l) => tr(l, 'notifications.tripUpcomingTitle'),
    body: ({ tripTitle, daysUntil, destination }, l) => tr(l, oneOf(destination, daysUntil, 'notifications.tripUpcomingBodyFewDays', 'notifications.tripUpcomingBodyToFewDays', 'notifications.tripUpcomingBody', 'notifications.tripUpcomingBodyTo'), { trip: tripTitle || tr(l, 'notifications.yourTripFirst'), destination, count: daysUntil }),
    actionUrl: ({ tripId }) => `/trip/${tripId}`,
  }),

  // ── Calls ──────────────────────────────────────────────────────────────────
  tpl({
    eventType: 'call.incoming',
    category: 'telegraph',
    defaultPriority: 'important',
    defaultChannels: ['in_app', 'push'],
    title: ({ actor }, l) => tr(l, 'notifications.callIncomingTitle', { actor: who(actor, l) }),
    body: ({ callKind: kind }, l) => tr(l, kind === 'video call' ? 'notifications.callIncomingBodyVideo' : kind && kind !== 'call' ? 'notifications.callIncomingBodyKind' : 'notifications.callIncomingBody', { kind }),
    actionUrl: ({ threadId }) => (threadId ? `/messages/${threadId}` : '/notifications'),
  }),
  tpl({
    eventType: 'call.crew_started',
    category: 'trips',
    defaultPriority: 'normal',
    defaultChannels: ['in_app', 'push'],
    title: ({ tripTitle: trip }, l) => tr(l, trip ? 'notifications.callCrewStartedTitleTrip' : 'notifications.callCrewStartedTitle', { trip }),
    body: (_, l) => tr(l, 'notifications.callCrewStartedBody'),
    actionUrl: ({ tripId }) => (tripId ? `/trip/${tripId}` : '/notifications'),
  }),
  tpl({
    eventType: 'call.event_room_started',
    category: 'trip_crew',
    defaultPriority: 'normal',
    defaultChannels: ['in_app', 'push'],
    title: ({ eventTitle: event }, l) => tr(l, event ? 'notifications.callEventRoomTitleNamed' : 'notifications.callEventRoomTitle', { event }),
    body: (_, l) => tr(l, 'notifications.callEventRoomBody'),
    actionUrl: ({ eventId }) => (eventId ? `/event/${eventId}` : '/notifications'),
  }),

  // ── Telegraph ──────────────────────────────────────────────────────────────
  tpl({
    eventType: 'telegraph.message',
    category: 'telegraph',
    defaultPriority: 'important',
    defaultChannels: ['in_app', 'push'], // census-telegraph T256: never the telegraph channel — it would post a second, system message into the thread whose message it reports (services/telegraph/messageNotifications.ts)
    title: ({ actor }, l) => who(actor, l),
    body: ({ preview }, l) => preview ?? tr(l, 'notifications.messageBody'),
    actionUrl: ({ threadId }) => `/messages/${threadId}`,
  }),
  tpl({
    eventType: 'telegraph.message_request',
    category: 'telegraph',
    defaultPriority: 'normal',
    defaultChannels: ['in_app', 'push'],
    title: ({ actor }, l) => tr(l, 'notifications.messageRequestTitle', { actor: who(actor, l) }),
    body: ({ preview }, l) => preview ?? tr(l, 'notifications.messageRequestBody'),
    actionUrl: () => '/notifications',
  }),
  tpl({
    eventType: 'telegraph.ai_suggestion',
    category: 'telegraph',
    defaultPriority: 'low',
    defaultChannels: ['in_app'],
    title: (_, l) => tr(l, 'notifications.aiSuggestionTitle'),
    body: ({ suggestion }, l) => suggestion ?? tr(l, 'notifications.aiSuggestionBody'),
    actionUrl: ({ threadId }) => `/messages/${threadId}`,
  }),

  // ── Safe Return ────────────────────────────────────────────────────────────
  tpl({
    eventType: 'safe_return.reminder',
    category: 'safe_return',
    defaultPriority: 'urgent',
    defaultChannels: ['in_app', 'push'],
    title: (_, l) => tr(l, 'safety.reminderTitle'),
    body: (_, l) => tr(l, 'safety.reminderBody'),
    actionUrl: () => '/safety-history',
  }),
  tpl({
    eventType: 'safe_return.missed',
    category: 'safe_return',
    defaultPriority: 'urgent',
    defaultChannels: ['in_app', 'push'],
    title: (_, l) => tr(l, 'safety.missedTitle'),
    body: (_, l) => tr(l, 'safety.missedBody'),
    actionUrl: () => '/safety-history',
  }),
  tpl({
    eventType: 'safe_return.trusted_circle_alert',
    category: 'safe_return',
    defaultPriority: 'urgent',
    defaultChannels: ['in_app', 'push'],
    title: ({ travelerName }, l) => tr(l, 'safety.alertTitle', { name: travelerName || tr(l, 'notifications.aTravelerFirst') }),
    body: (params, l) => safeReturnAlertBody(params, l),
    actionUrl: () => '/safety-history',
  }),
  tpl({
    eventType: 'safe_return.cleared',
    category: 'safe_return',
    defaultPriority: 'normal',
    defaultChannels: ['in_app', 'push'],
    title: ({ travelerName }, l) => tr(l, 'safety.clearedTitle', { name: travelerName || tr(l, 'notifications.aTravelerFirst') }),
    body: ({ travelerName: name }, l) => tr(l, name ? 'safety.clearedBody' : 'safety.clearedBodyNobody', { name }),
  }),

  // ── GPS / Location ─────────────────────────────────────────────────────────
  tpl({
    eventType: 'location.arrived_destination',
    category: 'location',
    defaultPriority: 'normal',
    defaultChannels: ['in_app'],
    title: (_, l) => tr(l, 'notifications.arrivedTitle'),
    body: ({ city, country }, l) => tr(l, 'notifications.arrivedBody', { place: [city, country].filter(Boolean).join(', ') || tr(l, 'notifications.yourDestination') }),
  }),
  tpl({
    eventType: 'location.nearby_traveler',
    category: 'location',
    defaultPriority: 'low',
    defaultChannels: ['in_app'],
    title: (_, l) => tr(l, 'notifications.nearbyTravelerTitle'),
    body: ({ actor }, l) => tr(l, 'notifications.nearbyTravelerBody', { actor: actor || tr(l, 'notifications.aFellowTravelerFirst') }),
  }),
  tpl({
    eventType: 'location.live_share_started',
    category: 'location',
    defaultPriority: 'normal',
    defaultChannels: ['in_app', 'push'],
    title: ({ actor }, l) => tr(l, 'safety.liveShareTitle', { actor: who(actor, l) }),
    body: (_, l) => tr(l, 'safety.liveShareBody'), actionUrl: ({ shareId }) => (shareId ? `/safe-return/${encodeURIComponent(shareId)}` : '/notifications'),
  }),
  tpl({
    eventType: 'location.geofence_triggered',
    category: 'location',
    defaultPriority: 'normal',
    defaultChannels: ['in_app', 'push'],
    title: (_, l) => tr(l, 'notifications.geofenceTitle'),
    body: ({ area }, l) => tr(l, 'notifications.geofenceBody', { area: area || tr(l, 'notifications.aTrackedArea') }),
    actionUrl: ({ tripId }) => `/trip/${tripId}`,
  }),

  // ── Trip Crew ──────────────────────────────────────────────────────────────
  tpl({
    eventType: 'trip_crew.friend_request',
    category: 'trip_crew',
    defaultPriority: 'normal',
    defaultChannels: ['in_app', 'push'],
    title: ({ actor }, l) => tr(l, 'notifications.friendRequestTitle', { actor: who(actor, l) }),
    body: ({ actor }, l) => tr(l, 'notifications.friendRequestBody', { actor: who(actor, l) }),
    actionUrl: () => '/notifications',
  }),
  tpl({
    eventType: 'trip_crew.friend_accepted',
    category: 'trip_crew',
    defaultPriority: 'normal',
    defaultChannels: ['in_app', 'push'],
    title: ({ actor }, l) => tr(l, 'notifications.friendAcceptedTitle', { actor: who(actor, l) }),
    body: ({ actor }, l) => tr(l, 'notifications.friendAcceptedBody', { actor: who(actor, l) }),
    actionUrl: ({ userId }) => `/profile/${userId}`,
  }),
  tpl({
    eventType: 'trip_crew.circle_invite',
    category: 'trip_crew',
    defaultPriority: 'important',
    defaultChannels: ['in_app', 'push'],
    title: ({ actor }, l) => tr(l, 'notifications.circleInviteTitle', { actor: who(actor, l) }),
    body: ({ actor }, l) => tr(l, 'notifications.circleInviteBody', { actor: who(actor, l) }),
    actionUrl: () => '/notifications',
  }),
  tpl({
    eventType: 'trip_crew.availability_nudge',
    category: 'trip_crew',
    defaultPriority: 'low',
    defaultChannels: ['in_app', 'push'],
    title: ({ actor }, l) => tr(l, 'notifications.availabilityNudgeTitle', { actor: who(actor, l) }),
    body: ({ actor, dateLabel: date, tripTitle: trip }, l) => tr(l, oneOf(date, trip, 'notifications.availabilityNudgeBody', 'notifications.availabilityNudgeBodyOn', 'notifications.availabilityNudgeBodyFor', 'notifications.availabilityNudgeBodyOnFor'), { actor: who(actor, l), date, trip }),
    actionUrl: ({ tripId }) => `/trip/${tripId}`,
  }),

  // ── Compass AI ─────────────────────────────────────────────────────────────
  tpl({
    eventType: 'compass.daily_brief',
    category: 'compass',
    defaultPriority: 'low',
    defaultChannels: ['in_app'],
    title: (_, l) => tr(l, 'notifications.dailyBriefTitle'),
    body: ({ summary }, l) => summary ?? tr(l, 'notifications.dailyBriefBody'),
    actionUrl: ({ tripId }) => tripId ? `/trip/${tripId}` : '/',
  }),
  tpl({
    eventType: 'compass.recommendation',
    category: 'compass',
    defaultPriority: 'low',
    defaultChannels: ['in_app'],
    title: (_, l) => tr(l, 'notifications.recommendationTitle'),
    body: ({ recommendation }, l) => recommendation ?? tr(l, 'notifications.recommendationBody'),
    actionUrl: ({ tripId }) => `/trip/${tripId}`,
  }),
  // ── Compass Sense (Phase 11) — proactive nudges, always sent with explicit
  // title/body from the evaluator; these templates provide honest fallbacks
  // plus category/priority/channel defaults.
  tpl({
    eventType: 'compass.sense.saved_event_starting',
    category: 'compass',
    defaultPriority: 'normal',
    defaultChannels: ['in_app', 'push'],
    title: (_, l) => tr(l, 'notifications.savedEventTitle'),
    body: ({ eventTitle: event }, l) => tr(l, event ? 'notifications.savedEventBodyNamed' : 'notifications.savedEventBody', { event }),
    actionUrl: ({ eventId }) => eventId ? `/event/${eventId}` : '/',
  }),
  tpl({
    eventType: 'compass.sense.leave_earlier',
    category: 'compass',
    defaultPriority: 'normal',
    defaultChannels: ['in_app', 'push'],
    title: (_, l) => tr(l, 'notifications.leaveEarlierTitle'),
    body: ({ stopTitle: stop }, l) => tr(l, stop ? 'notifications.leaveEarlierBodyTo' : 'notifications.leaveEarlierBody', { stop }),
    actionUrl: ({ routePlanId }) => routePlanId ? `/route/${routePlanId}` : '/', // the screen is app/route/[id]; /route-plan/:id had no screen
  }),
  tpl({
    eventType: 'compass.sense.weather_change',
    category: 'compass',
    defaultPriority: 'normal',
    defaultChannels: ['in_app', 'push'],
    title: (_, l) => tr(l, 'notifications.weatherChangeTitle'),
    body: ({ summary }, l) => summary ?? tr(l, 'notifications.weatherChangeBody'),
    actionUrl: ({ tripId }) => tripId ? `/trip/${tripId}` : '/',
  }),
  tpl({
    eventType: 'compass.sense.circle_plan_change',
    category: 'compass',
    defaultPriority: 'normal',
    defaultChannels: ['in_app', 'push'],
    title: (_, l) => tr(l, 'notifications.circlePlanChangeTitle'),
    body: ({ meetupTitle: meetup }, l) => tr(l, meetup ? 'notifications.circlePlanChangeBodyNamed' : 'notifications.circlePlanChangeBody', { meetup }),
    actionUrl: ({ meetupId }) => meetupId ? `/meetup/${meetupId}` : '/',
  }),
  tpl({
    eventType: 'compass.sense.free_time_block',
    category: 'compass',
    defaultPriority: 'low',
    defaultChannels: ['in_app'],
    title: (_, l) => tr(l, 'notifications.freeTimeTitle'),
    body: (_, l) => tr(l, 'notifications.freeTimeBody'),
    actionUrl: ({ tripId }) => tripId ? `/trip/${tripId}` : '/',
  }),
  tpl({
    eventType: 'compass.warning',
    category: 'compass',
    defaultPriority: 'important',
    defaultChannels: ['in_app', 'push'],
    title: (_, l) => tr(l, 'notifications.travelAlertTitle'),
    body: ({ warning }, l) => warning ?? tr(l, 'notifications.travelAlertBody'),
    actionUrl: ({ tripId }) => `/trip/${tripId}`,
  }),

  // ── City Pulse ─────────────────────────────────────────────────────────────
  tpl({
    eventType: 'pulse.new_post',
    category: 'pulse',
    defaultPriority: 'low',
    defaultChannels: ['in_app'],
    title: ({ actor }, l) => tr(l, 'notifications.newPostTitle', { actor: who(actor, l) }),
    body: ({ preview, city }, l) => city ? tr(l, preview ? 'notifications.newPostBodyPreviewIn' : 'notifications.newPostBodyIn', { preview, city }) : preview || tr(l, 'notifications.newPostBody'),
    actionUrl: ({ postId }) => `/post/${postId}`,
  }),
  tpl({
    eventType: 'pulse.post_liked',
    category: 'pulse',
    defaultPriority: 'low',
    defaultChannels: ['in_app'],
    title: ({ actor }, l) => tr(l, 'notifications.postLikedTitle', { actor: who(actor, l) }),
    body: ({ preview }, l) => preview ?? tr(l, 'notifications.postLikedBody'),
    actionUrl: ({ postId }) => `/post/${postId}`,
  }),
  tpl({
    eventType: 'pulse.post_comment',
    category: 'pulse',
    defaultPriority: 'normal',
    defaultChannels: ['in_app', 'push'],
    title: ({ actor }, l) => tr(l, 'notifications.postCommentTitle', { actor: who(actor, l) }),
    body: ({ comment, preview }, l) => comment ?? preview ?? tr(l, 'notifications.postCommentBody'),
    actionUrl: ({ postId }) => `/post/${postId}`,
  }),
  tpl({
    eventType: 'pulse.highlight_viewed',
    category: 'pulse',
    defaultPriority: 'low',
    defaultChannels: ['in_app'],
    title: (_, l) => tr(l, 'notifications.highlightViewedTitle'),
    body: ({ viewCount: count }, l) => tr(l, count ? 'notifications.highlightViewedBody' : 'notifications.highlightViewedBodyUnknown', { count }),
  }),

  // ── Passport ───────────────────────────────────────────────────────────────
  tpl({
    eventType: 'passport.stamp_earned',
    category: 'passport',
    defaultPriority: 'normal',
    defaultChannels: ['in_app', 'push'],
    title: (_, l) => tr(l, 'notifications.stampEarnedTitle'),
    // OD-1012-STAMP-3: social / event / buddy awards notify with
    // `{ stamps, count }` and no `location`; the fallback used to read "a new
    // destination", a travel claim for a follow or a first post.
    body: ({ achievement, location, count }, l) => // You earned a stamp: for what, for where, or how many
      achievement && Object.hasOwn(STAMP_ACHIEVEMENTS, achievement)
        ? tr(l, STAMP_ACHIEVEMENTS[achievement as StampAchievement])
        : location ? tr(l, 'notifications.stampEarnedBodyFor', { place: location }) : tr(l, 'notifications.stampEarnedBody', { count: Number(count) > 1 ? Number(count) : 1 }),
    actionUrl: ({ stampId }) => stampId ? `/stamp/${stampId}` : '/(tabs)/passport?tab=stamps',
  }),
  tpl({
    eventType: 'passport.stamp_admired',
    category: 'passport',
    defaultPriority: 'low',
    defaultChannels: ['in_app'],
    title: (_, l) => tr(l, 'notifications.stampAdmiredTitle'),
    body: ({ stamp }, l) => tr(l, stamp ? 'notifications.stampAdmiredBodyNamed' : 'notifications.stampAdmiredBody', { stamp }),
    actionUrl: ({ stampId }) => stampId ? `/stamp/${stampId}` : '/(tabs)/passport?tab=stamps',
  }),
  tpl({
    eventType: 'passport.milestone',
    category: 'passport',
    defaultPriority: 'important',
    defaultChannels: ['in_app', 'push'],
    title: (_, l) => tr(l, 'notifications.passportMilestoneTitle'),
    body: ({ milestone }, l) => milestone ?? tr(l, 'notifications.passportMilestoneBody'),
    actionUrl: () => '/stamps',
  }),
  tpl({
    eventType: 'passport.viewed',
    category: 'passport',
    defaultPriority: 'low',
    defaultChannels: ['in_app'],
    title: ({ actor }, l) => tr(l, 'notifications.passportViewedTitle', { actor: who(actor, l) }),
    body: ({ actor }, l) => tr(l, 'notifications.passportViewedBody', { actor: who(actor, l) }),
    actionUrl: ({ userId }) => `/passport/${userId}`,
  }),

  // ── Hidden Gems / Local Guides ─────────────────────────────────────────────
  tpl({
    eventType: 'hidden_gems.place_saved',
    category: 'hidden_gems',
    defaultPriority: 'low',
    defaultChannels: ['in_app'],
    title: ({ actor }, l) => tr(l, 'notifications.placeSavedTitle', { actor: who(actor, l) }),
    body: ({ actor, placeName }, l) => tr(l, 'notifications.placeSavedBody', { place: placeName || tr(l, 'notifications.yourSubmissionFirst'), actor: actor || tr(l, 'notifications.aTraveler') }),
  }),
  tpl({
    eventType: 'hidden_gems.place_approved',
    category: 'hidden_gems',
    defaultPriority: 'normal',
    defaultChannels: ['in_app', 'push'],
    title: (_, l) => tr(l, 'notifications.placeApprovedTitle'),
    body: ({ placeName }, l) => tr(l, 'notifications.placeApprovedBody', { place: placeName || tr(l, 'notifications.yourSubmissionFirst') }), actionUrl: ({ gemId }) => gemId ? `/gems/${gemId}` : '/gems', // the gem's own page (app/gems/[id].tsx)
  }),
  tpl({
    eventType: 'hidden_gems.nearby_gem',
    category: 'hidden_gems',
    defaultPriority: 'low',
    defaultChannels: ['in_app'],
    title: (_, l) => tr(l, 'notifications.nearbyGemTitle'),
    body: ({ placeName, city }, l) => tr(l, city ? 'notifications.nearbyGemBodyIn' : 'notifications.nearbyGemBody', { place: placeName || tr(l, 'notifications.aGreatSpot'), city }),
  }),

  // ── Trust / Reliability ────────────────────────────────────────────────────
  tpl({
    eventType: 'trust.score_changed',
    category: 'trust',
    defaultPriority: 'normal',
    defaultChannels: ['in_app'],
    title: (_, l) => tr(l, 'notifications.trustScoreTitle'),
    body: ({ change }, l) => tr(l, change === 'up' ? 'notifications.trustScoreBodyUp' : 'notifications.trustScoreBody'),
  }),
  tpl({
    eventType: 'trust.report_received',
    category: 'trust',
    defaultPriority: 'important',
    defaultChannels: ['in_app'],
    title: (_, l) => tr(l, 'notifications.reportReceivedTitle'),
    body: (_, l) => tr(l, 'notifications.reportReceivedBody'),
  }),
  tpl({
    eventType: 'trust.no_show',
    category: 'trust',
    defaultPriority: 'normal',
    defaultChannels: ['in_app'],
    title: (_, l) => tr(l, 'notifications.noShowTitle'),
    body: ({ event }, l) => tr(l, 'notifications.noShowBody', { event: event || tr(l, 'notifications.aMeetup') }),
  }),

  // ── Airport / Layover ──────────────────────────────────────────────────────
  tpl({
    eventType: 'airport.layover_mode',
    category: 'airport',
    defaultPriority: 'normal',
    defaultChannels: ['in_app'],
    title: (_, l) => tr(l, 'notifications.layoverModeTitle'),
    body: ({ airport, duration }, l) => tr(l, duration ? 'notifications.layoverModeBodyFor' : 'notifications.layoverModeBody', { airport: airport || tr(l, 'notifications.anAirport'), duration }),
  }),
  tpl({
    eventType: 'airport.traveler_nearby',
    category: 'airport',
    defaultPriority: 'low',
    defaultChannels: ['in_app'],
    title: (_, l) => tr(l, 'notifications.airportTravelerTitle'),
    body: ({ actor }, l) => tr(l, 'notifications.airportTravelerBody', { actor: who(actor, l) }),
  }),
  tpl({
    eventType: 'airport.lounge_tip',
    category: 'airport',
    defaultPriority: 'low',
    defaultChannels: ['in_app'],
    title: (_, l) => tr(l, 'notifications.airportTipTitle'),
    body: ({ tip }, l) => tip ?? tr(l, 'notifications.airportTipBody'),
  }),

  // ── Additional Plans ───────────────────────────────────────────────────────
  tpl({
    eventType: 'plan.comment_added',
    category: 'plans',
    defaultPriority: 'normal',
    defaultChannels: ['in_app', 'push'],
    title: ({ actor }, l) => tr(l, 'notifications.planCommentAddedTitle', { actor: who(actor, l) }),
    body: ({ comment }, l) => comment ?? tr(l, 'notifications.planCommentAddedBody'),
    actionUrl: ({ tripId }) => tripId ? `/trip/${tripId}` : '/',
  }),
  tpl({
    eventType: 'plan.voting_started',
    category: 'plans',
    defaultPriority: 'normal',
    defaultChannels: ['in_app', 'push'],
    title: (_, l) => tr(l, 'notifications.planVotingStartedTitle'),
    body: ({ tripName }, l) => tr(l, 'notifications.planVotingStartedBody', { trip: tripName || tr(l, 'notifications.yourTrip') }),
    actionUrl: ({ tripId }) => tripId ? `/trip/${tripId}` : '/',
  }),
  tpl({
    eventType: 'plan.geofence_arrived',
    category: 'plans',
    defaultPriority: 'important',
    defaultChannels: ['in_app', 'push'],
    title: (_, l) => tr(l, 'notifications.planGeofenceArrivedTitle'),
    body: ({ locationName }, l) => tr(l, 'notifications.planGeofenceArrivedBody', { place: locationName || tr(l, 'notifications.yourNextStop') }),
    actionUrl: ({ tripId }) => tripId ? `/trip/${tripId}` : '/',
  }),

  // ── Additional Trips ───────────────────────────────────────────────────────
  tpl({
    eventType: 'trip.status_changed',
    category: 'trips',
    defaultPriority: 'normal',
    defaultChannels: ['in_app', 'push'],
    title: (_, l) => tr(l, 'notifications.tripStatusChangedTitle'),
    body: ({ tripName, status }, l) => tr(l, status ? 'notifications.tripStatusChangedBodyNamed' : 'notifications.tripStatusChangedBody', { trip: tripName || tr(l, 'notifications.yourTripFirst'), status }),
    actionUrl: ({ tripId }) => tripId ? `/trip/${tripId}` : '/',
  }),
  tpl({
    eventType: 'trip.plan_updated',
    category: 'trips',
    defaultPriority: 'normal',
    defaultChannels: ['in_app'],
    title: (_, l) => tr(l, 'notifications.tripPlanUpdatedTitle'),
    body: ({ tripName, actor }, l) => tr(l, 'notifications.tripPlanUpdatedBody', { actor: who(actor, l), trip: tripName || tr(l, 'notifications.yourTrip') }),
    actionUrl: ({ tripId }) => tripId ? `/trip/${tripId}` : '/',
  }),
  tpl({
    eventType: 'trip.crew_message',
    category: 'trips',
    defaultPriority: 'normal',
    defaultChannels: ['in_app', 'push'],
    title: ({ actor }, l) => tr(l, 'notifications.tripCrewMessageTitle', { actor: who(actor, l) }),
    body: ({ preview }, l) => preview ?? tr(l, 'notifications.tripCrewMessageBody'),
    actionUrl: ({ tripId }) => tripId ? `/trip/${tripId}` : '/',
  }),
  tpl({
    eventType: 'trip.departure_reminder',
    category: 'trips',
    defaultPriority: 'important',
    defaultChannels: ['in_app', 'push'],
    title: (_, l) => tr(l, 'notifications.tripDepartureTitle'),
    body: ({ tripName, departureIn: when }, l) => tr(l, when ? 'notifications.tripDepartureBodyIn' : 'notifications.tripDepartureBody', { trip: tripName || tr(l, 'notifications.yourTripFirst'), when }),
    actionUrl: ({ tripId }) => tripId ? `/trip/${tripId}` : '/',
  }),

  // ── Additional Telegraph ───────────────────────────────────────────────────
  tpl({
    eventType: 'telegraph.mention',
    category: 'telegraph',
    defaultPriority: 'important',
    defaultChannels: ['in_app', 'push'],
    title: ({ actor }, l) => tr(l, 'notifications.mentionTitle', { actor: who(actor, l) }),
    body: ({ preview }, l) => preview ?? tr(l, 'notifications.mentionBody'),
    actionUrl: ({ threadId }) => threadId ? `/messages/${threadId}` : '/messages',
  }),
  tpl({
    eventType: 'telegraph.reaction',
    category: 'telegraph',
    defaultPriority: 'low',
    defaultChannels: ['in_app'],
    title: ({ actor }, l) => tr(l, 'notifications.reactionTitle', { actor: who(actor, l) }),
    body: ({ emoji, preview }, l) => tr(l, 'notifications.reactionBody', { emoji: emoji || '👍', preview: preview || tr(l, 'notifications.yourMessage') }),
    actionUrl: ({ threadId }) => threadId ? `/messages/${threadId}` : '/messages',
  }),
  tpl({
    eventType: 'telegraph.thread_archived',
    category: 'telegraph',
    defaultPriority: 'low',
    defaultChannels: ['in_app'],
    title: (_, l) => tr(l, 'notifications.threadArchivedTitle'),
    body: ({ actor }, l) => tr(l, 'notifications.threadArchivedBody', { actor: actor || tr(l, 'notifications.aParticipantFirst') }),
    actionUrl: () => '/messages',
  }),

  // ── Additional Safe Return ─────────────────────────────────────────────────
  tpl({
    eventType: 'safe_return.check_in_prompt',
    category: 'safe_return',
    defaultPriority: 'urgent',
    defaultChannels: ['in_app', 'push'],
    title: (_, l) => tr(l, 'safety.checkInPromptTitle'),
    body: ({ minutesLeft: time }, l) => tr(l, time ? 'safety.checkInPromptBodyLeft' : 'safety.checkInPromptBody', { time }),
    actionUrl: () => '/safety-history',
  }),
  tpl({
    eventType: 'safe_return.location_shared',
    category: 'safe_return',
    defaultPriority: 'normal',
    defaultChannels: ['in_app'],
    title: ({ actor }, l) => tr(l, 'safety.contactAddedTitle', { actor: who(actor, l) }),
    body: ({ actor }, l) => tr(l, 'safety.contactAddedBody', { actor: who(actor, l) }),
  }),

  // ── Additional Location ────────────────────────────────────────────────────
  tpl({
    eventType: 'location.safe_zone_entered',
    category: 'location',
    defaultPriority: 'normal',
    defaultChannels: ['in_app'],
    title: (_, l) => tr(l, 'notifications.safeZoneTitle'),
    body: ({ zoneName }, l) => tr(l, 'notifications.safeZoneBody', { zone: zoneName || tr(l, 'notifications.aSavedLocation') }),
  }),
  tpl({
    eventType: 'location.manual_city_set',
    category: 'location',
    defaultPriority: 'low',
    defaultChannels: ['in_app'],
    title: (_, l) => tr(l, 'notifications.citySetTitle'),
    body: ({ city }, l) => tr(l, city ? 'notifications.citySetBodyNamed' : 'notifications.citySetBody', { city }),
  }),

  // ── Additional Trip Crew ───────────────────────────────────────────────────
  tpl({
    eventType: 'trip_crew.meetup_invite',
    category: 'trip_crew',
    defaultPriority: 'normal',
    defaultChannels: ['in_app', 'push'],
    title: ({ actor }, l) => tr(l, 'notifications.meetupInviteTitle', { actor: who(actor, l) }),
    body: ({ meetupTitle }, l) => meetupTitle ?? tr(l, 'notifications.meetupInviteBody'),
    actionUrl: ({ meetupId }) => meetupId ? `/meetup/${meetupId}` : '/meetups',
  }),
  tpl({
    eventType: 'trip_crew.follow',
    category: 'trip_crew',
    defaultPriority: 'low',
    defaultChannels: ['in_app'],
    title: ({ actor }, l) => tr(l, 'notifications.followTitle', { actor: who(actor, l) }),
    body: ({ actor }, l) => tr(l, 'notifications.followBody', { actor: actor || tr(l, 'notifications.aTravelerFirst') }),
    actionUrl: ({ userId }) => userId ? `/u/${userId}` : '/',
  }),

  // ── Additional Compass ─────────────────────────────────────────────────────
  tpl({
    eventType: 'compass.itinerary_ready',
    category: 'compass',
    defaultPriority: 'normal',
    defaultChannels: ['in_app', 'push'],
    title: (_, l) => tr(l, 'notifications.itineraryReadyTitle'),
    body: ({ tripName }, l) => tr(l, 'notifications.itineraryReadyBody', { trip: tripName || tr(l, 'notifications.yourTrip') }),
    actionUrl: ({ tripId }) => tripId ? `/trip/${tripId}` : '/',
  }),
  tpl({
    eventType: 'compass.weather_alert',
    category: 'compass',
    defaultPriority: 'important',
    defaultChannels: ['in_app', 'push'],
    title: (_, l) => tr(l, 'notifications.weatherAlertTitle'),
    body: ({ alert, city }, l) => tr(l, city ? 'notifications.weatherAlertBodyIn' : 'notifications.weatherAlertBody', { alert: alert || tr(l, 'notifications.weatherConditionsFirst'), city }),
    actionUrl: ({ tripId }) => tripId ? `/trip/${tripId}` : '/',
  }),

  // ── Additional Pulse ───────────────────────────────────────────────────────
  tpl({
    eventType: 'pulse.post_share',
    category: 'pulse',
    defaultPriority: 'low',
    defaultChannels: ['in_app'],
    title: ({ actor }, l) => tr(l, 'notifications.postSharedTitle', { actor: who(actor, l) }),
    body: ({ preview }, l) => tr(l, 'notifications.postSharedBody', { preview: preview || tr(l, 'notifications.yourPostFirst') }),
    actionUrl: ({ postId }) => postId ? `/post/${postId}` : '/',
  }),
  tpl({
    eventType: 'pulse.highlight_replied',
    category: 'pulse',
    defaultPriority: 'normal',
    defaultChannels: ['in_app', 'push'],
    title: ({ actor }, l) => tr(l, 'notifications.highlightReplyTitle', { actor: who(actor, l) }),
    body: ({ comment }, l) => comment ?? tr(l, 'notifications.highlightReplyBody'),
  }),

  // ── Additional Passport ────────────────────────────────────────────────────
  tpl({
    eventType: 'passport.postcard_received',
    category: 'passport',
    defaultPriority: 'normal',
    defaultChannels: ['in_app', 'push'],
    title: ({ actor }, l) => tr(l, 'notifications.postcardTitle', { actor: who(actor, l) }),
    body: ({ city }, l) => tr(l, city ? 'notifications.postcardBodyFrom' : 'notifications.postcardBody', { city }),
    actionUrl: () => '/stamps',
  }),
  tpl({
    eventType: 'passport.countries_milestone',
    category: 'passport',
    defaultPriority: 'important',
    defaultChannels: ['in_app', 'push'],
    title: (_, l) => tr(l, 'notifications.countriesTitle'),
    body: ({ count }, l) => tr(l, count ? 'notifications.countriesBody' : 'notifications.countriesBodyUnknown', { count }),
    actionUrl: () => '/stamps',
  }),

  // ── Additional Hidden Gems ─────────────────────────────────────────────────
  tpl({
    eventType: 'hidden_gems.place_commented',
    category: 'hidden_gems',
    defaultPriority: 'low',
    defaultChannels: ['in_app'],
    title: ({ actor }, l) => tr(l, 'notifications.placeCommentTitle', { actor: who(actor, l) }),
    body: ({ placeName, comment }, l) => tr(l, 'notifications.placeCommentBody', { comment: comment || tr(l, 'notifications.newComment'), place: placeName || tr(l, 'notifications.yourPlace') }),
  }),

  // ── Additional Trust ───────────────────────────────────────────────────────
  tpl({
    eventType: 'trust.verified',
    category: 'trust',
    defaultPriority: 'normal',
    defaultChannels: ['in_app', 'push'],
    title: (_, l) => tr(l, 'notifications.verifiedTitle'),
    body: (_, l) => tr(l, 'notifications.verifiedBody'),
  }),
  tpl({
    eventType: 'trust.reliability_badge',
    category: 'trust',
    defaultPriority: 'normal',
    defaultChannels: ['in_app', 'push'],
    title: (_, l) => tr(l, 'notifications.badgeTitle'),
    body: ({ badge }, l) => tr(l, 'notifications.badgeBody', { badge: badge || tr(l, 'notifications.reliableTraveler') }),
  }),

  // ── Additional Airport ─────────────────────────────────────────────────────
  tpl({
    eventType: 'airport.flight_delay',
    category: 'airport',
    defaultPriority: 'important',
    defaultChannels: ['in_app', 'push'],
    title: (_, l) => tr(l, 'notifications.flightDelayTitle'),
    body: ({ flight, delay }, l) => tr(l, delay ? 'notifications.flightDelayBodyBy' : 'notifications.flightDelayBody', { flight: flight || tr(l, 'notifications.yourFlightFirst'), delay }),
  }),

  // ── Digest notifications ───────────────────────────────────────────────────
  // These template entries ensure the router never falls back to ['in_app','push']
  // for digest event types; digests are strictly in_app summaries.
  tpl({
    eventType: 'digest.trips',
    category: 'trips',
    defaultPriority: 'low',
    defaultChannels: ['in_app'],
    title: (_, l) => tr(l, 'notifications.digestTripsTitle'),
    body: ({ body }, l) => body ?? tr(l, 'notifications.digestTripsBody'),
    actionUrl: () => '/(tabs)/trips',
  }),
  tpl({
    eventType: 'digest.pulse',
    category: 'pulse',
    defaultPriority: 'low',
    defaultChannels: ['in_app'],
    title: (_, l) => tr(l, 'notifications.digestPulseTitle'),
    body: ({ body }, l) => body ?? tr(l, 'notifications.digestPulseBody'),
    actionUrl: () => '/(tabs)/',
  }),
  tpl({
    eventType: 'digest.passport',
    category: 'passport',
    defaultPriority: 'low',
    defaultChannels: ['in_app'],
    title: (_, l) => tr(l, 'notifications.digestPassportTitle'),
    body: ({ body }, l) => body ?? tr(l, 'notifications.digestPassportBody'),
    actionUrl: () => '/stamps',
  }),
  tpl({
    eventType: 'digest.hidden_gems',
    category: 'hidden_gems',
    defaultPriority: 'low',
    defaultChannels: ['in_app'],
    title: (_, l) => tr(l, 'notifications.digestGemsTitle'),
    body: ({ body }, l) => body ?? tr(l, 'notifications.digestGemsBody'),
  }),
  tpl({
    eventType: 'digest.compass',
    category: 'compass',
    defaultPriority: 'low',
    defaultChannels: ['in_app'],
    title: (_, l) => tr(l, 'notifications.digestCompassTitle'),
    body: ({ body }, l) => body ?? tr(l, 'notifications.digestCompassBody'),
    actionUrl: () => '/(tabs)/trips',
  }),

  // ── Tagging ────────────────────────────────────────────────────────────────
  tpl({
    eventType: 'pulse.user_tagged',
    category: 'pulse',
    defaultPriority: 'normal',
    defaultChannels: ['in_app', 'push'],
    title: ({ taggerHandle: h }, l) => tr(l, h ? 'notifications.taggedTitle' : 'notifications.taggedTitleNobody', { who: `@${h}` }),
    body: ({ context, mentionedIn, taggerHandle: h }, l) => context ?? taggedBody(l, mentionedIn, h),
    // A mention lives on a post, a comment or a reply, and only /post/:id is a
    // screen: `/${sourceType}/${sourceId}` built /comment/<id> (no such route)
    // and the '/feed' fallback has no route either, so a tap landed on Not
    // found. Producers pass the post's id; without one the inbox is the answer.
    actionUrl: ({ postId, threadId, sourceType, sourceId }) =>
      postId ? `/post/${postId}`
        : threadId ? `/messages/${threadId}`
          : sourceType === 'post' && sourceId ? `/post/${sourceId}`
            : sourceType === 'message' ? '/(tabs)/messages'
              : '/notifications',
  }),

  // ── Admin / Moderation ─────────────────────────────────────────────────────
  tpl({
    eventType: 'admin.account_notice',
    category: 'admin',
    defaultPriority: 'urgent',
    defaultChannels: ['in_app', 'push'],
    title: ({ subject }, l) => subject ?? tr(l, 'notifications.accountNoticeTitle'),
    body: ({ body }, l) => body ?? tr(l, 'notifications.accountNoticeBody'),
  }),
  tpl({
    eventType: 'admin.moderation_action',
    category: 'admin',
    defaultPriority: 'urgent',
    defaultChannels: ['in_app', 'push'],
    title: (_, l) => tr(l, 'notifications.moderationTitle'),
    body: ({ reason }, l) => reason ?? tr(l, 'notifications.moderationBody'),
  }),
  tpl({
    eventType: 'admin.system_update',
    category: 'admin',
    defaultPriority: 'normal',
    defaultChannels: ['in_app'],
    title: (_, l) => tr(l, 'notifications.systemUpdateTitle'),
    body: ({ message }, l) => message ?? tr(l, 'notifications.systemUpdateBody'),
  }),

  // ── Find Your Circle ────────────────────────────────────────────────────────
  tpl({
    eventType: 'circle.sharing_enabled',
    category: 'trips',
    defaultPriority: 'normal',
    defaultChannels: ['in_app', 'push'],
    title: ({ actor }, l) => tr(l, 'notifications.circleEnabledTitle', { actor: who(actor, l) }),
    body: ({ contextTitle: context }, l) => tr(l, context ? 'notifications.circleEnabledBodyIn' : 'notifications.circleEnabledBody', { context }),
    actionUrl: circlePresenceUrl,
  }),
  tpl({
    eventType: 'circle.sharing_paused',
    category: 'trips',
    defaultPriority: 'low',
    defaultChannels: ['in_app', 'push'],
    title: ({ actor }, l) => tr(l, 'notifications.circlePausedTitle', { actor: who(actor, l) }),
    body: ({ contextTitle: context }, l) => tr(l, context ? 'notifications.circlePausedBodyIn' : 'notifications.circlePausedBody', { context }),
    actionUrl: circlePresenceUrl,
  }),
  tpl({
    // Fired when a user's presence sharing expires (e.g. past trip/event end time).
    // Triggered by a background job or Supabase DB trigger; not by a route directly.
    eventType: 'circle.sharing_expired',
    category: 'trips',
    defaultPriority: 'low',
    defaultChannels: ['in_app', 'push'],
    title: (_, l) => tr(l, 'notifications.circleExpiredTitle'),
    body: ({ contextTitle: context }, l) => tr(l, context ? 'notifications.circleExpiredBodyIn' : 'notifications.circleExpiredBody', { context }),
    actionUrl: circlePresenceUrl,
  }),
  tpl({
    // Fired when the first member in a context starts sharing (0→1 active transition).
    // Notifies all other accepted members that Circle is now live for this context.
    eventType: 'circle.context_active',
    category: 'trips',
    defaultPriority: 'normal',
    defaultChannels: ['in_app', 'push'],
    title: ({ contextTitle: context }, l) => tr(l, context ? 'notifications.circleActiveTitleIn' : 'notifications.circleActiveTitle', { context }),
    body: ({ actor }, l) => tr(l, 'notifications.circleActiveBody', { actor: who(actor, l) }),
    actionUrl: circlePresenceUrl,
  }),
  tpl({
    eventType: 'circle.checkin',
    category: 'trips',
    defaultPriority: 'normal',
    defaultChannels: ['in_app', 'push'],
    title: ({ actor }, l) => tr(l, 'notifications.circleCheckinTitle', { actor: who(actor, l) }),
    body: ({ statusLabel, contextTitle: context }, l) =>
      statusLabel
        ? (context ? tr(l, 'notifications.circleCheckinBodyStatusIn', { status: checkinStatus(l, statusLabel), context }) : checkinStatus(l, statusLabel))
        : tr(l, context ? 'notifications.circleCheckinBodyIn' : 'notifications.circleCheckinBody', { context }),
    actionUrl: circlePresenceUrl,
  }),
  tpl({
    // Privacy: body must NOT include venue names, area labels, or any location text.
    // The deep-link takes the user to the authorized Circle meeting-point endpoint.
    eventType: 'circle.meeting_point_updated',
    category: 'trips',
    defaultPriority: 'important',
    defaultChannels: ['in_app', 'push'],
    title: ({ contextTitle: context }, l) => tr(l, context ? 'notifications.circleMeetingPointTitleIn' : 'notifications.circleMeetingPointTitle', { context }),
    body: ({ contextTitle: context }, l) =>
      tr(l, context ? 'notifications.circleMeetingPointBodyIn' : 'notifications.circleMeetingPointBody', { context }),
    actionUrl: circlePresenceUrl,
  }),
  tpl({
    eventType: 'circle.need_help_host_alert',
    category: 'safe_return',
    defaultPriority: 'urgent',
    defaultChannels: ['in_app', 'push'],
    title: (_, l) => tr(l, 'safety.needHelpTitle'),
    body: ({ actor, contextTitle: context }, l) =>
      tr(l, context ? 'safety.needHelpBodyIn' : 'safety.needHelpBody', { actor: who(actor, l), context }),
    actionUrl: circlePresenceUrl,
  }),

  // ── Rent a Buddy ─────────────────────────────────────────────────────────────
  tpl({
    eventType: 'rent_buddy.booking_requested',
    category: 'rent_buddy',
    defaultPriority: 'important',
    defaultChannels: ['in_app', 'push'],
    title: (_, l) => tr(l, 'bookings.requestedTitle'),
    body: (_, l) => tr(l, 'bookings.requestedBody'),
    actionUrl: ({ bookingId }) => `/rent-a-buddy/bookings/${bookingId}`,
  }),
  tpl({
    eventType: 'rent_buddy.handoff_review', category: 'rent_buddy', defaultPriority: 'important',
    defaultChannels: ['in_app', 'push'], title: (_, l) => tr(l, 'bookings.handoffTitle'),
    body: (_, l) => tr(l, 'bookings.handoffBody'),
    actionUrl: ({ bookingId }) => `/rent-a-buddy/bookings/${bookingId}`,
  }),
  tpl({
    eventType: 'rent_buddy.offer_accepted', category: 'rent_buddy', defaultPriority: 'important',
    defaultChannels: ['in_app','push'], title: (_, l) => tr(l, 'bookings.offerAcceptedTitle'),
    body: (_, l) => tr(l, 'bookings.offerAcceptedBody'),
    actionUrl: ({bookingId}) => `/rent-a-buddy/bookings/${bookingId}`,
  }),
  tpl({
    eventType: 'rent_buddy.appointment_confirmed', category: 'rent_buddy', defaultPriority: 'important',
    defaultChannels: ['in_app','push'], title: (_, l) => tr(l, 'bookings.appointmentConfirmedTitle'),
    body: (_, l) => tr(l, 'bookings.appointmentConfirmedBody'),
    actionUrl: ({bookingId}) => `/rent-a-buddy/bookings/${bookingId}`,
  }),
  tpl({
    eventType: 'rent_buddy.booking_accepted',
    category: 'rent_buddy',
    defaultPriority: 'important',
    defaultChannels: ['in_app', 'push'],
    title: (_, l) => tr(l, 'bookings.acceptedTitle'),
    body: (_, l) => tr(l, 'bookings.acceptedBody'),
    actionUrl: ({ bookingId }) => `/rent-a-buddy/bookings/${bookingId}`,
  }),
  tpl({
    eventType: 'rent_buddy.booking_declined',
    category: 'rent_buddy',
    defaultPriority: 'normal',
    defaultChannels: ['in_app', 'push'],
    title: (_, l) => tr(l, 'bookings.declinedTitle'),
    body: (_, l) => tr(l, 'bookings.declinedBody'),
    actionUrl: ({ bookingId }) => `/rent-a-buddy/bookings/${bookingId}`,
  }),
  tpl({
    eventType: 'rent_buddy.booking_cancelled_by_traveler',
    category: 'rent_buddy',
    defaultPriority: 'normal',
    defaultChannels: ['in_app', 'push'],
    title: (_, l) => tr(l, 'bookings.cancelledByTravelerTitle'),
    body: (_, l) => tr(l, 'bookings.cancelledByTravelerBody'),
    actionUrl: ({ bookingId }) => `/rent-a-buddy/bookings/${bookingId}`,
  }),
  tpl({
    eventType: 'rent_buddy.booking_cancelled_by_buddy',
    category: 'rent_buddy',
    defaultPriority: 'normal',
    defaultChannels: ['in_app', 'push'],
    title: (_, l) => tr(l, 'bookings.cancelledByBuddyTitle'),
    body: (_, l) => tr(l, 'bookings.cancelledByBuddyBody'),
    actionUrl: ({ bookingId }) => `/rent-a-buddy/bookings/${bookingId}`,
  }),
  tpl({
    eventType: 'rent_buddy.booking_completed',
    category: 'rent_buddy',
    defaultPriority: 'normal',
    defaultChannels: ['in_app', 'push'],
    title: (_, l) => tr(l, 'bookings.completedTitle'),
    body: (_, l) => tr(l, 'bookings.completedBody'),
    actionUrl: ({ bookingId }) => `/rent-a-buddy/bookings/${bookingId}`,
  }),
  tpl({
    eventType: 'rent_buddy.booking_expired',
    category: 'rent_buddy',
    defaultPriority: 'normal',
    defaultChannels: ['in_app', 'push'],
    title: (_, l) => tr(l, 'bookings.expiredTitle'),
    body: (_, l) => tr(l, 'bookings.expiredBody'),
    actionUrl: ({ bookingId }) => `/rent-a-buddy/bookings/${bookingId}`,
  }),
  tpl({
    eventType: 'rent_buddy.booking_pending_confirmation',
    category: 'rent_buddy',
    defaultPriority: 'important',
    defaultChannels: ['in_app', 'push'],
    title: (_, l) => tr(l, 'bookings.pendingConfirmationTitle'),
    body: (_, l) => tr(l, 'bookings.pendingConfirmationBody'),
    actionUrl: ({ bookingId }) => `/rent-a-buddy/bookings/${bookingId}`,
  }),
  tpl({
    eventType: 'rent_buddy.dispute_opened',
    category: 'rent_buddy',
    defaultPriority: 'urgent',
    defaultChannels: ['in_app', 'push'],
    title: (_, l) => tr(l, 'bookings.disputeTitle'),
    body: (_, l) => tr(l, 'bookings.disputeBody'),
    actionUrl: ({ bookingId }) => `/rent-a-buddy/bookings/${bookingId}`,
  }),
  tpl({
    eventType: 'rent_buddy.no_show_reported',
    category: 'rent_buddy',
    defaultPriority: 'urgent',
    defaultChannels: ['in_app', 'push'],
    title: (_, l) => tr(l, 'bookings.noShowTitle'),
    body: (_, l) => tr(l, 'bookings.noShowBody'),
    actionUrl: ({ bookingId }) => `/rent-a-buddy/bookings/${bookingId}`,
  }),
  tpl({
    eventType: 'rent_buddy.change_request_raised',
    category: 'rent_buddy',
    defaultPriority: 'important',
    defaultChannels: ['in_app', 'push'],
    title: (_, l) => tr(l, 'bookings.changeTitle'),
    body: (_, l) => tr(l, 'bookings.changeBody'),
    actionUrl: ({ bookingId }) => `/rent-a-buddy/bookings/${bookingId}`,
  }),
  tpl({
    eventType: 'rent_buddy.change_request_accepted',
    category: 'rent_buddy',
    defaultPriority: 'normal',
    defaultChannels: ['in_app', 'push'],
    title: (_, l) => tr(l, 'bookings.changeAcceptedTitle'),
    body: (_, l) => tr(l, 'bookings.changeAcceptedBody'),
    actionUrl: ({ bookingId }) => `/rent-a-buddy/bookings/${bookingId}`,
  }),
  tpl({
    eventType: 'rent_buddy.change_request_declined',
    category: 'rent_buddy',
    defaultPriority: 'normal',
    defaultChannels: ['in_app', 'push'],
    title: (_, l) => tr(l, 'bookings.changeDeclinedTitle'),
    body: (_, l) => tr(l, 'bookings.changeDeclinedBody'),
    actionUrl: ({ bookingId }) => `/rent-a-buddy/bookings/${bookingId}`,
  }),

  // ── Stamp milestones ───────────────────────────────────────────────────────
  tpl({
    eventType: 'stamp.milestone_100',
    category: 'passport',
    defaultPriority: 'important',
    defaultChannels: ['in_app', 'push'],
    title: (_, l) => tr(l, 'notifications.stamps100Title'),
    body: (_, l) => tr(l, 'notifications.stamps100Body'),
    actionUrl: () => '/passport',
  }),
  tpl({
    eventType: 'stamp.milestone_1000',
    category: 'passport',
    defaultPriority: 'important',
    defaultChannels: ['in_app', 'push'],
    title: (_, l) => tr(l, 'notifications.stamps1000Title'),
    body: (_, l) => tr(l, 'notifications.stamps1000Body'),
    actionUrl: () => '/passport',
  }),
  tpl({
    eventType: 'stamp.milestone_10000',
    category: 'passport',
    defaultPriority: 'important',
    defaultChannels: ['in_app', 'push'],
    title: (_, l) => tr(l, 'notifications.stamps10000Title'),
    body: (_, l) => tr(l, 'notifications.stamps10000Body'),
    actionUrl: () => '/passport',
  }),

  // ── Featured by Portava ─────────────────────────────────────────────────────
  tpl({
    eventType: 'featured.permission_request',
    category: 'admin',
    defaultPriority: 'important',
    defaultChannels: ['in_app', 'push'],
    title: (_, l) => tr(l, 'notifications.featuredRequestTitle'),
    body: ({ category, categoryLabel }, l) => category || categoryLabel
      ? tr(l, 'notifications.featuredRequestBodyIn', { category: featuredCategory(l, category, categoryLabel) })
      : tr(l, 'notifications.featuredRequestBody'),
    actionUrl: ({ postId }) => postId ? `/post/${postId}?featured_permission=1` : '/',
  }),
  tpl({
    eventType: 'featured.permission_accepted',
    category: 'admin',
    defaultPriority: 'normal',
    defaultChannels: ['in_app', 'push'],
    title: (_, l) => tr(l, 'notifications.featuredLiveTitle'),
    body: ({ category, categoryLabel }, l) => category || categoryLabel
      ? tr(l, 'notifications.featuredLiveBodyIn', { category: featuredCategory(l, category, categoryLabel) })
      : tr(l, 'notifications.featuredLiveBody'),
    actionUrl: ({ postId }) => postId ? `/post/${postId}` : '/featured',
  }),
  tpl({
    eventType: 'featured.permission_declined',
    category: 'admin',
    defaultPriority: 'low',
    defaultChannels: ['in_app'],
    title: (_, l) => tr(l, 'notifications.featuredDeclinedTitle'),
    body: (_, l) => tr(l, 'notifications.featuredDeclinedBody'),
    actionUrl: ({ postId }) => postId ? `/post/${postId}` : '/',
  }),

  // ── Layover crew (census-layover L144) ─────────────────────────────────────
  // A crewmate turned back to the airport and CHOSE, on that abort, to tell the
  // crew (services/layover/LayoverCrewAbortNotice.ts; flag
  // layover_crew_abort_notify_enabled, seeded FALSE by 3786). IN-APP ONLY: no
  // push, so no lock-screen preview carries it. The text is the whole
  // disclosure — no reason, time or place; `actor` is the name only when the
  // traveller shows their real name, otherwise "A crew member". Appended LAST so
  // every template row routerDecisionMatrix.ts indexes before it keeps its index.
  tpl({
    eventType: 'layover.crew.member_heading_back',
    category: 'airport',
    defaultPriority: 'normal',
    defaultChannels: ['in_app'],
    title: (_, l) => tr(l, 'notifications.crewHeadingBackTitle'),
    body: ({ actor }, l) => tr(l, 'notifications.crewHeadingBackBody', { actor: actor || tr(l, 'notifications.aCrewMemberFirst') }),
  }),

  // ── Telegraph coordination (census-telegraph T395 — §30A.6's COORDINATION) ──
  // Somebody in the conversation opened a coordination session or declared a
  // §9.1 quick state (services/telegraph/coordinationNotifications.ts decides
  // who is told). The words are FIXED per act: `act` is one of that module's
  // closed phrases, never the sender's note or place label, so no free text
  // reaches a lock screen. `actor` is the shown name only for a person who
  // shows their real name, else their @handle, else "Someone". Appended LAST so
  // every template row routerDecisionMatrix.ts indexes before it keeps its index.
  tpl({
    eventType: 'telegraph.coordination',
    category: 'telegraph',
    defaultPriority: 'important',
    defaultChannels: ['in_app', 'push'],
    title: (_, l) => tr(l, 'notifications.coordinationTitle'),
    body: ({ actor, act }, l) => tr(l, COORDINATION_ACTS[act as CoordinationAct] ?? 'notifications.coordinationBody', { actor: who(actor, l) }),
    actionUrl: ({ threadId }) => threadId ? `/messages/${threadId}` : '/messages',
  }),

  // ── A Plan's time confirmed (census-telegraph T397 — §30A.6's causal dedupe) ──
  // POST /meetups/:id/confirm-time used to push the RSVPs directly, outside the
  // ledger, so Compass Sense's report of the same change was a second
  // notification. It is now written here (services/notifications/
  // planNotifications.ts) with the change's causal id. The words are the old
  // push's words, unchanged. Appended LAST, as the coordination template was.
  tpl({
    eventType: 'plan.time_confirmed',
    category: 'plans',
    defaultPriority: 'important',
    defaultChannels: ['in_app', 'push'],
    title: ({ actor }, l) => tr(l, 'notifications.planTimeConfirmedTitle', { actor: actor || tr(l, 'notifications.theOrganizerFirst') }),
    body: ({ meetupTitle, when }, l) => tr(l, when ? 'notifications.planTimeConfirmedBodyWhen' : 'notifications.planTimeConfirmedBody', { meetup: meetupTitle || tr(l, 'notifications.yourMeetupFirst'), when }),
    actionUrl: ({ meetupId }) => meetupId ? `/meetup/${meetupId}` : '/',
  }),

  // ── Telegraph safety and kinds (wave 5 safety lane — census-telegraph T254/T395/T398) ──
  // services/telegraph/safetyNotifications.ts and messageNotifications.ts decide who
  // is told. Every word is FIXED: `signal` is one of SAFETY_SIGNAL_KINDS, never the
  // label, note or place the sender typed, and no announcement title or location
  // label ever reaches a lock screen. Appended LAST, as the templates above were.
  //
  // §19 P0 "SOS, safety escalation — Interruptive". `urgent` is the one existing
  // safety rule (quiet hours and push-off yield where the recipient's own
  // safety_override is on), and the name carries `sos`, which NotificationRouter's
  // Compass map reads as emergency_safety. Category `safe_return` is the safety
  // category the circle need-help alert already uses.
  tpl({
    eventType: 'telegraph.sos',
    category: 'safe_return',
    defaultPriority: 'urgent',
    defaultChannels: ['in_app', 'push'],
    title: (_, l) => tr(l, 'safety.alarmTitle'),
    body: ({ actor, signal }, l) => tr(l, SAFETY_SIGNALS[signal as SafetySignal] ?? 'safety.alarmBody', { actor: who(actor, l) }),
    actionUrl: ({ threadId }) => threadId ? `/messages/${threadId}` : '/messages',
  }),
  // §19 P1 "return state": the ALL CLEAR that ends a raised mode — safe_return.cleared's shape.
  tpl({
    eventType: 'telegraph.safety_all_clear',
    category: 'safe_return',
    defaultPriority: 'normal',
    defaultChannels: ['in_app', 'push'],
    title: (_, l) => tr(l, 'safety.allClearTitle'),
    body: ({ actor }, l) => tr(l, 'safety.allClearBody', { actor: who(actor, l) }),
    actionUrl: ({ threadId }) => threadId ? `/messages/${threadId}` : '/messages',
  }),
  // §30A.6 LOCATION, §19 P2. Category `location`: the privacy guard's Ghost Mode rule applies.
  tpl({
    eventType: 'telegraph.location',
    category: 'location',
    defaultPriority: 'important',
    defaultChannels: ['in_app', 'push'],
    title: ({ actor }, l) => who(actor, l),
    body: (_, l) => tr(l, 'notifications.locationSharedInChatBody'),
    actionUrl: ({ threadId }) => threadId ? `/messages/${threadId}` : '/messages',
  }),
  // §30A.5 ANNOUNCEMENT as §30A.6 COORDINATION, §19 P1.
  tpl({
    eventType: 'telegraph.announcement',
    category: 'telegraph',
    defaultPriority: 'important',
    defaultChannels: ['in_app', 'push'],
    title: ({ actor }, l) => who(actor, l),
    body: (_, l) => tr(l, 'notifications.announcementBody'),
    actionUrl: ({ threadId }) => threadId ? `/messages/${threadId}` : '/messages',
  }),
];

const TEMPLATE_MAP = new Map<string, NotificationTemplate>(
  TEMPLATES.map((t) => [t.eventType, t]),
);

export function getTemplate(eventType: string): NotificationTemplate | null {
  return TEMPLATE_MAP.get(eventType) ?? null;
}

import { DISPLAY_NAME_MAX_LENGTH, truncateDisplayName } from '../../lib/displayName'; import { SOURCE_LOCALE, tr, type MessageKey, type ServerLocale } from '../../i18n/index.js'; import type { CoordinationAct } from '../telegraph/coordinationNotifications.js'; import type { SafetySignal } from '../telegraph/safetyNotifications.js'; import { nameOrSomeone } from './noticeLanguage.js'; import { placeWordInside } from '../../lib/placeWords.js';

/** Param keys that carry a user's display name and must be length-capped. */
const NAME_PARAM_KEYS = ['actor', 'travelerName'] as const;

function capNameParams(params: Record<string, string>): Record<string, string> {
  let out = params;
  for (const key of NAME_PARAM_KEYS) {
    const val = out[key];
    if (typeof val === 'string' && val.length > DISPLAY_NAME_MAX_LENGTH) {
      if (out === params) out = { ...params };
      out[key] = truncateDisplayName(val);
    }
  }
  return out;
}

export function renderTemplate(
  eventType: string,
  rawParams: Record<string, string> = {}, locale: ServerLocale = SOURCE_LOCALE,
): { title: string; body: string; category: NotificationCategory; priority: NotificationPriority; channels: NotificationChannel[]; actionUrl?: string } | null {
  const tpl = getTemplate(eventType);
  if (!tpl) return null;
  const params = capNameParams(rawParams);
  return {
    title: tpl.title(params, locale),
    body: tpl.body(params, locale),
    category: tpl.category,
    priority: tpl.defaultPriority,
    channels: tpl.defaultChannels,
    actionUrl: tpl.actionUrl ? tpl.actionUrl(params) : undefined,
  };
}

// L144: appended to preserve all existing template indexes. Generic in-app-only disclosure.
const buddyAbortTemplate = tpl({ eventType:'layover.buddy.traveler_heading_back', category:'airport', defaultPriority:'normal', defaultChannels:['in_app'], title:(_, l) => tr(l, 'safety.bookedTravelerTitle'), body:(_, l) => tr(l, 'safety.bookedTravelerBody')});
TEMPLATES.push(buddyAbortTemplate); TEMPLATE_MAP.set(buddyAbortTemplate.eventType,buddyAbortTemplate);

// Owner, 2026-12-18 (safety reports are confidential): tells an administrator that an alert waits, and nothing about it. Appended to preserve all existing template indexes.
const buddySafetyAlertTemplate = tpl({ eventType: 'rent_buddy.safety_alert_open', category: 'admin', defaultPriority: 'urgent', defaultChannels: ['in_app', 'push'], title: (_, l) => tr(l, 'safety.buddyAlertTitle'), body: (_, l) => tr(l, 'safety.buddyAlertBody'), actionUrl: () => '/(rent-a-buddy)/admin/safety-alerts' });
TEMPLATES.push(buddySafetyAlertTemplate); TEMPLATE_MAP.set(buddySafetyAlertTemplate.eventType, buddySafetyAlertTemplate);

// Owner, 2026-12-19: a Buddy who keeps writing words like "my whatsapp" is an administrator's decision. Not an emergency: category `rent_buddy` and not `admin`, `important` and not `urgent`, so quiet hours and a switched-off push hold. Names nobody. Appended to preserve all existing template indexes.
const offAppCaseTemplate = tpl({ eventType: 'rent_buddy.off_app_case_open', category: 'rent_buddy', defaultPriority: 'important', defaultChannels: ['in_app', 'push'], title: (_, l) => tr(l, 'bookings.offAppTitle'), body: ({ count }, l) => tr(l, count ? 'bookings.offAppBody' : 'bookings.offAppBodySeveral', { count }), actionUrl: () => '/(rent-a-buddy)/admin/flags' });
TEMPLATES.push(offAppCaseTemplate); TEMPLATE_MAP.set(offAppCaseTemplate.eventType, offAppCaseTemplate);

// Owner, D18-2 (2026-12-22): somebody left the trip. Names the person and never the trip. Appended to preserve all existing template indexes.
const memberLeftTemplate = tpl({ eventType: 'trip.member_left', category: 'trips', defaultPriority: 'normal', defaultChannels: ['in_app', 'push'], title: ({ actor }, l) => tr(l, 'notifications.tripMemberLeftTitle', { actor: who(actor, l) }), body: (_, l) => tr(l, 'notifications.tripMemberLeftBody'), actionUrl: ({ tripId }) => tripId ? `/trip/${tripId}` : '/notifications' });
TEMPLATES.push(memberLeftTemplate); TEMPLATE_MAP.set(memberLeftTemplate.eventType, memberLeftTemplate);

// What the Rent a Buddy pages promise to tell a person (services/notifications/buddyNotices.ts). Appended to preserve all existing template indexes.
for (const template of [
  tpl({ eventType: 'rent_buddy.waitlist_match', category: 'rent_buddy', defaultPriority: 'normal', defaultChannels: ['in_app', 'push'], title: ({ city }, l) => tr(l, 'bookings.waitlistMatchTitle', { city: cityOr(l, city) }), body: (_, l) => tr(l, 'bookings.waitlistMatchBody'), actionUrl: ({ buddyId }) => buddyId ? `/(rent-a-buddy)/buddy/${buddyId}` : '/(rent-a-buddy)/search' }),
  tpl({ eventType: 'rent_buddy.waitlist_city_open', category: 'rent_buddy', defaultPriority: 'normal', defaultChannels: ['in_app', 'push'], title: ({ city }, l) => tr(l, 'bookings.waitlistOpenTitle', { city: cityOr(l, city) }), body: (_, l) => tr(l, 'bookings.waitlistOpenBody'), actionUrl: ({ city }) => city ? `/(rent-a-buddy)/search?city=${encodeURIComponent(city)}` : '/(rent-a-buddy)/search' }),
  tpl({ eventType: 'rent_buddy.offer_received', category: 'rent_buddy', defaultPriority: 'important', defaultChannels: ['in_app', 'push'], title: (_, l) => tr(l, 'bookings.offerReceivedTitle'), body: ({ city }, l) => tr(l, city ? 'bookings.offerReceivedBodyIn' : 'bookings.offerReceivedBody', { city }), actionUrl: ({ requestId }) => requestId ? `/(rent-a-buddy)/offers?requestId=${encodeURIComponent(requestId)}` : '/(rent-a-buddy)/my-bookings' }),
  tpl({ eventType: 'rent_buddy.application_approved', category: 'rent_buddy', defaultPriority: 'important', defaultChannels: ['in_app', 'push'], title: (_, l) => tr(l, 'bookings.applicationApprovedTitle'), body: (_, l) => tr(l, 'bookings.applicationApprovedBody'), actionUrl: () => '/(rent-a-buddy)/buddy-dashboard' }),
  tpl({ eventType: 'rent_buddy.application_rejected', category: 'rent_buddy', defaultPriority: 'important', defaultChannels: ['in_app', 'push'], title: (_, l) => tr(l, 'bookings.applicationRejectedTitle'), body: (_, l) => tr(l, 'bookings.applicationRejectedBody'), actionUrl: () => '/(rent-a-buddy)/buddy-dashboard' }),
]) { TEMPLATES.push(template); TEMPLATE_MAP.set(template.eventType, template); }

// The five personal notices of Compass (compass/CompassNoticeProducer.ts). They count people and never name one. Appended to preserve all existing template indexes.
for (const notice of [
  tpl({ eventType: 'compass.notice.new_recommendation', category: 'compass', defaultPriority: 'normal', defaultChannels: ['in_app', 'push'],
    title: ({ city }, l) => tr(l, 'notifications.compassPickTitle', { city: cityOr(l, city) }),
    body: ({ name }, l) => tr(l, 'notifications.compassPickBody', { place: name || tr(l, 'notifications.aPlaceFirst') }),
    actionUrl: ({ type, id }) => type === 'hidden_gem' ? `/gems/${id}` : `/(tabs)/discovery?compassPlaceId=${id}` }),
  tpl({ eventType: 'compass.notice.nearby_traveler', category: 'compass', defaultPriority: 'normal', defaultChannels: ['in_app', 'push'],
    title: (_, l) => tr(l, 'notifications.compassTravelersTitle'),
    body: ({ count, interest, city }, l) => tr(l, city ? 'notifications.compassTravelersBody' : 'notifications.compassTravelersBodyNoCity', { count: count || '2', city, interest: interestOr(l, interest) }),
    actionUrl: () => '/map?entry=compass' }),
  tpl({ eventType: 'compass.notice.trending_city', category: 'compass', defaultPriority: 'normal', defaultChannels: ['in_app', 'push'],
    title: ({ city }, l) => tr(l, 'notifications.compassTrendingTitle', { city: cityOr(l, city) }),
    body: ({ city }, l) => tr(l, 'notifications.compassTrendingBody', { city: cityOr(l, city) }),
    actionUrl: ({ city }) => `/trending?destination=${encodeURIComponent(city ?? '')}` }),
  tpl({ eventType: 'compass.notice.buddy_available', category: 'compass', defaultPriority: 'normal', defaultChannels: ['in_app', 'push'],
    title: ({ city }, l) => tr(l, 'notifications.compassBuddyTitle', { city: cityOr(l, city) }),
    body: (_, l) => tr(l, 'notifications.compassBuddyBody'),
    actionUrl: ({ id }) => `/(rent-a-buddy)/buddy/${id}` }),
  tpl({ eventType: 'compass.notice.event_match', category: 'compass', defaultPriority: 'normal', defaultChannels: ['in_app', 'push'],
    title: ({ city }, l) => tr(l, 'notifications.compassEventTitle', { city: cityOr(l, city) }),
    body: ({ interest }, l) => tr(l, 'notifications.compassEventBody', { interest: interestOr(l, interest) }),
    actionUrl: ({ id }) => `/event/${id}` }),
]) { TEMPLATES.push(notice); TEMPLATE_MAP.set(notice.eventType, notice); } /** Their producer always knows the city and the interest; without one the sentence is still whole. */ const cityOr = (l: ServerLocale, city: string | undefined): string => city || tr(l, 'notifications.yourCity'), interestOr = (l: ServerLocale, interest: string | undefined): string => placeWordInside(l, interest || 'travel');

// ── What the templates share ─────────────────────────────────────────────────

/** A template as it is written above: its texts always get a language. */
type WrittenTemplate = Omit<NotificationTemplate, 'title' | 'body'> & Record<'title' | 'body', (params: Record<string, string>, l: ServerLocale) => string>;

/** Whoever did it. A producer that has no name for them passes none. */
function who(actor: string | undefined, l: ServerLocale): string {
  return nameOrSomeone(l, actor);
}

/** A text with two optional parts is four whole messages: this picks one. */
function oneOf(first: unknown, second: unknown, neither: MessageKey, onlyFirst: MessageKey, onlySecond: MessageKey, both: MessageKey): MessageKey {
  if (first) return second ? both : onlyFirst;
  return second ? onlySecond : neither;
}

/** What a stamp can be earned for that is no place. Each has a sentence of its own; producers pass the key as `achievement`. */
export const STAMP_ACHIEVEMENTS = {
  trip_planning: 'notifications.stampEarnedForTripPlanning',
  travels: 'notifications.stampEarnedForTravels',
  trip: 'notifications.stampEarnedForTrip',
  hidden_gem: 'notifications.stampEarnedForHiddenGem',
  first_postcard: 'notifications.stampEarnedForFirstPostcard',
  safe_return: 'notifications.stampEarnedForSafeReturn',
  rent_a_buddy: 'notifications.stampEarnedForRentABuddy',
  verification: 'notifications.stampEarnedForVerification',
  first_event_joined: 'notifications.stampEarnedForFirstEventJoined',
  first_event_hosted: 'notifications.stampEarnedForFirstEventHosted',
  event_regular: 'notifications.stampEarnedForEventRegular',
  food_events: 'notifications.stampEarnedForFoodEvents',
  live_music: 'notifications.stampEarnedForLiveMusic',
  outdoors: 'notifications.stampEarnedForOutdoors',
  event: 'notifications.stampEarnedForEvent',
  achievement: 'notifications.stampEarnedForAchievement',
} as const satisfies Record<string, MessageKey>;
export type StampAchievement = keyof typeof STAMP_ACHIEVEMENTS;

/** The sentence for each act of services/telegraph/coordinationNotifications.ts. */
const COORDINATION_ACTS: Record<CoordinationAct, MessageKey> = {
  SESSION_STARTED: 'notifications.coordinationBodySessionStarted',
  ON_MY_WAY: 'notifications.coordinationBodyOnMyWay',
  ARRIVED: 'notifications.coordinationBodyArrived',
  RUNNING_LATE: 'notifications.coordinationBodyRunningLate',
  CANT_MAKE_IT: 'notifications.coordinationBodyCantMakeIt',
  START_WITHOUT_ME: 'notifications.coordinationBodyStartWithoutMe',
  HEADING_BACK: 'notifications.coordinationBodyHeadingBack',
};

/** The sentence for each signal of services/telegraph/safetyNotifications.ts. */
const SAFETY_SIGNALS: Record<SafetySignal, MessageKey> = {
  need_help: 'safety.alarmBody_need_help',
  heads_up: 'safety.alarmBody_heads_up',
  all_clear: 'safety.alarmBody_all_clear',
};

/** Where somebody was mentioned: named or not, one sentence each. */
const TAGGED_IN: Partial<Record<string, readonly [named: MessageKey, unnamed: MessageKey]>> = {
  post: ['notifications.taggedBodyPost', 'notifications.taggedBodyPostNobody'],
  comment: ['notifications.taggedBodyComment', 'notifications.taggedBodyCommentNobody'],
  reply: ['notifications.taggedBodyReply', 'notifications.taggedBodyReplyNobody'],
  message: ['notifications.taggedBodyMessage', 'notifications.taggedBodyMessageNobody'],
};
function taggedBody(l: ServerLocale, mentionedIn: string | undefined, handle: string | undefined): string {
  const [named, unnamed] = TAGGED_IN[mentionedIn ?? ''] ?? [];
  if (!named || !unnamed) return tr(l, 'notifications.taggedBody');
  return tr(l, handle ? named : unnamed, { who: `@${handle}` });
}

/** The words for a Circle check-in's stored type; a label somebody typed stays as it is. */
const CHECKIN_STATUS: Partial<Record<string, MessageKey>> = {
  arrived: 'notifications.circleStatus_arrived',
  with_group: 'notifications.circleStatus_with_group',
  leaving: 'notifications.circleStatus_leaving',
  safe: 'notifications.circleStatus_safe',
};
const checkinStatus = (l: ServerLocale, status: string): string => {
  const key = CHECKIN_STATUS[status];
  return key ? tr(l, key) : status;
};

/** A category of the Featured hub (PORTAVA_FEATURED_CATEGORY, routes/adminFeatured.ts), or the label it was given. */
const FEATURED_CATEGORY: Partial<Record<string, MessageKey>> = {
  best_video: 'notifications.featured_best_video',
  best_hidden_gem: 'notifications.featured_best_hidden_gem',
  best_nightlife: 'notifications.featured_best_nightlife',
  best_restaurant: 'notifications.featured_best_restaurant',
  best_adventure: 'notifications.featured_best_adventure',
  best_photo: 'notifications.featured_best_photo',
};
const featuredCategory = (l: ServerLocale, category: string | undefined, label: string | undefined): string => {
  const key = FEATURED_CATEGORY[category ?? ''];
  return key ? tr(l, key) : label ?? category ?? '';
};

/** Where a missing person was last and when they were expected back: one whole sentence for each combination of what is known. */
const safeReturnAlertBody = ({ area, place, planUnchecked, missedTime: time }: Record<string, string>, l: ServerLocale): string => {
  const about = place ? 'alertBodyPlace' : planUnchecked ? 'alertBodyPlanUnchecked' : 'alertBody';
  const unknown = area ? (time ? '' : 'TimeUnknown') : (time ? 'AreaUnknown' : 'AreaAndTimeUnknown');
  return tr(l, `safety.${about}${unknown}`, { place, area, time });
};
