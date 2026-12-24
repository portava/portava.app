/** A ruling for every column that can keep a person's id after the account is gone.
 *
 * Deleting the identity clears what has a foreign key to it. These columns have none,
 * so each needs somebody to say what happens. checkDeletionCoverage.ts reads the
 * columns from the dump and from the migrations (personColumns.ts) and fails for one
 * that is not here. What it cannot see: an id inside jsonb, and one in a column whose
 * name does not say person. GENERAL_NAMES has those that were found by reading, and
 * nothing says that there are no others.
 *
 * `gone` and `no person` are facts. `clear`, `remove name` and `keep` are PROPOSALS:
 * the owner has not decided yet, and until then those ids stay. Nobody may read this
 * list as a decision, and no code acts on it.
 *
 *   gone         the deletion clears it today, by the step or with the row it names
 *   no person    the name of the column suggests a person, and it holds none
 *   clear        delete the row, or take the person out of the list
 *   remove name  the row stays without this person
 *   keep         a record of money, of a decision or of evidence needs it
 *
 * One line is: ruling | table | columns | what it holds. */
export const RULINGS = ['gone', 'no person', 'clear', 'remove name', 'keep'] as const;
export type Ruling = (typeof RULINGS)[number];
export interface LeftoverId { table: string; columns: string[]; ruling: Ruling; holds: string }

