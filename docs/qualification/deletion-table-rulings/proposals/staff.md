# Names of staff in logs

**Suggestion:** When somebody of the staff deletes the account, the name goes from the logs. Only decisions about money keep the number of the account, for as long as the books are kept.

**Why:** What was done stays readable. For money it has to stay visible who decided.

54 tables: 3 go already, 1 would go, 36 would stay without the person, 14 would stay as they are. **Approved on 2026-12-24.**

[All groups](../proposals.md). Digest `f5cbdd141edfd5ae83074514eeb8da970e6b07ed56ebc662eb4b30f6a7230f0f`.

Written by `node --import tsx/esm src/scripts/checkDeletionCoverage.ts --proposals <folder>` from `src/lib/deletion/proposals/`. Change it there, not here.

## `admin_access_log`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** Which records an administrator opened, for example those of a person, when, and why.
- **Why:** This log shows when the team opened a record, so that nobody can look unnoticed. It stays, and your name is taken out.
- **What is done:**
  1. A number that leads to nobody takes the place of the person in `record_id`.
  2. `admin_id` is emptied.
- **Who else notices:** The people whose records were opened, and the team. Today an administrator who deletes their own account also deletes the proof of what they opened.
- **Not certain:** The name of the administrator belongs to the one question about staff names (ADM-1 against ADM-2). The reason is typed by hand and can name the person. No screen shows this log, and it has no end date.
- **Shown by:** measured: the whole row is gone when the administrator leaves (admin_id); when the person whose record was opened leaves, record_id still holds their number. admin_id: the column may not be empty today and takes the row along; it is loosened with the step. Written at src/lib/adminAudit.ts:32 and src/routes/telegraphDiagnostics.ts:112. record_id is a person's number in src/routes/admin.ts:1424, 1526, 3221, src/routes/trust-admin.ts:258 and src/routes/adminStamps.ts:335, 702. Otherwise it is a fixed word, or the number of a trip, a payment or a deletion request. R4, ADM-1, ADM-6, ADM-7.

## `airport_profiles`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** Airports with their position and waiting times, kept by the team.
- **Why:** Facts about airports stay. The name of whoever entered them goes.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Shown by:** measured: created_by is emptied by the database. Written by staff at src/services/airport/AirportProfileService.ts:508. The other columns hold times, sources and the numbers of checked facts, and no person. ADM-1, ADM-5, PLA-5. The database does it.

## `compass_admin_actions`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** What staff changed in the assistant's suggestions, sometimes for one account.
- **Why:** That something was changed stays on record. It does not need your name, whether you did it or it was about you.
- **What is done:** `target_id` is emptied.
- **Shown by:** measured: admin_id is emptied by its key; target_id left. Written at src/routes/adminCompass.ts:58. target_id is an account only where staff take extra visibility away or give it back (:885, :912). Otherwise it is the number of a setting. The details hold settings and no person. ADM-1, ADM-7, COM-7, ruling 4.

## `compass_admin_weight_sets`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** The settings that decide in which order suggestions appear.
- **Why:** The settings belong to the app and stay. The name of the staff member who made them goes.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Shown by:** measured: created_by is emptied by its key. Written at src/routes/adminCompass.ts:523. Name and description are words about the setting. ADM-1, GEN-3. The database does it.

## `compass_algorithm_versions`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** Which version of the ranking ran when.
- **Why:** The history of the ranking stays. The name of the staff member who started a version goes.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Shown by:** measured: launched_by_admin_id is emptied by its key. Written at src/routes/adminCompass.ts:641. The notes are words about the version. ADM-1, GEN-3. The database does it.

## `compass_rollbacks`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** When staff went back to an earlier version of the ranking, and why.
- **Why:** The history of the ranking stays. The name of the staff member goes.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Shown by:** measured: rolled_back_by is emptied by its key. Written at src/routes/adminCompass.ts:762. The reason is a short note about the version. ADM-1, ADM-6. The database does it.

## `compass_testing_scenarios`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** Saved test cases that staff use to try out suggestions.
- **Why:** The test case stays for the team. The name of whoever saved it goes.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Shown by:** measured: created_by is emptied by its key. Written at src/routes/adminCompass.ts:1064. A case is a kind of traveller, a city and a mode, and the test uses made-up people (src/compass/CompassTestingSandbox.ts:98). All administrators see the list (src/routes/adminCompass.ts:1018). ADM-1, GEN-3. The database does it.

## `entry_requirements`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** Entry rules for a passport and a country, checked by the team.
- **Why:** The rules help every traveller, so they stay. The name of whoever checked them goes.
- **What is done:** `verified_by` is emptied.
- **Shown by:** measured: the row stays and verified_by still names the administrator, because the column has no link to the account. Written only by staff at src/routes/entryRequirements.ts:364, together with the day of the check, which stays. Travellers never get to see the name: two readers leave the column out (src/lib/entryRequirements.ts:58 and :187), the third passes on only the status and the official link (src/domain/trips/services/tripReadiness.ts:871-874). Ruling 2, ADM-5, ADM-7, src/lib/deletion/leftoverIds.ts:130.

## `feature_flag_audit_log`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** Who switched a feature on or off, when, and for which test accounts.
- **Why:** The team has to know when a feature was switched. Your name is taken out, as an administrator and as a test account.
- **What is done:**
  1. A number that leads to nobody takes the place of the person in `old_metadata` where it has the person somewhere inside.
  2. A number that leads to nobody takes the place of the person in `new_metadata` where it has the person somewhere inside.
