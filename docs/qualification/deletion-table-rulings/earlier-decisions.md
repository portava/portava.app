# What is already decided about deleting an account

What the owner and the project said before 24 December 2026 about deleting an account, with the place where it is written. The proposals in [proposals.md](proposals.md) refer to the numbers here, such as MON-1 or R3. Nothing here is a new decision.

Read at commit `638d9a8`, and the line numbers are the ones of that commit. The older list `API/lib/deletion/leftoverIds.ts` was corrected afterwards, so that it says the same as the proposals. Where a note below quotes a line of it, it means the older text.

**How to read it**

- Each statement has a number, who said it, and when. **Points to** says which fate the statement speaks for: goes already, remove, without the person, keep, or owner must answer. It is my reading, not part of the source.
- Only "owner" and "lead" decide. "Engineer" is a comment in code or a document. "Proposal" is not approved. "Register" is a list an engineer wrote because the owner asked for it.
- "The 312" are the tables for which nobody had decided what a deletion does (the two dated lists in `API/lib/deletionDispositions.ts`). **Tables** names only tables among them. The section "Index" has all 312 with the numbers that concern them.
- For 108 tables I found no statement about the table itself. "No statement found" does not mean that the owner must answer. The five rulings below are the guide for them: a person's own row goes (R1), unless others depend on it (R3) or a reason to keep it is written down (R2, R4).
- ⚠ marks sources that contradict each other. ⌛ marks a text that is out of date.
- A "step" is a deletion that the service does itself (`API/services/accountDeletion/AccountDeletionService.ts`).
- "By its key" means what the database does through the foreign key when the sign-in identity goes, read from the local copy of the schema. It is what happens today, not a decision.
- D6 is the repository's name for the open decision about these tables. C-11 is its name for the question about the creator ledger. OD-… numbers are the owner's decisions in `docs/ops/`.
- Paths start at the repository root. `API/` means `artifacts/api-server/src/`, `MIG/` means `artifacts/api-server/src/migrations/`, `APP/` means `travel-buddy-standalone/`.
- Quotes are word for word. Line breaks, comment signs and bold signs are left out, and "…" marks a gap.

## The owner's rulings of 23 August 2026

They hold for every table of the 312. Where a later statement speaks about one table, that one is more exact. R1 to R4 are quoted in the migrations 2135, 2138 and 2139, and all five in `API/lib/d6Classifications.ts`. By the repository's own record the migrations 2135, 2136, 2138, 2139, 2140 and 2141 are in production since 21 October 2026 (`API/lib/capability/production-applied-migrations.json:547-567`).

| | Ruling | Quote | What it means for a table |
|---|---|---|---|
| **R1** | A person's own things go | “the row is the departing person's own, and nobody else reads it. Ruling 1's default.” — `MIG/2139_shared_content_tombstones.sql:47-48`; “Deletion erases identifiable personal data by DEFAULT. Retention is the exception and needs a documented purpose.” — `API/lib/d6Classifications.ts:15-16` | remove, unless a purpose is written down |
| **R2** | Knowledge of the community stays without the contributor | “the contribution is community intelligence, the contributor is not” — `MIG/2139_shared_content_tombstones.sql:38-39`; “Community intelligence may survive, identity should not.” — `API/lib/d6Classifications.ts:17` | without the person |
| **R3** | Shared content stays as a minimal remainder, only where others depend on it | “user-created content is deletable with the account, unless a minimal tombstone is needed to preserve another user's conversation or transaction” — `MIG/2135_deletion_blocking_fks.sql:28-29`; “User-created social content is user-controlled — deletable with the account, unless a minimal tombstone preserves another user's conversation or transaction integrity.” — `API/lib/d6Classifications.ts:18-20` | without the person if others depend on it, otherwise remove |
| **R4** | Safety records stay narrowly, without the live identity | “safety records may be retained narrowly, preferring severance of the person's live identity” — `MIG/2135_deletion_blocking_fks.sql:30-31`; “Security/legal/financial records may be retained NARROWLY, for their stated retention requirement, preferring pseudonymisation.” — `API/lib/d6Classifications.ts:21-22` | without the person, and only for a stated reason |
| **R5** | Aggregates only if nobody can be found in them | “Aggregates survive only when genuinely non-identifiable. Nulling `user_id` does not make a row anonymous.” — `API/lib/d6Classifications.ts:23-24` | emptying the id is not enough when the rest still points at the person |

Two more rulings of the same day:

- **The receipt of a deletion names nobody.** No e-mail, name, device, address or hash of the id. “Portava must be able to evidence its own deletions without keeping the person it deleted.” — `MIG/2140_deletion_receipt.sql:2-3`
- **Posts.** “Posts become tombstones whenever other people have contributed to their thread … Hard-delete a post only when it has no third-party comments, moderation dependency, dispute hold, or shared-history dependency.” — `MIG/2141_post_tombstones.sql:14-17`

⚠ The numbers are not the same everywhere. 2140 calls the receipt "Owner ruling 3" and 2141 calls the posts "Owner ruling 4". This file uses R1 to R5 as in `API/lib/d6Classifications.ts:14-24`, which is also how 2135, 2138 and 2139 count.

### What each migration names

**2135** (`MIG/2135_deletion_blocking_fks.sql:33-58`)

| Column | What happens | Ruling |
|---|---|---|
| `event_cohosts.added_by` | name goes, row stays | R3 |
| `moderation_reports.reporter_id`, `moderation_reports.resolver_id` | name goes, row stays | R4 |
| `trip_plan_items.creator_id` | name goes, row stays | R3 |
| `post_edits.user_id` | row goes | R3 |

**2138** (`MIG/2138_profiles_fk_convergence_prep.sql:91-151`)

- **Name goes, row stays** (R2 for the community, R4 for safety and audit): `buddy_booking_change_requests.requested_by` and `.responded_by`, `buddy_booking_events.actor_user_id`, `event_attendee_states.confirmed_by` and `.no_show_by`, `event_join_requests.reviewed_by`, `journey_shadow_cohort_assignments.assigned_by` and `.revoked_by`, `journey_shadow_ground_truth.submitted_by`, `journey_shadow_qa_reports.submitted_by`, `journey_shadow_session_issuances.issued_by`, `journey_shadow_stages.approved_by`, `moderation_actions.performed_by`, `passport_postcards.stamp_revoked_by`, `posts.created_by` and `.updated_by`, `rent_buddy_admin_access_logs.admin_id`, `rent_buddy_admin_actions.admin_id`, `rent_buddy_applications.reviewed_by`, `rent_buddy_beta_access.invited_by` and `.revoked_by`, `rent_buddy_bookings.group_lead_id`, `rent_buddy_city_restrictions.created_by`, `rent_buddy_city_rollouts.status_changed_by`, `rent_buddy_disputes.raised_by`, `rent_buddy_earnings_ledger.buddy_user_id` and `.traveler_id`, `rent_buddy_global_controls.updated_by_admin_id`, `rent_buddy_launch_audit_logs.admin_id`, `rent_buddy_launch_checklists.tested_by_admin_id`, `rent_buddy_launch_controls.created_by`, `rent_buddy_packages.admin_reviewed_by`, `rent_buddy_payouts.held_by` and `.released_by`, `rent_buddy_policy_flags.flagged_user_id` and `.reporter_user_id`, `rent_buddy_route_change_requests.requested_by`, `rent_buddy_safety_checkins.user_id`, `rent_buddy_safety_events.actor_user_id` and `.target_user_id`, `rent_buddy_support_reports.reporter_id`, `rent_buddy_tag_consents.requester_id` and `.target_id` (only for now, the owner has not decided), `rent_buddy_tips.buddy_user_id`, `rent_buddy_user_limits.created_by_admin_id`, `reports.reviewed_by`, `stamp_award_events.admin_id`, `trip_checklist_items.assigned_to`, `trip_join_requests.reviewed_by`, `trust_admin_actions.admin_id`, `trust_caps.lifted_by`, `trust_events.reviewed_by`, `trust_restrictions.lifted_by`, `trust_reviews.assigned_to` and `.resolved_by`, `user_account_states.set_by`, `user_stamps.awarded_by_admin_id`
- **Row goes** (decided one by one, the file names no ruling for them): `rent_buddy_emergency_contacts_snapshot.user_id`, `rent_buddy_reviews.reviewee_id`, `rent_buddy_training_checklist.user_id`
- `user_deletion_requests.user_id` was to go as well. 2140 replaced that the same day.

**2139** (`MIG/2139_shared_content_tombstones.sql:26-72` and `101-118`)

- **Stays for the others, the name goes** (R3): `messages.sender_id`, `event_updates.author_id`, `highlight_replies.replier_id`, `trips.owner_id`, `trip_notes.author_id`, `events.host_id`, `circles.owner_id`, `meetups.creator_id`
- **Stays as knowledge, the name goes** (R2): `live_place_recaps.owner_id`, `local_guide_contributions.guide_id`, `event_reviews.reviewer_id`, `shared_moment_contributions.contributor_id`; and `discovery_place_reports.reporter_id` (R4, "a moderation report")
- **Only for now, the owner has not decided**: `trip_documents.creator_id` loses the name
- **Row goes** (R1): `saved_messages.user_id`, `message_translations.recipient_id`, `message_thread_members.user_id`; also `posts.author_id`, which 2141 changed

**2140** (`MIG/2140_deletion_receipt.sql:64-119`)

- `user_deletion_requests`: `user_id` is emptied when the deletion is completed, `executed_by` when that administrator leaves. The row stays under its own number.

**2141** (`MIG/2141_post_tombstones.sql:62-72` and `101-149`)

- `posts.author_id` and `posts_comments.user_id`: name goes, row stays when others wrote under it
- `tombstone_post()` empties what the person wrote: text, media, every form of place and position, venue, buckets and filters

### Tables a second record decides, under the same rulings

`API/lib/d6Classifications.ts:53-244` gives these a fate. The file says that no code carries it out (line 27), but most of these rows go with the identity today.

| Fate | Tables |
|---|---|
| Row goes | `rent_buddy_availability`, `passport_stamps`, `place_top_contributors`, `compass_memories`, `friend_requests` (both columns), `media_stamp_reactions`, `media_ranking_snapshots`, `rent_buddy_addons`, `journey_observations`, `journey_segment_revisions`, `journey_shadow_ground_truth`, `journey_shadow_session_issuances`, `journey_shadow_cohort_assignments` |
| Name goes, row stays | `plan_geofences`, `journey_shadow_qa_reports`, `journey_shadow_stages` |
| Stays | `journey_revocation_jobs` (proof of a withdrawal, needs a period), `journey_retention_health` (no person in it) |
| Owner must answer | `rent_buddy_review_notes` |
| ⌛ Overtaken | `profiles` ("anonymise, the row survives"): the row goes now, see GEN-4 |

## The contradictions that matter most

1. **Messages.** R3 keeps a message without its sender. The code deletes it, and the public policy promises that. CHA-1.
2. **"Your content" in the public policy.** It counts posts, photos, reviews, event RSVPs, trips, Hidden Gems contributions and messages as content, and says that deleting the account removes the content. R2 and R3 keep event reviews, trips, events, guide contributions and captions without the name. PRO-1, TRI-1, EVE-2.
3. **Measures against a person.** Plan, proof run and public policy keep them. The key deletes them with the person. The owner's question D-MODACTION-FK is open. MOD-3.
4. **Reports.** `moderation_reports` stays without the reporter. Eight older report tables go with the reporter. MOD-1.
5. **The creator ledger.** The owner answered on 4 October 2026. Five texts still call it open, and the database still refuses every deletion. MON-2.
6. **Old Safe Return sessions.** The app says that they are removed after 90 days. Nothing removes them. SAF-4.
7. **"The profile row stays."** Many comments still say so. It goes since 2136. GEN-4.
8. **Hidden gems.** R2 would keep the place, the code deletes it. PLA-2.
9. **The names of administrators.** Older logs lose them, newer logs keep them on purpose. ADM-1 and ADM-2.
10. **Layover log.** 365 days by a lead's ruling, five days before the owner forbade to borrow that period. LOC-6.
11. **Appeals.** The admin queue is written so that a deleted account's appeal stays listed. The key deletes it. MOD-17.
12. **What others' Compass remembers about the person.** It is hidden by a check that needs the profile row, and that row goes. COM-10.

## Rules that hold for every table

**GEN-1 · owner · 2026-08-23.** The five governing rulings. A row about a person goes unless there is a written purpose to keep it. What others depend on stays as a minimal remainder. A nulled id alone does not make a row anonymous.

> “Deletion erases identifiable personal data by DEFAULT. Retention is the exception and needs a documented purpose.” — `API/lib/d6Classifications.ts:15-16`
>
> “Aggregates survive only when genuinely non-identifiable. Nulling `user_id` does not make a row anonymous.” — `API/lib/d6Classifications.ts:23-24`

Note. The file with all five calls itself "A decision record, not an implementation" (`API/lib/d6Classifications.ts:27`). Its per-table entries are listed below under their topics. The owner's packet of 260 classified tables that it mentions (`API/lib/d6Classifications.ts:4`) is not in the repository.

**GEN-2 · owner · 2026-08-23.** No number that somebody could trace back may stand in for the person: no hash of the id, no encrypted id. A replacement number is only allowed if it is random and nothing connects it with the person.

> “a stable hash is reversible by anyone holding the key and the candidate set, so it is PSEUDONYMOUS, and pseudonymous data is still personal data” — `MIG/2140_deletion_receipt.sql:31-33`
>
> “no stable user hash, no encrypted user id, no reversible linkage kept and called anonymous” — `API/lib/d6Classifications.ts:238-239`
>
> “Don’t call data “anonymous” if it remains linkable to a person.” — `docs/ops/owner-decisions-20261004.md:167`

⚠ Tension: two later owner decisions do allow pseudonymised records, for accounting (MON-1) and for the map and sensing audit (ADM-4). Both are built with a random number per person or deletion.

**GEN-3 · engineer, applying the owner's rulings · 2026-08-23.** Points to: *without the person*. The rule used for 61 columns. A column that says who acted on something loses the name and the row stays. A column that says whose data it is was decided one by one.

> “ACTOR column — the row is about something else and this column records who acted on it” — `MIG/2138_profiles_fk_convergence_prep.sql:22-23`
>
> “SUBJECT column — the row IS that person's data, or is about them.” — `MIG/2138_profiles_fk_convergence_prep.sql:27`

**GEN-4 · code and migrations · applied to production 2026-10-21.** Points to: *goes already*. The profile row does not stay. It goes with the sign-in identity, and with it every row whose key to the profile cascades. A key that only empties its column takes the name off.

> “Anonymising the profile is an intermediate step, not a promise to retain a tombstone” — `API/services/accountDeletion/AccountDeletionService.ts:12-13`
>
> “after convergence the profiles tombstone is GONE too, so "Deleted User" cannot be resolved by joining profiles” — `MIG/2139_shared_content_tombstones.sql:78-79`
>
> “ERASE — no tombstone survives convergence” — `artifacts/api-server/docs/d6-ci-apply-and-convergence-2026-08-23.md:190`

Tables: `profiles`

⌛ Out of date, because they still say that the profile row stays: `API/lib/deletionDispositions.ts:4-10` and 760-767, `API/lib/deletion/handNotes.ts:47-53`, `API/lib/d6Classifications.ts:174-184` ("the one row guaranteed to survive"), `API/services/accountDeletion/AccountDeletionService.ts:1176-1179`, 1183-1185, 1228-1232, 1360-1369, 1417-1424, 1457-1460, 1531-1536 and 1556-1557, `MIG/2136_profiles_auth_users_convergence.sql:7` ("NOT FOR PRODUCTION YET"), `MIG/2190_memory_lifecycle_fixes.sql:13-23`, `MIG/2200_memory_projection_exclude_deleted_profiles.sql:10-41`, `MIG/3510_creator_ledger_erasure_policy_undecided.sql:46-50`, `MIG/3621_layover_erasure_audit_pseudonym.sql:8-13`, `MIG/2901_rent_buddy_earnings_entries.sql:99-101`, docs/architecture/10_Database_Architecture.md:475, docs/architecture/07_Creator_Economy.md:340-341, docs/admin/moderation-coverage.md:188-193, docs/architecture/deployment-readiness.md:111-116, docs/architecture/migration-queue.md:123-130, docs/presence/01-domain-model.md:171-173, `store-compliance.md:119-121`, `docs/ops/owner-decisions-20261012.md:175`. The production record is `API/lib/capability/production-applied-migrations.json:559` (2136), 551 (2138), 555 (2139), 563 (2141), 567 (2140).

**GEN-5 · record of work, 18 to 23 December 2026 · 2026-12-18.** Points to: *goes already*. Most tables have no step of their own. Their rows go or lose the name when the identity goes, so they also wait with it if the deletion stops before.

> “Most other tables have no step. They are cleared by the cascade from the identity, so they wait with it.” — `docs/qualification/claude-erasure-reconciliation/README.md:273`
>
> “trips, highlights, events, location history, emergency contacts, **the e-mail address the person signs in with** and more” — `docs/qualification/claude-erasure-reconciliation/README.md:36`

Note. Imprecise for trips and events: those rows stay and lose only the owner (TRI-1, EVE-1).

**GEN-6 · owner · 2026-12-18.** Two decisions on when a deletion may run. It finishes even if the identity provider never confirms, and a Buddy booking that is agreed or under way stops it.

> “If the identity provider never confirms, the deletion is finished all the same.” — `docs/qualification/claude-erasure-reconciliation/README.md:42`
>
> “A Buddy booking that is agreed or under way stops the deletion” — `docs/qualification/claude-erasure-reconciliation/README.md:43`

Note. That a provider's refusal is treated like silence is the integration lead's reading, not the owner's words (`docs/qualification/claude-erasure-reconciliation/README.md:144`).

**GEN-7 · owner · 2026-12-22.** Permanent deletion has an off switch on each server and stays off until the owner turns it on.

> “Whether this server may delete an account for good. Owner, 22 December 2026.” — `API/services/accountDeletion/deletionSwitch.ts:1`
>
> “Keep account deletion off.” — `docs/qualification/claude-erasure-reconciliation/README.md:28`

**GEN-8 · owner · recorded in 4040 (no date).** A person can come back for 90 days, an administrator can bring them back until somebody deletes for good. A request alone removes nothing, and no date deletes by itself.

