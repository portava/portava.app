import { migrationContracts } from "./v2MigrationContracts.js";
import type { CapabilityDefinition, TableRequirement } from "./schemaRequirement.js";

// Intersect the request with the reviewed migration contracts. No caller needs
// to know the target name, and the existing endpoints remain usable before a
// rollout. Never call a writer to determine whether it exists.
const byObject = new Map<string, string[]>();
const fields = new Map<string, Set<string>>();
const expected = new Map<string, string>();
for (const [file, hash, objects] of migrationContracts) {
  expected.set(file, hash);
  for (const object of objects) {
    byObject.set(object, [...(byObject.get(object) ?? []), file]);
    const [table, column] = object.split(".");
    if (table && column) {
      if (!fields.has(table)) fields.set(table, new Set());
      fields.get(table)!.add(column);
    }
  }
}

// Only the membership branches of the shared kernel depend on the
// invitation changes. A malformed or ambiguous command keeps every check.
const invitationCommands = new Set([
  "INVITE_PARTICIPANT", "ADD_PARTICIPANT", "ACCEPT_INVITE", "DECLINE_INVITE", "REMOVE_PARTICIPANT",
]);
function outsideInvitations(body?: RequestInit["body"]): string | false {
  if (typeof body !== "string") return false;
  try {
    const type: unknown = JSON.parse(body)?.p_command?.type;
    return typeof type === "string" && /^[A-Z][A-Z_]+$/.test(type) && !invitationCommands.has(type) && type;
  } catch { return false; }
}

const menuPublishers = new Set(["rpc/publish_event_menu", "rpc/publish_menu_creator_review"]);