- **Not certain:** The live setting of a feature holds the same list (feature_flags.metadata). As long as the number stays there, the next change of that setting writes it into this log again (src/migrations/2198_feature_flag_metadata_audit.sql:106). So that table needs the same step.
- **Shown by:** measured: changed_by_user_id is emptied by the database. Written at src/routes/adminRankingConfig.ts:315 and by two database functions (src/migrations/2974_toggle_feature_flag_caller_guard.sql:203, src/migrations/2198_feature_flag_metadata_audit.sql:106). NOT measured: old_metadata and new_metadata can hold a list of test accounts by number (src/lib/discoveryCohort.ts:26, src/lib/layoverRolloutMode.ts:211, src/routes/admin.ts:930). The two steps put a random number in their place. ADM-1, ADM-6, ADM-8.

## `feature_flags`

Would stay without the person.

- **Holds:** The switches of the app, some with a list of accounts that try something first.
- **Why:** The switch stays. If you were on a list of testers, your number is replaced by one that leads to nobody.
- **What is done:** A number that leads to nobody takes the place of the person in `metadata` where it has the person somewhere inside.
- **Not certain:** Whether a list is set in production now.
- **Shown by:** NOT measured, because no column names a person: metadata can hold a list of account ids, read at src/lib/discoveryCohort.ts:126 and src/lib/layoverRolloutMode.ts:211, and written through src/routes/admin.ts:930. The log of changes (feature_flag_audit_log) holds copies of the same list and has the same step.

## `geo_zones`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** Areas on the map, such as districts and venues, entered by staff.
- **Why:** An area is a fact about a place and stays. The name of whoever entered it goes.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Shown by:** measured: created_by unnamed by its key; written only by staff at src/routes/admin.ts:140 and :230 and src/routes/airport.ts:4246. The other columns hold no person. Until migration 2159 any signed-in person could enter an area; production held none when it was counted (src/migrations/2350_map_sensing_projection_flags.sql:21). PLA-5; the rule of 2138 for a column that says who acted (GEN-3), ADM-1, and the one rule for staff names. The database does it.

## `intel_claim_reviews`

Would stay without the person.

- **Holds:** Which staff member approved or withdrew a danger warning, and why.
- **Why:** The decision about a warning stays, because travellers depend on it. Only the name of the staff member goes.
- **What is done:** `reviewer_id` is emptied.
- **Who else notices:** Travellers near the place. Today an approved danger warning disappears when the staff member who approved it deletes the account.
- **Shown by:** measured: reviewer_id gone, so the decision vanishes with the account of the staff member; written at src/services/intel/SafetyReviewService.ts:239. A danger warning is shown only while its approval is there, and that check does not read the name (src/lib/intelProjectionAggregator.ts:615-641). reviewer_id may not be empty today and its key takes the row along (src/migrations/2311_intel_claim_reviews.sql:50): the step empties it first, and the column is loosened with it. The table was made so that the staff member can be named later (:22-24); the one rule for staff names decides that. Ruling 4, GEN-3, ADM-1, ADM-4.

## `intel_live_promoted_scopes`

Would stay without the person.

- **Holds:** For which area staff switched live labels on or off, when and why.
- **Why:** What was shown to travellers, and why, stays on record. That does not need the name of a staff member who has left.
- **What is done:**
  1. `promoted_by` is emptied.
  2. `withdrawn_by` is emptied.
- **Shown by:** measured: promoted_by left, withdrawn_by left; neither has a key (src/migrations/2179_intel_live_promoted_scopes.sql:22). Written at src/lib/intelLiveScopePromotion.ts:199 and :259, from src/routes/admin.ts:3550 and :3590. Only a list for staff shows the names. The rule of 2138 for a column that says who acted (GEN-3), ADM-1, ADM-4, and the one rule for staff names. src/lib/deletion/leftoverIds.ts:157 still says keep and has to be corrected with this.

## `layover_place_dwell`

Would stay without the person.

- **Holds:** How long a visit to a place takes, and who checked it.
- **Why:** The fact about the place stays. The name of the staff member who checked it goes with their account.
- **What is done:** `stated_by` is emptied.
- **Shown by:** measured: stated_by left. Written at src/services/airport/LayoverPlaceDwell.ts:161 by administrators only. The deletion already does the same for other checked layover facts (src/services/accountDeletion/AccountDeletionService.ts:1716). Rulings R2, ADM-1, and the one way for staff names as applied in 2138.

## `media_asset_lifecycle_events`

Would stay without the person.

- **Holds:** When a photo was deleted, kept or restored, and who did it.
- **Why:** The log of your own photos goes with them. If you work for the team and decided about somebody else's photo, that line stays without your name.
- **What is done:** `actor_user_id` is emptied.
- **Not certain:** If this administrator had begun to cancel a restoration, nobody else can finish that, and the photo of somebody else can no longer be restored (src/migrations/4041_media_recovery_retention.sql:1228). That is so today as well, and the step does not change it. Read in the code, not tried.
- **Shown by:** measured: actor_user_id left, it has no key and may be empty. The lines about the person's own photos go with the media record. What stays are lines of administrators about photos of others, written by authorize_media_permanent_deletion, prepare_media_restoration, cancel_media_restoration and activate_media_restoration (src/migrations/4041_media_recovery_retention.sql:413, :967, :1260, :1749). The reason they typed stays, because it is about the photo. A restoration that is under way can already today be continued only by the administrator who began it (:958, :1228), and no job acts in that name, so an empty name changes nothing. src/lib/deletion/leftoverIds.ts:116 proposes the same. ADM-1.

## `place_governance_actions`

Would stay without the person.

- **Holds:** When the team hid, restored or joined a place, and the reason.
- **Why:** It has to stay clear why a place was hidden or joined. Your name goes.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Not certain:** The reason is typed by hand and can name people. The stored documents repeat the name and the position of the place, so a place that has to go for privacy would stay in them. The name of the administrator only goes for good if it also goes from place_merge_log, which holds the same act with the same time.
- **Shown by:** measured: performed_by is emptied by the database. Written only by the database function at src/migrations/4009_canonical_place_governance.sql:168. The four stored documents hold the place before and after, the request and a receipt. None of them holds the administrator (:124, :166). R4, ADM-1. The database does it.

