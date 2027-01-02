# Telegraph Phase 0 — mandatory inventory

**Generated. Do not edit by hand.**
`node --import tsx/esm artifacts/api-server/src/scripts/generateTelegraphInventory.ts`
rewrites this file; `--check` fails when it no longer matches the tree, and that
check runs in `check:all`.

This is the deliverable Telegraph §25.1 calls the mandatory Phase 0 inventory and
Appendix B calls PR T0 — "Inventory report only: current schema, paths, RLS, enums,
realtime, media, direct writes, source-domain bridges". It is generated rather than
written because an inventory written by hand is stale the next day, and a stale
inventory is worse than none: it is a document people quote.

It carries no `file:line` citations on purpose — a generated line number is
invalidated by any edit above it, in files this report does not own. What it names
are files, tables, routes, event types and literals, each re-derived on every run.

---

### 1. Messaging schema

| table | in production table list | columns in baseline | RLS disposition |
| --- | --- | --- | --- |
| `message_reports` | yes | 5 | RLS_REQUIRED |
| `message_requests` | yes | 8 | RLS_REQUIRED |
| `message_thread_members` | yes | 8 | RLS_REQUIRED |
| `message_threads` | yes | 11 | RLS_REQUIRED |
| `message_translations` | yes | 11 | RLS_REQUIRED |
| `messages` | yes | 19 | RLS_REQUIRED |
| `thread_reports` | yes | 5 | RLS_REQUIRED |
| `saved_messages` | yes | 4 | RLS_REQUIRED |

### 2. Migrations that touch a messaging table

77 of 1233 migration files reference at least one messaging table.

MEASURED ON THE SQL WITH COMMENTS STRIPPED. A table named only in a `--` or
`/* */` comment is not counted; before this, 13 of the 37 files listed here
qualified on a comment alone, one of them on the ordinary English word
"messages" in the phrase *nudge messages*.

STRING LITERALS ARE DELIBERATELY KEPT, and that is a trade-off rather than an
oversight. Migrations legitimately name tables inside strings to drive
dynamic DDL — `2136_profiles_auth_users_convergence.sql` iterates the array
`'messages', 'message_threads'` and really does alter them — so stripping strings
would lose true positives. The cost is that a table named only inside a
`COMMENT ON ... IS '…'` string still counts; `2140_deletion_receipt.sql` and
`2812_telegraph_report_evidence.sql` are in this list for that reason and
touch no messaging table.

