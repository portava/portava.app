// This module is also exercised directly by the API route tests. Keep it
// independent of React Native, session observers and the HTTP transport.
export type MemorySearchIntent =
  | { kind: 'mine' }
  | { kind: 'mine_place'; placeId: string }
  | { kind: 'public'; ownerId: string }
  /**
   * SHARED_CREW: the crew's Memories of one trip, served as a UNION of the
   * trip's current accepted crew members' per-owner derivatives.
   *
   * This is the one intent whose answer can come back PARTIAL, which is why its
   * page is its own type below rather than more optional fields on the shared
   * one.
   */
  | { kind: 'crew_trip'; tripId: string };

export interface MemorySearchHit {
  memoryId: string;
  score: number;
  /** §15's seven ranking dimensions, per hit. A rank with no derivation is not a rank. */
  dimensions: Record<string, number>;
  /** The projected row — only the fields the derivative's whitelist allows. */
  row: Record<string, unknown>;
}

export interface MemorySearchCapabilities {
  intents: string[];
  namespaces: string[];
  unreachableNamespaces: Record<string, string>;
  rankingDimensions: string[];
  /** §15's weights. `privacy_eligibility` is 0 — it is a gate, not a contributor. */
  rankingWeights: Record<string, number>;
  engineVersion: string;
  /** H111: `none`. The scorer is token overlap; no model is called. */
  semanticIndex: 'none';
  projectionsByNamespace: Record<string, string[]>;
  /**
   * SHARED_CREW's ceilings, arriving with the page for the same reason
   * `semanticIndex` does: so a client can render what the answer does NOT cover.
   * `memberBound` is the crew size past which a union is certainly partial.
   */
  crewUnion?: { partialPolicy: string; memberBound: number };
}

/** Why a crew member is not in the union. Never absent on a withheld member. */
export type CrewWithholdReason = 'derivative_revoked' | 'derivative_unavailable' | 'over_member_bound';

/**
 * One crew member's line in a crew union.
 *
 * `matchCount` is NULL for a withheld member and never 0. 0 would be a claim
 * about the world — "this person has no memories of the trip" — and we do not
 * know it: we either did not look or looked and failed. Rendering a withheld
 * member as an empty one is the §28.11 failure in a single field.
 */
export interface CrewMemberDisclosure {
  memberId: string;
  state: 'served' | 'withheld';
  reason: CrewWithholdReason | null;
  detail: string | null;
  matchCount: number | null;
}

export interface MemorySearchPage {
  peopleComplete?: boolean;
  audienceWithheldCount?: number;
  hits: MemorySearchHit[];
  /**
   * How many rows the DETERMINISTIC filters selected, before ranking or limit.
   * §15 / H111: a semantic query may only reorder what the filters selected, so
   * this can never be smaller than the number of hits.
   */
  deterministicMatchCount: number;
  semanticRerankApplied: boolean;
  namespace: string;
  projectionId: string;
  engineVersion: string;
  capabilities: MemorySearchCapabilities;
}

/**
 * The answer to a `crew_trip` search.
 *
 * `members`, `withheldMembers` and `unionComplete` are REQUIRED, not optional,
 * and that is the point of having a separate type: a crew union can succeed for
 * four of six people and still be a 200, so a surface must not be able to render
 * `hits` without also being handed the gap beside them. The server does not
 * refuse the whole search when one member's derivative is revoked — that would
 * let one person's privacy decision blank the crew's shared memory for everyone,
 * and the refusal itself would announce that somebody revoked something.
 */
export interface MemoryCrewSearchPage extends MemorySearchPage {
  tripId: string;
  /** Every current accepted crew member, served or withheld. */
  members: CrewMemberDisclosure[];
  /** Just the withheld ones, so they cannot be missed by not filtering. */
  withheldMembers: CrewMemberDisclosure[];
  /** FALSE whenever any member or any row was withheld. Read it before `hits`. */
  unionComplete: boolean;
  crewSize: number;
  /** Rows the §23 audience ladder removed. A short page is not a complete one. */
  audienceWithheldCount: number;
  memberBound: number;
  partialPolicy: string;
}

