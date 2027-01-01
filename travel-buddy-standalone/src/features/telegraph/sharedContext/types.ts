/**
 * Telegraph §3.4's projection contract, client side.
 *
 * These types mirror `artifacts/api-server/src/services/telegraph/sharedContext.ts`
 * field for field. They are declared (not imported) because the client and the
 * server are separate TypeScript projects with no shared package; the
 * `railBehavior` tests pin the enum values so a server-side rename that this
 * file does not follow turns a test red rather than rendering an empty rail.
 */

export type TelegraphObjectType =
  | 'TRIP'
  | 'TRIP_STAGE'
  | 'PLAN'
  | 'EVENT'
  | 'MEETUP'
  | 'ROUTE'
  | 'BOOKING'
  | 'PLACE'
  | 'HIDDEN_GEM'
  | 'MAP_PIN'
  | 'NEIGHBORHOOD'
  | 'MEETUP_POINT'
  | 'PROFILE'
  | 'POST'
  | 'HIGHLIGHT'
  | 'MEMORY'
  | 'MEMORY_NOTE'
  | 'STAMP'
  | 'BUDDY_SERVICE'
  | 'VISA_CARD'
  | 'WANT_TO_DO';

export type SharedRelationship =
  | 'CREATED_BY_ME_JOINED_BY_THEM'
  | 'CREATED_BY_THEM_JOINED_BY_ME'
  | 'BOTH_PARTICIPANTS'
  | 'BOTH_PROMOTED';

export type TelegraphAction =
  | 'ADD_TO_TRIP'
  | 'CREATE_PLAN'
  | 'JOIN_PLAN'
  | 'LEAVE_PLAN'
  | 'MEET_HERE'
  | 'SHARE_PLACE'
  | 'SHARE_ROUTE'
  | 'VOTE'
  | 'SHARE_AVAILABILITY'
  | 'SHARE_LOCATION'
  | 'SPLIT_RIDE'
  | 'CHECK_IN_SAFE'
  | 'RETURN_TO_GROUP'
  | 'DO_THIS_NOW';

export type SharedContextBand =
  | 'HAPPENING_NOW'
  | 'STARTING_SOON'
  | 'TODAY'
  | 'UPCOMING'
  | 'ACTIVE_TRIP'
  | 'UNRESOLVED'
  | 'PAST';

export interface SharedContextItem {
  objectType: TelegraphObjectType;
  objectId: string;
  currentVersion?: string;
  title: string;
  startsAt?: string; /** An event: the zone of its place. */ timezone?: string | null;
  endsAt?: string;
  relationship: SharedRelationship;
  status: string;
  availableActions: TelegraphAction[];
  orderBand: SharedContextBand;
  eventAttendance?: Array<{ userId: string; label: string }> | null;
}

export interface TelegraphSharedContextProjection {
  conversationId: string;
  generatedAt: string;
  now: SharedContextItem[];
  upcoming: SharedContextItem[];
  unresolved: SharedContextItem[];
  past: SharedContextItem[];
}

export type RailMode = 'EXPANDED_NOW' | 'COMPACT_UPCOMING' | 'COLLAPSED_SUMMARY' | 'EMPTY';

export interface SharedContextResponse {
  sharedContext: TelegraphSharedContextProjection;
  railMode: RailMode;
  collapsedSummary: string;
  /** True when a resolver read failed: the rail is unknown, not empty. */
  incomplete: boolean;
  refusedCount: number;
  /**
   * census-telegraph T264: shared events this viewer attended that were CANCELLED — the id their
   * rail held and the word, nothing else. Beside the projection, never in it (the event itself is
   * withheld). Absent from an older server.
   */
  cancellations?: SharedContextCancellation[];
}

/** census-telegraph T264 — the server's minimal cancellation notice. */
export interface SharedContextCancellation {
  objectType: 'EVENT';
  objectId: string;
  status: 'cancelled';
}

export interface ConversationHeaderParticipant {
  userId: string;
  availability: {
    enabled: boolean;
    state: string | null;
    intents: string[];
    expiresAt: string | null;
  };
  safePresence: {
    label: string | null;
    venue: string | null;
    checkedIn: boolean;
    stale: boolean;
    expiresAt?: string | null;
  } | null;
  /**
   * Who this is, as the SERVER presents them to the viewer (census-telegraph T295
   * §45c): the name only when they chose to show it. Null when it could not be
   * read; absent from an older server.
   */
  identity?: { handle: string | null; name: string | null; avatarUrl: string | null } | null;
}

export interface ConversationHeaderResponse {
  threadId: string;
  threadType: string;
  participants: ConversationHeaderParticipant[];
  availabilityEnabled: boolean;
  /**
   * What the chat is called and the trip, circle or event it belongs to. Null, or without an id, where that is closed to the
   * viewer. Both are absent for a chat of two people, for a booking and from an older server: then the link says it.
   */
  title?: string | null;
  context?: { kind: 'trip' | 'circle' | 'event'; id: string | null } | null;
}