## `place_merge_log`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** Which two entries for one place were joined or separated, and when.
- **Why:** The team has to be able to check which entries were joined. Your name is not needed for that.
- **What is done:** `admin_id` is emptied.
- **Shown by:** measured: the row stays and admin_id still names the administrator, because the column has no link to the account. Written only by the database function at src/migrations/4009_canonical_place_governance.sql:163. The same function writes the same act with the same time into the log beside it (:168), and there the database takes the name off (:12). If it stayed here, it could be read off here for that log as well. The earlier list proposed to keep the name (src/lib/deletion/leftoverIds.ts:154); this follows the one way for all staff names. R4, ADM-1, ADM-6, ADM-7.

## `place_profiles`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** An older list of places that the app no longer fills.
- **Why:** These are facts about places. The name of whoever checked one goes.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Not certain:** Nothing in the code shows what was once put into the free column metadata.
- **Shown by:** measured: verified_by is emptied by the database. No code writes the table, it was replaced by another list of places (src/scripts/checkWriterlessReads.ts:167). One reader is left (src/services/location/GeoZoneService.ts:171). PLA-5, ADM-1. The database does it.

## `price_baselines`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** Usual daily prices in a city or country, checked by the team.
- **Why:** The prices help every traveller, so they stay. The name of whoever checked them goes.
- **What is done:** `verified_by` is emptied.
- **Shown by:** measured: the row stays and verified_by still names the administrator, because the column has no link to the account. Written only by staff at src/routes/tripBudgetIntel.ts:321, together with the day of the check and the source, which stay. What travellers see is the amount and the source, not the name (src/domain/trips/services/tripBudgetIntel.ts:297-302). Most rows were delivered with the app and name nobody (src/migrations/0185_seed_price_baselines.sql). Ruling 2, ADM-5, ADM-7, src/lib/deletion/leftoverIds.ts:131.

## `rab_finance_followups`

Would stay without the person.

- **Holds:** Which administrator looks after an open payment case, and the next date.
- **Why:** The case goes on without you. A colleague takes it over, so your name is not needed.
- **What is done:**
  1. `owner_id` is emptied.
  2. Only once the database says that the change it needs is installed: `account_booking_records_ready()`.
- **Who else notices:** The two people of the booking wait for the date that this administrator sets. A colleague has to set the next one.
- **Shown by:** measured: owner_id left. The column is loosened with the step. Written at src/migrations/4231_rab_finance_case_followup.sql:23. Today a case is stuck once its administrator is gone: everybody else is refused (4231:20), and nothing hands it over. This is a task and not a decision, so the reason for keeping names of deciders does not apply. See MON-10 for staff columns. With booking_records_without_person.sql the next administrator takes over a case that has none, and the two people of the booking are told a date only when a new one is set (rab_show_followup).

## `rab_staffing_cases`

Would stay without the person.

- **Holds:** What an administrator does about too few Buddies in a city, month by month.
- **Why:** The task stays for the team. The name of the administrator goes.
- **What is done:**
  1. `owner_id` is emptied.
  2. Only once the database says that the change it needs is installed: `account_booking_records_ready()`.
- **Who else notices:** Other administrators. Only the one who opened a case can complete it (src/migrations/4225_rab_marketplace_reads.sql:24), and there is one case for each city, service and month (src/migrations/4223_rab_radar_and_staffing.sql:14). An open case would stay open for good.
- **Not certain:** The action is free text by staff. It may name a Buddy or a traveller, and no step finds such a name.
- **Shown by:** measured: owner_id left (city, service, action and state still filled), there is no key to the account (src/migrations/4223_rab_radar_and_staffing.sql:11-15). Written at src/migrations/4225_rab_marketplace_reads.sql:24 and :27 from src/routes/rentBuddyProducts.ts:277. The column may not be empty today; it is loosened with the step. The list for administrators does not show it (src/routes/rentBuddyProducts.ts:264). The demand is a number of at least five travellers and names none (src/migrations/4223_rab_radar_and_staffing.sql:70). Rulings GEN-3 and ADM-1. With booking_records_without_person.sql another administrator can complete a case that has no owner.

## `ranking_config_audit_log`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** Which administrator changed a number in the ranking of content, and when.
- **Why:** The team has to know when the ranking changed. Your name is taken out.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Shown by:** measured: changed_by_user_id is emptied by the database. Written at src/routes/adminRankingConfig.ts:219. The old and the new value are numbers (same file, line 170). ADM-1, ADM-6. The database does it.

## `ranking_debug_access_log`

Would stay without the person.

- **Holds:** When staff looked at ranking samples, and whether they were allowed to.
- **Why:** That somebody looked stays on record. The name of a staff member who left goes.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Shown by:** measured: reader_id is emptied by its key. Written by read_ranking_debug_samples (src/migrations/4054_discovery_ranking_debug_incidents.sql:120, :135). The rest is a time, yes or no, and a number. ADM-1, GEN-3. The database does it.

## `ranking_debug_incidents`

Would stay without the person.

- **Holds:** Which staff members were allowed to look at ranking samples, and until when.
- **Why:** That staff had access stays on record. The name of a staff member who left goes.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Shown by:** measured: engineer_id and reviewer_id are emptied by their keys. Written only by the administrator of the database (open_ranking_debug_incident, src/migrations/4054_discovery_ranking_debug_incidents.sql:41). approved_by is the login of the database, not an account, and approval_ref is the number of a ticket. ADM-1, GEN-3. The database does it.