> “owner recovery for 90 days, admin recovery until an admin explicitly authorizes permanent deletion” — `MIG/4040_account_recovery_authority.sql:2-3`
>
> “Retired by the owner retention rule: content and profiles remain recoverable until explicit admin permanent deletion.” — `artifacts/api-server/scripts/check-flag-polarity.mjs:715-716`

⌛ Out of date: docs/qualification/deletion-worker-claims/README.md:12 still speaks of "the existing 30-day hold". The app and the server both say 90 days.

**GEN-9 · owner · 2026-10-05.** Points to: *owner must answer*. Where the owner has not decided a legal or scope question, nobody may invent the answer. The path stays closed and the exact question goes back with a recommendation.

> “do not fabricate an answer: keep the affected path safely gated, continue independent work, and report the exact decision needed with a recommendation and impact” — `docs/ops/owner-decisions-20261004.md:288`

**GEN-10 · decision register · no date.** Points to: *owner must answer*. How long data is kept is the owner's decision. The lead and the lanes may propose a period, not set one.

> “data-retention policy is not delegated” — `docs/architecture/discovery-decision-register.md:1056`

**GEN-11 · record of work · 2026-12-18 to 22.** Points to: *owner must answer*. The owner's open list for records that the database refuses to lose, and four more questions. Nothing in it is answered unless this file says so.

> “For each: erase it, keep it without the name, or keep the account open?” — `docs/qualification/claude-erasure-reconciliation/README.md:376`
>
> “old bookings and their estimated ledger rows, which hold both people for good today; bookings whose date has passed long ago; people with an active ban or restriction; and the rule for the ids above” — `docs/qualification/claude-erasure-reconciliation/README.md:148`

**GEN-12 · engineer · 2026-08-22 and 2026-09-08.** Points to: *owner must answer*. The 312 tables have no decision. To stand on the list means only that nobody has said what should happen.

> “NOT a decision. Pre-existing tables nobody has triaged.” — `API/lib/deletionDispositions.ts:39-40`
>
> “`check:deletion-coverage` counts 312 tables without a ruling (D6)” — `docs/qualification/claude-erasure-reconciliation/README.md:434`

Note. The comments in the manifest still count 225 and 91 (`API/lib/deletionDispositions.ts:750-751`). Counted today it is 223 and 89.

**GEN-13 · proposal, not a decision · December 2026.** The list of leftover ids has a proposal for each column without a foreign key. It decides nothing and no code reads it.

> “`clear`, `remove name` and `keep` are PROPOSALS: the owner has not decided yet, and until then those ids stay.” — `API/lib/deletion/leftoverIds.ts:10-11`

**GEN-14 · owner · 2026-08-14.** Points to: *keep*. Rows that point at a post which no longer exists, and files that no row names, are never removed by a job. A person decides, and only with a copy that was proved to restore them.

> “Nothing in this repository deletes an orphaned object or an orphaned row.” — `docs/ops/retention-policy.md:16`
>
> “No deletion of any row in population B may be executed unless a snapshot artifact exists that can restore it exactly” — `docs/ops/retention-policy.md:118-119`

Tables: `content_stamps`, `compass_recommendation_scores`, `trip_plan_items`, `rank_events`

Note. This is about rows of other people that point at a deleted post. The person's own rows in these tables go with their identity. The window ended on 2026-11-12, and no decision after it was found.

**GEN-15 · engineer · no date.** Rules the code already checks: a deletion's own receipt stays, a written reason to keep must be withdrawn before a table is erased, and money, safety or legal evidence needs an explicit acknowledgement.

> “a deletion's own receipt cannot be erased by that deletion” — `API/services/accountDeletion/legalRetentionBoundary.ts:39`
>
> “erasing financial / safety / legal-evidence rows requires an explicit overridesRetentionSignal acknowledgement” — `API/services/accountDeletion/legalRetentionBoundary.ts:42`

**GEN-16 · record of work · December 2026.** Points to: *owner must answer*. The record lists content that stays although the receipt looks clean. It has to be settled before anybody may switch deletion on.

> “Content that stays while the receipt is clean. Trip notes, event reviews, a trip with its private notes, reports the person filed with their photo, `locate_friends_positions`, `map_telemetry_events`.” — `docs/qualification/claude-erasure-reconciliation/README.md:434`

Tables: `trip_notes`, `event_reviews`, `trips`, `moderation_reports`

**GEN-17 · engineer · December 2026.** The check for leftover ids does not see an id inside a JSON column, nor one in a column with a general name. A proposal has to look there itself.

> “What it cannot see: an id inside jsonb, and one in a column whose name does not say person.” — `API/lib/deletion/leftoverIds.ts:6-7`

## Money and bookings

**MON-1 · owner · 2026-10-04 (OD-PAY-8).** Points to: *without the person*. Accounting entries stay, without the name and without the link to the person. Only what tax, accounting, disputes or legal claims need may stay, for a set period.

> “Pseudonymize accounting entries, removing direct identifiers and the identity link when deletion is requested. Keep only the records needed for tax, accounting, disputes, or legal claims, with a defined retention period and access controls.” — `docs/ops/owner-decisions-20261004.md:63`

Tables: `rent_buddy_earnings_ledger`, `rent_buddy_payouts`, `rent_buddy_tips`, `rent_buddy_bookings`

Note. The title says creator ledger. The lead applied it to the booking payments (MON-3). No source names the older tables rent_buddy_earnings_ledger, rent_buddy_payouts and rent_buddy_tips under it, so applying it to them is a proposal.

**MON-2 · owner · 2026-10-04 15:52 UTC (C-11, question 22(a), answer B).** Points to: *without the person*. The creator ledger is kept under a pseudonym for seven years after the fiscal year. A lawyer still has to confirm the period before the change may be merged.

> “retain creator-ledger entries pseudonymized for seven years after fiscal year-end. Jurisdiction-specific legal retention periods override this default. Record the owner decision as B; legal confirmation is still required before PR #592 is merged or applied.” — `docs/ops/owner-decisions-20261004.md:260`
>
> “do not invent legal approval or erase records early” — `docs/ops/owner-decisions-20261004.md:279`
>
> “Start code-only work to promote migration 3512 to a reviewable PR and wire pseudonymisation into AccountDeletionService, with regression tests.” — `docs/ops/owner-decisions-20261004.md:235`
>
> “SEVEN YEARS IS A STATED POLICY, NOT A MECHANISM.” — `docs/architecture/discovery-decision-register.md:2197`

⌛ Out of date, because they still call the question open: `MIG/3510_creator_ledger_erasure_policy_undecided.sql:6-8`, `API/lib/deletionDispositions.ts:457-487`, `API/services/accountDeletion/erasureHolds.ts:4-5`, `API/lib/deletion/leftoverIds.ts:144-145`, `docs/qualification/claude-erasure-reconciliation/README.md:377`. The database still refuses every removal of these rows, and nothing carries the answer out yet. The tables are rent_buddy_earnings_entries, creator_attributions, creator_earning_entries and creator_ledger_audit_events, none of them among the 312.

**MON-3 · lead, applying MON-1 · 2026-10-06.** Points to: *keep*. The newer payment tables stay under the payment party's number. The deletion of an account does not take the link off yet.

> “OD-PAY-8 decided the fate (pseudonymised retention, C-11 answer B), and the period is the owner's DEFAULT pending legal confirmation.” — `API/lib/deletionDispositions.ts:366-367`
>
> “No DELETE for anyone: these are financial records.” — `MIG/3931_rent_buddy_payments.sql:39`

Note. Tables: rent_buddy_payment_recipients, rent_buddy_monthly_payouts, rent_buddy_booking_payments, rent_buddy_payment_refunds, payment_webhook_events, creator_rule_versions. None is among the 312, but rent_buddy_booking_payments refuses to let its booking go (`API/services/accountDeletion/erasureHolds.ts:78`).

**MON-4 · engineer, owner question left open · 2026-10-05.** Points to: *owner must answer*. The payment ledger names a payment party. Removing its one link to the profile is the only change on a deletion. By default that is refused while money is owed. What becomes of unclaimed money is not decided.

> “Which of the two the deletion service uses, and what becomes of unclaimed money, are the owner's questions” — `MIG/3823_payment_attribution_and_scoped_reads.sql:77-78`
>
> “NOTHING DELETES: there is no purge function, no job and no DELETE grant” — `MIG/3823_payment_attribution_and_scoped_reads.sql:88-89`

Note. The account deletion does not call this step yet (API/services/payments/PaymentLedger.ts:571).

**MON-5 · owner, wording of the integration lead · 2026-12-18.** A booking that is agreed or under way stops the deletion of the traveller and of the Buddy. The states are confirmed, scheduled, in_progress and completed_pending_traveler_confirmation.

> “A Buddy booking that is agreed or under way stops the deletion of both people.” — `MIG/4402_account_deletion_owner_rules.sql:3-4`

Tables: `rent_buddy_bookings`

**MON-6 · the answer that was built; the owner can change it · 2026-12-18.** Points to: *remove*. A booking nobody agreed to yet does not stop a deletion and goes with the account.

> “It goes with the account. It cannot be agreed once the deletion was claimed.” — `docs/qualification/claude-erasure-reconciliation/README.md:405`

Tables: `rent_buddy_bookings`

**MON-7 · open question · 2026-12-19.** Points to: *owner must answer*. Finished bookings are not decided. A booking with a row in the newer ledger cannot be deleted, so today neither person's account can go.

> “old bookings and their estimated ledger rows, which hold both people for good today” — `docs/qualification/claude-erasure-reconciliation/README.md:148`
>
> “Rent-a-Buddy booking, payment, support, safety and studio records.” — `docs/qualification/claude-erasure-reconciliation/README.md:378`

Tables: `rent_buddy_bookings`, `rent_buddy_support_reports`, `rent_buddy_safety_events`, `rent_buddy_policy_flags`

Note. The ledger meant here is rent_buddy_earnings_entries (`API/services/accountDeletion/erasureHolds.ts:76`), not the older rent_buddy_earnings_ledger. For the Buddy, every booking holds their Buddy profile (`API/services/accountDeletion/erasureHolds.ts:73`).

**MON-8 · design position, not a decision · 2026-09-07.** Points to: *owner must answer*. The payment architecture wants the older money tables kept for a stated legal period with the personal columns replaced. It says itself that this is the owner's decision.

> “that is an owner decision (D6), not one this document may make” — `docs/architecture/09_Payment_Architecture.md:575-576`

Tables: `rent_buddy_bookings`, `rent_buddy_earnings_ledger`, `rent_buddy_payouts`, `rent_buddy_tips`

⌛ Partly out of date: the owner has since decided MON-1. For these four tables no period and no wording exist.

**MON-9 · engineer · no date.** Points to: *keep*. The older earnings ledger only loses the two names. The reason given is that financial records are kept.

> “financial records are deliberately retained” — `MIG/2901_rent_buddy_earnings_entries.sql:101`

Tables: `rent_buddy_earnings_ledger`

**MON-10 · engineer, applying the owner's rulings · 2026-08-23.** Points to: *without the person*. These booking, market and staff columns lose the name and the row stays.

> “Ruling 2 for community records, ruling 4 for safety and audit ones: the record survives, the person does not.” — `MIG/2138_profiles_fk_convergence_prep.sql:24-25`

Tables: `buddy_booking_change_requests`, `buddy_booking_events`, `rent_buddy_admin_access_logs`, `rent_buddy_admin_actions`, `rent_buddy_applications`, `rent_buddy_beta_access`, `rent_buddy_bookings`, `rent_buddy_city_restrictions`, `rent_buddy_city_rollouts`, `rent_buddy_disputes`, `rent_buddy_earnings_ledger`, `rent_buddy_global_controls`, `rent_buddy_launch_audit_logs`, `rent_buddy_launch_checklists`, `rent_buddy_launch_controls`, `rent_buddy_packages`, `rent_buddy_payouts`, `rent_buddy_policy_flags`, `rent_buddy_route_change_requests`, `rent_buddy_safety_checkins`, `rent_buddy_safety_events`, `rent_buddy_support_reports`, `rent_buddy_tag_consents`, `rent_buddy_tips`, `rent_buddy_user_limits`

Note. Only the columns named at the top are meant. By its key the booking itself goes with the traveller, and with it go its disputes, payouts, tips, earnings rows, check-ins and requests for a change.

**MON-11 · owner's rulings applied · 2026-08-23.** Points to: *remove*. The Buddy's own calendar and own offers go. The reason given is that a past booking carries its own record.

> “a booking that already happened lives in rent_buddy_bookings, not here” — `API/lib/d6Classifications.ts:61-62`
>
> “Historical bookings that referenced an addon carry their own record.” — `API/lib/d6Classifications.ts:116-117`

Tables: `rent_buddy_availability`, `rent_buddy_addons`

**MON-12 · owner ruling and an engineer's objection · 2026-08-23, still open.** Points to: *owner must answer*. The owner ruled that these notes are staff evidence and stay. The code shows that ordinary travellers and Buddies write them as private notes. The question went back to the owner.

> “That is an ordinary traveller or buddy attaching a private note to their OWN review.” — `API/lib/d6Classifications.ts:219-220`
>
> “The question to settle is not which fate but which system is wrong” — `API/lib/d6Classifications.ts:226`

Tables: `rent_buddy_review_notes`

⚠ Contradiction: `API/lib/deletion/leftoverIds.ts:158` proposes to keep them as "a private safety note on a booking". Today the note goes with the review it belongs to, by its key.

**MON-13 · engineer · 2026-08-23.** Points to: *owner must answer*. Consent to be tagged in a booking only loses the names for now. It is marked as not decided by the owner.

> “Four edges belong to tables still escalated to the owner (rent_buddy_tag_consents, journey_shadow_cohort_assignments).” — `MIG/2138_profiles_fk_convergence_prep.sql:62-63`

Tables: `rent_buddy_tag_consents`

**MON-14 · engineer, applying the owner's rulings · 2026-08-23.** Points to: *remove*. Three rows go with the person: the copy of emergency contacts for a booking, reviews about the person, and the training checklist.

> “('rent_buddy_reviews','reviewee_id','CASCADE')” — `MIG/2138_profiles_fk_convergence_prep.sql:128`

Tables: `rent_buddy_emergency_contacts_snapshot`, `rent_buddy_reviews`, `rent_buddy_training_checklist`

Note. A review that the person wrote about somebody else goes as well, by an older key, with its photos (`API/services/accountDeletion/accountFiles.ts:176`).

**MON-15 · nobody has ruled · 2026-12-18.** Points to: *owner must answer*. An unresolved dispute, or a reported no-show, stops the deletion of the traveller only because nobody decided. Some disputes can never close today.

> “This one stops the deletion only because nobody has ruled on it.” — `docs/qualification/claude-erasure-reconciliation/README.md:385`

Tables: `rent_buddy_disputes`, `rent_buddy_bookings`

**MON-16 · owner · 2026-12-22 and 2026-12-23.** A Trail payment that still needs an operator, or money owed back to the payer, stops the payer's deletion until it is settled. So does a credit the payer has seen. It is to go back by itself, but nothing sends it yet.

> “Block a deletion while a collected payment still requires an operator.” — `MIG/4411_trail_payment_operator_hold.sql:4-5`
>
> “A credit that the payer saw holds them until it is settled, also when they never ask for it.” — `docs/qualification/claude-erasure-reconciliation/README.md:226`

**MON-17 · proposals · December 2026.** For about 30 private booking and Trail tables (rab_*, trail_*) the list proposes to keep the names as proof of who agreed, paid or decided. Nobody has approved it.

> “a record of money, of a decision or of evidence needs it” — `API/lib/deletion/leftoverIds.ts:18`

Note. One proposal does not fit the code: `API/lib/deletion/leftoverIds.ts:184` keeps rab_approach_grants, while a job deletes every row at its expiry (see the table of jobs).

**MON-18 · engineer · 2026-12.** Points to: *without the person*. The author of a Buddy's saved itinerary is emptied as soon as the profile is anonymised. A creator's pilot invitation is deleted at the same moment.

> “Unknown on legacy writes or after author erasure.” — `MIG/4087_rent_buddy_itinerary_revision_authorship.sql:59`
>
> “Erase the invitation as soon as anonymisation commits” — `MIG/4085_creator_pilot_invitations.sql:18-19`

**MON-19 · contradiction between two engineers.** Points to: *goes already*. The ledger of non-cash credits for place reports is erased with the account.

> “a user's non-cash recognition credits are erased with the contributions that produced them” — `MIG/2204_intel_reward_ledger_erasure_grant.sql:31-32`
>
> “The non-cash ledger resolved it easily (no tax obligation → erase); real money cannot take that route.” — `docs/architecture/12_Claude_Code_Implementation.md:331`
>
> “The REWARD LEDGER is deliberately NOT deleted here and never was. It is a financial record with its own retention obligation” — `MIG/3003_intel_identity_bridges.sql:306-307`

⚠ Contradiction. The erasing step runs today (`API/services/accountDeletion/AccountDeletionService.ts:1369`), so the last sentence is out of date as a description. intel_reward_ledger is not among the 312.

**MON-20 · no statement found.** No source says what happens to requests, offers, packages, extras, match scores and search records of the Buddy market. For rent_buddy_packages only the administrator's column is decided (MON-10).

Tables: `rent_buddy_booking_addons`, `rent_buddy_booking_extensions`, `rent_buddy_packages`, `rent_buddy_package_stops`, `rent_buddy_route_stops`, `rent_buddy_offers`, `rent_buddy_requests`, `rent_buddy_waitlist`, `buddy_services`, `buddy_availability_exceptions`, `rent_buddy_saved`, `rent_buddy_match_scores`, `rent_buddy_match_preferences`, `rent_buddy_marketplace_analytics_events`, `rent_buddy_search_events`

**MON-21 · engineer's finding · 2026-09-30.** If a traveller's booking is deleted, the Buddy loses the earnings that hang on it. The newer ledger refuses that now. The older money tables still go with the booking.

> “Hard-deleting a traveller therefore removes the booking and, with it, the buddy's earning entries.” — `docs/architecture/census-discovery.md:16665`

Tables: `rent_buddy_bookings`, `rent_buddy_earnings_ledger`, `rent_buddy_payouts`, `rent_buddy_tips`, `rent_buddy_disputes`

