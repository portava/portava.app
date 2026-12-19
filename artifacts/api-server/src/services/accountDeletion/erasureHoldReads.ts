/** The reads behind erasureHolds.ts, one for each table.
 *
 * Every table and column is written out where it is read. check:write-path-columns
 * compares those names with the live schema, and it cannot follow a name that
 * arrives in a variable. The lists in erasureHolds.ts are typed from these maps,
 * so an entry there without a read here does not compile. */
import { restrictionsCiteTrustEvents, type TrustEventCitationRead } from '../trust/TrustRestrictionService.js';

type Read = (sc: any) => any;

/** Ids of rows that belong to an account. The caller adds the owner filter. */
export const OWNED_READS = {
  profiles: sc => sc.from('profiles').select('id'),
  trip_subgroups: sc => sc.from('trip_subgroups').select('id'),
  reports: sc => sc.from('reports').select('id'),
  moderation_reports: sc => sc.from('moderation_reports').select('id'),
  shared_moments: sc => sc.from('shared_moments').select('id'),
  trust_events: sc => sc.from('trust_events').select('id'),
  rent_buddy_profiles: sc => sc.from('rent_buddy_profiles').select('id'),
  rent_buddy_bookings: sc => sc.from('rent_buddy_bookings').select('id'),
  rent_buddy_requests: sc => sc.from('rent_buddy_requests').select('id'),
  rent_buddy_reviews: sc => sc.from('rent_buddy_reviews').select('id'),
  shared_moment_contributions: sc => sc.from('shared_moment_contributions').select('id'),
  media_assets: sc => sc.from('media_assets').select('id'),
  post_destination_references: sc => sc.from('post_destination_references').select('id'),
} satisfies Record<string, Read>;
export type OwnedTable = keyof typeof OWNED_READS;

/** The columns that refer to one of those rows. */
export const REFERENCE_READS = {
  message_threads: { circle_owner_id: sc => sc.from('message_threads').select('circle_owner_id') },
  trip_plan_items: { subgroup_id: sc => sc.from('trip_plan_items').select('subgroup_id') },
  report_evidence: { report_id: sc => sc.from('report_evidence').select('report_id') },
  live_place_recaps: { moment_id: sc => sc.from('live_place_recaps').select('moment_id') },
  rent_buddy_bookings: { buddy_id: sc => sc.from('rent_buddy_bookings').select('buddy_id') },
  rab_accepted_segment_terms: { buddy_id: sc => sc.from('rab_accepted_segment_terms').select('buddy_id'), booking_id: sc => sc.from('rab_accepted_segment_terms').select('booking_id') },
  rab_experience_editions: { buddy_id: sc => sc.from('rab_experience_editions').select('buddy_id') },
  rab_introductions: { recipient: sc => sc.from('rab_introductions').select('recipient'), booking_id: sc => sc.from('rab_introductions').select('booking_id') },
  rab_proposal_effort: { buddy_id: sc => sc.from('rab_proposal_effort').select('buddy_id') },
  rab_provider_evidence: { buddy_id: sc => sc.from('rab_provider_evidence').select('buddy_id') },
  rab_radar_deliveries: { buddy_id: sc => sc.from('rab_radar_deliveries').select('buddy_id'), request_id: sc => sc.from('rab_radar_deliveries').select('request_id') },
  rab_radar_preferences: { buddy_id: sc => sc.from('rab_radar_preferences').select('buddy_id') },
  rab_rescue_responses: { buddy: sc => sc.from('rab_rescue_responses').select('buddy') },
  rent_buddy_earnings_entries: { booking_id: sc => sc.from('rent_buddy_earnings_entries').select('booking_id') },
  rent_buddy_booking_payments: { booking_id: sc => sc.from('rent_buddy_booking_payments').select('booking_id') },
  rent_buddy_policy_flags: { booking_id: sc => sc.from('rent_buddy_policy_flags').select('booking_id') },
  rent_buddy_safety_events: { booking_id: sc => sc.from('rent_buddy_safety_events').select('booking_id') },
  rent_buddy_support_reports: { booking_id: sc => sc.from('rent_buddy_support_reports').select('booking_id') },
  rab_appointment_notices: { offer_id: sc => sc.from('rab_appointment_notices').select('offer_id') },
  rab_approach_grants: { booking_id: sc => sc.from('rab_approach_grants').select('booking_id') },
  rab_cash_reports: { booking_id: sc => sc.from('rab_cash_reports').select('booking_id') },
  rab_gap_feedback: { booking_id: sc => sc.from('rab_gap_feedback').select('booking_id') },
  rab_gap_recovery_consents: { booking_id: sc => sc.from('rab_gap_recovery_consents').select('booking_id') },
  rab_internal_holds: { booking_id: sc => sc.from('rab_internal_holds').select('booking_id') },
  rab_intro_trials: { booking_id: sc => sc.from('rab_intro_trials').select('booking_id') },
  rab_late_rescues: { offer_id: sc => sc.from('rab_late_rescues').select('offer_id'), successor: sc => sc.from('rab_late_rescues').select('successor') },
  rab_meetup_devices: { booking_id: sc => sc.from('rab_meetup_devices').select('booking_id') },
  rab_owner_absences: { booking_id: sc => sc.from('rab_owner_absences').select('booking_id') },
  rab_owner_operations: { booking_id: sc => sc.from('rab_owner_operations').select('booking_id') },
  rab_payer_reservations: { booking_id: sc => sc.from('rab_payer_reservations').select('booking_id') },
  rab_pilot_delays: { booking_id: sc => sc.from('rab_pilot_delays').select('booking_id') },
  rab_plan_positions: { origin: sc => sc.from('rab_plan_positions').select('origin') },
  rab_referral_requests: { booking_id: sc => sc.from('rab_referral_requests').select('booking_id') },
  rab_rescue_meetups: { offer_id: sc => sc.from('rab_rescue_meetups').select('offer_id') },
  rab_rescue_routes: { booking_id: sc => sc.from('rab_rescue_routes').select('booking_id') },
  rab_served_segments: { booking_id: sc => sc.from('rab_served_segments').select('booking_id') },
  rab_service_members: { booking_id: sc => sc.from('rab_service_members').select('booking_id') },
  rab_service_plans: { anchor: sc => sc.from('rab_service_plans').select('anchor') },
  rab_trip_projections: { offer_id: sc => sc.from('rab_trip_projections').select('offer_id'), request_id: sc => sc.from('rab_trip_projections').select('request_id') },
  rab_gap_briefs: { request_id: sc => sc.from('rab_gap_briefs').select('request_id') },
  rab_pilot_enrollments: { request_id: sc => sc.from('rab_pilot_enrollments').select('request_id') },
  rab_review_appeals: { review_id: sc => sc.from('rab_review_appeals').select('review_id') },
  rab_review_effects: { review_id: sc => sc.from('rab_review_effects').select('review_id') },
} satisfies Record<string, Record<string, Read>>;
/** The same for a table that another service owns (check:trust-table-ownership). That
 * service is asked, and it answers yes, no or unavailable, never with a row. */