## `rent_buddy_admin_access_logs`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** Which staff member opened which sensitive Rent a Buddy record, and why
- **Why:** The log shows that staff look into records only for a reason. It does that without your name.
- **What is done:**
  1. `resource_id` is emptied, and `reason` is emptied there.
  2. `resource_id` is emptied where it leads to a row of `rent_buddy_safety_events` whose `actor_user_id` is the person.
- **Not certain:** The second step takes the number off every alert the person raised, because a step cannot pick only the ones about ending early. The alerts themselves stay. A reason that staff type when they open a booking stays too, and it can name somebody.
- **Shown by:** measured: admin_id unnamed, resource_id left. resource_id is the account number after a change of risk status or of checks (src/routes/rentABuddy.ts:8072, 8471), and reason can then be a staff note about the person (src/routes/rentABuddy.ts:8472). Otherwise it is a booking (src/routes/rentABuddy.ts:8383-8387), a switch (src/routes/rentABuddy.ts:7667, 7697) or a safety alert (src/lib/rentBuddySafetyAlerts.ts:246-249). The number of an alert about ending early is a digest of the booking and the person (src/services/notifications/buddySafetyAlertNotifier.ts:102), and the owner allows no such digest (src/migrations/2140_deletion_receipt.sql:29-35). So the second step takes out the alerts this person raised. Nothing reads the table. Staff names: src/migrations/2138_profiles_fk_convergence_prep.sql:107.

## `rent_buddy_admin_actions`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** What staff decided about a Buddy, a traveller, a booking or a setting, with notes
- **Why:** What staff decided stays on record, so that it can be checked. Your name and the notes about you go.
- **What is done:**
  1. A number that leads to nobody takes the place of the person in `target_id`, and `notes` is emptied there.
  2. A number that leads to nobody takes the place of the person in `target_id` where it leads to a row of `rent_buddy_profiles` whose `user_id` is the person, and `notes` is emptied there.
  3. A number that leads to nobody takes the place of the person in `target_id` where it leads to a row of `rent_buddy_applications` whose `user_id` is the person, and `notes` is emptied there.
  4. A number that leads to nobody takes the place of the person in `target_id` where it leads to a row of `rent_buddy_policy_flags` whose `flagged_user_id` is the person, and `notes` is emptied there.
- **Who else notices:** Staff can no longer read why this person was limited or suspended, or see here which warning a decision was about.
- **A lawyer has to confirm:** Whether the reason for a suspension has to be kept for some time, in case the person goes to court.
- **Not certain:** Notes on tours, reviews, disputes, payouts and safety alerts stay. They are about the thing, but staff can have written a name into them. The common proposal for staff names keeps them only for decisions about money. This log has decisions about payouts and fees too, but the database takes the name off every row, and the first step takes it off fee rules as well. Only for alerts about ending early. Their number is a digest of the booking and the person (src/services/notifications/buddySafetyAlertNotifier.ts:102), and this log repeats it (src/routes/rentABuddySafetyAlerts.ts:109). When the alert gets a random number, the copy here has to get the same one, because the list of alerts reads from it who handled an alert (src/lib/rentBuddySafetyAlerts.ts:237). The steps above work without that.
- **Shown by:** measured: admin_id unnamed, target_id left, with action and notes. target_id may not be empty, so it is replaced. It is the account number for limits, risk status, checks and forced rules (src/routes/rentABuddy.ts:7220, 7276, 8063, 8462, src/routes/rentABuddyMarketplace.ts:3066, 3089), the staff member's own number for fee rules (src/routes/rentABuddyMarketplace.ts:3044), the Buddy's page for suspensions, levels and approvals (src/routes/rentABuddy.ts:6556-6626, 8325, src/routes/rentABuddySpec.ts:1027, 1070, 1108, src/routes/rentABuddyMarketplace.ts:2795-2841, src/migrations/4004_reported_content_audited_removal.sql:154), the application for decisions about it (src/routes/rentABuddy.ts:6420, 6510), and the warning for decisions about one (src/routes/rentABuddy.ts:6999, 7098, 7133). The number of an off-app warning is a digest of the person's number (src/services/notifications/offAppCaseNotifier.ts:56), and the staff note on a warning is copied here, so these rows are treated like the others. notes also repeats the staff note on the application and on the risk status. When staff set a birth date and type no note, it holds the birth date (src/routes/rentABuddy.ts:8454, 8467). details holds only the number of a booking and a yes or no (src/routes/rentABuddySpec.ts:1908, src/routes/rentABuddySafetyAlerts.ts:109). Staff names: src/migrations/2138_profiles_fk_convergence_prep.sql:108.

## `rent_buddy_city_restrictions`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** Extra rules for a city or a kind of service, with the reason
- **Why:** The rule protects people in that city, so it stays. The staff member's name is not needed for it.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Shown by:** measured: created_by unnamed by the database. Written at src/routes/rentABuddyMarketplace.ts:3104, read before a booking at src/routes/rentABuddy.ts:1635. The reason is staff text about a city. Staff names: src/migrations/2138_profiles_fk_convergence_prep.sql:113. The database does it.

## `rent_buddy_city_rollouts`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** In which cities Rent a Buddy is open, paused or closed, with staff notes
- **Why:** The service needs this list to know where it is open. The staff member's name is not needed for it.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Shown by:** measured: status_changed_by unnamed by the database. Written at src/routes/rentABuddyRollout.ts:602, 657, 738, 777, 816, src/routes/rentABuddySpec.ts:1639, 2086, 2281. The notes are staff text about a city. Staff names: src/migrations/2138_profiles_fk_convergence_prep.sql:114. The database does it.