const scope = {
  mine: ['PRIVATE_PERSONAL', 'MemoryTimelineProjection'],
  mine_place: ['PRIVATE_PERSONAL', 'PlaceMemoryProjection'],
  public: ['PUBLIC', 'PublicMemoryProjection'],
  crew_trip: ['SHARED_CREW', 'TripMemoryProjection'],
} as const;
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const count = (n: number) => Number.isSafeInteger(n) && n >= 0;
const record = (v: unknown) => !!v && typeof v === 'object' && !Array.isArray(v);

function matchesCrew(page: MemoryCrewSearchPage, trip: string) {
  if (page.tripId !== trip || typeof page.unionComplete !== 'boolean' || !count(page.crewSize)
    || !Array.isArray(page.members) || page.members.length !== page.crewSize || !Array.isArray(page.withheldMembers)
    || !count(page.audienceWithheldCount) || !count(page.memberBound) || !page.partialPolicy) return false;
  const missing = new Set<string>();
  const seen = new Set<string>();
  for (const member of page.members) {
    if (!member?.memberId || seen.has(member.memberId)) return false;
    seen.add(member.memberId);
    if (member.state === 'withheld' && member.matchCount === null && member.reason) missing.add(member.memberId);
    else if (member.state !== 'served' || member.matchCount === null || !count(member.matchCount)) return false;
  }
  if (page.unionComplete && (missing.size || page.audienceWithheldCount || page.peopleComplete === false)) return false;
  return page.withheldMembers.length === missing.size && page.withheldMembers.every(m =>
    m?.state === 'withheld' && m.matchCount === null && missing.delete(m.memberId));
}

/** The server chooses the projection and ordering. Reject a response for a
 * different audience or with an ambiguous link before displaying any titles. */
export function matchesSearchPage(value: unknown, intent: MemorySearchIntent, limit: number): value is MemorySearchPage {
  if (!record(value)) return false;
  const page = value as MemorySearchPage;
  const expected = scope[intent.kind];
  const caps = page.capabilities;
  if (!expected || page.namespace !== expected[0] || page.projectionId !== expected[1]
    || !Array.isArray(page.hits) || page.hits.length > limit || !count(page.deterministicMatchCount)
    || page.hits.length > page.deterministicMatchCount || typeof page.semanticRerankApplied !== 'boolean'
    || typeof page.engineVersion !== 'string' || !page.engineVersion || page.engineVersion !== caps?.engineVersion
    || !record(caps.rankingWeights) || !Array.isArray(caps.rankingDimensions) || !caps.rankingDimensions.length
    || (page.peopleComplete !== undefined && typeof page.peopleComplete !== 'boolean')
    || (page.audienceWithheldCount !== undefined && !count(page.audienceWithheldCount))) return false;
  if (intent.kind === 'crew_trip' && !matchesCrew(page as MemoryCrewSearchPage, intent.tripId)) return false;
  const seen = new Set<string>();
  for (const hit of page.hits) {
    if (typeof hit?.memoryId !== 'string' || !uuid.test(hit.memoryId) || seen.has(hit.memoryId)
      || !Number.isFinite(hit.score) || !record(hit.row) || hit.row.memory_id !== hit.memoryId
      || !record(hit.dimensions) || !caps.rankingDimensions.every(d => typeof d === 'string'
        && Number.isFinite(hit.dimensions[d]) && Number.isFinite(caps.rankingWeights[d]))) return false;
    if (intent.kind === 'public' && hit.row.owner_id !== intent.ownerId) return false;
    if (intent.kind === 'mine_place' && hit.row.place_id !== intent.placeId && hit.row.canonical_location_id !== intent.placeId) return false;
    seen.add(hit.memoryId);
  }
  return true;
}