- `src/migrations/0011_message_type.sql`
- `src/migrations/0016_thread_reads.sql`
- `src/migrations/0057_reply_to_messages.sql`
- `src/migrations/0117_beta_feature_flags.sql`
- `src/migrations/0152_messages_media.sql`
- `src/migrations/0164_write_path_drift_columns_2.sql`
- `src/migrations/20260803_messages_ciphertext.sql`
- `src/migrations/20260805_events_core_flags.sql`
- `src/migrations/2027_media_private_buckets_prep.sql`
- `src/migrations/2136_profiles_auth_users_convergence.sql`
- `src/migrations/2139_shared_content_tombstones.sql`
- `src/migrations/2140_deletion_receipt.sql`
- `src/migrations/2325_telegraph_unsend_before_seen.sql`
- `src/migrations/2400_telegraph_history_bound.sql`
- `src/migrations/2401_telegraph_messages_rls_latent_disclosure.sql`
- `src/migrations/2402_telegraph_membership_rls_recursion.sql`
- `src/migrations/2802_telegraph_live_references_flag.sql`
- `src/migrations/2810_telegraph_message_kernel.sql`
- `src/migrations/2811_telegraph_message_side_tables.sql`
- `src/migrations/2812_telegraph_report_evidence.sql`
- `src/migrations/2813_telegraph_request_origin.sql`
- `src/migrations/2966_telegraph_history_bound_close.sql`
- `src/migrations/2989_messages_audio_media_type.sql`
- `src/migrations/2991_message_translations_confidence.sql`
- `src/migrations/3000_telegraph_unsend_authoritative.sql`
- `src/migrations/3650_telegraph_unsend_blocked_reader_excluded.sql`
- `src/migrations/3654_telegraph_idempotent_send_and_sequence_resume.sql`
- `src/migrations/3655_telegraph_outbox_drain.sql`
- `src/migrations/3660_telegraph_dm_group_formation.sql`
- `src/migrations/3661_telegraph_group_controls.sql`
- `src/migrations/3665_telegraph_forwarding_and_structured_schemas.sql`
- `src/migrations/3748_telegraph_ride_proposal_identity_unique.sql`
- `src/migrations/3760_telegraph_thread_notification_policy.sql`
- `src/migrations/3763_trip_membership_thread_atomic.sql`
- `src/migrations/3770_trip_hard_delete_thread_guard.sql`
- `src/migrations/3825_telegraph_message_link_previews.sql`
- `src/migrations/3934_telegraph_member_removed_at.sql`
- `src/migrations/3935_telegraph_member_window_sequence.sql`
- `src/migrations/3936_telegraph_message_content_ref.sql`
- `src/migrations/3937_telegraph_slo_duplicate_canonical.sql`
- `src/migrations/3938_telegraph_conversation_action_refs_writer.sql`
- `src/migrations/3939_telegraph_member_window_sequence_definer.sql`
- `src/migrations/3940_telegraph_member_cursor_column_privileges.sql`
- `src/migrations/3941_telegraph_member_private_state_column_privileges.sql`
- `src/migrations/3998_telegraph_conversation_snapshots.sql`
- `src/migrations/4004_reported_content_audited_removal.sql`
- `src/migrations/4005_telegraph_sequence_receipts.sql`
- `src/migrations/4015_telegraph_memory_sources.sql`
- `src/migrations/4016_telegraph_attachment_forwards.sql`
- `src/migrations/4017_telegraph_outcome_feedback.sql`
- `src/migrations/4022_telegraph_receipt_and_window_compatibility.sql`
- `src/migrations/4025_higgsfield_generation_jobs.sql`
- `src/migrations/4039_postcard_withdrawn_upload_cleanup.sql`
- `src/migrations/4050_discovery_tag_consent.sql`
- `src/migrations/4202_rab_quote_consent.sql`
- `src/migrations/4207_rab_late_rescue.sql`
- `src/migrations/4209_rab_service_plans.sql`
- `src/migrations/4216_rab_market_offer_price.sql`
- `src/migrations/4224_rab_trip_gap_and_introductions.sql`
- `src/migrations/4259_rab_buddy_quote_revisions.sql`
- `src/migrations/4316_rab_pilot_rescue_openings.sql`
- `src/migrations/4324_telegraph_live_reference_visibility.sql`
- `src/migrations/4329_trip_chat_departure.sql`
- `src/migrations/4352_telegraph_direct_conversations.sql`
- `src/migrations/4373_rab_quote_write_deadline.sql`
- `src/migrations/4399_client_database_access.sql`
- `src/migrations/4405_rab_booking_chat.sql`
- `src/migrations/4406_rab_discreet_endings.sql`
- `src/migrations/4420_account_table_rulings.sql`
- `src/migrations/4421_account_table_doors.sql`
- `src/migrations/4440_trip_leave.sql`
- `src/migrations/4442_trip_return_chat_recovery.sql`
- `src/migrations/4443_trip_removed_chat_return.sql`
- `src/migrations/4453_telegraph_card_once_in_a_plan.sql`
- `src/migrations/4454_telegraph_card_once_in_a_poll.sql`
- `src/migrations/4476_telegraph_repeats_and_group_host.sql`
- `src/migrations/4499_telegraph_host_eligibility.sql`

### 3. Server routes that read or write a messaging table