## `rent_buddy_global_controls`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** The main switches of Rent a Buddy, and who changed them last
- **Why:** The switches are needed to run the service. The staff member's name is not needed for it.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Shown by:** measured: updated_by_admin_id unnamed by the database. One row only, written at src/routes/rentABuddyRollout.ts:1230. A copy of the staff member's number stands in the launch log, see rent_buddy_launch_audit_logs. Staff names: src/migrations/2138_profiles_fk_convergence_prep.sql:119. The database does it.

## `rent_buddy_launch_audit_logs`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** What staff changed while Rent a Buddy was opened city by city
- **Why:** The history of the launch stays. The names of staff and of testers are not needed for it.
- **What is done:** A number that leads to nobody takes the place of the person in `metadata` where it has the person somewhere inside.
- **Shown by:** measured: admin_id unnamed by the database. The measurement cannot see the rest: metadata holds the tester's account number when early access is given or taken (src/routes/rentABuddyRollout.ts:1001, 1048), and the staff member's own number when a main switch changes, because the whole change is copied (src/routes/rentABuddyRollout.ts:1209, 1253). The step puts a random number in both places and leaves the rest. So the log still shows which switch was changed, and that early access was given to and taken from the same tester. Written only at src/routes/rentABuddyRollout.ts:523, read by staff at src/routes/rentABuddyRollout.ts:1273. Staff names: src/migrations/2138_profiles_fk_convergence_prep.sql:120.

## `rent_buddy_launch_checklists`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** Which tests a city passed before the launch, and who tested
- **Why:** The result of the tests stays. The name of the staff member who tested is not needed for it.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Shown by:** measured: tested_by_admin_id unnamed by the database. Written at src/routes/rentABuddyRollout.ts:1081, 1110, 1134, 1164. The notes are staff text about a city. Staff names: src/migrations/2138_profiles_fk_convergence_prep.sql:121. The database does it.

## `rent_buddy_launch_controls`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** Rules per country, city and service: open or closed, minimum age, required checks
- **Why:** These rules protect everybody who books. The staff member's name is not needed for them.
- **What is done:** No step is needed: the database or the deletion does it already.
- **Shown by:** measured: created_by unnamed by the database. Written at src/lib/rentBuddyLaunchControls.ts:128, 139 and src/routes/rentABuddy.ts:7695. The notes are staff text about the rule. Staff names: src/migrations/2138_profiles_fk_convergence_prep.sql:122. The database does it.

## `stamp_admin_audit_log`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** What an administrator did with the artwork of a stamp, and when.
- **Why:** The team has to know how a stamp came about. A random number takes the place of your name.
- **What is done:** A number that leads to nobody takes the place of the person in `admin_id`.
- **Not certain:** The earlier list proposed to keep the number (ADM-7), as newer logs do (ADM-2). It belongs to the one question about staff names.
- **Shown by:** measured: the row stays and admin_id still names the administrator, because the column has no link to the account. Written at src/routes/stampCatalog.ts:56, shown to administrators at src/routes/stampCatalog.ts:400. The notes are fixed sentences or a typed reason about the artwork. ADM-1, ADM-6, ADM-7, R4.

## `stamp_artwork_versions`

Would stay without the person. One of the 312 undecided tables.

- **Holds:** Pictures of stamps, how they were made, and who on the team checked them.
- **Why:** The pictures stay, because many passports show them. If you work for the team, your name goes from them when you delete your account.
- **What is done:**
  1. `created_by_admin_id` is emptied, and `generation_metadata` is emptied there, only where `generation_source` is `admin_upload`.
  2. `created_by_admin_id` is emptied.
  3. `reviewed_by_admin_id` is emptied.
- **Shown by:** measured: created_by_admin_id left, reviewed_by_admin_id left; both have no key and may be empty. Written at src/routes/stampCatalog.ts:1102, :1221 (made by) and :535, src/routes/adminStamps.ts:595, src/lib/stamps/publishCandidate.ts:28 (checked by). For an uploaded picture generation_metadata keeps only the name the file had on the administrator's computer (src/routes/stampCatalog.ts:1103); nothing reads it, and the first step empties it. src/lib/deletion/leftoverIds.ts:132 proposes to take the names off. ADM-1, POS-16.

## `stamp_generation_queue`

Would stay without the person.

- **Holds:** Jobs that draw the picture of a stamp, and what started them.
- **Why:** The job stays, because the picture is for everybody. If you work for the team and started it, a random number takes your place.
- **What is done:** A number that leads to nobody takes the place of the person in `triggered_by_action` where it has the person somewhere inside.
- **Shown by:** measured: catalog_id untouched, no column for a person. Not measured: triggered_by_action holds the id of the administrator inside a text such as "admin_regenerate:<id>" or "admin_requeue:<id>" (src/routes/stampCatalog.ts:854, :878, :950). src/lib/deletion/leftoverIds.ts does not list it. For a stamp somebody earned it holds the number of that stamp (src/services/passport/StampAwardEngine.ts:579, src/services/passport/PassportStampService.ts:192), which leads nowhere once the stamp is gone. ADM-1.

## `trend_integrity_reviews`

Would stay without the person.

- **Holds:** Decisions of administrators whether a Trail or place may be shown as trending.
- **Why:** The decision still counts, so it stays. Your name is not needed for that.
- **What is done:**
  1. `reviewed_by` is emptied.
  2. Only once the database says that the change it needs is installed: `account_table_doors_ready()`.
- **Not certain:** The earlier list proposed to keep the name. It belongs to the one question about staff names (ADM-1 against ADM-2).
- **Shown by:** measured: the row stays and reviewed_by still names the administrator. subject_id is a Trail or a place, never a person. The newest row decides what is shown (src/services/trails/TrailService.ts:2590). Written at src/migrations/3486_trail_moderation_audit.sql:505. The same decision is written with the name into the log beside it (3486:508), and the owner limited that log to twelve months (ADM-3). Here the name would stay for ever. ADM-1, R4.