**MON-22 · record of work · 2026-12-18.** Points to: *goes already*. The Buddy's profile goes with the sign-in identity, and so do the reviews, with their pictures.

> “Buddy profiles and reviews, event media, posts and drafts, collections, appeals, albums and GIFs in messages, recordings → the cascade from the identity, after the named steps” — `API/services/accountDeletion/AccountDeletionService.ts:74-77`

Tables: `rent_buddy_profiles`, `rent_buddy_reviews`

Note. A booking, a request or a review that a newer table refers to holds them, and the deletion stops (`API/services/accountDeletion/erasureHolds.ts:72-91`).

## Safety, disputes and live location

**SAF-1 · owner · 2026-08-22.** Movement history is kept as short as possible. Every use of a location needs a written reason, a period and a rule for deletion.

> “Portava will minimize persistent raw movement history.” — `API/lib/locationPurposes.ts:6`
>
> “Every location-processing purpose must have a documented lawful basis, retention policy, visibility policy and deletion behavior for applicable jurisdictions.” — `API/lib/locationPurposes.ts:11-13`

**SAF-2 · register written under SAF-1 · 2026-08-22 and later.** Points to: *remove*. Live location shared with a trip crew or circle ends with the session and goes with the account.

> “Share your live position with a trip crew or circle while a session is running.” — `API/lib/locationPurposes.ts:120`
>
> “Deleted with the account.” — `API/lib/locationPurposes.ts:126`

Tables: `location_sessions`, `user_locations`, `trip_crew_location_sessions`, `trip_crew_location_events`

**SAF-3 · register written under SAF-1 · 2026-08-22 and later.** Points to: *remove*. Safe Return timers, their events, shares and the saved emergency contacts go with the account. An active timer is to be closed before that.

> “Deleted with the account. An ACTIVE session is closed before deletion completes.” — `API/lib/locationPurposes.ts:193`
>
> “Safety data is deliberately NOT minimised away mid-incident.” — `API/lib/locationPurposes.ts:191`

Tables: `safe_return_sessions`, `safe_return_events`, `safe_return_live_shares`, `safe_return_contacts`, `profile_emergency_contacts`

Note. No step of the deletion closes an active timer (searched in API/services/accountDeletion). The request for deletion ends the live shares of trip crews only (API/routes/profile.ts:1466, API/domain/trips/services/TripCrewSharingStanding.ts:112). safe_return_contacts is not named in the register; it goes with the session by its key.

**SAF-4 · text shown in the app, no decision behind it.** The Safe Return history tells people that old sessions disappear after 90 days. No job, migration or decision does that.

> “Only you can see this history. Sessions older than 90 days are automatically removed.” — `APP/app/safety-history.tsx:315`

Tables: `safe_return_sessions`, `safe_return_events`, `safe_return_contacts`, `safe_return_live_shares`

⚠ Broken promise. A proposal that keeps these rows would break it further.

**SAF-5 · record of work · December 2026.** Points to: *owner must answer*. How long the events of a Safe Return stay is not settled. Older events also hold the id of the person who was told, inside their data, where no key removes it.

> “Confirm retention with the target owner before rollout.” — `docs/qualification/safe-return-grants/README.md:50`
>
> “no foreign key removes an id inside JSON when that account is deleted. Events written by earlier servers still hold recipientUserId.” — `docs/qualification/safe-return-grants/README.md:50`

Tables: `safe_return_events`

**SAF-6 · owner · 2026-10-04 and 2026-10-12.** Nobody may rebuild or reuse a location share. Old shares keep their first purpose, and Bluetooth may not keep a precise position.

> “legacy location shares remain limited to their original crew-sharing purpose. No broader reuse or automatic backfill.” — `docs/ops/owner-decisions-20261012.md:57`
>
> “Don’t recreate missed live activity or location sharing” — `docs/ops/owner-decisions-20261004.md:81`
>
> “don’t relay or retain precise location in the background” — `docs/ops/owner-decisions-20261004.md:101`

Tables: `trip_crew_location_sessions`, `trip_crew_location_events`, `trip_crew_location_preferences`, `location_sessions`

**SAF-7 · engineer, applying ruling 4 · 2026-08-23.** Points to: *without the person*. Safety records of a booking stay without the names of the people in them.

> “('rent_buddy_safety_events','actor_user_id','SETNULL')” — `MIG/2138_profiles_fk_convergence_prep.sql:131`

Tables: `rent_buddy_safety_checkins`, `rent_buddy_safety_events`, `rent_buddy_support_reports`, `rent_buddy_policy_flags`

Note. Flags, safety events and support reports refuse to let their booking go (`API/services/accountDeletion/erasureHolds.ts:78-79`), so today they stop the deletion of the traveller. Check-ins go with the booking.

**SAF-8 · register written under SAF-1 · 2026-08-22.** Points to: *goes already*. Positions used against faked check-ins expire after a day and go with the account.

> “Deleted with the account; also expires on its own within a day.” — `API/lib/locationPurposes.ts:113`

Tables: `location_snapshots`

⚠ Contradiction in the same register: `API/lib/locationPurposes.ts:111` says that an hourly job enforces the 24 hours. The switch of that job is off by default (`MIG/2129_location_snapshot_purge_flag.sql:55-56`), so rows stay until the account goes. Out of date: `MIG/2129_location_snapshot_purge_flag.sql:14-15` and API/lib/locationSnapshotPurgeScheduler.ts:16-17 say that deletion does not reach the table; its key cascades.

**SAF-9 · engineer · no date.** Points to: *remove*. The friends-map keeps a position for 60 minutes at most and a session for 12 hours. The tables have no link to the account, so rows of a deleted person stay.

> “keeping it would be retention with no purpose” — `MIG/2219_locate_friends_sessions.sql:238`

Note. The tables locate_friends_* are not among the 312. `docs/qualification/claude-erasure-reconciliation/README.md:434` lists the positions among the content that stays, and `API/lib/deletion/leftoverIds.ts:72-75` proposes to clear all four.

**SAF-10 · no statement found.** For calls no source says what happens. By the keys, a call goes with the person who started it, together with everybody's part in it and the log of its moderation. That log is declared an audit log.

> “Service-role-only audit log: RLS enabled with NO policies” — `MIG/3504_client_table_privilege_boundary.sql:126`

Tables: `call_sessions`, `call_participants`, `call_preferences`, `call_moderation_actions`

## Reports, moderation, blocks, restrictions and trust

**MOD-1 · owner (ruling 4) · 2026-08-23.** Points to: *without the person*. A report stays when the person who filed it, or the moderator who closed it, leaves. Only the names go.

> “The report is retained as a safety record without them (owner ruling 4, 2026-08-23).” — `MIG/2135_deletion_blocking_fks.sql:158`
>
> “a harassed user deleting their account is the common case, and it must not destroy the report” — `MIG/2135_deletion_blocking_fks.sql:43-44`

Tables: `moderation_reports`

⚠ Contradiction: the older tables do the opposite today. reports, message_reports, thread_reports, event_reports, hashtag_reports, hidden_gem_reports, highlight_reports and place_mismatch_reports go with the reporter by their keys, and event_reports also with the person reported. Ruling 4 and the public policy (MOD-2) speak for keeping them without the name.

**MOD-2 · public policy, shown to people · text still marked as a draft.** Points to: *without the person*. People are told that reports they file and records of measures against them stay, with as few personal details as possible.

> “Reports you file, and moderation records about enforcement actions, are retained for platform safety even after related content is removed, with personal identifiers minimized where possible.” — `APP/server/templates/privacy-policy.html:167-169`

Tables: `moderation_reports`, `moderation_actions`, `reports`, `message_reports`, `thread_reports`, `event_reports`, `hashtag_reports`, `hidden_gem_reports`, `highlight_reports`, `place_image_reports`, `discovery_place_reports`, `place_mismatch_reports`, `trust_restrictions`

**MOD-3 · plan called non-negotiable; owner decision D-MODACTION-FK is open · 2026.** Points to: *owner must answer*. Measures against a person must outlive the deletion of their identity check. In the database they go with the person they were taken against.

> “Verification rows are deletable per-user for GDPR erasure without destroying moderation audit history (reports/actions use SET NULL).” — `docs/trust/verified-foundation-plan.md:17-18`
>
> “erasing a subject destroys the enforcement record about them” — `docs/architecture/census-trust.md:804`

Tables: `moderation_actions`

⚠ Contradiction: plan, `artifacts/api-server/docs/d6-ci-apply-and-convergence-2026-08-23.md:188` ("RETAIN + SEVER — ruling 4") and MOD-2 against the key target_user_id, which cascades. Production read on 2026-11-05: `target_user_id` still uses CASCADE (docs/trust/launch-completion-20261105.md:38). Out of date: `docs/architecture/census-trust.md:701`, 804 and 1249 also say that performed_by blocks the deletion of a moderator. It has been emptied since 2138.

**MOD-4 · open owner decisions D-38b, D-39, D-REVERSAL · no answer found.** Points to: *owner must answer*. Three questions to the owner: how long captured evidence stays, whether moderation records about a person stay without the name or go, and what happens to effects on trust.

> “whether moderation records about a person are kept (name removed) or destroyed when that person's account is erased” — `API/lib/deletionDispositions.ts:495`
>
> “Current subject CASCADE and retained identity Trust effects must not be silently ratified or changed by this pass.” — `docs/trust/launch-completion-20261105.md:51`
>
> “how long does derived evidence about an erased subject survive” — `docs/architecture/census-trust.md:1589`

Tables: `moderation_reports`, `moderation_actions`, `trust_events`, `trust_profiles`, `trust_reviews`, `trust_caps`, `trust_restrictions`, `trust_admin_actions`, `user_trust_scores`, `location_trust_events`

**MOD-5 · lead (Q-L23, D-38a) · 2026-10-06 and 2026-10-07.** Points to: *remove*. The text of a reported post or message is copied when the report is made. Only moderators read it, and it goes with the report.

> “Keep it for moderators only, delete it with the report, and never show it to the reporter or the reported person.” — `docs/ops/lead-rulings-20261006.md:96-97`

**MOD-6 · engineer; period left to the owner · 2026-09-12.** Points to: *keep*. Evidence copied from a reported chat must survive the deletion of the message, and goes only with its report. How long it stays is the owner's decision.

> “This table exists so that content survives the deletion of the thing it came from.” — `MIG/2812_telegraph_report_evidence.sql:48-49`
>
> “RETENTION IS AN OWNER DECISION AND IS LEFT AS ONE.” — `MIG/2812_telegraph_report_evidence.sql:70`

Note. telegraph_report_evidence is not among the 312, but reports is: if the report goes with its author, the evidence goes too.

**MOD-7 · open question · 2026-12-18.** Points to: *owner must answer*. Evidence attached to a report that the person filed stops the deletion, because nobody decided.

> “Evidence on a report the person filed.” — `docs/qualification/claude-erasure-reconciliation/README.md:379`

Tables: `report_evidence`, `reports`

**MOD-8 · open question · 2026-12-18.** Points to: *owner must answer*. An open report against the person does not stop a deletion today. Afterwards it leads to nobody.

> “Should it hold the deletion until somebody has reviewed it?” — `docs/qualification/claude-erasure-reconciliation/README.md:388`

Tables: `moderation_reports`, `reports`

**MOD-9 · open question · 2026-12-19.** Points to: *owner must answer*. Restrictions and bans are not decided. A restriction that names a trust event stops the deletion, also when it was lifted long ago.

> “people with an active ban or restriction” — `docs/qualification/claude-erasure-reconciliation/README.md:148`
>
> “an active restriction; the owner decides on bans separately” — `API/lib/deletion/leftoverIds.ts:150`

Tables: `trust_restrictions`, `trust_events`, `user_restrictions`

**MOD-10 · recommendation, not a decision · 2026.** Trust evidence is destroyed with the account today. The checklist advises not to apply the 90 days of identity checks to it.

> “Do not extend it.” — `docs/trust/identity-foundation-checklist.md:294`
>
> “an erased subject's derived trust evidence *is* destroyed” — `docs/architecture/census-trust.md:1224`

Tables: `trust_events`, `trust_profiles`, `trust_caps`, `trust_reviews`

**MOD-11 · engineer, applying the owner's rulings · 2026-08-23.** Points to: *without the person*. The moderator's or administrator's name goes from these rows, the row stays.

> “('reports','reviewed_by','SETNULL')” — `MIG/2138_profiles_fk_convergence_prep.sql:139`

Tables: `moderation_actions`, `reports`, `trust_admin_actions`, `trust_caps`, `trust_events`, `trust_restrictions`, `trust_reviews`

Note. In moderation_actions, trust_admin_actions, trust_caps, trust_events and trust_reviews another column names the person concerned, and that key cascades: the row goes when that person leaves. reports goes with the reporter. trust_restrictions has no key to the person, so row and id stay.

**MOD-12 · two statements that disagree · 2026-08-23 and later.** Points to: *owner must answer*. The record that an account was deleted, banned or suspended is said to stay by one file and to go by another.

> “AccountDeletionService step mark_account_state: the record that the account was deleted, keyed by user_id” — `API/services/accountDeletion/policy.ts:69`
>
> “| `user_account_states` | 1 → **0** | ERASE |” — `artifacts/api-server/docs/d6-ci-apply-and-convergence-2026-08-23.md:189`

⚠ Contradiction. The key to the profile cascades, so the row goes today. A ban would go with it. user_account_states is not among the 312.

**MOD-13 · engineer · 2026-08-10.** Points to: *without the person*. Reports about a wrong picture of a place stay without the reporter and the reviewer.

> “a deleted account doesn't cascade-delete the report audit trail” — `MIG/20260810_place_image_reports.sql:13`

Tables: `place_image_reports`

**MOD-14 · owner (ruling 4) · 2026-08-23.** Points to: *without the person*. A report about a place stays without its reporter.

> “discovery_place_reports.reporter_id (ruling 4 — a moderation report)” — `MIG/2139_shared_content_tombstones.sql:45`

Tables: `discovery_place_reports`

**MOD-15 · owner · 2026-08-23.** Points to: *keep*. A post with a report on it is not deleted outright. It stays as an empty remainder.

> “Hard-delete a post only when it has no third-party comments, moderation dependency, dispute hold, or shared-history dependency.” — `MIG/2141_post_tombstones.sql:16-17`

**MOD-16 · design the owner applied to production · August 2026.** Points to: *keep*. The list of files that were rejected by moderation has no link to the account on purpose, so that a rejected file cannot be posted again. The server may not delete from it.

> “Deliberately has NO foreign keys: post_media/posts/auth.users cascades bypass RLS and would otherwise erase it.” — `MIG/3909_post_media_moderation_design_codified.sql:123`

Tables: `post_media_moderation_ledger`

Note. The id in subject_user_id therefore stays. `API/lib/deletion/leftoverIds.ts:147` proposes to keep it. Nobody has approved that, and ruling 4 asks to take the name off where possible.

**MOD-17 · owner for the right, engineer for the queue · 2026-10-04 and 2026-10-17.** A restricted person keeps the right to appeal. A comment in the admin queue says that a deleted account's appeal stays listed.

> “preserve access to appeals and permitted data exports” — `docs/ops/owner-decisions-20261004.md:209`
>
> “deleted account's appeal is still owed a decision, so it stays listed with its appellant's handle” — `API/routes/appeals.ts:680-681`

Tables: `appeals`

⚠ Contradiction: the key appellant_id cascades, so the appeal goes with the identity (`API/services/accountDeletion/accountFiles.ts:181` lists it among the rows that go).

**MOD-18 · lead · 2026-10-06.** A block protects a person. Nothing says what happens to blocks when one side leaves; both keys cascade.

> “A block is protective.” — `docs/ops/lead-rulings-20261006.md:52`

Tables: `blocks`, `user_mutes`, `user_restrictions`

**MOD-19 · plan V-7 and owner decision of 2026-12-18.** Points to: *goes already*. The provider is asked to delete its copy first, then the identity check goes. Failed or expired checks go after 90 days.

> “Account-deletion flow calls `provider.requestProviderDeletion()` then deletes the user's `identity_verifications` rows.” — `docs/trust/verified-foundation-plan.md:112-113`
>
> “**How long is the anonymous reference kept, and who checks with the provider?**” — `docs/qualification/claude-erasure-reconciliation/README.md:407`

Note. Open: that question. The reference to the provider is kept without the person when the provider never confirms (GEN-6). None of these tables is among the 312.

**MOD-20 · owner · 2026-10-04 (OD-TRUST-4).** Who reported somebody is never shown. A remainder of a report must not reveal it.

> “Keep reports and reporter details private.” — `docs/ops/owner-decisions-20261004.md:205`

Tables: `reports`, `moderation_reports`, `message_reports`, `thread_reports`

**MOD-21 · owner · 2026-12-25.** Points to: *something new*. Somebody who was banned and signs up again begins with a trust score below the middle, depending on what the ban was for. For banned people only, the app may keep a keyed code of the email address and the confirmed phone number, and the kind of offence, for two years after the account is gone. This is an exception to the rule that nothing kept after a deletion can be matched to a person.

> “if a banned person signs up again, based on their offence their signup profile should begin with a lower than average trust score”

Note. Built and switched off until a lawyer has agreed: `docs/qualification/returning-after-ban/README.md`. It says nothing about `rent_buddy_user_limits`: whether a limit in Rent a Buddy goes with the account is still open. No table of the 312 changes.

⚠ Contradiction: `MIG/2140_deletion_receipt.sql:29-35` says that the owner ruled out a keyed hash of a person. That stays true for the receipt of a deletion, and for everybody who was not banned.

**MOD-22 · owner · 2026-12-26.** Points to: *something new*, and replaces MOD-21. The owner sent a planning brief for five countries and asked for it to be carried out. An account of somebody who was banned before begins like every other one. A match of contact details only starts a review by a person. The codes stay for 90 days, one year or two years from the decision, and deleting the account does not make that longer.

> “Disable automatic scores of 40, 25 or 10, the 90-day cap and any hidden ranking penalties.” — planning brief, page 2

> “Two years after deletion has no automatic approval.” — planning brief, page 2

Note. Built and switched off until everything is confirmed for all five countries: `docs/qualification/five-markets/README.md`. No table of the 312 changes.