| route file | route declarations in file | messaging tables touched |
| --- | --- | --- |
| `src/routes/airport.ts` | 64 | message_threads |
| `src/routes/blocks.ts` | 5 | message_requests |
| `src/routes/circle.ts` | 24 | message_threads, messages |
| `src/routes/compass.ts` | 46 | message_thread_members, message_threads |
| `src/routes/events.ts` | 95 | message_thread_members, message_threads, messages |
| `src/routes/follows.ts` | 12 | message_thread_members |
| `src/routes/groupChat.ts` | 6 | message_thread_members, message_threads, messages |
| `src/routes/hiddenGems.ts` | 27 | messages |
| `src/routes/highlights.ts` | 25 | message_threads, messages |
| `src/routes/meetups.ts` | 12 | message_thread_members, message_threads, messages |
| `src/routes/messaging.ts` | 32 | message_requests, message_thread_members, message_threads, message_translations, messages, saved_messages |
| `src/routes/rentABuddy.ts` | 147 | messages |
| `src/routes/telegraphChat.ts` | 8 | message_thread_members, message_threads, messages |
| `src/routes/telegraphCoordination.ts` | 9 | message_thread_members, message_threads, messages |
| `src/routes/telegraphForward.ts` | 3 | message_thread_members, message_threads, messages |
| `src/routes/telegraphGroups.ts` | 7 | message_thread_members, message_threads |
| `src/routes/telegraphKinds.ts` | 4 | message_thread_members, messages |
| `src/routes/telegraphLifecycle.ts` | 4 | message_thread_members, messages |
| `src/routes/telegraphLinkPreview.ts` | 2 | message_thread_members, message_threads, messages |
| `src/routes/telegraphMemory.ts` | 4 | message_thread_members, messages, saved_messages |
| `src/routes/telegraphShare.ts` | 2 | message_thread_members, message_threads, messages |
| `src/routes/telegraphSharedContext.ts` | 4 | message_thread_members, message_threads |
| `src/routes/telegraphStream.ts` | 2 | message_thread_members, messages |
| `src/routes/telegraphVoice.ts` | 2 | message_threads, messages |

### 4. Direct client reads of a messaging table (§24's closing rule)

Enforced shrink-only by `check:telegraph-slos`; declared in
`src/domain/telegraph/projections/projectionRegistry.ts`.

| client file | table |
| --- | --- |

### 5. Realtime subscriptions

Transport: server-sent events. Endpoints in `src/routes/telegraphStream.ts`: `GET /telegraph/stream`, `POST /threads/:threadId/typing`.

Bus: `src/lib/telegraphEvents.ts`, in-memory, lossy by design, with a cross-instance
hook in `src/lib/telegraphBroadcast.ts`.

7 event types:

- `gone`
- `message.created`
- `message.deleted`
- `message.translated`
- `message.unsent`
- `message.updated`
- `thread.updated`

### 6. Push and notification flow

- `src/services/notifications/NotificationDeduplicationService.ts`
- `src/services/notifications/NotificationDigestService.ts`
- `src/services/notifications/NotificationDispatch.ts`
- `src/services/notifications/NotificationPreferenceService.ts`
- `src/services/notifications/NotificationPrivacyGuard.ts`
- `src/services/notifications/NotificationRouter.ts`
- `src/services/notifications/NotificationService.ts`
- `src/services/notifications/NotificationTemplateService.ts`
- `src/services/notifications/RealtimeActivityService.ts`
- `src/services/notifications/buddyDecisionNotice.ts`
- `src/services/notifications/buddyNotices.ts`
- `src/services/notifications/buddySafetyAlertNotifier.ts`
- `src/services/notifications/causalEvents.ts`
- `src/services/notifications/essentialAttemptBudget.ts`
- `src/services/notifications/gemApprovalNotifier.ts`
- `src/services/notifications/insertInAppNotice.ts`
- `src/services/notifications/noticeAudience.ts`
- `src/services/notifications/offAppCaseNotifier.ts`
- `src/services/notifications/planNotifications.ts`
- `src/services/notifications/postDecisionNotifier.ts`
- `src/services/notifications/socialActivityNotifier.ts`