function required(url: URL, path: string, body?: RequestInit["body"]) {
  const files = new Set<string>();
  const need = (key: string) => byObject.get(key)?.forEach(file => files.add(file));
  if (path.startsWith("rpc/")) {
    const other = path === "rpc/trip_kernel_execute" && outsideInvitations(body);
    if (other) { if (other === "LEAVE_TRIP") need("trip_apply_departure()"); return files; }
    need(path.slice(4) + "()");
    // 4373 and 4374 decide when an answer is too late. Ending an assignment, or reading or
    // fencing a coordinator operation, must not wait for them.
    if ((path === "rpc/rab_quote_action" || path === "rpc/rab_owner_action") && typeof body === "string") {
      try {
        if (["release", "read", "fence"].includes(JSON.parse(body)?.p_action)) {
          files.delete("4373_rab_quote_write_deadline.sql");
          files.delete("4374_rab_outer_write_deadline.sql");
        }
      } catch { /* Keep the full check for unrecognized commands. */ }
    }
    // The manager must always be authorized by 4358. Only a Going decision
    // needs the additional seat guards. Keep removals available during rollout.
    if (path === "rpc/event_manage_rsvp" && typeof body === "string") {
      try {
        const { p_action, p_status } = JSON.parse(body);
        if ((p_action === "remove" && p_status === null) ||
            (p_action === "status" && ["maybe", "interested", "cant_go"].includes(p_status))) {
          files.delete("4337_event_admission.sql");
          files.delete("4356_event_admission_standing.sql");
          files.delete("4357_event_offer_holder_seat.sql");
        }
      } catch { /* Keep the full check for unrecognized commands. */ }
    }
    // A rollout must not strand an existing decision or prevent withdrawal.
    if (path === "rpc/trail_review_action" && typeof body === "string") {
      try {
        const op = JSON.parse(body)?.op;
        if (["read","withdraw","withdraw_payment","withdraw_attendance","decline_payment","decline_attendance"].includes(op))
          files.delete("4349_trail_title_history.sql");
      } catch { /* Unknown commands require the current review contract. */ }
    }
    // Opening a payment claims it first. Refuse that before the processor is asked: a payment opened
    // without 4385 could not be held, and would then stand in the way of installing it. Without 4395
    // it could be held after a withdrawal, with nothing to release it. Reserving the party's limits
    // names no payment and needs neither.
    if (path === "rpc/trail_claim_funded_fare" && typeof body === "string") {
      try {
        const p = JSON.parse(body)?.p;
        if (p && typeof p === "object" && !Array.isArray(p) && !Object.hasOwn(p, "instruction")) {
          files.delete("4385_trail_capture_withdrawal_fence.sql");
          files.delete("4395_trail_payment_cancellation.sql");
        }
      } catch { /* Unknown commands require the current contract. */ }
    }
    // 4351 reads a filed party's live state. Keep existing grant and
    // consent controls available when only this read upgrade is missing.
    if (path === "rpc/roam_recovery_action" && typeof body === "string") {
      try {
        const { op } = JSON.parse(body);
        if (["grant", "grants", "revoke_grant", "queue", "release", "inspect", "consent",
          "preferences", "denials", "open"].includes(op)) files.delete("4351_roam_filing_status.sql");
      } catch { /* Unknown requests keep the full guard. */ }
    }
    if (path === "rpc/roam_replace_trip_draft") {
      // Replacing a draft revokes the old job and opens a fresh party review.
      need("roam_coordinate()");
      need("roam_trip_action()");
    }
    // New event evidence is selected explicitly. Leave existing source
    // declarations, sessions, fare quotes and consent withdrawal available.
    if (menuPublishers.has(path) && typeof body === "string") {
      try {
        const payload = JSON.parse(body)?.p;
        if (payload && typeof payload === "object" && !Array.isArray(payload) && !Object.hasOwn(payload, "evidence_source")) {
          files.delete("4341_event_menu_qualified_signals.sql");
        } else {
          need("event_menu_qualified_signals()");
        }
      } catch { /* Malformed requests retain the new prerequisite. */ }
    }
    // Only approval, an offer and taking a hold can first acquire seats.
    // Keep withdrawal and other existing actions available during rollout.
    if (path === "rpc/roam_admission_command" && typeof body === "string") {
      try {
        const action = JSON.parse(body)?.p_command?.action;
        if (["withdraw","end","pause","unpublish","revoke_cohost","move","open","start","enable_waitlist",
             "disable_waitlist","request","waitlist","accept_move","checkin","resize"].includes(action)) {
          files.delete("4348_trail_host_admission.sql");
        } else {
          need("trail_mixed_effect_permit()");
        }
      } catch { /* An unknown command still needs the admission guard. */ }
    }
    // Keep the previous owner's stop and recovery commands available.
    // A host approving a named party still needs current Trips access.
    if (files.has("4343_roam_trip_access.sql") && typeof body === "string") {
      try {
        const payload = JSON.parse(body);
        if ((path === "rpc/roam_admission_command" &&
               ["withdraw", "end", "unpublish", "pause", "revoke_cohost"].includes(payload?.p_command?.action))
          || (path === "rpc/roam_watch_trip_choice" && payload?.op === "clear")
          || (path === "rpc/roam_trip_action" && payload?.op === "revoke")
          || (path === "rpc/roam_coordinate" && ["undelegate", "fence", "reconcile"].includes(payload?.op))) {
          files.delete("4343_roam_trip_access.sql");
        }
      } catch { /* Keep the membership check on unknown input. */ }
    }
    // The previous owner already supports withdrawing authority and fencing
    // an operation. Never require a new dispatch migration to stop an effect.
    if ((path === "rpc/roam_coordinate" || path === "rpc/roam_trip_action") && typeof body === "string") {
      try {
        const action: unknown = JSON.parse(body)?.op;
        const unaffected = path === "rpc/roam_trip_action"
          ? ["read", "propose", "consent", "revoke"]
          : ["review", "proposal", "delegate", "undelegate", "reconcile", "fence"];
        if (typeof action === "string" && unaffected.includes(action)) {
          files.delete("4333_trail_dispatch_claim.sql");
          files.delete("4334_trail_dispatch_owner.sql");
          files.delete("4353_trail_mixed_native_payment_status_text.sql");
          files.delete("4368_trail_confirmed_generation.sql");
        }
        if (path === "rpc/roam_trip_action" && (action === "read" || action === "revoke")) {
          files.delete("4330_roam_trip_replacement_consent.sql");
          files.delete("4363_roam_dispatch_withdrawal.sql");
        }
        if (path === "rpc/roam_coordinate" && (action === "undelegate" || action === "fence" || action === "reconcile")) {
          files.delete("4363_roam_dispatch_withdrawal.sql");
        }
        if (path === "rpc/roam_coordinate" && (action === "undelegate" || action === "fence")) {
          files.delete("4330_roam_trip_replacement_consent.sql");
          files.delete("4309_roam_abandoned_execution.sql");
          files.delete("4323_roam_coordinator_expiry.sql");
        }
      } catch { /* Unrecognized payloads retain every prerequisite. */ }
    }
    return files;
  }
  need(path);
  // Embedded tables and computed fields can also be selected through an alias.
  const projection = url.searchParams.get("select") ?? "";
  for (const token of projection.matchAll(/\b([a-z_]\w*)\s*(?:![\w!]+)?\s*\(/gi)) need(token[1]!);
  if (/\bmessage_thread_members\b/.test(projection)) {
    for (const column of fields.get("message_thread_members") ?? []) {
      if (projection.includes(column)) need("message_thread_members." + column);
    }
  }
  const columns = fields.get(path);
  if (!columns) return files;
  const names = new Set<string>(url.searchParams.keys());
  for (const key of ["select", "order", "or", "and", "columns", "on_conflict"]) {
    for (const value of url.searchParams.getAll(key)) {
      for (const word of value.match(/[a-z_]\w*/gi) ?? []) names.add(word);
    }
  }
  if (typeof body === "string" && body) {
    const data = JSON.parse(body);
    for (const row of Array.isArray(data) ? data : [data]) {
      if (row && typeof row === "object") Object.keys(row).forEach(name => names.add(name));
    }
  }
  for (const column of columns) if (names.has(column)) need(path + "." + column);
  return files;
}

// Only local refusals can skip the SDK's 1+2+4 second read backoff. Never
// alter a response or retry instruction received from the actual service.
function unavailable(code: "SCHEMA_MISSING" | "SCHEMA_UNKNOWN") {
  const message = code === "SCHEMA_MISSING"
    ? "This feature is awaiting its database upgrade." : "Database readiness unavailable.";
  return Response.json({ code, message }, { status: 503, headers: { "Retry-After": "0" } });
}

// One bounded read of migration metadata per service client, coalesced across
// concurrent requests. No cached response bodies, users, grants or booking facts.
export function withV2SchemaCapability(base: string, send: typeof fetch): typeof fetch {
  const rest = new URL("rest/v1/", base.replace(/\/?$/, "/"));
  const prefixes = migrationContracts.map(([name]) => Number(name.slice(0, 4)));
  const first = Math.min(...prefixes);
  const end = Math.max(...prefixes) + 1;
  const ledger = new URL(`schema_migration_ledger?select=filename,checksum&and=(filename.gte.${first},filename.lt.${end})&limit=${end - first}`, rest);
  let expires = 0;
  let suppressRetriesUntil = 0;
  let pending: Promise<{ applied: Set<string>; bookmarkUncertain: boolean }> | undefined;
  const read = async (source: Headers) => {
    const headers = new Headers({ "Cache-Control": "no-store" });
    for (const key of ["apikey", "authorization"]) {
      const value = source.get(key);
      if (value) headers.set(key, value);
    }
    const result = await send(ledger, { headers, redirect: "error", signal: AbortSignal.timeout(3000) });
    if (!result.ok) throw Error("Unreadable migration ledger");
    const rows: unknown = await result.json();
    if (!Array.isArray(rows)) throw Error("Invalid migration ledger");
    // The ledger has one primary key per filename. Never use a matching
    // checksum to overrule a conflicting row in a malformed response.
    const applied = new Set<string>();
    const seen = new Set<string>();
    for (const row of rows) {
      const file = row?.filename;
      if (typeof file !== "string" || !expected.has(file)) continue;
      if (seen.has(file)) applied.delete(file);
      else if (row.checksum === expected.get(file)) applied.add(file);
      seen.add(file);
    }
    // Only a confirmed absence allows the old bookmark writes. A conflicting
    // receipt or a malformed response must never look like an older project.
    const bookmark = "4086_sync_discovery_osm_bookmark.sql";
    const receipts = rows.filter(row => row?.filename === bookmark);
    const bookmarkUncertain = result.status === 206 || rows.length >= end - first ||
      rows.some(row => typeof row?.filename !== "string" || !row.filename.trim()) ||
      receipts.length > 1 || (receipts.length === 1 && !applied.has(bookmark));
    return { applied, bookmarkUncertain };
  };
  return async (input, init) => {
    const request = input instanceof Request ? input : undefined;
    const url = new URL(request?.url ?? String(input));
    if (url.origin !== rest.origin || !url.pathname.startsWith(rest.pathname)) return send(input, init);
    const path = decodeURIComponent(url.pathname.slice(rest.pathname.length));
    const inspectBody = fields.has(path) || menuPublishers.has(path) || path === "rpc/roam_admission_command"
      || path === "rpc/roam_recovery_action" || path === "rpc/event_manage_rsvp"
      || path === "rpc/rab_quote_action" || path === "rpc/rab_owner_action"
      || path === "rpc/trail_claim_funded_fare"
      || path === "rpc/trip_kernel_execute" || path === "rpc/roam_coordinate" || path === "rpc/roam_trip_action";
    const body = init?.body ?? (request?.body && inspectBody ? await request.clone().text() : undefined);
    const files = required(url, path, body);
    if (files.size) {
      if (!pending || Date.now() >= expires) {
        const headers = new Headers(init?.headers ?? request?.headers);
        // Coalesce automatic PostgREST retries after a failed probe. The first
        // attempt of a new operation can always retry immediately.
        if (!pending && Date.now() < suppressRetriesUntil && Number(headers.get("x-retry-count")) > 0) {
          return unavailable("SCHEMA_UNKNOWN");
        }
        expires = Date.now() + 30_000;
        pending = read(headers);
      }
      const probe = pending;
      try {
        const { applied, bookmarkUncertain } = await probe;
        if (path === "rpc/sync_discovery_osm_bookmark" && bookmarkUncertain) return unavailable("SCHEMA_UNKNOWN");
        if ([...files].some(file => !applied.has(file))) return unavailable("SCHEMA_MISSING");
      } catch {
        if (pending === probe) {
          pending = undefined;
          suppressRetriesUntil = Date.now() + 2_000;
        }
        return unavailable("SCHEMA_UNKNOWN");
      }
    }
    return send(input, init);
  };
}

// Flag closures share operations. Keep the original narrow probes (especially
// the fee writer) independent of the additional v2 request checks.
const entityMentions = [
  "post_entity_mentions",
  "post_entity_mentions.end_char",
  "post_entity_mentions.event_id",
  "post_entity_mentions.place_id",
  "post_entity_mentions.post_id",
  "post_entity_mentions.start_char",
] as const;
const buddyQuoteColumns = [
  "rent_buddy_bookings.rab_accepted_version",
  "rent_buddy_bookings.rab_quote_retired",
  "rent_buddy_bookings.rab_quote_version",
  "rent_buddy_bookings.rab_starts_at",
] as const; const groupCallSeats = ["admit_group_call()", "call_participants.join_id", "call_participants.join_id_required", "end_empty_group_call()"] as const; /* the seats in the voice room of an event that ends (lib/calls/eventCallDeparture) */ const placeInUse = ["discovery_menu_visits.place_id", "event_menu_contexts.id", "event_menu_contexts.origin", "event_menu_source_terms.place_id"] as const; // asked before a post's place is deleted (lib/places/postPlace)
const dependencies: Record<string, readonly string[]> = {
  telegraph_idempotent_send_enabled: [
    "notification_dispatch_pending",
    "notification_dispatch_pending.claim_id",
    "notification_dispatch_pending.notification_id",
    "notification_dispatch_start()", "rent_buddy_bookings.rab_starts_at", "rent_buddy_bookings.rab_zone",
  ],
  trust_engine_enabled: [
    "forget_settled_identity_requests()",
    "identity_copies_unconfirmed",
    "identity_redaction_requests",
    "identity_redaction_requests.created_at",
    "identity_redaction_requests.nonce",
    "identity_redaction_requests.phase",
    "identity_redaction_requests.provider",
    "identity_redaction_requests.provider_mode",
    "identity_redaction_requests.reason",
    "identity_redaction_requests.reference",
    "identity_redaction_requests.sequence",
    "identity_redaction_requests.user_id",
  ],
  COMPASS_ENABLED: ["compass_commit_memory()", ...entityMentions],
  DISCOVERY_DIVERSITY_ENABLED: entityMentions,
  PORTAVA_PUBLISHER_BOOST_ENABLED: entityMentions,
  discovery_trend_rediscovery_retest_enabled: ["rank_events.first_visible_at"],
  find_your_circle_enabled: buddyQuoteColumns,
  media_neighborhood_only_mode_enabled: [...entityMentions, ...placeInUse],
  media_perspective_vantage_enabled: [...entityMentions, ...placeInUse],
  memory_public_feed_projection_enabled: ["memory_public_feed_scoped()"],
  push_notifications_enabled: ["notification_insert_unless_duplicate()", "push_retry_queue.claim_nonce", "auth_sessions_ended()", "notification_devices.auth_session_at", "notification_devices.auth_session_id"],
  stories_enabled: ["publish_story()"],
  safe_return_live_share_enabled: ["safe_return_start_live_share()"],
  safe_return_enabled: ["safe_return_start_live_share()", ...buddyQuoteColumns, "start_reviewed_safe_return()", "safe_return_pending_alerts", "safe_return_pending_alerts.attempt", "safe_return_pending_alerts.audience", "safe_return_pending_alerts.missed_at", "safe_return_pending_alerts.retry_at", "safe_return_pending_alerts.session_id"], safe_return_trusted_circle_alerts_enabled: ["safe_return_pending_alerts", "safe_return_pending_alerts.attempt", "safe_return_pending_alerts.audience", "safe_return_pending_alerts.missed_at", "safe_return_pending_alerts.retry_at", "safe_return_pending_alerts.session_id"],
  airport_mode_enabled: [
    "notification_devices.layover_return_reminders_capable",
    "event_menu_kernel_add()",
    "trip_invitation_response_once()",
  ],
  external_places_enabled: [
    "claim_native_trips_detail()",
  ],
  hidden_gems_enabled: [
    ...buddyQuoteColumns,
    "event_menu_kernel_add()",
    "trip_invitation_response_once()",
  ],
  layover_flight_connections_enabled: [
    "notification_devices.layover_return_reminders_capable",
    "event_menu_kernel_add()",
    "trip_invitation_response_once()",
  ],
  layover_plans_enabled: [
    "event_menu_kernel_add()",
    "trip_invitation_response_once()",
  ],
  telegraph_history_bound_enabled: ["message_thread_members.trip_return_from_at"],
  telegraph_link_previews_enabled: ["message_thread_members.trip_return_from_at"],
  telegraph_structured_schemas_enabled: ["message_thread_members.trip_return_from_at"],
  trip_flight_segments_enabled: [
    "event_menu_kernel_add()",
    "trip_invitation_response_once()",
  ],
  trip_kernel_enabled: [ ...placeInUse, ...entityMentions, ...groupCallSeats,
    "trip_apply_departure()",
    "event_menu_kernel_add()",
    "trip_invitation_response_once()",
    "event_menu_legacy_add()",
    "trip_cancel_reviewed_reservation()",
    "trip_confirm_reviewed_reservation()",
    "trip_continuity_view()",
    "trip_legacy_invitation_response()",
    "trip_open_return_invite()", "trail_fare_pending_payers()",
  ],
  rent_buddy_enabled: ["notification_dispatch_pending", "notification_dispatch_pending.claim_id", "notification_dispatch_pending.notification_id", "notification_dispatch_start()", // the safety alert's notice to administrators
    "rab_attach_booking_addons()", "rab_accept_team_role()", "rab_approach()", "rab_assignment_unavailable()", "rab_attest_payer_reservation()", "rab_device_meetup()", "rab_elect_replacement()", "rab_late_rescues", "rab_late_rescues.arrival_by", "rab_late_rescues.offer_id", "rab_late_rescues.outcome", "rab_owner_action()", "rab_owner_reserve()", "rab_owner_review()", "rab_prestart_wait()", "rab_publish_from_source()", "rab_publish_rescue_route()", "rab_reconcile_owner_operation()", "rab_report_delay()", "rab_rescue_inbox()", "rab_shorten_rescue()", "rab_withdraw_unsubmitted()",
    "rab_answer_open_request()",
    "rab_appointment_notices",
    "rab_appointment_notices.id",
    "rab_appointment_notices.lease",
    "rab_appointment_notices.processed_at",
    "rab_cash_search_queue()",
    "rab_claim_appointment_notices()",
    "rab_claim_rescue_finance()",
    "rab_claim_review_effects()",
    "rab_criteria_catalog",
    "rab_criteria_catalog.active",
    "rab_criteria_catalog.key",
    "rab_criteria_catalog.label",
    "rab_decide_booking_change()",
    "rab_raise_booking_change()",
    "rab_review_receipts()",
    "rab_review_right()",
    "rab_set_public_rating()", // 4472: the release of reviews rests on it inside the database; no request asks for its receipt
    "rab_decide_segment()",
    "rab_due_slot_watches()",
    "rab_experience_editions",
    "rab_experience_editions.buddy_id",
    "rab_experience_editions.content",
    "rab_experience_editions.edition",
    "rab_experience_editions.series",
    "rab_expire_late_rescues()",
    "rab_expire_service_plans()",
    "rab_inventory_batches",
    "rab_inventory_batches.expires_at",
    "rab_inventory_batches.issued_at",
    "rab_inventory_batches.source_version",
    "rab_inventory_batches.terms",
    "rab_inventory_batches.terms_digest",
    "rab_inventory_batches.viewer_id",
    "rab_inventory_requests",
    "rab_inventory_requests.meeting_label",
    "rab_inventory_requests.terms",
    "rab_inventory_requests.terms_digest",
    "rab_inventory_requests.viewer_id",
    "rab_inventory_requests.zone",
    "rab_late_rescue_view()",
    "rab_market_offer_terms()",
    "rab_notify_slot()",
    "rab_open_booking_chat()", "rab_open_gap()",
    "rab_pilot_enrollments",
    "rab_pilot_enrollments.arm",
    "rab_pilot_enrollments.id",
    "rab_pilot_enrollments.traveler",
    "rab_plan_accept()",
    "rab_plan_discard()",
    "rab_plan_outgoing_agree()",
    "rab_plan_view()",
    "rab_publish_rescue_signals()",
    "rab_purge_approach()",
    "rab_radar_claim()",
    "rab_radar_visible()",
    "rab_read_inventory()",
    "rab_read_party_fence()",
    "rab_recovery_snapshot()",
    "rab_release_due_reviews()",
    "rab_reopen_gap()",
    "rab_repair_trip_projection()",
    "rab_request_flexible_times()",
    "rab_review_effect_due()",
    "rab_review_effects_backlog()",
    "rab_review_segment_correction()",
    "rab_session_agenda()",
    "rab_settle_review_effect()",
    "rab_slot_watches",
    "rab_slot_watches.buddy_id",
    "rab_slot_watches.digest",
    "rab_slot_watches.id",
    "rab_slot_watches.notified_at",
    "rab_slot_watches.starts_at",
    "rab_slot_watches.viewer_id",
    "rab_studio_edit()",
    "rab_suggest_booking_changes()",
    "rab_watch_slot()",
    "rent_buddy_bookings.rab_agenda_revision",
    "rent_buddy_bookings.rab_assignment_ended_at",
    "rent_buddy_bookings.rab_generation", "rent_buddy_bookings.rab_meeting_label",
    "rent_buddy_bookings.rab_open_key",
    "rent_buddy_bookings.rab_quote_version", "rent_buddy_bookings.rab_request_id",
    "rent_buddy_bookings.rab_starts_at", "rent_buddy_bookings.rab_supersedes", "rent_buddy_bookings.rab_zone",
    "rent_buddy_offers.rab_gap_plan",
  ],
  trip_operational_projections_enabled: [
    "discovery_menu_visits.kind", "discovery_menu_visits.place_id", "event_menu_kernel_add()",
    "trip_cancel_reviewed_reservation()",
    "trip_invitation_response_once()",
  ],
};

export function v2Capabilities(...existing: CapabilityDefinition[]): Record<string, CapabilityDefinition> {
  const result: Record<string, CapabilityDefinition> = {};
  for (const [flag, objects] of Object.entries(dependencies)) {
    const base = existing.find(entry => entry.flag === flag);
    const tables: Record<string, TableRequirement> = { ...base?.requires.tables };
    const functions = [...(base?.requires.functions ?? [])];
    const files = new Set(base?.providedBy);
    for (const object of objects) {
      const [table, column] = object.split(".");
      const providers = byObject.get(object) ?? byObject.get(table!);
      if (!providers) throw Error("No v2 migration contract for " + object);
      providers.forEach(file => files.add(file));
      if (object.endsWith("()")) functions.push(object.slice(0, -2));
      else {
        const previous = tables[table!];
        const columns = [...(previous?.columns ?? [])];
        if (column) columns.push(column);
        tables[table!] = { ...previous, columns };
      }
    }
    result[flag] = {
      flag, providedBy: [...files], requires: { tables, functions },
      consumers: [...(base?.consumers ?? []), "lib/capability/v2SchemaCapability.ts"],
      note: "The service checks the target migration ledger for each affected request. " + (base?.note ?? ""),
    };
  }
  return result;
}