**MOD-23 · owner · 2026-12-26.** Points to: *something new*, beside MOD-22. The planning brief says that every ban gets an end date. Asked whether a ban on an account should also end by itself after a set time, the owner chose that it does not. Only the matching has an end. A ban stays until a person lifts it, and is shown to the team for a new look every six months.

> “Keep bans without an end”

## Staff and admin logs

**ADM-1 · engineer, applying the owner's rulings · 2026-08-23.** Points to: *without the person*. What an administrator did stays. The administrator's name goes when that administrator deletes their own account.

> “the record survives, the person does not. 58 edges.” — `MIG/2138_profiles_fk_convergence_prep.sql:25`

Tables: `rent_buddy_admin_access_logs`, `rent_buddy_admin_actions`, `rent_buddy_launch_audit_logs`, `rent_buddy_launch_checklists`, `rent_buddy_launch_controls`, `rent_buddy_global_controls`, `rent_buddy_city_restrictions`, `rent_buddy_city_rollouts`, `trust_admin_actions`, `stamp_award_events`, `moderation_actions`

Note. Many of these rows also hold the id of the traveller or Buddy concerned in a column without a key. ADM-7 has the proposals for those.

**ADM-2 · engineer, against ADM-1 · 2026-09 and 2026-10.** Points to: *keep*. Newer logs keep the administrator's id on purpose, without a key, so that an administrator cannot erase what they did.

> “an admin's own erasure must not erase the record of what they did” — `MIG/3486_trail_moderation_audit.sql:131`
>
> “accountability for a money action must name the staff member who took it” — `MIG/3931_rent_buddy_payments.sql:58-59`

⚠ Contradiction in principle with ADM-1. The owner has not chosen between the two. Stamp, place merge and Discovery logs follow this design.

**ADM-3 · owner (decisions 2 and 3) · 2026-12-02.** Points to: *keep*. The Discovery admin log is deleted after twelve months, unless a written hold keeps a row.

> “Owner decisions 2 and 3 (2026-12-02). Both jobs default off.” — `MIG/4048_discovery_history_retention.sql:1`
>
> “Only the purge definer can delete a row past its own 12-month anniversary.” — `MIG/4048_discovery_history_retention.sql:111`

⌛ The decision is written down only in this migration; no document of 2026-12-02 was found. Out of date: `docs/architecture/discovery-decision-register.md:970-973` and docs/ops/discovery-owner-approval-request.md:602 still ask for it and advise keeping the log without an end. The table is discovery_admin_audit_events, not among the 312.

**ADM-4 · owner · 2026-10-04 (OD-MAP-4).** Points to: *without the person*. After a deletion an audit record of the map and sensing area may stay under a pseudonym for at most twelve months.

> “Keep a pseudonymized, access-restricted audit record for up to 12 months, then delete it, unless a specific local legal obligation requires a different period.” — `docs/ops/owner-decisions-20261004.md:175`

Note. It holds for Map and Sensing only. Trust says it "is not read across here" (`docs/architecture/census-trust.md:4006`), and the owner forbade to borrow it for layovers (LOC-6).

**ADM-5 · engineer, citing an owner decision of 2026-10-18 · 2026-10.** Points to: *keep*. For curated airport facts the names of the staff who checked them stay. It is offered to the owner as a choice.

> “If the owner prefers the curator's id NULLed on that curator's own account deletion” — `API/lib/deletionDispositions.ts:392`

Tables: `airport_profiles`, `entry_requirements`, `price_baselines`

Note. The statement is about airport_curated_facts, which is not among the 312. The three tables named here have the same kind of column and no ruling of their own; `API/lib/deletion/leftoverIds.ts:130-131` proposes to take the name off for the last two.

**ADM-6 · engineer · various.** Points to: *keep*. These tables were declared to be audit logs when they were made. That says what they are for, not how long a person's id may stay in them.

> “Append-only audit trail” — `MIG/3504_client_table_privilege_boundary.sql:137`
>
> “moderation and admin audit (`admin_access_log`, `compass_admin_actions`, `trust_admin_actions`, `feature_flag_audit_log`, `post_media_moderation_ledger`, `ranking_config_audit_log`, `call_moderation_actions`)” — `docs/architecture/10_Database_Architecture.md:388-390`
>
> “immutable 11-event-type audit log” — `MIG/0108_circle_schema_tracked.sql:15`
>
> “Append-only audit log for age-limit changes and eligibility-block events.” — `MIG/0048_age_audit_log.sql:2`
>
> “Admin audit log: service_role only (append-only; no delete in policies)” — `MIG/0121_universal_stamp_catalog.sql:168`
>
> “admin merge/unmerge audit” — `MIG/3504_client_table_privilege_boundary.sql:160`

Tables: `admin_access_log`, `compass_admin_actions`, `compass_rollbacks`, `trust_admin_actions`, `feature_flag_audit_log`, `post_media_moderation_ledger`, `ranking_config_audit_log`, `call_moderation_actions`, `circle_audit_events`, `stamp_admin_audit_log`, `place_merge_log`, `age_limit_audit_log`

⚠ Contradiction with the database: admin_access_log goes with the administrator (admin_id cascades), so this log erases itself. call_moderation_actions goes with the moderator, the person concerned or the call.

**ADM-7 · proposals · December 2026.** The list proposes to keep who did it (stamps, place merges, Discovery, trends) and to take off whom it was about.

> “whose record an administrator opened” — `API/lib/deletion/leftoverIds.ts:200`
>
> “what an administrator did with a stamp” — `API/lib/deletion/leftoverIds.ts:153`

Tables: `stamp_admin_audit_log`, `place_merge_log`, `admin_access_log`, `rent_buddy_admin_access_logs`, `rent_buddy_admin_actions`, `compass_admin_actions`, `location_trust_events`, `stamp_artwork_versions`, `entry_requirements`, `price_baselines`

**ADM-8 · engineer · 2026-10-18.** Points to: *owner must answer*. The history of who switched a feature on or off exists nowhere else. It goes when the switch itself is deleted. Whether it is kept or erased is called the owner's decision.

> “that history exists nowhere else; keeping or erasing it is the owner's decision, not a rollback's” — `db/rollback/2026-10-18-3826-trip-kernel-flight-segments-rollback.sql:106`

Tables: `feature_flag_audit_log`

## Trips

**TRI-1 · owner (ruling 3) · 2026-08-23.** Points to: *without the person*. A shared trip and the notes in it stay for the others. The owner's and the author's name go.

> “trips.owner_id co-travellers keep the itinerary” — `MIG/2139_shared_content_tombstones.sql:32`
>
> “trip_notes.author_id notes inside a shared trip” — `MIG/2139_shared_content_tombstones.sql:33`
>
> “The trip survives for its other members.” — `MIG/2139_shared_content_tombstones.sql:146`

Tables: `trips`, `trip_notes`

Note. No source says what happens to a trip that nobody else is on. Today it stays too. `docs/qualification/claude-erasure-reconciliation/README.md:434` lists "a trip with its private notes" among the things that stay while the receipt says clean, and the public policy says that the person's content is removed (PRO-1).

**TRI-2 · owner (ruling 3) · 2026-08-23.** Points to: *without the person*. A plan item on a shared trip stays without the name of whoever added it.

> “The item stays, the creator does not.” — `MIG/2135_deletion_blocking_fks.sql:57-58`

Tables: `trip_plan_items`

**TRI-3 · engineer; owner question left open · 2026-08-23.** Points to: *owner must answer*. Documents of a trip only lose the name for now, because that destroys nothing. The owner has not decided.

> “trip_documents.creator_id is SET NULL provisionally: its table is still escalated to the owner.” — `MIG/2139_shared_content_tombstones.sql:70-71`

Tables: `trip_documents`

**TRI-4 · owner · 2026-10-12 (OD-1012-DEL-1).** Points to: *owner must answer*. The chat of a trip may not be deleted blindly together with the trip. What becomes of it when the trip row itself goes is not decided.

> “Do not bypass the constraint or blindly cascade-delete chat history. Bring back any unresolved retention or ownership decision.” — `docs/ops/owner-decisions-20261012.md:140`
>
> “No retention period exists for trips or chat.” — `docs/architecture/census-trips.md:10931`

Tables: `trips`, `message_threads`, `message_thread_members`

Note. The database refuses to delete a trip that still has a chat (`MIG/3770_trip_hard_delete_thread_guard.sql:41-42`, answer 409). A proposal that removes a trip meets that.

**TRI-5 · two statements that disagree · 2026-08-23.** Points to: *without the person*. A meeting point on a shared trip stays without the name of whoever set it.

> “Sever created_by; the geofence follows the trip's own lifecycle.” — `API/lib/d6Classifications.ts:157`

Tables: `plan_geofences`

⚠ Contradiction: the location register says for the same table "Deleted with the account." (`API/lib/locationPurposes.ts:153-154`). The key created_by has no foreign key today, so the id stays (`API/lib/deletion/leftoverIds.ts:120` proposes to take it off).

**TRI-6 · register written under SAF-1 · 2026-08-22.** Points to: *remove*. Check-ins at planned stops and their changes go with the account.

> “Deleted with the account.” — `API/lib/locationPurposes.ts:153`

Tables: `plan_checkins`, `plan_attendance_events`

Note. Two columns name somebody who changed another person's entry (override_by, actor_id). `API/lib/deletion/leftoverIds.ts:118-119` proposes to take that name off.

**TRI-7 · owner · 2026-10-04 (OD-TRIP-4).** Points to: *remove*. Snapshots for running a trip go after 30 days unless the person saved them.

> “Keep operational snapshots while a trip is active, then delete them after 30 days unless the user explicitly saves them.” — `docs/ops/owner-decisions-20261004.md:93`
>
> “Keep a separate, minimized audit record only as long as necessary.” — `docs/ops/owner-decisions-20261004.md:93`

Tables: `trip_readiness_snapshots`

**TRI-8 · owner and lead · 2026-10-04, 2026-10-06, 2026-10-12.** Private places and private plans belong to their author alone, with name, notes and everything made from them. What stays on a shared trip must not become visible to others because the author is gone.

> “Private access is limited to its author and explicitly selected people.” — `docs/ops/owner-decisions-20261012.md:73`
>
> “Owner-only covers the place's location and also its name, title, notes, description, place and source identifiers, and any text derived from them” — `docs/ops/lead-rulings-20261006.md:55-56`

Tables: `trip_plan_items`, `trip_saved_places`, `trip_reservations`, `trip_notes`

**TRI-9 · engineer · 2026-09.** Points to: *goes already*. A booking confirmation and its history leave only with the account. Clients can cancel one, not delete it.

> “a reservation's history goes with it only when the reservation itself goes (cascade from an account deletion)” — `MIG/2784_trip_reservation_history.sql:31-34`

Tables: `trip_reservations`

**TRI-10 · engineer · 2026-09.** The trip's own log is kept for a year from each entry. The job that deletes it is off.

> “a year from the row's own created_at by default” — `MIG/2789_trip_activity_log_retention.sql:12-13`

Tables: `trip_activity_log`

Note. The owner has not confirmed the year; turning the job on "is the owner's call" (`MIG/2792_trip_retention_sweep_flag.sql:13-14`).

**TRI-11 · engineer, applying the owner's rulings · 2026-08-23 and 2026-09.** Points to: *without the person*. Whoever was asked to do something, or looked at a request to join, loses the name. A proposal stays without its author.

> “a deleted account must not take the proposal with it” — `MIG/2774_trip_proposal_governance.sql:86`
>
> “('trip_checklist_items','assigned_to','SETNULL')” — `MIG/2138_profiles_fk_convergence_prep.sql:141`

Tables: `trip_checklist_items`, `trip_join_requests`

**TRI-12 · register, approved for this use by the owner · 2026-08-31.** Points to: *remove*. Route plans go with their owner's account, with stops, legs and members.

> “Deleted with the account: route_plans.owner_user_id REFERENCES auth.users ON DELETE CASCADE” — `API/lib/locationPurposes.ts:256`

Tables: `route_plans`, `route_stops`, `route_legs`, `route_plan_members`

**TRI-13 · open questions · 2026-12-18.** Points to: *owner must answer*. A plan that belongs only to a subgroup the person made stops the deletion. Whether the cover picture of a trip goes is open as well.

> “A plan that belongs only to a subgroup they made.” — `docs/qualification/claude-erasure-reconciliation/README.md:383`
>
> “A cover photo on an event, trip or circle that stays without the person. The file stays with it. Should it go?” — `docs/qualification/claude-erasure-reconciliation/README.md:387`

Tables: `trip_plan_items`, `trips`, `events`, `circles`

**TRI-14 · specification · no date.** The Trips specification keeps trips, plans and membership "until deletion/retention policy". That policy does not exist.

> “Until deletion/retention policy.” — `docs/specs/Portava_Trips_Development_Architecture_Spec_v4.txt:149`

Tables: `trips`, `trip_members`

## Events and outings

**EVE-1 · owner (ruling 3) · 2026-08-23.** Points to: *without the person*. An event and the news about it stay for the people who attend. The host's and the author's name go.

> “events.host_id attendees keep the event” — `MIG/2139_shared_content_tombstones.sql:34`
>
> “event_updates.author_id attendees read these” — `MIG/2139_shared_content_tombstones.sql:30`
>
> “The event survives for its attendees.” — `MIG/2139_shared_content_tombstones.sql:148`

Tables: `events`, `event_updates`

**EVE-2 · owner (ruling 2) · 2026-08-23.** Points to: *without the person*. A review of an event stays without the reviewer, as knowledge for others. The app leaves such reviews out of its lists.

> “SEVER (SET NULL) — ruling 2: the contribution is community intelligence, the contributor is not.” — `MIG/2139_shared_content_tombstones.sql:38-39`
>
> “Reviews by a non-active reviewer (deactivated, deleted, anonymous or with no profile) are left out of the trip, place, user and event review lists.” — `docs/ops/wave5-owner-decisions-20261018.md:15`

Tables: `event_reviews`, `reviews`

Note. The second quote is a change that was reported to the owner. Together the two mean that a review without a name is kept but not shown. Different treatment without a stated reason: reviews in the table reviews are deleted by a step (`API/services/accountDeletion/AccountDeletionService.ts:1200`) and reviews of a Buddy go with the identity. The public policy counts reviews among the content that is removed (PRO-1).

**EVE-3 · owner (ruling 3) · 2026-08-23.** Points to: *without the person*. A co-host stays when the person who added them leaves. The co-host's own row goes when the co-host leaves.

> “Deleting the row would edit another user's event” — `MIG/2135_deletion_blocking_fks.sql:34-35`

Tables: `event_cohosts`

**EVE-4 · engineer, applying the owner's rulings · 2026-08-23.** Points to: *without the person*. Who confirmed an attendance, marked a no-show or looked at a request to join loses the name.

> “('event_attendee_states','confirmed_by','SETNULL')” — `MIG/2138_profiles_fk_convergence_prep.sql:94`

Tables: `event_attendee_states`, `event_join_requests`

**EVE-5 · owner · 2026-12-22.** Points to: *without the person*. The id of a deleted person is taken out of the approvals of an outing and of its lists of members. The steps are written there in order.

> “The owner decided on 2026-12-22 that a deleted person's id is removed from these records, and from the member and approval lists of each Roam request (`roam_trip_links.people` and `consented`).” — `docs/qualification/booking-recovery/owner-decisions-20261222.md:315`

Note. Tables: roam_approvals_shown, roam_approval_cycles, roam_trip_links. None is among the 312. The ruling shows what the owner wants for ids in lists of other people's rows.

**EVE-6 · record of work · 2026-12-17.** Points to: *goes already*. What a person put into events goes with the sign-in identity: media, posts and drafts, with their files.

> “the cascade from the identity, after the named steps” — `API/services/accountDeletion/AccountDeletionService.ts:76-77`

Tables: `event_media`, `event_posts`, `event_drafts`

**EVE-7 · proposals · December 2026.** For the ids in Roam tables the list proposes to clear requests and offers and to take a coordinator's name off. An event's link to the circle of its host only loses the name, and its audience must stay restricted.

> “Preserve restricted visibility and distinguish older circle row ids before clearing any reference” — `API/lib/deletion/leftoverIds.ts:196`

Tables: `events`

**EVE-8 · no statement found.** No source says what a deletion should do with invitations, answers, roles, reminders, agenda, share links, waiting list, reports and the log of an event. The host's rows of this kind hang on an event that stays. A job empties event_waitlist, see the table of jobs.

Tables: `event_activity_log`, `event_agenda_items`, `event_attendees`, `event_invites`, `event_reminders`, `event_reports`, `event_roles`, `event_rsvps`, `event_share_links`, `event_waitlist`

## Circles, meetups, shared moments and friends

**CIR-1 · owner (ruling 3) · 2026-08-23.** Points to: *without the person*. A circle stays for its members and a meetup for the people who attend. The name of the owner or creator goes.

> “circles.owner_id members keep the circle” — `MIG/2139_shared_content_tombstones.sql:35`
>
> “meetups.creator_id attendees keep the meetup” — `MIG/2139_shared_content_tombstones.sql:36`

Tables: `circles`, `meetups`

Note. Nothing in the code writes the table circles (docs/architecture/census-discovery.md:12064).

**CIR-2 · open question · 2026-12-18.** Points to: *owner must answer*. Whoever owns a circle that has a chat cannot delete the account today.

> “The chat of their own circle. **This stops everyone who owns a circle chat.**” — `docs/qualification/claude-erasure-reconciliation/README.md:382`

Tables: `message_threads`, `circles`

**CIR-3 · owner (ruling 2), as built · 2026-08-23 and 2026-12-18.** Points to: *without the person*. A contribution to somebody else's moment stays without the name if it has a caption. One without a caption goes. The person's own moment goes, with everything in it.

> “A captioned one survives without the name, as 2139 ruled, but only in somebody else's moment.” — `API/services/accountDeletion/AccountDeletionService.ts:1886-1887`

Tables: `shared_moment_contributions`, `shared_moments`, `shared_moment_memberships`

Note. The person's own moment also takes the contributions of others with it. Only a comment in the code says so (`API/services/accountDeletion/AccountDeletionService.ts:1887-1888`); the owner did not decide it.