## `rab_finance_operators`

Would go.

- **Holds:** Which administrators may decide about Buddy money, since when, and who allowed it.
- **Why:** The permission was yours alone. It ends with your account.
- **What is done:** The rows go where `user_id` is the person.
- **Who else notices:** If nobody else holds the permission, unclear refunds and write-offs wait until somebody new is named.
- **Not certain:** Who allowed it is a name typed by hand (granted_by). If that person leaves, no step finds it.
- **Shown by:** measured: left (no key). Entered by hand in the database, no code writes it (src/migrations/4392_rab_refund_reconciliation.sql:55-64). Read by one check before each decision (4392:66). The decisions themselves name the person who made them. Earlier proposal: clear. Ruling R1.

## `creator_booking_rate_editions`

Would stay as it is.

- **Holds:** Signed versions of the booking rates, and the two administrators who signed.
- **Why:** You signed a version of the booking rates. The number of your account stays with it until it is confirmed how long that is needed. Your name is not in it.
- **A lawyer has to confirm:** How long the names of the signers must be kept.
- **Not certain:** A version that was approved and never published has no booking under it. Once its signer has left, it can never be published either (src/migrations/4076_creator_booking_rate_publication.sql:64-67), so it could go. After the deletion the number leads to no name in the app any more.
- **Shown by:** measured: approved_by and published_by left. Written at src/migrations/4076_creator_booking_rate_publication.sql:57 and 69. Each booking carries the number of the version it was made under (src/migrations/4076_creator_booking_rate_publication.sql:123). Ruling of the owner: the ids of the signers stay until the period is confirmed (see also src/lib/deletion/leftoverIds.ts:28).

## `creator_ledger_audit_events`

Would stay as it is.

- **Holds:** Which administrator held, released or took back an earning of a creator, and why.
- **Why:** It is a decision about the money of other people, so it has to stay visible who took it.
- **A lawyer has to confirm:** How long the books and the decisions behind them have to be kept.
- **Shown by:** the same open question C-11 as for creator_attributions: src/migrations/3510_creator_ledger_erasure_policy_undecided.sql refuses every removal. The table is empty everywhere. By the one way proposed for staff names, only decisions about money keep who decided.

## `discovery_admin_audit_events`

Would stay as it is.

- **Holds:** What an administrator did with a Trail or a trend, and why.
- **Why:** Who changed something for everybody has to be checkable for a while. After twelve months the note is deleted.
- **Not certain:** The job that deletes after twelve months is switched off (discovery_trail_record_retention_enabled, 4048:6). The reason only holds once it runs.
- **Shown by:** measured: the row stays and actor_user_id still names the administrator. subject_id is a Trail, a link between two Trails or a place. Written at src/migrations/3486_trail_moderation_audit.sql:275, 415, 463, 508, 571. The owner set twelve months, unless a written hold keeps a row (ADM-3, src/migrations/4048_discovery_history_retention.sql:1, 111). The table refuses every other change.

## `rab_finance_corrective_links`

Would stay as it is.

- **Holds:** Which correction of a payment belongs to which case, and who linked it.
- **Why:** You linked a correction to a payment case. As long as the books are kept, the entry keeps the number of your account. Your name is not in it.
- **A lawyer has to confirm:** How long we may and must keep who decided about money.
- **Not certain:** This is one question to the owner for all decisions about money: the number of the administrator stays as long as the books are kept, and in all other logs the name goes. Once the account is gone, the number leads to no name in the app any more. It still shows which decisions one person made. If we must be able to say who that was, the name has to be kept somewhere else. The prepared answer for the creator ledger puts a random number there instead (reconciliation-staging/3512_creator_ledger_erasure_retain_pseudonymised.sql).
- **Shown by:** measured: linked_by left. Written at src/migrations/4231_rab_finance_case_followup.sql:34. No customer is named. Owner, 18 December 2026: preserve the financial history and require an audited decision for any write-off (src/migrations/4393_rab_loss_share.sql:10-11). ADM-2 and MON-17 say the same for staff, but they are not decided.

## `rab_finance_decisions`

Would stay as it is.

- **Holds:** Disputes settled and debts written off by the finance team, who decided and why.
- **Why:** You decided about other people's money. As long as the books are kept, the decision keeps the number of your account. Your name is not in it.
- **A lawyer has to confirm:** How long we may and must keep who decided about money.
- **Not certain:** This is one question to the owner for all decisions about money: the number of the administrator stays as long as the books are kept, and in all other logs the name goes. Once the account is gone, the number leads to no name in the app any more. It still shows which decisions one person made. If we must be able to say who that was, the name has to be kept somewhere else. The prepared answer for the creator ledger puts a random number there instead (reconciliation-staging/3512_creator_ledger_erasure_retain_pseudonymised.sql). The reason is free text and could name a customer. When the Buddy leaves, their account number at the provider stays here, because nothing may change this record.
- **Shown by:** measured: operator_id left. Written at src/migrations/4393_rab_loss_share.sql:704, 745, 808, 849 and 897. The database refuses every change and removal. A Buddy stands here under the number that the books use for them (party_id), and for a settled dispute also with their account number at the payment provider (4393:781, src/services/payments/bookingPayments/disputeReconciliation.ts:175). Owner, 18 December 2026: preserve the financial history and require an audited decision for any write-off (src/migrations/4393_rab_loss_share.sql:10-11). ADM-2 and MON-17 say the same for staff, but they are not decided.

## `rab_internal_holds`

Would stay as it is.