`NotificationRouter` writes a `msg_type: 'system'` message into a thread, with the notification's own event type as the `subtype` — so the Telegraph subtype vocabulary is, in practice, the notification event vocabulary.

### 7. Media upload paths

`POST /api/threads/:threadId/media` in `src/routes/messaging.ts`.
Accepted media kinds referenced on that path: image, video.

Processing and EXIF policy: `src/lib/mediaProcessing.ts`. Access: `src/lib/mediaAccess.ts`.

### 8. Translation paths

`src/services/messageTranslation.ts` — per-recipient rows in `message_translations`.

- `__resetConfidenceColumnProbe()`
- `buildDisplayFields()`
- `isMissingTranslationConfidenceColumn()`
- `isStructuredEnvelopeBody()`
- `markTranslationsPending()`
- `readRecipientTranslations()`
- `retranslateForUser()`
- `senderLanguageFrom()`
- `translateMessageForThread()`

### 9. Current enum literals

`msg_type`: `booking_card`, `card`, `circle_status_card`, `gif`, `highlight_reply`, `media`, `system`, `text`, `voice`

`subtype` (static literals): `call_ended`, `call_started`, `compass_card`, `discovery_card`, `e2ee_welcome`, `event_context_card`, `hidden_gem`, `layover_suggestion`, `live_reference`, `meetup`, `meetup_cancelled`, `meetup_confirmed`, `post_card`, `rent_buddy_cancelled`, `rent_buddy_completed`, `rent_buddy_pending_confirmation`

34 site(s) COMPUTE a message type rather than writing a literal, so no
fixed enumeration of `subtype` is complete. They are declared in
`src/domain/telegraph/policies/shareAuthorizationPolicy.ts` and re-derived by
`check:telegraph-share-producers`:

- `artifacts/api-server/src/services/telegraph/shareIdentity.ts` — `` subtype: row.subtype `` (parser / passthrough, writes no message)
- `artifacts/api-server/src/services/telegraph/messageIdentity.ts` — `` subtype: row.subtype `` (parser / passthrough, writes no message)
- `artifacts/api-server/src/routes/groupChat.ts` — `` subtype: m.subtype ?? null `` (parser / passthrough, writes no message)
- `travel-buddy-standalone/src/features/telegraph/outbox/pendingMessages.ts` — `` subtype: entry.display.subtype `` (parser / passthrough, writes no message)
- `travel-buddy-standalone/src/hooks/useGroupChat.ts` — `` subtype: failed.subtype ?? undefined `` (parser / passthrough, writes no message)
- `travel-buddy-standalone/src/features/telegraph/coordination/coordinationApi.ts` — `` subtype: state.toLowerCase() `` (parser / passthrough, writes no message)
- `travel-buddy-standalone/src/features/telegraph/kinds/kindsApi.ts` — `` subtype:(payload as {kind?: unknown} | null)?.kind `` (parser / passthrough, writes no message)
- `artifacts/api-server/src/lib/threadMessage.ts` — `` subtype: params.subtype ?? null ``
- `artifacts/api-server/src/routes/telegraphShare.ts` — `` msg_type: msgTypeOf("PORTAVA_OBJECT") | subtype: objectType.toLowerCase() | subtype: m.subtype ``
- `artifacts/api-server/src/services/telegraph/groupFormation.ts` — `` msg_type: msgTypeOf("PORTAVA_OBJECT") | subtype: item.kind === "PLAN" ? "plan" : "place" ``
- `artifacts/api-server/src/routes/telegraphKinds.ts` — `` subtype: (row.subtype as string) ?? null | subtype: validated.subtype | subtype: m.subtype `` (parser / passthrough, writes no message)
- `artifacts/api-server/src/services/telegraph/messageKinds.ts` — `` subtype: subtypeFor(kind, parsed.data) `` (parser / passthrough, writes no message)
- `artifacts/api-server/src/routes/telegraphCoordination.ts` — `` subtype: validated.subtype | subtype: m.subtype `` (parser / passthrough, writes no message)
- `artifacts/api-server/src/services/telegraph/coordinationSessions.ts` — `` msg_type: validated.msgType | subtype: validated.subtype ``
- `artifacts/api-server/src/services/telegraph/coordination.ts` — `` subtype: coordinationSubtype(kind, data) `` (parser / passthrough, writes no message)
- `artifacts/api-server/src/routes/telegraphStream.ts` — `` msgType: r.msg_type ?? "text" | subtype: r.subtype ?? null `` (parser / passthrough, writes no message)
- `artifacts/api-server/src/services/telegraphReliability.ts` — `` subtype: row.subtype ?? null `` (parser / passthrough, writes no message)
- `artifacts/api-server/src/lib/telegraphOutboxDrainScheduler.ts` — `` subtype: m.subtype ?? null `` (parser / passthrough, writes no message)
- `artifacts/api-server/src/services/telegraph/savedMessages.ts` — `` subtype: source.subtype ?? null `` (parser / passthrough, writes no message)
- `artifacts/api-server/src/services/telegraphReportEvidence.ts` — `` msg_type: (msg as any).msg_type ?? null | subtype: (msg as any).subtype ?? null | subtype: m.subtype ?? null `` (parser / passthrough, writes no message)
- `artifacts/api-server/src/lib/liveReferenceMessages.ts` — `` msg_type: LIVE_REFERENCE_MSG_TYPE | subtype: LIVE_REFERENCE_MSG_SUBTYPE ``
- `artifacts/api-server/src/lib/calls/callStoreAdapter.ts` — `` subtype: `call_${session.status}` ``
- `artifacts/api-server/src/routes/messaging.ts` — `` msg_type: msgType | subtype (both from resolveClientDiscriminator, a closed list) ``
- `artifacts/api-server/src/routes/circle.ts` — `` subtype: cardSubtype ``
- `artifacts/api-server/src/routes/rentABuddy.ts` — `` subtype: `booking_status_${newStatus}` ``
- `artifacts/api-server/src/services/notifications/NotificationRouter.ts` — `` subtype: notification.eventType ``
- `travel-buddy-standalone/src/components/CircleStatusCardMessage.logic.ts` — `` subtype: subtype! `` (parser / passthrough, writes no message)
- `travel-buddy-standalone/src/hooks/useMessaging.ts` — `` subtype: opts?.subtype ?? null | subtype: failed.subtype ?? undefined `` (parser / passthrough, writes no message)
- `travel-buddy-standalone/src/services/messaging.ts` — `` subtype: m.subtype ?? null | subtype: E2EE_WELCOME_SUBTYPE `` (parser / passthrough, writes no message)
- `travel-buddy-standalone/src/lib/e2ee/e2eeThread.ts` — `` subtype: E2EE_WELCOME_SUBTYPE `` (parser / passthrough, writes no message)
- `artifacts/api-server/src/services/telegraph/threadEnvelopeWrites.ts` — `` msg_type: input.msgType | subtype: input.subtype | subtype: m.subtype | subtype: v.subtype ``
- `artifacts/api-server/src/routes/telegraphForward.ts` — `` subtype: decision.subtype ``
- `artifacts/api-server/src/services/telegraph/forwarding.ts` — `` subtype: ref.objectType.toLowerCase() `` (parser / passthrough, writes no message)
- `artifacts/api-server/src/services/telegraph/platformReadDecorations.ts` — `` msg_type: kind.toLowerCase() `` (parser / passthrough, writes no message)

---

## What this inventory does NOT establish

- **That any of it is correct.** It records what is there, not whether it is right.
  The verdicts live in `docs/architecture/census-telegraph.md`.
- **That the production schema matches.** The table list column is read from a
  committed snapshot, not from a live database. `check:production-drift` and
  `check:missing-live-columns` are the lanes that compare against the real thing.
- **Completeness of the `subtype` vocabulary.** Several sites compute it; §9 says
  which, and that is a bound on this document rather than a gap in it.