**CIR-4 · open questions · 2026-12-18.** Points to: *owner must answer*. The recap of a moment they own stops the deletion. So do two captions in one moment that would become the same row without a name.

> “Recaps of a shared moment they own.” — `docs/qualification/claude-erasure-reconciliation/README.md:380`
>
> “Two captions in somebody else's moment that would become the same nameless row.” — `docs/qualification/claude-erasure-reconciliation/README.md:384`

Tables: `live_place_recaps`, `shared_moments`, `shared_moment_contributions`

**CIR-5 · register written under SAF-1 · 2026-08-22 and 2026-08-28.** Points to: *remove*. Presence and check-ins in a circle go with the account. The rows should end by themselves before that, but the job is off, and a row without an end date is never found by it.

> “Deleted with the account.” — `API/lib/locationPurposes.ts:180`
>
> “so the TTLs are WIRED but NOT YET ENFORCED” — `API/lib/locationPurposes.ts:178`

Tables: `circle_checkins`, `circle_presence`

**CIR-6 · owner's rulings applied · 2026-08-23.** Points to: *remove*. A friend request goes on both sides, also the ones the person received.

> “Must be deleted on BOTH columns” — `API/lib/d6Classifications.ts:94`

Tables: `friend_requests`, `user_friendships`

Note. Neither column has a foreign key, so nothing removes them today (`API/lib/deletion/leftoverIds.ts:63`). `API/lib/deletion/leftoverIds.ts:64` proposes the same for user_friendships, which has no ruling of its own.

**CIR-7 · no statement found.** No source says anything about these tables.

Tables: `circle_age_settings`, `circle_context_settings`, `circle_invites`, `circle_meeting_points`, `circle_member_visibility_overrides`, `circle_memberships`, `circle_visibility_settings`, `close_friends`, `meetup_invites`, `meetup_time_options`, `meetup_time_votes`, `shared_moment_audit_events`, `shared_moment_suggestions`, `user_friendships`

## Chat

**CHA-1 · owner's ruling against the code and the policy · 2026-08-23.** Points to: *owner must answer*. The owner ruled that a message stays without its sender. The deletion removes every message the person sent, and the public policy promises exactly that.

> “The message stays so the other side of the conversation is not edited by someone else's deletion (owner ruling 3, 2026-08-23).” — `MIG/2139_shared_content_tombstones.sql:144`
>
> “TOMBSTONE — the conversation survives, the sender does not” — `artifacts/api-server/docs/d6-ci-apply-and-convergence-2026-08-23.md:181`
>
> “This is the "message ciphertext" the policy promises to remove.” — `API/services/accountDeletion/AccountDeletionService.ts:1072-1073`

Tables: `message_threads`, `message_thread_members`

⚠ Contradiction, the most important one in this file. Code (`API/services/accountDeletion/AccountDeletionService.ts:1080-1081`, `API/lib/deletionDispositions.ts:162`) and policy (PRO-1) remove; ruling and proof run keep. The table messages is not among the 312, but it decides what message_threads, message_translations, saved_messages and message_requests still mean.

**CHA-2 · owner (ruling 1) · 2026-08-23.** Points to: *remove*. Saved messages, translations made for the person and their membership in a conversation go.

> “saved_messages.user_id their own saved items” — `MIG/2139_shared_content_tombstones.sql:49`
>
> “message_translations.recipient_id rendered for them, meaningless without” — `MIG/2139_shared_content_tombstones.sql:50`
>
> “A membership row keyed by (thread, user) has no meaning once the user is gone” — `MIG/2139_shared_content_tombstones.sql:58-59`

Tables: `saved_messages`, `message_translations`, `message_thread_members`

⌛ Out of date: API/services/telegraph/savedMessages.ts:87-92 says that a saved message leaves only when its owner unsaves it.

**CHA-3 · the service today · 2026-12.** Points to: *goes already*. The preview text of message requests is emptied before the messages go. The request then goes with either person's identity.

> “An introduction already holding the request row finishes before the purge. A delayed one sees no text.” — `API/services/accountDeletion/AccountDeletionService.ts:1074-1075`

Tables: `message_requests`

⌛ Out of date: API/routes/messaging.ts:4561-4562 says that the request is left "text included".

**CHA-4 · engineer; an owner question on the period · 2026-10.** Points to: *goes already*. Link previews, forwards and references inside a message live as long as the message.

> “no retention ruling covers keeping that, so nothing is kept” — `MIG/3938_telegraph_conversation_action_refs_writer.sql:30`
>
> “the life of the message” — `MIG/3825_telegraph_message_link_previews.sql:32`

**CHA-5 · proposals · December 2026.** The list proposes to take the opener's name off a conversation others still have, and to clear reactions to messages of others.

> “who opened a conversation that others still have” — `API/lib/deletion/leftoverIds.ts:117`

Tables: `message_threads`

**CHA-6 · specification · no date.** The Telegraph specification wants the deletion of an account modelled as an operation of its own, apart from deleting a message for oneself or for everybody.

> “SOURCE_OBJECT_REVOKED, and ACCOUNT_DELETED as distinct operations” — `docs/specs/Portava_Telegraph_Design_Architecture_Developer_Spec_v1_1.txt:576`

**CHA-7 · no statement found.** No source says anything about suggestions made for a chat.

Tables: `telegraph_chat_suggestions`

## Posts, media, stamps, highlights, passport and postcards

**POS-1 · owner · 2026-08-23.** A post stays as an empty remainder when others wrote under it. Otherwise it is deleted. Comments by the person stay as empty remainders so that replies are not lost.

> “Posts become tombstones whenever other people have contributed to their thread” — `MIG/2141_post_tombstones.sql:14-15`
>
> “Tombstone the departing user's own comments where removing the row would break replies.” — `MIG/2141_post_tombstones.sql:36-37`

Note. Later than, and against, `MIG/2139_shared_content_tombstones.sql:62-68` and `artifacts/api-server/docs/d6-ci-apply-and-convergence-2026-08-23.md:185`, which still say that posts are simply erased. Neither posts nor posts_comments is among the 312.

**POS-2 · owner (ruling 3) · 2026-08-23.** Points to: *remove*. The history of changes to a post goes with the account.

> “its edit trail is content about content that no longer exists” — `MIG/2135_deletion_blocking_fks.sql:52-53`

Tables: `post_edits`

**POS-3 · owner · 2026-08-23.** Points to: *remove*. A stamp in the passport is treated like a post, so it goes with the account. Its coordinates share that fate.

> “The owner ruled on 2026-08-23 that a stamp is a POST — user-created content.” — `API/lib/d6Classifications.ts:68`
>
> “OWNER RULING 2026-08-23: a stamp is a POST” — `API/lib/locationPurposes.ts:220`

Tables: `passport_stamps`

⌛ Out of date: `API/lib/deletionDispositions.ts:67-69`, `API/lib/deletion/handNotes.ts:32-37`, `API/lib/locationPurposes.ts:233-238` and artifacts/api-server/docs/intelligence-gathering-buildout.md:112 say that the stamp survives. It goes now, because the profile goes.

**POS-4 · register written under SAF-1 · 2026-08-22.** Points to: *remove*. Places a person attached to a post, a pin, a saved place, a hidden gem or a stamp go with the content and with the account.

> “Deleted with the content and with the account.” — `API/lib/locationPurposes.ts:207`

Tables: `map_pins`, `trip_saved_places`, `hidden_gem_visits`, `delayed_post_location_events`, `user_stamps`

**POS-5 · owner's rulings applied · 2026-08-23.** Points to: *remove*. A stamp reaction left on somebody else's post goes.

> “A reaction a user left on a post. User-created social content, ruling 3. Counts are recomputable.” — `API/lib/d6Classifications.ts:101`

Tables: `media_stamp_reactions`

**POS-6 · record of work against older notes · 2026-12-18.** Points to: *goes already*. Highlights and their likes, views and reports go with the identity. A reply left on somebody else's highlight stays without the name.

> “highlight_replies.replier_id a reply on someone else's highlight” — `MIG/2139_shared_content_tombstones.sql:31`
>
> “trips, highlights, events, location history” — `docs/qualification/claude-erasure-reconciliation/README.md:36`

Tables: `highlights`, `highlight_likes`, `highlight_views`, `highlight_reports`, `highlight_replies`

⌛ Out of date: "No highlight row is erased by account deletion" (docs/architecture/census-highlights-memories.md:76-77, again at 906-908), `MIG/2724_highlight_revocation_log.sql:29-34`, API/services/highlights/highlightRevocation.ts:68-75, `API/lib/deletion/handNotes.ts:62-68`.

**POS-7 · specification · no date.** Points to: *without the person*. After a deletion the person must not turn up again in other people's memories or highlights, and the link to the profile is cut.

> “Blocking and account deletion must suppress future social resurfacing and unlink profile identity as policy requires.” — `docs/specs/Portava_Highlights_Memories_Development_Architecture_Spec_v1.txt:339`

Tables: `memory_tags`, `highlight_replies`

**POS-8 · owner · 2026-09-22.** Stories have their own periods: 365 days in the owner's archive, 30 days to bring back a deleted one, 30 days for viewers, reactions and replies.

> “An expired Story stays in the owner's private archive until expires_at + 365 days, then is permanently purged.” — `MIG/2998_story_retention.sql:11-12`
>
> “Viewer lists, reactions and story-specific private replies are purged at expires_at + 30 days” — `MIG/2998_story_retention.sql:16-17`

⚠ The story tables are not among the 312. Contradiction: `MIG/2998_story_retention.sql:172` says that a deletion removes the entries of story_purge_queue "explicitly"; no step does, and `API/lib/deletion/leftoverIds.ts:87` proposes to clear them only after the file is gone.

**POS-9 · the service today, with one lead ruling · 2026-10-07 and later.** Points to: *goes already*. Memories go with their items, tags, likes, saves and copies, also the person's tag in other people's memories. Corrections of a deleted memory go with it.

> “In the others the list of people loses the id, and the rest of the copy is not theirs to take.” — `MIG/4403_account_deletion_open_ends.sql:107-108`
>
> “A deleted Memory's corrections are purged by the §21 Memory deletion lifecycle, not kept until account deletion.” — `docs/architecture/census-highlights-memories.md:7555`

Tables: `memory_items`, `memory_tags`

**POS-10 · open owner question (MD385) · 2026-10-18.** Points to: *owner must answer*. A memory item copied from a post goes when the post row is erased. Whether it should also go when the post is only hidden is open.

> “should a Memory copied from a post be withdrawn when the post is soft-deleted or held for moderation?” — `docs/ops/wave5-owner-decisions-20261018.md:51`

Tables: `memory_items`

**POS-11 · engineer, building on GEN-8 · 2026-11 and 2026-12.** Points to: *goes already*. A media record goes only after its files are gone. Until an administrator deletes for good, a file the person removed is kept so that it can come back.

> “Permanent purge now needs explicit admin authority.” — `docs/architecture/census-media.md:6793`
>
> “A media record goes only after every object the database lists for it (4041)” — `API/services/accountDeletion/erasureHolds.ts:20-21`

Tables: `media_assets`, `media_attachments`

Note. Open: records nobody can correct, and pictures the app drew for an event or trip (`docs/qualification/claude-erasure-reconciliation/README.md:392-397`).

**POS-12 · engineer, applying the owner's rulings · 2026-08-23.** Points to: *without the person*. The administrator who awarded or revoked a stamp loses the name.

> “('user_stamps','awarded_by_admin_id','SETNULL')” — `MIG/2138_profiles_fk_convergence_prep.sql:151`

Tables: `user_stamps`, `stamp_award_events`, `passport_postcards`

**POS-13 · owner · 2026-10-12 (OD-1012-STAMP-4).** Old stamp and trust records in production may not be changed in bulk without approval.

> “Do not modify production records or retroactively recalculate trust without review and approval.” — `docs/ops/owner-decisions-20261012.md:101`

Tables: `user_stamps`, `stamp_award_events`, `passport_stamps`

**POS-14 · record of work · 2026-12-18.** Points to: *goes already*. Postcards, passport memories, collections and likewise their files go with the identity. The default collection is released first.

> “The default Saved collection loses its default flag, so the existing cascade can remove it.” — `docs/qualification/claude-erasure-reconciliation/README.md:338`

Tables: `passport_postcards`, `passport_memories`, `collections`, `collection_items`

⌛ Out of date: `API/lib/deletion/handNotes.ts:54-61` says that passport_memories is deliberately not deleted.

**POS-15 · lead · 2026-10-07.** Media is not hidden from others by age. A photo given as evidence with a report about a place is kept 180 days at most and goes with the account.

> “A post stays on social surfaces until its author deletes it or narrows its audience.” — `docs/ops/lead-rulings-20261007-media.md:240-241`
>
> “It is kept at most 180 days (OD-MAP-7) and erased with the account.” — `docs/ops/lead-rulings-20261007-media.md:167`

**POS-16 · proposals · December 2026.** The list proposes to take the owner and the checker off a picture the app drew, and the administrators off the artwork of a stamp.

> “a generated picture, and the administrator who checked it” — `API/lib/deletion/leftoverIds.ts:115`

Tables: `generated_visuals`, `stamp_artwork_versions`

**POS-17 · no statement found.** No source says anything about these tables.

Tables: `hashtag_reports`, `hashtag_usage`, `tags`, `user_hashtag_follows`, `media_dedup_groups`, `media_dedup_memberships`, `portava_featured`, `post_bucket_ledger`, `post_event_links`, `post_hides`, `stamp_admires`, `stamp_milestones`, `stamp_progress`, `user_stamp_showcase`, `traveler_passports`, `passport_contribution_events`, `passport_visibility_preferences`

**POS-18 · the service today · 2026-12.** Points to: *goes already*. The list of people the person saved is deleted by a step. Where others saved this person, the row goes by its key.

> “{ name: "delete_user_saves", run: () => sc.from("user_saves").delete().eq("saver_id", userId) }” — `API/services/accountDeletion/AccountDeletionService.ts:1209`

Tables: `user_saves`

## Places, gems and guides

**PLA-1 · owner (ruling 2) · 2026-08-23.** Points to: *without the person*. What a guide contributed and the recap of a place stay as knowledge about the place. The person's name goes.

> “local_guide_contributions.guide_id” — `MIG/2139_shared_content_tombstones.sql:42`
>
> “nobody is harmed by losing the record, but the network is poorer without the fact” — `MIG/2139_shared_content_tombstones.sql:39-40`

Tables: `local_guide_contributions`, `live_place_recaps`

**PLA-2 · ruling 2 against the code · 2026-08-23 and later.** Points to: *owner must answer*. Hidden gems are deleted with the account by a step. Ruling 2 would keep the place without the person, and the key was set to allow that.

> “Hidden gems: saves first (FK), then authored submissions.” — `API/services/accountDeletion/AccountDeletionService.ts:1201`
>
> “When the submitter deletes their account the gem's row goes with it” — `API/services/hiddenGems/gemPlanItems.ts:18`

Tables: `hidden_gem_visits`, `hidden_gem_verifications`, `hidden_gem_reports`

⚠ Contradiction between ruling 2 and the step `API/services/accountDeletion/AccountDeletionService.ts:1203`. The app says of removing a gem by hand: "It disappears from the app for everyone" (PRO-13), and the public policy counts gems as content that is removed. hidden_gems is not among the 312; its visits, checks and reports go with it. The person's own visits to other gems have a step of their own (`API/services/accountDeletion/AccountDeletionService.ts:1206`).

**PLA-3 · owner's rulings applied · 2026-08-23.** Points to: *remove*. The list of top contributors of a place goes. A job makes it again from what remains.

> “here the row IS the pairing, so severing user_id leaves nothing meaningful” — `API/lib/d6Classifications.ts:78`

Tables: `place_top_contributors`

Note. That job runs only on a server where PLACE_COLLECTIONS_WORKER_ENABLED is set to true (API/lib/places/placeCollectionsWorker.ts:31).

**PLA-4 · owner · 2026-08-23.** Points to: *remove*. A person's live reports about places are kept with a link to them for 180 days at most, and go with the account. What was worked out from many reports stays.

> “IDENTIFIABLE retention is 180 days. Past 180 days the useful claim may be preserved ONLY if contributor identity can be severed” — `API/lib/locationPurposes.ts:285-287`
>
> “aggregate beliefs about a place, not personal data” — `MIG/2130_intel_storage.sql:433`

**PLA-5 · register · 2026-08-22.** These tables hold facts about places, not the location of people.

> “Tables holding coordinates that are VENUE reference data, not personal location.” — `API/lib/locationPurposes.ts:318`

Tables: `discovery_places`, `place_profiles`, `events`, `trip_destinations`, `trip_plan_items`, `rent_buddy_route_stops`, `rent_buddy_requests`, `rent_buddy_waitlist`, `airport_profiles`, `geo_zones`

Note. That answers why coordinates are there. It does not say what happens to a column that names a person, such as discovery_places.submitted_by and geo_zones.created_by, whose keys only take the name off.

**PLA-6 · no statement found.** No source says what happens to a guide's profile, to votes on a place, or to who set an airport's data.

Tables: `local_guide_profiles`, `place_votes`, `place_mismatch_reports`, `discovery_place_saves`, `airport_profiles`, `place_profiles`, `live_place_recap_chapters`, `live_place_recap_snapshots`, `live_place_recap_sources`, `live_place_recap_versions`, `user_recent_places`

## Compass and personalisation

**COM-1 · owner's rulings applied · 2026-08-23.** Points to: *goes already*. What Compass remembers goes, with the conversations and the learned preferences.

> “Compass personalisation and history, which ruling 3 names explicitly.” — `API/lib/d6Classifications.ts:86`
>
> “the most literally personal text in the product” — `API/services/accountDeletion/AccountDeletionService.ts:1216-1217`

Tables: `compass_memories`, `compass_conversations`, `compass_conversation_messages`, `compass_user_preferences`

Note. A note about somebody else in the circle of this person keeps circle_owner_id. `API/lib/deletion/leftoverIds.ts:113` proposes to take that name off.

**COM-2 · owner · 2026-10-04 (OD-INPUT-2, OD-INPUT-3).** Points to: *remove*. Counters of what one person did with suggestions go after 30 days or become a real aggregate.

> “Retain for 30 days, then delete or irreversibly aggregate.” — `docs/ops/owner-decisions-20261004.md:133`

