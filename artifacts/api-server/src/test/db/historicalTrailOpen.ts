// Exercise the retired wire shape against both historical and combined schemas.
// The active endpoint only writes to the consent-gated private history.
import { z } from "zod";
import { recommendationIdFor } from "../../lib/discoveryRecommendationId.js";
import {
  DISCOVERY_EVENT_SCHEMA_VERSION,
  DISCOVERY_EVENT_PRIVACY_CLASS,
} from "../../lib/discoveryRecommendationRecord.js";

/** `04` §4's own token. */
export const TRAIL_OPEN_EVENT_TYPE = "trail_open" as const;

/** The surface the row is written on (see the header). */
export const TRAIL_OPEN_SURFACE = "discovery" as const;

/** The item id of a Trail: a prefix no place, event or post id carries. */
export function trailOpenItemId(trailId: string): string {
  return `trail/${trailId.toLowerCase()}`;
}

const TRAIL_OPEN_TOKEN_DOMAIN = "trail_open";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const trailOpenBodySchema = z.object({
  trail_id:        z.string().regex(UUID_RE, "trail_id must be a UUID"),
  client_event_id: z.string().regex(UUID_RE, "client_event_id must be a UUID"),
  session_id:      z.string().regex(UUID_RE, "session_id must be a UUID").nullish(),
  schema_version:  z.unknown().optional(),
}).strict();
export type TrailOpenBody = z.infer<typeof trailOpenBodySchema>;

/** The row's token: (caller, open, Trail) and nothing else — no clock — so a retry collides with its first landing. */
export function trailOpenTokenFor(userId: string, clientEventId: string, trailId: string): string {
  return recommendationIdFor({
    userId,
    sessionId: `${TRAIL_OPEN_TOKEN_DOMAIN}:${clientEventId.toLowerCase()}`,
    servedAt:  "",
    surface:   TRAIL_OPEN_SURFACE,
    position:  0,
    itemId:    trailOpenItemId(trailId),
  });
}
export function trailOpenRowFor(userId: string, body: TrailOpenBody, receivedAt: string) {
  return {
    event_type:        TRAIL_OPEN_EVENT_TYPE,
    item_id:           trailOpenItemId(body.trail_id),
    item_kind:         null,
    surface:           TRAIL_OPEN_SURFACE,
    user_id:           userId,
    session_id:        body.session_id ? body.session_id.toLowerCase() : null,
    served_at:         receivedAt,
    outcome:           "analytics",
    outcome_at:        receivedAt,
    recommendation_id: trailOpenTokenFor(userId, body.client_event_id, body.trail_id),
    schema_version:    DISCOVERY_EVENT_SCHEMA_VERSION,
    privacy_class:     DISCOVERY_EVENT_PRIVACY_CLASS,
  };
}