const LIST = `
no person | discovery_daily_trend_counts | subject_key | 4048 aggregates place and neighborhood keys for groups of at least fifteen travelers
clear | rent_buddy_landmark_photos | owner_id | 4045 keeps the uploader until the storage worker removes the bytes. Verify cleanup before removing the record.
keep | creator_booking_rate_editions | approved_by published_by | 4076 records two distinct signers for financial terms. Proposed only. Confirm the audit period and restrict access before rollout.
gone | compass_memories | user_id | what Compass learned about them (delete_compass_memories)
gone | intel_observations | actor_id | reports about places, under a contributor number (erase_intel_contributions)
gone | intel_confirmations | actor_id | confirmations of such reports (erase_intel_contributions)
gone | intel_evidence | actor_id | evidence for such reports (erase_intel_contributions)
gone | intel_presence_verifications | actor_id | whether they were near the place (erase_intel_contributions)
gone | intel_attributions | actor_id | which reports proved right (erase_intel_contributions)
gone | intel_scoped_trust | actor_id | how reliable their reports were (erase_intel_contributions)
gone | memory_event_outbox | policy_owner_id | news about their memories that was not sent yet (erase_derived_memory)
gone | memory_domain_events | actor_user_id | the history of a memory or highlight (with the memory or highlight)
gone | media_caption_translation_artifacts | owner_user_id | translated captions of their media (erase_canonical_account_media)
gone | media_dubbing_artifacts | owner_user_id | dubbed sound of their media (erase_canonical_account_media)
gone | media_derivative_jobs | owner_user_id | work on their media (with the media record)
gone | media_caption_asr_consents | owner_user_id | permission to caption (with the media record)
gone | media_caption_translation_consents | owner_user_id | permission to translate (with the media record)
gone | media_dubbing_consents | owner_user_id | permission to dub (with the media record)
gone | media_visual_embeddings | owner_id | what a picture looks like (with the media record)
gone | media_visual_index_consents | owner_id | permission to index a picture (with the media record)
gone | layover_certified_computations | user_id | how long a layover leaves (with the layover session)
gone | message_edits | editor_id | earlier texts of their message (with the message)
gone | safe_return_start_receipts | user_id | that a safe return was started (with the safe return)
gone | user_deletion_requests | execution_subject_id | whose identity is being deleted (cleared when the receipt is completed)
gone | account_table_ruling_now | user_id | whose row a step of the deletion changes right now (apply_account_table_ruling removes it before it answers)
no person | event_menu_contexts | seen_ids hidden_ids | events shown and hidden in a menu
no person | event_menu_legacy_actions | owner_item | the plan item an event became
no person | event_trips_group_reviews | candidate | the event a group looks at
no person | intel_state_snapshot_versions | subject_id | a place
no person | discovery_admin_audit_events | subject_id | a Trail, a link between Trails or a place
no person | trend_integrity_reviews | subject_id | a Trail or a place
no person | highlight_revocation_log | subject_id | a memory or a highlight
clear | memory_events | subject_id | whom somebody followed; for other subjects a place, a post or a session in their own ledger
clear | memory_feedback | subject_id | that somebody hid what the assistant remembers about whom they follow
clear | memory_projections | subject_id | what the assistant remembers about whom somebody follows, with the name in a sentence
no person | payment_transactions | subject_id | the booking or order a payment is for

clear | friend_requests | requester_id recipient_id | who asked whom to be friends
clear | user_friendships | user_a user_b | who is friends with whom
clear | message_reactions | user_id | reactions to messages of other people
clear | media_stamp_reactions | user_id | stamps on posts of other people
clear | media_ranking_snapshots | viewer_id | what was shown to them, and in which order
gone | media_generation_jobs | owner_user_id | pictures and videos they asked for, with the request text (erase_generated_media)
clear | canonical_events | actor_id subject_id | what they did in the app, one row for each action; the table refuses a DELETE
clear | map_telemetry_events | viewer_id | use of the map, kept for 90 days
clear | map_telemetry_drops | viewer_id | lost use data of the map, kept for 90 days
clear | locate_friends_sessions | created_by | a shared live location they started, 12 hours at most
clear | locate_friends_members | user_id | who took part in one
clear | locate_friends_positions | user_id | the last position in one
clear | locate_friends_audit | actor_id | when a position was shared, without the position
clear | compass_eligibility_logs | author_id | why a post of theirs was not shown to somebody
clear | compass_safety_filter_logs | author_id | why a post of theirs was filtered for somebody
clear | highlight_resurfacing_preferences | subject_id | that somebody wants to see less of this person
clear | user_suggestion_seen | seen_ids | that this person was suggested to somebody
clear | memories | allowed_user_ids hidden_user_ids | who may or may not see a memory of somebody else
clear | stories | allowed_user_ids hidden_user_ids | who may or may not see a story of somebody else
clear | trip_crew_location_sessions | allowed_member_ids | who may see the live location of somebody else
clear | layover_crew_plan_branches | member_user_ids | who goes where in the layover plan of somebody else
clear | notification_dispatch_pending | recipient_id sender_id | a notification that was not sent yet
clear | telegraph_forward_media_jobs | forwarder_id | a forwarded attachment that is being copied
clear | telegraph_outbox | actor_id | news about a message that was not sent yet
clear | story_purge_queue | owner_id | story files that are waiting for their removal; only after the file is gone
clear | place_top_contributors | user_id | a list of the top contributors of a place, made again by a job
clear | event_menu_source_terms | reviewed_creator | the checked host of an event
clear | rent_buddy_requests | notified_buddy_ids | which Buddies were told about the request of somebody else
clear | rab_pilot_enrollments | traveler | their place in a trial
clear | rab_trial_participants | traveler | their place in a trial
clear | rab_referral_requests | traveler | that they asked for a referral
clear | roam_admission_receipts | actor_id | answers to their requests to join an outing
clear | roam_assistance_grants | host_id | the hours a host gave for help with filling an outing
clear | roam_delivery_jobs | viewer | an offer of a place that was sent to them
clear | roam_final_applications | viewer | that they applied in the last minutes
clear | roam_occurrences | cohosts | who helps with the outing of somebody else
clear | roam_trip_links | people consented | who takes part in an outing from the trip of somebody else
clear | trail_itinerary_decisions | person | whether they agreed to a plan and to which price
clear | trail_itinerary_requests | viewer attendees payers | who should come along and who should pay
clear | trail_personal_routine_decisions | person | their free hours on a trip
clear | trip_group_review_requests | viewer members | who was asked about an event on a trip
clear | trip_group_review_responses | person | their answer, with facts and calendar
clear | trip_invitation_response_scope | host_id traveler_id | that an invitation was answered
clear | trip_return_invitations | host_id | who invited somebody back to a trip
clear | trip_organizer_offers | organizer successor | who offered whom to take over a trip
clear | trip_plan_item_audience | added_by member_id | who may see a plan item of somebody else
clear | trip_place_copy_receipts | actor | that they copied places to a trip
clear | trip_reservation_calendar_reviews | owner_id | whether a reservation goes into their calendar
clear | trip_reservation_import_receipts | actor | that they imported reservations

remove name | compass_memories | circle_owner_id | what Compass learned about somebody else, for the circle of this person
remove name | conversation_action_refs | created_by | a link to a plan inside a conversation
remove name | generated_visuals | owner_user_id verified_by | a generated picture, and the administrator who checked it
remove name | media_asset_lifecycle_events | actor_user_id | who changed the media record of somebody else
remove name | message_threads | created_by | who opened a conversation that others still have
remove name | plan_attendance_events | actor_id | who changed the attendance of somebody else
remove name | plan_checkins | override_by | who corrected the check-in of somebody else
remove name | plan_geofences | created_by | a meeting point on a shared trip
remove name | trip_plan_items | added_by | a plan item on a shared trip
remove name | trip_disruptions | resolved_by | a disruption on a shared trip
remove name | trip_events | actor_user_id | the history of a shared trip; the table refuses an UPDATE
remove name | trip_command_receipts | actor_user_id | which change of a shared trip was made already
remove name | trip_reservation_events | actor_user_id | the history of a shared reservation; the table refuses an UPDATE
remove name | trail_edges | declared_by | a link between two Trails
remove name | trail_itinerary_layouts | author_id | an order of places on a Trail that others can use
remove name | reviews | reported_by | who reported the review of somebody else
remove name | layover_place_dwell | stated_by | how long a visit to a place takes
remove name | entry_requirements | verified_by | the administrator who checked entry rules
remove name | price_baselines | verified_by | the administrator who checked prices
remove name | stamp_artwork_versions | created_by_admin_id reviewed_by_admin_id | the administrators behind a stamp picture
remove name | roam_media_search_slates | publisher | the service that put a search result together
remove name | roam_coord_operations | principal | the coordinator behind a change of an outing
remove name | roam_core_jobs | principal | the coordinator behind a job for an outing
remove name | roam_delegations | principal | the coordinator a trip gave its request to
no person | roam_review_endings | ended_by | the number of the request that ended another one, and no person
remove name | rab_rescue_responses | responded_by | who answered for a Buddy
remove name | rab_rescue_routes | issuer | the coordinator who confirmed a route
remove name | rab_staffing_cases | owner_id | the administrator who looks for Buddies in a city
remove name | rab_experience_editions | reviewed_by | the administrator who checked an experience
remove name | compass_abuse_flags | involved_users | a pattern of abuse several people are part of; keep it while it is open

keep | creator_attributions | subject_id | what an earning was for; waits for C-11
keep | creator_ledger_audit_events | actor_user_id | who held, released or reversed an earning; waits for C-11
keep | rent_buddy_monthly_payouts | held_by released_by | the administrator who held or released a payout; decided in OD-PAY-8
clear | post_media_moderation_ledger | subject_user_id | files that were rejected; nobody else can write into the folder of an account that is gone
remove name | moderation_reports | subject_id | who or what a report is about
remove name | telegraph_report_evidence | author_id | who wrote a reported message
remove name | trust_restrictions | user_id | a restriction; it ends with the account, and the owner decides separately about recognising somebody who comes back
remove name | location_trust_events | reviewed_by | the administrator who checked a doubtful position
clear | memory_command_audit | actor_user_id policy_owner_id | which change was asked for and when, without content
remove name | stamp_admin_audit_log | admin_id | what an administrator did with a stamp
remove name | place_merge_log | admin_id | which places an administrator joined
keep | discovery_admin_audit_events | actor_user_id | what an administrator did with a Trail
remove name | trend_integrity_reviews | reviewed_by | the administrator who judged a trend
remove name | intel_live_promoted_scopes | promoted_by withdrawn_by | the administrator who let a place go live
remove name | rent_buddy_review_notes | author_id | a private safety note on a booking
remove name | rab_review_appeals | appellant decided_by | an objection to a review, and who decided
keep | rab_internal_holds | released_by | who released held money
keep | rab_finance_corrective_links | linked_by | who corrected a payment
remove name | rab_finance_followups | owner_id | who looks after an open payment
keep | rab_payout_responsibility | recorded_by | who said who pays
keep | rab_segment_correction_terms | actor | who set the terms of a correction
keep | rab_segment_decisions | decided_by | who decided what is due
clear | rab_source_contracts | principal subject | who may act for whom, by contract
remove name | rab_source_publications | principal | the partner account that sent the facts
clear | rab_source_publications | subject | for whom facts were sent
keep | rab_owner_operations | buddy | reserved money of a booking, with the number of the Buddy page, which goes or stays empty
remove name | rab_owner_operations | issuer payer | reserved money of a booking
remove name | rab_owner_absences | issuer | that no money was reserved
remove name | rab_payer_reservations | coordinator issuer payer | who confirmed the reserved money
remove name | rab_unsubmitted_releases | coordinator | who gave reserved money back
remove name | rab_cash_reports | actor | what each side said about a cash payment
keep | rab_served_segments | buddy_id | who served which part of a booking, with the number of the Buddy page, which goes or stays empty
remove name | rab_action_receipts | actor_id | who agreed to which price
keep | rab_action_receipts | buddy_id | who agreed to which price, with the number of the Buddy page, which goes or stays empty
clear | rab_finance_operators | user_id | an operator authorization must end when the operator leaves
keep | rab_finance_decisions | operator_id | who recorded a financial decision in the append-only journal
keep | rab_payout_reconciliations | operator_id | who reconciled a payout against the provider's record
keep | rab_refund_reconciliations | operator_id | who reconciled a refund against the provider's record
remove name | rab_service_plans | traveler | the agreed plan over several bookings
clear | rab_gap_recovery_consents | traveler | that they agreed to a replacement
clear | rab_introductions | traveler | the traveller of an introduction to another Buddy; an accepted one stays without the name
remove name | rab_introductions | sponsor | the Buddy who made the introduction
remove name | rab_intro_contact_reports | reporter | a report about such an introduction
clear | rab_appointment_notices | recipient | which notice of a booking was sent
clear | rab_approach_grants | sender viewer | who shared the way to a booking with whom; the position is cleared at its end
no person | rab_approach_grants | sender_device sender_key viewer_device viewer_key | the phones and keys of the two; they go with the row
clear | rab_meetup_devices | actor | the device of a person at a booking
remove name | trail_fare_instructions | payer | who pays a Trail fare
keep | trail_fare_instructions | operator_canceled_by case_closed_by | the operators who cancelled a Trail payment or closed its case, a decision about money
keep | trail_fare_outside_returns | recorded_by corrected_by | which operators recorded and corrected a return of funds outside the processor, for reconciliation
clear | trail_party_funding | payer | money reserved for a group
clear | trail_party_funding_releases | payer | money of a group that was given back
remove name | trail_mixed_recoveries | organizer principal | the repair of a booking inside a Trail
clear | trail_retired_replacements | organizer | a replacement that was given up
`;