Tables: `user_preference_events`, `compass_feedback_events`, `compass_outcome_events`

Note. The ruling is about per-user outcome counters. The three tables hold the same kind of data; no source applies it to them.

**COM-3 · engineer · 2026-08-28.** Points to: *remove*. The memory system writes the rule into its own table: every class of personal memory goes with the account.

> “erase_with_account” — `MIG/2192_memory_provenance_policy.sql:95`

**COM-4 · engineer; period is an owner question · 2026-10-03.** Points to: *goes already*. The log of search signals has no period yet. Its rows go with the person.

> “OWNER DECISION: the retention period for compass_search_signal_log.” — `MIG/3561_compass_search_signal_log.sql:60`

**COM-5 · promise in a migration that nothing keeps · 2026.** The scores of recommendations were meant to go after seven days by a nightly job. That job does not exist.

> “auto-purge rows older than 7 days via nightly cleanup job” — `MIG/0052_compass_pipeline_logs.sql:84`

Tables: `compass_recommendation_scores`

⌛ Out of date or never built: no code deletes from this table. Rows about a deleted post fall under GEN-14.

**COM-6 · known gap · 2026-08-28 and later.** Points to: *remove*. The person's node and links in the graph of Compass stay after the deletion. The list proposes to clear them.

> “the Experience-Graph person→city visit edges are NOT purged by account deletion” — `MIG/2200_memory_projection_exclude_deleted_profiles.sql:24-25`
>
> “that this account is a point in the graph of Compass” — `API/lib/deletion/leftoverIds.ts:197`

Note. compass_graph_nodes and compass_graph_edges are not among the 312.

**COM-7 · proposals · December 2026.** Two logs name the author of a post that was held back from somebody else. The list proposes to clear that id, and to keep a pattern of abuse only while it is open.

> “why a post of theirs was not shown to somebody” — `API/lib/deletion/leftoverIds.ts:76`
>
> “a pattern of abuse several people are part of; keep it while it is open” — `API/lib/deletion/leftoverIds.ts:142`

Tables: `compass_eligibility_logs`, `compass_safety_filter_logs`, `compass_abuse_flags`, `compass_admin_actions`

**COM-8 · engineer · no date.** Points to: *goes already*. When a person takes a recommendation back, its results are deleted, and the recommendation stays as the record of that. Both go with the account by their keys.

> “served row is kept so the revocation itself is a record” — `API/compass/CompassOutcomeEngine.ts:182`

Tables: `compass_outcome_events`, `compass_served_recommendations`

⌛ Out of date: docs/architecture/census-compass.md:1220 says that only the deletion of the account removes results.

**COM-9 · no statement found.** No source says anything about these tables. Several are caches with an end date that no job acts on. A job empties daily_briefs, see the table of jobs.

Tables: `compass_active_user_badges`, `compass_active_user_events`, `compass_active_user_scores`, `compass_admin_weight_sets`, `compass_algorithm_versions`, `compass_analytics`, `compass_analytics_events`, `compass_cache_invalidations`, `compass_category_reputation`, `compass_city_reputation`, `compass_feed_cache`, `compass_feed_sections`, `compass_feedback`, `compass_live_sessions`, `compass_media_preload_manifest`, `compass_notification_decisions`, `compass_preload_events`, `compass_preload_queue`, `compass_privacy_guard_logs`, `compass_recent_context`, `compass_sense_nudges`, `compass_sense_settings`, `compass_settings`, `compass_suspension_requests`, `compass_testing_scenarios`, `compass_user_context_snapshots`, `compass_user_navigation_patterns`, `compass_user_profiles`, `compass_visibility_boosts`, `compass_visibility_cooldowns`, `daily_briefs`, `user_preference_profiles`, `activity_events`

**COM-10 · engineer's comment, overtaken · 2026-08-28.** Points to: *owner must answer*. What somebody else's Compass remembers about a person who left was meant to be hidden, not deleted. The check looks for a profile marked as deleted, and that profile row is gone now.

> “B's deletion purges B's own memory (erase_memory_for_user, 2190) but NOT the memory A holds about B” — `MIG/2213_memory_passport_controls.sql:152-154`

⌛ Out of date: that check (`MIG/2213_memory_passport_controls.sql:156-163`), and `API/lib/deletion/leftoverIds.ts:58` and `API/lib/deletion/leftoverIds.ts:60`, which file these ids as "no person". The job that writes them stores the id of a followed person and "Follows" with their name (`MIG/2963_memory_projector_place_lane_union.sql:143`, 155). That job is off by default. The tables memory_events and memory_projections are not among the 312.

## Discovery, ranking and analytics

**DIS-1 · owner; a lawyer has to confirm · 2026-10-04 08:41 UTC (question 11(a)).** Points to: *remove*. Raw rows about what a person did go after 30 days. Only what cannot be traced back may stay.

> “Set Q11(a) raw behavioural-row retention to 30 days, then delete the identifiable raw rows; retain only irreversibly aggregated data where needed. Treat 30 days as the proposed product default pending the required legal review.” — `docs/ops/owner-decisions-20261004.md:231`

Tables: `rank_events`, `post_impressions`, `ranking_debug_samples`

Note. Asked about recommendations, dwell rows of rank_events and ranking_debug_samples (docs/ops/discovery-owner-approval-request.md:600). post_impressions is the same kind of row and is not named.

**DIS-2 · engineer, cited in the owner's retention policy · 2026-08-14.** The policy on orphaned rows leaves rank_events alone and cites a document for that. The document itself only says that it is a decision about ranking. Later work warns that a creator's attribution can rest on one of its rows.

> “rules it **deliberately untouched**” — `docs/ops/retention-policy.md:105`
>
> “Whether to sweep, tombstone, or leave them is a ranking decision, not a cleanup one” — `docs/algorithm/rank-events-signal-gaps.md:299-300`
>
> “`creator_attributions.recommendation_id` binds to a **rank_events exposure**, not to `recommendations.id`; deleting it can destroy provenance.” — `docs/verification/discovery-remaining-20261016.md:33`

Tables: `rank_events`

⚠ Contradiction with DIS-1, which is later. The policy was about rows that point at deleted posts. No job deletes from this table (docs/architecture/census-discovery.md:17689). The person's own rows go with the identity. Out of date: docs/discovery/phase-b3-probe-runbook.md:109-110 says that a 90-day window covers the table.

**DIS-3 · operator default against a later rehearsal · 2026-08-14 and December 2026.** Points to: *goes already*. The comparison copy of what Discovery served was to stay 90 days, and only a person may delete it. A later migration prepares 30 days, for a local rehearsal, switched off.

> “DELETE reachable only via the auth.users cascade. 90-day retention window, no automatic reaper.” — `MIG/2092_discovery_shadow_serves.sql:234-235`
>
> “An observability table must not be able to hold a user's deletion request hostage.” — `docs/ops/retention-policy.md:192-193`

Tables: `discovery_shadow_serves`

⚠ Contradiction in the period: 90 days (`docs/ops/retention-policy.md:179`) or 30 days (`MIG/4075_discovery_shadow_event_retention.sql:6-7`).

**DIS-4 · owner's rulings applied · 2026-08-23.** Points to: *remove*. What was shown to a person, in which order, goes. It is not anonymous even without the id.

> “session_id plus a timestamp sequence re-identifies a person's viewing session even with viewer_id removed” — `API/lib/d6Classifications.ts:108-109`

Tables: `media_ranking_snapshots`

Note. This argument also fits compass_served_recommendations, discovery_shadow_serves and post_impressions. No source says so.

**DIS-5 · engineer against the owner's ruling 1 · 2026-08.** Points to: *owner must answer*. The log of all actions has no link to the account and refuses every deletion. So the id stays for good.

> “privacy is handled through `privacy_eligible` and `expires_at` (expiry), not row deletion” — `MIG/2120_canonical_events.sql:45-46`

⚠ Contradiction with GEN-1. No job removes expired rows. `API/lib/deletion/leftoverIds.ts:69` proposes to clear them. canonical_events is not among the 312.

**DIS-6 · engineer · 2026-12.** Points to: *goes already*. Samples for debugging the ranking go after seven days. New ones also go with the person. In older ones the deletion takes the id off, and the row stays until its seven days are over.

> “Retire the previous optional purge switch. Required retention has no toggle.” — `MIG/4054_discovery_ranking_debug_incidents.sql:35`
>
> “New samples belong to the audience row and cascade when its auth user is erased.” — `MIG/4054_discovery_ranking_debug_incidents.sql:32`

Tables: `ranking_debug_samples`

⌛ Out of date: `MIG/2060_ranking_debug_samples.sql:12-13` ("rows survive user deletion") and `MIG/3922_ranking_debug_samples_purge_flag.sql:14-21`, which waited for the owner's ruling. Which period governs the table was left to the legal review (`docs/architecture/discovery-decision-register.md:2046`).

**DIS-7 · engineer · 2026-10-03.** How often somebody saw a creator is kept for 30 days.

> “Its retention is already stated and enforced in code: lib/rankingFatigueSweeper.ts RETENTION_DAYS = 30” — `MIG/3560_creator_fatigue_increment_rpc.sql:49-50`

Tables: `viewer_creator_fatigue`

**DIS-8 · owner · 2026-08-15.** For a planned store of decisions the owner separated the periods: twelve months for why something was shown, 90 days or less for precise places. A place may never be kept only because it helps the ranking.

> “Precise location is NEVER retained merely because ranking analytics would benefit.” — `docs/discovery/event-truth-schema-packet.md:466-467`

**DIS-9 · owner · 2026-10-04 (Q12, Q16).** What stays for trends must come from at least 15 travellers. No trends from circles, crews, visits or trip plans of people.

> “Close Q12 with the threshold of at least 15 travellers and suppress contributions inside protected zones.” — `docs/ops/owner-decisions-20261004.md:233`

**DIS-10 · known gap · 2026-09.** Points to: *owner must answer*. The score of a creator's activity has no ruling. The creator document asks for one before it is shown or grows.

> “its account-deletion fate has not been triaged” — `docs/architecture/07_Creator_Economy.md:343-344`

Tables: `creator_activity_scores`

**DIS-11 · engineer · 2026-11.** Points to: *goes already*. Media events are erased by a step. Their 30-day period waits for the legal review.

> “PROPOSED 30-day raw media-event deletion. Keep disabled until Q11(a) legal review and explicit activation.” — `MIG/4031_media_event_erasure_and_retention.sql:16`

**DIS-12 · no statement found.** No source says anything about these tables.

Tables: `profile_views`, `post_impressions`, `content_distribution_stats`

Note. content_distribution_stats counts views for each post or place; its key only takes the creator's name off. The Buddy tables that stood here in the first version are now under MON-20 and MON-22.

## Location and map

**LOC-1 · register written under SAF-1 · 2026-08-22.** Points to: *remove*. The current place of a person and the settings for it go with the account.

> “Current state only — one row per traveler, overwritten.” — `API/lib/locationPurposes.ts:138`
>
> “Deleted with the account.” — `API/lib/locationPurposes.ts:140`

Tables: `user_location_state`, `user_location_preferences`, `location_preferences`

**LOC-2 · owner's rulings applied · 2026-08-23.** Points to: *remove*. Raw data of the Journey trial go. A person's agreement to take part goes too, and no stand-in for the person may stay.

> “The single clearest erase in the set.” — `API/lib/d6Classifications.ts:124-125`
>
> “research consent must NOT outlive the consenter” — `API/lib/d6Classifications.ts:234`

Tables: `journey_observations`, `journey_segment_revisions`, `journey_shadow_ground_truth`, `journey_shadow_session_issuances`, `journey_shadow_cohort_assignments`

**LOC-3 · owner's rulings applied · 2026-08-23.** Points to: *keep*. The proof that a Journey withdrawal was carried out stays, with a period still to be named and a line in the public policy.

> “Requires Privacy Policy disclosure, and a stated retention window” — `API/lib/d6Classifications.ts:194`

Tables: `journey_revocation_jobs`

⚠ Tension: this keeps user_id, while the receipt of a deletion may not name the person (R5 above). Neither the disclosure nor the period exists.

**LOC-4 · owner's rulings applied · 2026-08-23.** Points to: *without the person*. Quality reports of the Journey trial only lose the staff member's name.

> “the intelligence survives, the contributor is severed” — `API/lib/d6Classifications.ts:165`

Tables: `journey_shadow_qa_reports`

⌛ Out of date for all journey_* tables: `API/lib/deletionDispositions.ts:509-510` calls their fate "the Journey workstream's decision". Migration 4003 removes the whole programme and stops if any of its tables holds a row (`MIG/4003_journey_shadow_programme_retired.sql:29-33`).

**LOC-5 · owner · 2026-10-04 (OD-MAP-1, 3, 7).** Points to: *remove*. Contributions under a pseudonym stay 180 days at most, raw material shorter. No analysis of precise places by default.

> “180 days maximum for pseudonymous contributions, as the report suggests; delete or aggregate afterward. Delete raw source material sooner.” — `docs/ops/owner-decisions-20261004.md:187`

**LOC-6 · lead, then the owner · 2026-10-07 and 2026-10-12.** A layover goes with the account; its log stays without the name for 365 days. Five days after that ruling the owner forbade to borrow another feature's period.

> “Account deletion ERASES the traveller's layover sessions and everything that hangs off them” — `MIG/3621_layover_erasure_audit_pseudonym.sql:16-17`
>
> “Do not borrow another feature’s retention period.” — `docs/ops/owner-decisions-20261012.md:115`
>
> “Do NOT expand retention without authorization.” — `MIG/3952_layover_presence_crew_expiry_flags.sql:19`

⚠ Contradiction: the 365 days come from OD-MAP-4, and `docs/ops/owner-decisions-20261012.md:173` names that period as one that may not be borrowed. The proposal for layovers (docs/ops/layover-retention-proposal-L261-20261012.md) is not approved. No layover table is among the 312.

**LOC-7 · engineer, citing the owner · 2026-10-06.** Points to: *remove*. Use of the map is kept for 30 days and then deleted. It has no link to the account, so a deletion does not reach it.

> “Per-user map telemetry is kept 30 days, not 90.” — `MIG/3701_map_telemetry_retention_30_days.sql:2`
>
> “has NO foreign key at all and therefore survives deletion; that is a Map-lane defect, not a pattern to copy” — `API/lib/deletionDispositions.ts:220-221`

⌛ Out of date: `API/lib/deletion/leftoverIds.ts:70-71` and `MIG/2960_map_telemetry_retention.sql:12` still say 90 days. map_telemetry_events is not among the 312.

**LOC-8 · engineer · no date.** Points to: *goes already*. Anonymous sensing data cannot be found again for one person, and people are told so in the consent text.

> “It does not and cannot find anonymous contributions, which carry nothing that names the account.” — `docs/contracts/sensing-consent-disclosure-v2.md:116-117`

**LOC-9 · owner · 2026-08-31.** What a person's routes add to a public picture of movement needs its own consent, off by default. No id and no path of one person may come out of it.

> “no actor id and no trajectory may reach any output” — `docs/compliance/map-crowd-flow-consent-decision.md:41-42`

Tables: `route_plans`

## Notifications, devices and settings

**NOT-1 · the service today · 2026-12.** Points to: *goes already*. Notifications to the person and about the person are deleted by steps. If the second step fails, the deletion stops.

> “delete_notifications_actor: 'notifications about them'” — `API/services/accountDeletion/accountFiles.ts:210`
>
> “Operations and data owners must decide any separate retention period for notification or Activity history.” — `docs/qualification/roam/discovery-catalog.md:64`

Tables: `push_retry_queue`, `notification_delivery_attempts`

Note. Neither table named here is reached by those steps; they go by their keys to the person or the notification. No source rules on them. Notification attempts are declared as "audit log of every dispatch" (`MIG/0062_notifications_schema.sql:14`).

**NOT-2 · the service today · 2026-12.** Points to: *goes already*. Devices and the keys for encrypted chats are deleted by steps, the keys first.

> “collect device ids and clear key_packages FIRST, then the devices rows” — `API/services/accountDeletion/AccountDeletionService.ts:1258`

Tables: `key_packages`

**NOT-3 · owner (ruling 1) · 2026-08-23.** Points to: *remove*. For settings and personal choices no source names a table. The general rule applies: they are the person's own data, and no purpose for keeping them is written anywhere.

> “the row is the departing person's own, and nobody else reads it. Ruling 1's default.” — `MIG/2139_shared_content_tombstones.sql:47-48`

Tables: `notification_category_preferences`, `notification_preferences`, `profile_privacy_settings`, `user_message_settings`, `user_privacy_settings`, `user_location_privacy`, `trip_area_preferences`, `trip_autopilot_settings`, `trip_crew_location_preferences`, `user_availability`, `trip_availability`, `quick_availability_status`

**NOT-4 · no statement found.** No source says anything about these tables of a trip or a person. Their keys decide today.

Tables: `plan_editors`, `pulse_geo_tags`, `trip_autopilot_proposals`, `trip_budget`, `trip_checklists`, `trip_destinations`, `trip_invite_link_attempts`, `trip_invite_links`, `trip_reminders`, `trip_traveler_passports`, `trip_members`, `trip_readiness_items`, `availability_nudges`, `user_interaction_cooldowns`

Note. trip_invite_link_attempts is emptied by a job, see the table of jobs. availability_nudges and user_interaction_cooldowns each name two people. trip_checklists and trip_invite_links go with whoever made them, by their keys; R3 would keep a shared checklist for the others.

**NOT-5 · proposal · December 2026.** Points to: *remove*. The list of people suggested to somebody goes with that person, and after seven days without use. The list of proposals wants to take a deleted person out of other people's lists as well.

> “that this person was suggested to somebody” — `API/lib/deletion/leftoverIds.ts:79`

Tables: `user_suggestion_seen`

## Index: all 312 tables

**Statements**: the numbers that name the table or clearly cover it. "R" and a migration number mean that the table stands in the lists at the top. A number in brackets is a list of tables without a statement of their own. For a table that has nothing else, the rulings R1 to R5 at the top are the guide.

What is proposed for each of them stands in [proposals.md](proposals.md).