- **Holds:** Money of a booking that the finance team checks before it is paid out.
- **Why:** You decided whether held money may be paid out. As long as the books are kept, the decision keeps the number of your account. Your name is not in it.
- **Who else notices:** Nobody may notice. The row shows that somebody used the safety exit, so it must never reach the two people of the booking.
- **A lawyer has to confirm:** How long we may and must keep who decided about money.
- **Not certain:** This is one question to the owner for all decisions about money: the number of the administrator stays as long as the books are kept, and in all other logs the name goes. Once the account is gone, the number leads to no name in the app any more. It still shows which decisions one person made. If we must be able to say who that was, the name has to be kept somewhere else. The prepared answer for the creator ledger puts a random number there instead (reconciliation-staging/3512_creator_ledger_erasure_retain_pseudonymised.sql).
- **Shown by:** measured: released_by left; the booking is held. Opened by a trigger without any name (src/migrations/4406_rab_discreet_endings.sql:172), closed at 4406:258 and 264. The database wants a name on every closed hold (4406:63). It can only stay if the booking row stays. Owner, 18 December 2026: preserve the financial history and require an audited decision for any write-off (src/migrations/4393_rab_loss_share.sql:10-11). ADM-2 and MON-17 say the same for staff, but they are not decided.

## `rab_payout_reconciliations`

Would stay as it is.

- **Holds:** How an unclear payout to a Buddy was settled, and which administrator decided.
- **Why:** You decided about other people's money. As long as the books are kept, the decision keeps the number of your account. Your name is not in it.
- **A lawyer has to confirm:** How long we may and must keep who decided about money.
- **Not certain:** This is one question to the owner for all decisions about money: the number of the administrator stays as long as the books are kept, and in all other logs the name goes. Once the account is gone, the number leads to no name in the app any more. It still shows which decisions one person made. If we must be able to say who that was, the name has to be kept somewhere else. The prepared answer for the creator ledger puts a random number there instead (reconciliation-staging/3512_creator_ledger_erasure_retain_pseudonymised.sql). The reason is free text and could name a Buddy. When the Buddy leaves, their account number at the provider stays here, because nothing may change this record.
- **Shown by:** measured: operator_id left. Written at src/migrations/4394_rab_single_payout_path.sql:494. The database refuses every change and removal (4394:216-219). The answer of the provider is stored with it, with the Buddy's account number there (src/services/payments/bookingPayments/payoutReconciliation.ts:34-35). What the payout said before is stored as well and can name the administrator of an earlier statement (4394:496). The number of the same administrator also stands inside the note on the payout (4394:505). Owner, 18 December 2026: preserve the financial history and require an audited decision for any write-off (src/migrations/4393_rab_loss_share.sql:10-11). ADM-2 and MON-17 say the same for staff, but they are not decided.

## `rab_payout_responsibility`

Would stay as it is.

- **Holds:** Who bears the cost after a payout was already made, and which administrator decided.
- **Why:** You decided about other people's money. As long as the books are kept, the decision keeps the number of your account. Your name is not in it.
- **A lawyer has to confirm:** How long we may and must keep who decided about money.
- **Not certain:** This is one question to the owner for all decisions about money: the number of the administrator stays as long as the books are kept, and in all other logs the name goes. Once the account is gone, the number leads to no name in the app any more. It still shows which decisions one person made. If we must be able to say who that was, the name has to be kept somewhere else. The prepared answer for the creator ledger puts a random number there instead (reconciliation-staging/3512_creator_ledger_erasure_retain_pseudonymised.sql).
- **Shown by:** measured: recorded_by left. Written at src/migrations/4313_rab_payout_responsibility.sql:41, each decision as a new line. Owner, 18 December 2026: preserve the financial history and require an audited decision for any write-off (src/migrations/4393_rab_loss_share.sql:10-11). ADM-2 and MON-17 say the same for staff, but they are not decided.

## `rab_payout_switch`

Would stay as it is.

- **Holds:** When payouts to Buddies were switched on or off, by whom and why.
- **Why:** It is a decision about the money of other people, so it has to stay visible who took it.
- **A lawyer has to confirm:** How long the books and the decisions behind them have to be kept.
- **Not certain:** Because the name can never be taken out later, the instructions should ask for a role or an account number instead of a name.
- **Shown by:** NOT measured, because no column has a key to a person: changed_by and reason are typed by hand (src/migrations/4394_rab_single_payout_path.sql:183 and 192, src/scripts/reconcile-payout.md:94). The table refuses every change and every removal. By the one way proposed for staff names, only decisions about money keep who decided.

## `rab_refund_reconciliations`

Would stay as it is.

- **Holds:** How an unclear refund to a traveller was settled, and which administrator decided.
- **Why:** You decided about other people's money. As long as the books are kept, the decision keeps the number of your account. Your name is not in it.
- **A lawyer has to confirm:** How long we may and must keep who decided about money.
- **Not certain:** This is one question to the owner for all decisions about money: the number of the administrator stays as long as the books are kept, and in all other logs the name goes. Once the account is gone, the number leads to no name in the app any more. It still shows which decisions one person made. If we must be able to say who that was, the name has to be kept somewhere else. The prepared answer for the creator ledger puts a random number there instead (reconciliation-staging/3512_creator_ledger_erasure_retain_pseudonymised.sql). The reason is free text and could name a customer. When the Buddy leaves, their account number at the provider stays here, because nothing may change this record.
- **Shown by:** measured: operator_id left. Written at src/migrations/4392_rab_refund_reconciliation.sql:238. The database refuses every change and removal (4392:91-99). The traveller is not named. The answer of the provider is stored with it, and that holds the Buddy's account number at the payment provider (4392:152, src/services/payments/bookingPayments/refundReconciliation.ts:118). Owner, 18 December 2026: preserve the financial history and require an audited decision for any write-off (src/migrations/4393_rab_loss_share.sql:10-11). ADM-2 and MON-17 say the same for staff, but they are not decided.

## `rab_segment_correction_terms`