/** Their names say nothing, so a new one like them is not noticed. */
const GENERAL = `
remove name | events | circle_id | circle owner for the audience of an event, possibly hosted by someone else. Preserve restricted visibility and distinguish older circle row ids before clearing any reference
clear | compass_graph_nodes | node_key | that this account is a point in the graph of Compass
clear | compass_graph_edges | src_key dst_key | cities and trips of this account; the next daily rebuild drops what has no source any more
clear | input_selection_history | entity_id | whom somebody picked in a search, with the name that was shown then
remove name | admin_access_log | record_id | whose record an administrator opened
remove name | rent_buddy_admin_access_logs | resource_id | whose Rent-a-Buddy record an administrator opened
remove name | rent_buddy_admin_actions | target_id | what an administrator did with a Buddy or a traveller
remove name | compass_admin_actions | target_id | whose posts an administrator took out of the recommendations
remove name | reports | target_id | who or what a report is about
no person | telegraph_report_evidence | target_id | the number of a message or of a chat
`;

const read = (list: string): readonly LeftoverId[] => list.split('\n').filter(Boolean).map(line => {
  const [ruling, table, columns, holds] = line.split(' | ');
  return { ruling: ruling as Ruling, table: table!, columns: (columns ?? '').split(' ').filter(Boolean), holds: holds ?? '' };
});
export const LEFTOVER_IDS = read(LIST), GENERAL_NAMES = read(GENERAL);