| Table | Statements |
|---|---|
| `activity_events` | (COM-9) |
| `admin_access_log` | ADM-6, ADM-7 |
| `age_limit_audit_log` | ADM-6 |
| `airport_profiles` | ADM-5, PLA-5, (PLA-6) |
| `appeals` | MOD-17 |
| `availability_nudges` | (NOT-4) |
| `blocks` | MOD-18 |
| `buddy_availability_exceptions` | (MON-20) |
| `buddy_booking_change_requests` | R: 2138; MON-10 |
| `buddy_booking_events` | R: 2138; MON-10 |
| `buddy_services` | (MON-20) |
| `call_moderation_actions` | (SAF-10), ADM-6 |
| `call_participants` | (SAF-10) |
| `call_preferences` | (SAF-10) |
| `call_sessions` | (SAF-10) |
| `circle_age_settings` | (CIR-7) |
| `circle_audit_events` | ADM-6 |
| `circle_checkins` | CIR-5 |
| `circle_context_settings` | (CIR-7) |
| `circle_invites` | (CIR-7) |
| `circle_meeting_points` | (CIR-7) |
| `circle_member_visibility_overrides` | (CIR-7) |
| `circle_memberships` | (CIR-7) |
| `circle_presence` | CIR-5 |
| `circle_visibility_settings` | (CIR-7) |
| `circles` | R: 2139; TRI-13, CIR-1, CIR-2 |
| `close_friends` | (CIR-7) |
| `collection_items` | POS-14 |
| `collections` | POS-14 |
| `compass_abuse_flags` | COM-7 |
| `compass_active_user_badges` | (COM-9) |
| `compass_active_user_events` | (COM-9) |
| `compass_active_user_scores` | (COM-9) |
| `compass_admin_actions` | ADM-6, ADM-7, COM-7 |
| `compass_admin_weight_sets` | (COM-9) |
| `compass_algorithm_versions` | (COM-9) |
| `compass_analytics` | (COM-9) |
| `compass_analytics_events` | (COM-9) |
| `compass_cache_invalidations` | (COM-9) |
| `compass_category_reputation` | (COM-9) |
| `compass_city_reputation` | (COM-9) |
| `compass_conversation_messages` | COM-1 |
| `compass_conversations` | COM-1 |
| `compass_eligibility_logs` | COM-7 |
| `compass_feed_cache` | (COM-9) |
| `compass_feed_sections` | (COM-9) |
| `compass_feedback` | (COM-9) |
| `compass_feedback_events` | COM-2 |
| `compass_live_sessions` | (COM-9) |
| `compass_media_preload_manifest` | (COM-9) |
| `compass_memories` | R: D6; COM-1 |
| `compass_notification_decisions` | (COM-9) |
| `compass_outcome_events` | COM-2, COM-8 |
| `compass_preload_events` | (COM-9) |
| `compass_preload_queue` | (COM-9) |
| `compass_privacy_guard_logs` | (COM-9) |
| `compass_recent_context` | (COM-9) |
| `compass_recommendation_scores` | GEN-14, COM-5 |
| `compass_rollbacks` | ADM-6 |
| `compass_safety_filter_logs` | COM-7 |
| `compass_sense_nudges` | (COM-9) |
| `compass_sense_settings` | (COM-9) |
| `compass_served_recommendations` | COM-8 |
| `compass_settings` | (COM-9) |
| `compass_suspension_requests` | (COM-9) |
| `compass_testing_scenarios` | (COM-9) |
| `compass_user_context_snapshots` | (COM-9) |
| `compass_user_navigation_patterns` | (COM-9) |
| `compass_user_preferences` | COM-1 |
| `compass_user_profiles` | (COM-9) |
| `compass_visibility_boosts` | (COM-9) |
| `compass_visibility_cooldowns` | (COM-9) |
| `content_distribution_stats` | (DIS-12) |
| `content_stamps` | GEN-14 |
| `creator_activity_scores` | DIS-10 |
| `daily_briefs` | (COM-9) |
| `delayed_post_location_events` | POS-4 |
| `discovery_place_reports` | R: 2139; MOD-2, MOD-14 |
| `discovery_place_saves` | (PLA-6) |
| `discovery_places` | PLA-5 |
| `discovery_shadow_serves` | DIS-3 |
| `entry_requirements` | ADM-5, ADM-7 |
| `event_activity_log` | (EVE-8) |
| `event_agenda_items` | (EVE-8) |
| `event_attendee_states` | R: 2138; EVE-4 |
| `event_attendees` | (EVE-8) |
| `event_cohosts` | R: 2135; EVE-3 |
| `event_drafts` | EVE-6 |
| `event_invites` | (EVE-8) |
| `event_join_requests` | R: 2138; EVE-4 |
| `event_media` | EVE-6 |
| `event_posts` | EVE-6 |
| `event_reminders` | (EVE-8) |
| `event_reports` | MOD-2, (EVE-8) |
| `event_reviews` | R: 2139; GEN-16, EVE-2 |
| `event_roles` | (EVE-8) |
| `event_rsvps` | (EVE-8) |
| `event_share_links` | (EVE-8) |
| `event_updates` | R: 2139; EVE-1 |
| `event_waitlist` | (EVE-8) |
| `events` | R: 2139; TRI-13, EVE-1, EVE-7, PLA-5 |
| `feature_flag_audit_log` | ADM-6, ADM-8 |
| `friend_requests` | R: D6; CIR-6 |
| `generated_visuals` | POS-16 |
| `geo_zones` | PLA-5 |
| `hashtag_reports` | MOD-2, (POS-17) |
| `hashtag_usage` | (POS-17) |
| `hidden_gem_reports` | MOD-2, PLA-2 |
| `hidden_gem_verifications` | PLA-2 |
| `hidden_gem_visits` | POS-4, PLA-2 |
| `highlight_likes` | POS-6 |
| `highlight_replies` | R: 2139; POS-6, POS-7 |
| `highlight_reports` | MOD-2, POS-6 |
| `highlight_views` | POS-6 |
| `highlights` | POS-6 |
| `journey_observations` | R: D6; LOC-2 |
| `journey_revocation_jobs` | R: D6; LOC-3 |
| `journey_segment_revisions` | R: D6; LOC-2 |
| `journey_shadow_cohort_assignments` | R: 2138, D6; LOC-2 |
| `journey_shadow_ground_truth` | R: 2138, D6; LOC-2 |
| `journey_shadow_qa_reports` | R: 2138, D6; LOC-4 |
| `journey_shadow_session_issuances` | R: 2138, D6; LOC-2 |
| `key_packages` | NOT-2 |
| `live_place_recap_chapters` | (PLA-6) |
| `live_place_recap_snapshots` | (PLA-6) |
| `live_place_recap_sources` | (PLA-6) |
| `live_place_recap_versions` | (PLA-6) |
| `live_place_recaps` | R: 2139; CIR-4, PLA-1 |
| `local_guide_contributions` | R: 2139; PLA-1 |
| `local_guide_profiles` | (PLA-6) |
| `location_preferences` | LOC-1 |
| `location_sessions` | SAF-2, SAF-6 |
| `location_snapshots` | SAF-8 |
| `location_trust_events` | MOD-4, ADM-7 |
| `map_pins` | POS-4 |
| `media_assets` | POS-11 |
| `media_attachments` | POS-11 |
| `media_dedup_groups` | (POS-17) |
| `media_dedup_memberships` | (POS-17) |
| `media_ranking_snapshots` | R: D6; DIS-4 |
| `media_stamp_reactions` | R: D6; POS-5 |
| `meetup_invites` | (CIR-7) |
| `meetup_time_options` | (CIR-7) |
| `meetup_time_votes` | (CIR-7) |
| `meetups` | R: 2139; CIR-1 |
| `memory_items` | POS-9, POS-10 |
| `memory_tags` | POS-7, POS-9 |
| `message_reports` | MOD-2, MOD-20 |
| `message_requests` | CHA-3 |
| `message_thread_members` | R: 2139; TRI-4, CHA-1, CHA-2 |
| `message_threads` | TRI-4, CIR-2, CHA-1, CHA-5 |
| `message_translations` | R: 2139; CHA-2 |
| `moderation_actions` | R: 2138; MOD-2, MOD-3, MOD-4, MOD-11, ADM-1 |
| `moderation_reports` | R: 2135; GEN-16, MOD-1, MOD-2, MOD-4, MOD-8, MOD-20 |
| `notification_category_preferences` | NOT-3 |
| `notification_delivery_attempts` | NOT-1 |
| `notification_preferences` | NOT-3 |
| `passport_contribution_events` | (POS-17) |
| `passport_memories` | POS-14 |
| `passport_postcards` | R: 2138; POS-12, POS-14 |
| `passport_stamps` | R: D6; POS-3, POS-13 |
| `passport_visibility_preferences` | (POS-17) |
| `place_image_reports` | MOD-2, MOD-13 |
| `place_merge_log` | ADM-6, ADM-7 |
| `place_mismatch_reports` | MOD-2, (PLA-6) |
| `place_profiles` | PLA-5, (PLA-6) |
| `place_top_contributors` | R: D6; PLA-3 |
| `place_votes` | (PLA-6) |
| `plan_attendance_events` | TRI-6 |
| `plan_checkins` | TRI-6 |
| `plan_editors` | (NOT-4) |
| `plan_geofences` | R: D6; TRI-5 |
| `portava_featured` | (POS-17) |
| `post_bucket_ledger` | (POS-17) |
| `post_edits` | R: 2135; POS-2 |
| `post_event_links` | (POS-17) |
| `post_hides` | (POS-17) |
| `post_impressions` | DIS-1, (DIS-12) |
| `post_media_moderation_ledger` | MOD-16, ADM-6 |
| `price_baselines` | ADM-5, ADM-7 |
| `profile_emergency_contacts` | SAF-3 |
| `profile_privacy_settings` | NOT-3 |
| `profile_views` | (DIS-12) |
| `profiles` | R: D6; GEN-4 |
| `pulse_geo_tags` | (NOT-4) |
| `push_retry_queue` | NOT-1 |
| `quick_availability_status` | NOT-3 |
| `rank_events` | GEN-14, DIS-1, DIS-2 |
| `ranking_config_audit_log` | ADM-6 |
| `ranking_debug_samples` | DIS-1, DIS-6 |
| `rent_buddy_addons` | R: D6; MON-11 |
| `rent_buddy_admin_access_logs` | R: 2138; MON-10, ADM-1, ADM-7 |
| `rent_buddy_admin_actions` | R: 2138; MON-10, ADM-1, ADM-7 |
| `rent_buddy_applications` | R: 2138; MON-10 |
| `rent_buddy_availability` | R: D6; MON-11 |
| `rent_buddy_beta_access` | R: 2138; MON-10 |
| `rent_buddy_booking_addons` | (MON-20) |
| `rent_buddy_booking_extensions` | (MON-20) |
| `rent_buddy_bookings` | R: 2138; MON-1, MON-5, MON-6, MON-7, MON-8, MON-10, MON-15, MON-21 |
| `rent_buddy_city_restrictions` | R: 2138; MON-10, ADM-1 |
| `rent_buddy_city_rollouts` | R: 2138; MON-10, ADM-1 |
| `rent_buddy_disputes` | R: 2138; MON-10, MON-15, MON-21 |
| `rent_buddy_earnings_ledger` | R: 2138; MON-1, MON-8, MON-9, MON-10, MON-21 |
| `rent_buddy_emergency_contacts_snapshot` | R: 2138; MON-14 |
| `rent_buddy_global_controls` | R: 2138; MON-10, ADM-1 |
| `rent_buddy_launch_audit_logs` | R: 2138; MON-10, ADM-1 |
| `rent_buddy_launch_checklists` | R: 2138; MON-10, ADM-1 |
| `rent_buddy_launch_controls` | R: 2138; MON-10, ADM-1 |
| `rent_buddy_marketplace_analytics_events` | (MON-20) |
| `rent_buddy_match_preferences` | (MON-20) |
| `rent_buddy_match_scores` | (MON-20) |
| `rent_buddy_offers` | (MON-20) |
| `rent_buddy_package_stops` | (MON-20) |
| `rent_buddy_packages` | R: 2138; MON-10, (MON-20) |
| `rent_buddy_payouts` | R: 2138; MON-1, MON-8, MON-10, MON-21 |
| `rent_buddy_policy_flags` | R: 2138; MON-7, MON-10, SAF-7 |
| `rent_buddy_profiles` | MON-22 |
| `rent_buddy_requests` | (MON-20), PLA-5 |
| `rent_buddy_review_notes` | R: D6; MON-12 |
| `rent_buddy_reviews` | R: 2138; MON-14, MON-22 |
| `rent_buddy_route_change_requests` | R: 2138; MON-10 |
| `rent_buddy_route_stops` | (MON-20), PLA-5 |
| `rent_buddy_safety_checkins` | R: 2138; MON-10, SAF-7 |
| `rent_buddy_safety_events` | R: 2138; MON-7, MON-10, SAF-7 |
| `rent_buddy_saved` | (MON-20) |
| `rent_buddy_search_events` | (MON-20) |
| `rent_buddy_support_reports` | R: 2138; MON-7, MON-10, SAF-7 |
| `rent_buddy_tag_consents` | R: 2138; MON-10, MON-13 |
| `rent_buddy_tips` | R: 2138; MON-1, MON-8, MON-10, MON-21 |
| `rent_buddy_training_checklist` | R: 2138; MON-14 |
| `rent_buddy_user_limits` | R: 2138; MON-10 |
| `rent_buddy_waitlist` | (MON-20), PLA-5 |
| `report_evidence` | MOD-7 |
| `reports` | R: 2138; MOD-2, MOD-7, MOD-8, MOD-11, MOD-20 |
| `reviews` | EVE-2 |
| `route_legs` | TRI-12 |
| `route_plan_members` | TRI-12 |
| `route_plans` | TRI-12, LOC-9 |
| `route_stops` | TRI-12 |
| `safe_return_contacts` | SAF-3, SAF-4 |
| `safe_return_events` | SAF-3, SAF-4, SAF-5 |
| `safe_return_live_shares` | SAF-3, SAF-4 |
| `safe_return_sessions` | SAF-3, SAF-4 |
| `saved_messages` | R: 2139; CHA-2 |
| `shared_moment_audit_events` | (CIR-7) |
| `shared_moment_contributions` | R: 2139; CIR-3, CIR-4 |
| `shared_moment_memberships` | CIR-3 |
| `shared_moment_suggestions` | (CIR-7) |
| `shared_moments` | CIR-3, CIR-4 |
| `stamp_admin_audit_log` | ADM-6, ADM-7 |
| `stamp_admires` | (POS-17) |
| `stamp_artwork_versions` | ADM-7, POS-16 |
| `stamp_award_events` | R: 2138; ADM-1, POS-12, POS-13 |
| `stamp_milestones` | (POS-17) |
| `stamp_progress` | (POS-17) |
| `tags` | (POS-17) |
| `telegraph_chat_suggestions` | (CHA-7) |
| `thread_reports` | MOD-2, MOD-20 |
| `traveler_passports` | (POS-17) |
| `trip_activity_log` | TRI-10 |
| `trip_area_preferences` | NOT-3 |
| `trip_autopilot_proposals` | (NOT-4) |
| `trip_autopilot_settings` | NOT-3 |
| `trip_availability` | NOT-3 |
| `trip_budget` | (NOT-4) |
| `trip_checklist_items` | R: 2138; TRI-11 |
| `trip_checklists` | (NOT-4) |
| `trip_crew_location_events` | SAF-2, SAF-6 |
| `trip_crew_location_preferences` | SAF-6, NOT-3 |
| `trip_crew_location_sessions` | SAF-2, SAF-6 |
| `trip_destinations` | PLA-5, (NOT-4) |
| `trip_documents` | R: 2139; TRI-3 |
| `trip_invite_link_attempts` | (NOT-4) |
| `trip_invite_links` | (NOT-4) |
| `trip_join_requests` | R: 2138; TRI-11 |
| `trip_members` | TRI-14, (NOT-4) |
| `trip_notes` | R: 2139; GEN-16, TRI-1, TRI-8 |
| `trip_plan_items` | R: 2135; GEN-14, TRI-2, TRI-8, TRI-13, PLA-5 |
| `trip_readiness_items` | (NOT-4) |
| `trip_readiness_snapshots` | TRI-7 |
| `trip_reminders` | (NOT-4) |
| `trip_reservations` | TRI-8, TRI-9 |
| `trip_saved_places` | TRI-8, POS-4 |
| `trip_traveler_passports` | (NOT-4) |
| `trips` | R: 2139; GEN-16, TRI-1, TRI-4, TRI-13, TRI-14 |
| `trust_admin_actions` | R: 2138; MOD-4, MOD-11, ADM-1, ADM-6 |
| `trust_caps` | R: 2138; MOD-4, MOD-10, MOD-11 |
| `trust_events` | R: 2138; MOD-4, MOD-9, MOD-10, MOD-11 |
| `trust_profiles` | MOD-4, MOD-10 |
| `trust_restrictions` | R: 2138; MOD-2, MOD-4, MOD-9, MOD-11 |
| `trust_reviews` | R: 2138; MOD-4, MOD-10, MOD-11 |
| `user_availability` | NOT-3 |
| `user_friendships` | CIR-6, (CIR-7) |
| `user_hashtag_follows` | (POS-17) |
| `user_interaction_cooldowns` | (NOT-4) |
| `user_location_preferences` | LOC-1 |
| `user_location_privacy` | NOT-3 |
| `user_location_state` | LOC-1 |
| `user_locations` | SAF-2 |
| `user_message_settings` | NOT-3 |
| `user_mutes` | MOD-18 |
| `user_preference_events` | COM-2 |
| `user_preference_profiles` | (COM-9) |
| `user_privacy_settings` | NOT-3 |
| `user_recent_places` | (PLA-6) |
| `user_restrictions` | MOD-9, MOD-18 |
| `user_saves` | POS-18 |
| `user_stamp_showcase` | (POS-17) |
| `user_stamps` | R: 2138; POS-4, POS-12, POS-13 |
| `user_suggestion_seen` | NOT-5 |
| `user_trust_scores` | MOD-4 |
| `viewer_creator_fatigue` | DIS-7 |

"D6" means the second record, `API/lib/d6Classifications.ts`.

## Retention jobs: which table is emptied by age, and is the job on