export const SERVICE_READS = {
  trust_restrictions: { source_event_id: restrictionsCiteTrustEvents },
} satisfies Record<string, Record<string, (sc: any, ids: readonly string[]) => Promise<TrustEventCitationRead>>>;
type ReferencesIn<M> = { [T in keyof M & string]: readonly [table: T, column: keyof M[T] & string] }[keyof M & string];
type OwnReference = ReferencesIn<typeof REFERENCE_READS>;
type ServiceReference = ReferencesIn<typeof SERVICE_READS>;
export type Reference = OwnReference | ServiceReference;
export const isServiceReference = (reference: Reference): reference is ServiceReference => reference[0] in SERVICE_READS;
export const readReference = (sc: any, [table, column]: OwnReference): any => (REFERENCE_READS as Record<string, Record<string, Read>>)[table]![column]!(sc);

/** Ledgers that name the account itself. */
export const LEDGER_READS = {
  creator_attributions: sc => sc.from('creator_attributions').select('id'),
  creator_earning_entries: sc => sc.from('creator_earning_entries').select('id'),
  rent_buddy_earnings_entries: sc => sc.from('rent_buddy_earnings_entries').select('id'),
} satisfies Record<string, Read>;

/** Asks only whether the table is there: no row is read. */
export const PRESENCE_READS = {
  trail_fare_instructions: sc => sc.from('trail_fare_instructions').select('*').limit(0),
  trail_party_funding: sc => sc.from('trail_party_funding').select('*').limit(0),
  roam_occurrences: sc => sc.from('roam_occurrences').select('*').limit(0),
  roam_parties: sc => sc.from('roam_parties').select('*').limit(0),
  roam_trip_links: sc => sc.from('roam_trip_links').select('*').limit(0),
  trip_reservation_links: sc => sc.from('trip_reservation_links').select('*').limit(0),
} satisfies Record<string, Read>;