Would stay as it is.

- **Holds:** Which parts of a booking were delivered, for a refund, and which administrator decided.
- **Why:** You decided about other people's money. As long as the books are kept, the decision keeps the number of your account. Your name is not in it.
- **A lawyer has to confirm:** How long we may and must keep who decided about money.
- **Not certain:** This is one question to the owner for all decisions about money: the number of the administrator stays as long as the books are kept, and in all other logs the name goes. Once the account is gone, the number leads to no name in the app any more. It still shows which decisions one person made. If we must be able to say who that was, the name has to be kept somewhere else. The prepared answer for the creator ledger puts a random number there instead (reconciliation-staging/3512_creator_ledger_erasure_retain_pseudonymised.sql).
- **Shown by:** measured: actor left. Written at src/migrations/4317_rab_reviewed_settlement.sql:135. No customer is named. Owner, 18 December 2026: preserve the financial history and require an audited decision for any write-off (src/migrations/4393_rab_loss_share.sql:10-11). ADM-2 and MON-17 say the same for staff, but they are not decided.

## `rab_segment_decisions`

Would stay as it is.

- **Holds:** What is due for a booking after a review, and which administrator decided.
- **Why:** You decided about other people's money. As long as the books are kept, the decision keeps the number of your account. Your name is not in it.
- **A lawyer has to confirm:** How long we may and must keep who decided about money.
- **Not certain:** This is one question to the owner for all decisions about money: the number of the administrator stays as long as the books are kept, and in all other logs the name goes. Once the account is gone, the number leads to no name in the app any more. It still shows which decisions one person made. If we must be able to say who that was, the name has to be kept somewhere else. The prepared answer for the creator ledger puts a random number there instead (reconciliation-staging/3512_creator_ledger_erasure_retain_pseudonymised.sql). The case reference is free text and could name a customer.
- **Shown by:** measured: decided_by left. Written at src/migrations/4406_rab_discreet_endings.sql:277. A payment reads the amount from here (src/services/payments/bookingPayments/supabaseStore.ts:369). No customer is named. Owner, 18 December 2026: preserve the financial history and require an audited decision for any write-off (src/migrations/4393_rab_loss_share.sql:10-11). ADM-2 and MON-17 say the same for staff, but they are not decided.

## `rent_buddy_monthly_payouts`

Would stay as it is.

- **Holds:** What each Buddy gets paid for a month, and which administrator held or released it.
- **Why:** It is a decision about the money of other people, so it has to stay visible who took it. The Buddy stands in it only under the number of the books.
- **A lawyer has to confirm:** How long payouts have to be kept. Seven years after the end of the financial year is the default.
- **Not certain:** The number of the Buddy at the payment provider stays in the row and in some receipts (src/services/payments/bookingPayments/payouts.ts:433). It names nobody here, but it leads to the person at the provider. A lawyer has to say how long it may stay.
- **Shown by:** decided by OD-PAY-8 on 2026-10-04 (src/lib/deletionDispositions.ts, RETAINED_WITH_REASON): the Buddy is a number of the books whose link to the account is cut. held_by and released_by name the administrator and have no key.

## `trail_fare_outside_returns`

Would stay as it is.

- **Holds:** Money an operator sent back by hand for a Trail payment, and who recorded it.
- **Why:** You recorded that money went back outside the payment provider. As long as the books are kept, the entry keeps the number of your account. Your name is not in it.
- **A lawyer has to confirm:** How long we may and must keep who decided about money.
- **Not certain:** This is one question to the owner for all decisions about money: the number of the administrator stays as long as the books are kept, and in all other logs the name goes. Once the account is gone, the number leads to no name in the app any more. It still shows which decisions one person made. If we must be able to say who that was, the name has to be kept somewhere else. The prepared answer for the creator ledger puts a random number there instead (reconciliation-staging/3512_creator_ledger_erasure_retain_pseudonymised.sql).
- **Shown by:** measured: recorded_by and corrected_by left. Written at src/migrations/4395_trail_payment_cancellation.sql:1620 and 1674. A wrong entry is corrected and never removed (4395:1684-1697). The payer is not named here, only the payment. Owner, 18 December 2026: preserve the financial history and require an audited decision for any write-off (src/migrations/4393_rab_loss_share.sql:10-11). ADM-2 and MON-17 say the same for staff, but they are not decided.

## `creator_rate_authorities`

Goes already.

- **Holds:** Which administrators may approve or publish booking rates.
- **Why:** The permission was yours alone. It ends with your account.
- **Who else notices:** A rate needs two different signers. If one leaves, the owner has to name another before a new rate can be published.
- **Shown by:** measured: gone (the key to the profile cascades). Entered by hand, no code writes it (src/migrations/4076_creator_booking_rate_publication.sql:5-10). Rates that were signed stay elsewhere. Ruling R1.

## `official_post_media_commands`

Goes already.

- **Holds:** That an administrator published an official post, and which own uploads were used.
- **Why:** It only keeps a post from being published twice. It goes with your account.
- **Who else notices:** Readers of the official post: the pictures this administrator uploaded go with the account, and the text stays.
- **Shown by:** measured: actor_id gone. Written for every official post by the database function create_official_post_with_media (src/migrations/4010_official_post_media_registration.sql:90), which only takes files of this administrator (:70, :72). They stay the property of the administrator (:80), so they go with the account. The post itself belongs to the official account and stays, without the name of the administrator (posts.created_by, 2138). Ruling 1, ADM-1.

## `trail_audit_staff_assignments`

Goes already.

- **Holds:** Which staff member may read the log of a Trail, until when
- **Why:** A permission for a staff member ends with the account.
- **Shown by:** measured: staff_id gone. No code writes it; a database administrator does (src/migrations/4053_trail_audit_minimization.sql:16).