All jobs are timers inside the API server. The server sleeps after about fifteen quiet minutes, and then no job runs (`docs/ops/scheduler-hosting.md:5-8`). "On" means that nothing has to be switched on first. "Off" means that a switch in the database is delivered as off. Where a document reports the state of production, it is named; I did not look at production.

**On**

| Table | Age | Where | Switch |
|---|---|---|---|
| `daily_briefs` | 60 days after the date of the brief | `API/lib/dailyBriefCleanup.ts:42` | none |
| `user_suggestion_seen` | at `expires_at`, 7 days without use | `API/lib/suggestionSeenCleanup.ts:85`, `API/lib/suggestionSeenCache.ts:14` | none |
| `viewer_creator_fatigue` | 30 days after the last view | `API/lib/rankingFatigueSweeper.ts:14` | none |
| `trip_readiness_snapshots` | 30 days, when a new one is saved for the trip | `API/routes/tripReadiness.ts:187` | none |
| `quick_availability_status` | at `expires_at` | `API/services/telegraph/lifecycleSweep.ts:148` | none |
| `event_waitlist` | when the 24 hours to accept an offered seat are over | `API/lib/eventWaitlistSweeper.ts:203` | none |
| `trip_invite_link_attempts` | an attempt that never became a membership: 24 hours; at the start of the server already 5 minutes | `API/lib/inviteSlotSweeper.ts:54`, `API/lib/inviteSlotReconciler.ts:55-58` | none |
| `ranking_debug_samples` | 7 days | `API/lib/rankingDebugSamplePurgeScheduler.ts:6-7`, `MIG/4054_discovery_ranking_debug_incidents.sql:35` | none since 4054. Without 4054 it is off, and the repository's record of production has 3922 but not 4054 |
| `map_telemetry_events` *, `map_telemetry_drops` * | 30 days | `API/lib/intelRetentionScheduler.ts:142`, `MIG/3701_map_telemetry_retention_30_days.sql:2` | `map_telemetry_retention_enabled`, delivered on |
| `wall_telemetry_events` * | 30 days | `API/lib/wallTelemetryRetention.ts:28` | none |
| `input_assistance_telemetry_events` * | 90 days | `API/lib/intelRetentionScheduler.ts:504` | none |
| `input_outcome_counters` * | 30 days | `API/lib/inputAssistance/outcomeLearning.ts:334` | none |
| `recommendations` * | 30 days, for testing only | `API/lib/discoveryServeLogRetentionScheduler.ts:50` | `discovery_serve_log_retention_enabled`, delivered on |
| `discovery_trail_open_history` *, booking referral tables * | 720 hours | `API/lib/discoveryHistoryRetention.ts:17`, `API/lib/discoveryHistoryRetention.ts:25` | none |
| `notifications` * | at `expires_at` | `API/services/notifications/NotificationService.ts:456` | none; `NOTIFICATION_MAINTENANCE_DISABLED=1` turns it off on one server |
| `identity_verifications` *, failed or expired | 90 days after the last change | `API/services/identityVerification/retention.ts:31-34` | none |
| `identity_redaction_requests` * | 7 days after it is settled | `MIG/4403_account_deletion_open_ends.sql:50-59` | none |
| `stories` * and what belongs to them | 365, 30 and 30 days | `API/services/stories/storyRetentionPolicy.ts:45-54` | none; the outside trigger for it "has failed every run since 2026-10-03" (`docs/ops/scheduler-hosting.md:83`) |
| `layover_events` *, only rows without a name | 365 days | `API/lib/layoverAuditRetentionScheduler.ts:12-15` | none |
| `layover_presence` *, `layover_crews` * | at `expires_at` | `MIG/3952_layover_presence_crew_expiry_flags.sql:12-13` | two switches, delivered on |
| `layover_service_write_audit` * | 30 days | `API/lib/layoverServiceAudit.ts:84` | none |
| `map_navigation_contributions` * | 15 minutes | `API/lib/mapNavigationRetentionScheduler.ts:15`, `API/lib/locationPurposes.ts:103` | none |
| `trip_nearby_*` * | at `expires_at`, minutes | `API/lib/tripNearbyRetention.ts:12` | none |
| `sensing_anon_contributions` *, `sensing_contribution_sessions` *, `sensing_published_aggregates` * | 72 hours at most | `API/lib/sensingRetentionScheduler.ts:35-41`, `API/lib/intelRetentionScheduler.ts:459-463` | none |
| `roam_watch_slates` *, `rab_approach_grants` * | at `expires_at` | `API/services/roam/SlateRetention.ts:15`, `API/lib/rentBuddyRequestSweeper.ts:552` | none |
| `telegraph_outcome_feedback` * | the period the owner sets, 1 to 365 days | `API/lib/telegraphOutcomeRetention.ts:12` | none for the job; collecting is off |
| `nearby_proximity_observations` * | 24 hours, when anybody opens the list | `API/services/telegraph/proximityObservationBudget.ts:68` | none |

**Off**

| Table | Age it would have | Where | Switch |
|---|---|---|---|
| `location_snapshots` | 24 hours | `API/lib/locationSnapshotPurgeScheduler.ts:48-49` | `location_snapshot_purge_enabled` off (`MIG/2129_location_snapshot_purge_flag.sql:55-56`) |
| `circle_presence` | at `expires_at`; rows without one are never found | `API/lib/intelRetentionScheduler.ts:261-269` | `presence_cleanup_enabled` off. `POST /circle/internal/cleanup-presence` does the same without the switch |
| `trip_activity_log` | 365 days | `API/server/trips/projectionWorkers/tripRetentionScheduler.ts:27`, `MIG/2789_trip_activity_log_retention.sql:43` | `trip_retention_sweep_enabled` off |
| `trip_reservations`, only the pasted text | 30 days, the text is emptied | the same, `MIG/2791_trip_reservation_raw_text_retention.sql:48` | the same |
| `discovery_shadow_serves` | 30 days | `API/lib/discoveryHistoryRetention.ts:34-36` | `discovery_shadow_retention_enabled` off, for a local rehearsal only |
| `trail_member_exposures` *, `trail_content_suggestions` *, `discovery_admin_audit_events` * | 30 days, 90 days after the answer, 12 months without a hold | `MIG/4048_discovery_history_retention.sql:137-143` | `discovery_trail_record_retention_enabled` off |
| `discovery_daily_trend_counts` * | 30 days | `API/lib/discoveryHistoryRetention.ts:47` | `discovery_daily_trend_history_enabled` off |
| `place_momentum` *, `area_momentum` * | no number set | `API/lib/discoveryTrendRebuildScheduler.ts:67-73` | `discovery_trend_snapshot_retention_enabled` off; a census reports it on in production, without a number, "which deletes nothing" (`docs/architecture/census-discovery.md:17554`) |
| `intel_observations` *, `intel_evidence` *, `intel_confirmations` * | 180 days | `API/lib/intelRetentionScheduler.ts:392-402` | `intel_contribution_retention_enabled` off, also in production (`docs/architecture/census-sensing.md:19`) |
| `intel_state_snapshots` * | at `expires_at` | `API/lib/intelRetentionScheduler.ts:353-358` | delivered off; on in production (`docs/architecture/census-sensing.md:18-19`) |
| `media_events` * | 30 days | `API/lib/mediaEventRetention.ts:12` | off until the legal review (`MIG/4031_media_event_erasure_and_retention.sql:16`) |
| `memory_projections` *, `memory_events` * | at their own date | `API/lib/memoryProjectionScheduler.ts:137` | `memory_projection` off |
| `layover_checkpoints` *, `layover_certified_computations` * | 6 hours after departure; 90 days or 20 per layover | `MIG/3950_layover_checkpoint_expiry_flag.sql:11-14`, `API/services/layover/LayoverDecisionService.ts:104` | two switches, off |
| `post_media` *, uploads that were never finished | 2.5 hours | `API/services/media/PendingUploadSweep.ts:85` | `media_pending_upload_sweep_enabled` off |

By the repository's record, the migrations 4048, 4054 and 4075 are not in production, so their jobs do not exist there yet.

**Never runs, although something promises it**

| Table | What is promised | Where |
|---|---|---|
| `safe_return_sessions` | "Sessions older than 90 days are automatically removed." | `APP/app/safety-history.tsx:315`; no job found |
| `compass_recommendation_scores` | 7 days, "nightly cleanup job" | `MIG/0052_compass_pipeline_logs.sql:84`; no job found |
| `trip_decisions` * | 90 days | `MIG/2781_trip_decisions_ledger.sql:25-27`; the function exists, nothing calls it |
| `passport_telemetry_events` * | 90 days | `MIG/2287_passport_telemetry_events.sql:33-35`; no job found |
| `rank_events` | 30 days for its rows on dwell time (DIS-1) | no job found |
| `canonical_events` * | by an end date (DIS-5) | no job found |

These tables among the 312 have an end date and no job that acts on it: `buddy_booking_change_requests`, `compass_active_user_badges`, `compass_feed_cache`, `compass_feed_sections`, `compass_media_preload_manifest`, `compass_recent_context`, `event_share_links`, `highlights`, `location_sessions`, `rent_buddy_match_scores`, `rent_buddy_offers`, `rent_buddy_requests`, `rent_buddy_waitlist`, `safe_return_live_shares`, `telegraph_chat_suggestions`, `trip_crew_location_sessions`, `trip_invite_links`, `trust_caps`, `trust_restrictions`, `user_interaction_cooldowns`. A reader or a job may treat such a row as over; no job deletes it.

`*` not among the 312.

## The exact promises shown to people

**On the public page `/privacy`** (`APP/server/templates/privacy-policy.html`, served by `APP/server/serve.js:435-442`). It says of itself that it "is being finalised", but anybody can open it.

- **PRO-1** “Content you create. Posts, photos, reviews, event RSVPs, trips, Hidden Gems contributions, and messages.” — `APP/server/templates/privacy-policy.html:91-92`
- **PRO-2** “This removes your profile, content, verification records (and instructs the verification provider to redact theirs), and message ciphertext, subject to short backup cycles and legal holds.” — `APP/server/templates/privacy-policy.html:161-163`
- **PRO-3** “Failed or expired verification attempts are purged automatically after 90 days.” — `APP/server/templates/privacy-policy.html:165`
- **PRO-4** “Reports you file, and moderation records about enforcement actions, are retained for platform safety even after related content is removed, with personal identifiers minimized where possible.” — `APP/server/templates/privacy-policy.html:167-169`
- **PRO-5** “We store only the outcome: whether you're verified, whether you're over 18, and the country of your document.” — `APP/server/templates/privacy-policy.html:73-74`

The newer draft (`privacy-policy-draft.md:113-139`) says the same and adds the periods for stories. Its notes say that the story part may not be published yet, because nothing deletes on a schedule (`privacy-policy-draft.md:200-204`). ⌛ The job exists now and 2998 is in production.

**In the app, when somebody deletes the account**

- **PRO-6** “Your profile will be hidden. You can recover it in Settings for 90 days while it remains available.” — `APP/app/profile/edit/account.tsx:121`
- **PRO-7** “Your profile is retained until an admin permanently deletes it. Admin recovery remains available after your 90-day recovery window.” — `APP/app/profile/edit/account.tsx:130`
- **PRO-8** “Your profile is hidden. You can recover it in Settings for 90 days unless an admin permanently deletes it.” — `APP/app/profile/edit/account.tsx:140`
- **PRO-9** “Your profile will be hidden. You can recover it for 90 days, unless an admin permanently deletes it. Admin recovery remains available after 90 days until permanent deletion.” — `APP/app/settings/index.tsx:172`
- **PRO-10** “Your self-service recovery period has ended. Contact an admin for help. Your account is not automatically permanently deleted.” — `APP/src/components/AccountStatusGate.tsx:69`
- **PRO-11** “Account deletion includes asking the verification service to delete its copy before deleting Portava’s verification records. A provider request can fail; it is not confirmation of completed erasure.” — `APP/app/settings/privacy-policy.tsx:103-105`
- **PRO-12** “Moderation history is separate: deleting verification records does not itself delete reports or moderation actions.” — `APP/app/settings/privacy-policy.tsx:113-114`

None of these texts says which content goes, and none says that something stays. The administrator reads more: “This permanently deletes the account, its posts and media, and the sign-in. It cannot be undone.” — `APP/app/admin/deletion-requests.tsx:178`

**In the app, about single things**

- **PRO-13** Hidden gem: “It disappears from the app for everyone, you included, and cannot be brought back. A trip plan it was already added to keeps its entry.” — `APP/src/components/media/MediaMoreMenu.tsx:260`
- **PRO-14** Safe Return: “Only you can see this history. Sessions older than 90 days are automatically removed.” — `APP/app/safety-history.tsx:315` ⚠ nothing removes them
- **PRO-15** Memory: “This will permanently remove the memory and all its photos.” — `APP/app/memory/[id].tsx:173` ⚠ the row and its photos are kept until the account goes, “so support can recover an accidental deletion” — `API/routes/memories.ts:2101`
- **PRO-16** Postcard: “This permanently deletes the original post and removes it from your Passport.” — `APP/src/components/PostcardsTab.tsx:115` ⚠ the file is kept until an administrator deletes for good (POS-11)
- **PRO-17** Story: “Only you can see this. It is kept for … after it expired, then permanently deleted.” — `APP/src/services/storyRetentionPolicy.ts:204-206`, and after deleting it: “You can restore this from your archive for … , after which it is permanently deleted.” — `APP/src/services/storyRetentionPolicy.ts:199-201`. With the server's numbers the gaps read "a year" and "30 days".
- **PRO-18** Learning from suggestions: “We keep this for 30 days, then delete it, and use it only to order your suggestions.” — `APP/src/platform/input-assistance/services/outcomeLearning.ts:53`
- **PRO-19** Trails opened: “If you turn this on, Rumazi remembers which Trails you open for up to 30 days to improve your recommendations.” — `APP/src/components/privacy/TrailOpenHistorySettings.tsx:8`
- **PRO-20** Area signals: “deleted after a day — three days at the very most” — `APP/src/lib/sensing/consentSplit.ts:55`
- **PRO-21** Feedback on a meetup: “Your answer stays private and expires after {context.retentionDays} days.” — `APP/src/features/telegraph/memory/OutcomeFeedback.tsx:36`
- **PRO-22** Compass: “Memories you explicitly forgot stay forgotten.” — `APP/app/compass-memory.tsx:141`
- **PRO-29** Area signals, after deleting them: “Recent contributions from this device were removed. Previously published anonymous aggregates may remain until they expire.” — `APP/src/components/intel/SensingErasureControl.tsx:30`
- **PRO-30** Layover: “Your plan stays saved in your history either way.” — `APP/src/components/layover/LayoverEndSheet.tsx:47`
- **PRO-31** Chat, "Delete for me": “This conversation will be removed from your inbox. This only affects your view.” — `APP/src/components/ThreadSafetySheet.tsx:127`
- **PRO-33** Trip, "Delete trip": “The trip is removed from your lists (it is archived, so its history is kept).” — `APP/src/features/trips/lifecycle/tripLifecycle.ts:56`
- **PRO-34** Places saved for a trip: “This removes every place you saved for this trip. Your other saved places and those of your crewmates stay.” — `APP/src/components/TripPage.tsx:335`
- **PRO-32** Identity check: “From the identity check we keep only a yes-or-no answer to “over 18?”.” — `APP/app/profile/age-policy.tsx:42` ⚠ another screen lists more: “Whether your selfie matched your document — a yes or no” and “The country that issued your document” — `APP/src/lib/verificationDisclosure.ts:73-74`

Posts, comments, replies, reminders, passports, packages and add-ons only say “This cannot be undone.”, for example `APP/app/post/[id].tsx:391`.

**Promises about who can see something.** A row that stays must not break them.

- **PRO-23** Buddy review, the extra note: “Admin-only — never shared with your Buddy.” — `APP/app/(rent-a-buddy)/review.tsx:203`
- **PRO-24** Report by a Buddy: “This report is confidential and reviewed by our safety team.” — `APP/app/(rent-a-buddy)/buddy-dashboard/safety.tsx:552`
- **PRO-25** Reviews can be posted anonymously: “Post anonymously” — `APP/app/review/[entityType]/[entityId].tsx:441`
- **PRO-26** Airport reports: “Reports are anonymous and expire on their own.” — `APP/src/components/layover/AirportConditionsCard.tsx:350`
- **PRO-27** Live report about a place: “Kept private. It helps other travelers read the room.” — `APP/app/intel/quick-signal.tsx:189`
- **PRO-28** Protected places: “Only a rounded center and 1.5 km protective radius are stored, visible only to you.” — `APP/src/components/map/MapPrivacySection.tsx:34`

**In the file "Download your data"**: “Technical receipts that stop a story from being shared twice. They hold an upload's name, a fingerprint of the request and the story's id, and are deleted with your account.” — `API/lib/personalDataExport.ts:121`

The same file calls these things "yours", so people will expect them to go: posts, comments, reactions, stories, highlights, memories, postcards, stamps, hidden gems, friend requests in both directions, friends, saved people, blocked, muted and restricted accounts, collections, trips they own, memberships of trips, plan items they added, events they host, RSVPs, reports they filed, appeals, settings and passports (`API/lib/personalDataExport.ts:60-108`). It leaves out “Other people's data, staff notes, and who on the Portava team handled a report or appeal.” — `API/lib/personalDataExport.ts:122`

**The answer prepared for the app stores**: “account deletion removes profile, messages (ciphertext), verification rows, and triggers provider-side redaction.” — `store-compliance.md:80-81`. Since 22 December 2026 it carries the note “do not submit this answer yet” — `store-compliance.md:84`. ⌛ Its older part says “the profile row survives as an anonymised tombstone” — `store-compliance.md:119-120`.

The app has no locale files; all texts are in English in the code. The word "30 days" does not appear on a deletion screen, only "90 days".

## Where I looked and found nothing

- `PRIVACY_AUDIT.md` (26 July 2026) says nothing about deleting an account or about periods.
- No statement was found for the tables listed in SAF-10, MON-20, EVE-8, CIR-7, CHA-7, POS-17, PLA-6, COM-9, DIS-12 and NOT-4. I searched all documents, all migrations and the comments in the server code for each name.
- The owner's packet of 23 August 2026 with 260 tables, and any document of 2 December 2026, are not in the repository.
