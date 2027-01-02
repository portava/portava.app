/**
 * personalDataExport — what "Download your data" gives a person, and how it is
 * read.
 *
 * ── WHY THIS EXISTS ─────────────────────────────────────────────────────────
 * The privacy policy (travel-buddy-standalone/server/templates/
 * privacy-policy.html, "Your rights") promises access and portability "in-app".
 * Until this file the only in-app export was Compass memory
 * (GET /api/compass/me/memory/export): a person could not take their own
 * posts, trips, follows or settings with them.
 *
 * ── THE RULES THIS FILE HOLDS ───────────────────────────────────────────────
 *   * OWN ROWS ONLY. Every section is read by a column that names the person
 *     (`owners`), or through a parent section that already did (`via`). There
 *     is no section read any other way.
 *   * ALL OR NOTHING. supabase-js resolves `{ data, error }`, it does not throw,
 *     so every read's `error` is checked and any failure fails the whole export.
 *     A file that silently lacks the posts table is worse than no file: the
 *     person would believe it complete. One case is not a failure: a section
 *     marked `awaitsMigration` whose table this database does not have yet. The
 *     app cannot write to it either, and the section says that it was not read.
 *   * NOTHING THAT IS NOT THEIRS TO TAKE. Staff identities and staff notes are
 *     left out (reports and appeals list their columns explicitly; other
 *     sections `omit` the staff column), and so is the device push token, which
 *     works as a credential for sending to that device. Each omission says why.
 *   * SAID, NOT IMPLIED. `notIncluded` names what the file does not hold, and
 *     a section that hit the row cap is marked `truncated`, which makes
 *     `complete` false.
 *
 * Tables are from the 2026-08-19 baseline or a later migration that the test
 * names; src/test/personalDataExport.test.ts checks each table, owner, order and
 * named column against it, that no later migration drops or renames one, and
 * that production has them all (or the section is marked `awaitsMigration`).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { isAbsentTableError } from "./absentTableError.js"; import { nameVisibilitySet } from "./publicIdentity.js";

export interface ExportSection {
  /** Key in the export's `data` object. */
  readonly key: string;
  /** What a person reads in the export's section list. */
  readonly label: string;
  readonly table: string;
  /** A row is the person's when ANY of these columns is their id. */
  readonly owners: readonly string[];
  /** Read through a parent section instead: rows whose `column` is one of the parent's ids. */
  readonly via?: { readonly section: string; readonly column: string };
  /** Only the rows whose `column` is one of `values`, for a table that holds other things of the person's as well. */
  readonly only?: { readonly column: string; readonly values: readonly string[] };
  /** Columns that order the person's rows uniquely, so paging neither skips nor repeats a row. */
  readonly orderBy: readonly string[];
  /** Explicit columns, for a table that also carries what is not the person's (staff notes). Default: every column. */
  readonly columns?: readonly string[];
  /** Columns removed from every row. */
  readonly omit?: readonly string[];
  readonly omitWhy?: string;
  /** Columns holding other people's ids, resolved to a handle in the export's `people`. */
  readonly people?: readonly string[];
  /** The migration that creates the table, while production does not have it. Without the mark one absent table fails every person's export. */
  readonly awaitsMigration?: string;
}

const STAFF = "who on the Rumazi team reviewed or changed it is not your data to take";

const SECTIONS: ExportSection[] = [
  // ── You ─────────────────────────────────────────────────────────────────
  { key: "profile", label: "Your profile", table: "profiles", owners: ["id"], orderBy: ["id"], omit: ["expo_push_token", "safety_flags_count"], omitWhy: "the push token can send notifications to your phone, and the safety-flag count is a moderation counter" },
  { key: "privacySettings", label: "Profile privacy settings", table: "profile_privacy_settings", owners: ["user_id"], orderBy: ["user_id"] },
  { key: "tagAndLocationSettings", label: "Tagging and location sharing settings", table: "user_privacy_settings", owners: ["user_id"], orderBy: ["id"] },
  { key: "messageSettings", label: "Who can message you", table: "user_message_settings", owners: ["user_id"], orderBy: ["user_id"] },
  { key: "notificationSettings", label: "Notification settings", table: "notification_preferences", owners: ["user_id"], orderBy: ["user_id"] },
  { key: "notificationCategorySettings", label: "Notification settings by category", table: "notification_category_preferences", owners: ["user_id"], orderBy: ["category"] },
  { key: "travelDocuments", label: "Passports you added", table: "traveler_passports", owners: ["user_id"], orderBy: ["id"] },
  { key: "emergencyContacts", label: "Your emergency contacts, as you entered them", table: "profile_emergency_contacts", owners: ["user_id"], orderBy: ["sort_order", "created_at", "id"] },

  // ── What you made ───────────────────────────────────────────────────────
  { key: "posts", label: "Your posts", table: "posts", owners: ["author_id"], orderBy: ["id"] },
  { key: "comments", label: "Your comments", table: "posts_comments", owners: ["user_id"], orderBy: ["id"] },
  { key: "reactions", label: "Your reactions to posts", table: "post_reactions", owners: ["user_id"], orderBy: ["id"] },
  { key: "likes", label: "Posts you liked", table: "posts_likes", owners: ["user_id"], orderBy: ["id"] },
  { key: "stories", label: "Your stories", table: "stories", owners: ["owner_id"], orderBy: ["id"] },
  { key: "highlights", label: "Your highlights", table: "highlights", owners: ["owner_id"], orderBy: ["id"] },
  { key: "memories", label: "Your memories", table: "memories", owners: ["owner_id"], orderBy: ["id"] },
  { key: "postcards", label: "Your passport postcards", table: "passport_postcards", owners: ["user_id"], orderBy: ["id"], omit: ["stamp_revoked_by"], omitWhy: STAFF },
  { key: "passportStamps", label: "Passport stamp records on your account, as stored", table: "passport_stamps", owners: ["user_id"], orderBy: ["id"] },
  { key: "earnedStamps", label: "Stamp records on your account, as stored (revoked ones included)", table: "user_stamps", owners: ["user_id"], orderBy: ["id"], omit: ["awarded_by_admin_id"], omitWhy: STAFF },
  { key: "hiddenGems", label: "Hidden gems you submitted", table: "hidden_gems", owners: ["submitted_by"], orderBy: ["id"], omit: ["guide_verified_by", "report_count"], omitWhy: "who verified it, and how many times other people reported it, is not your data to take" },

  // ── People ──────────────────────────────────────────────────────────────
  { key: "following", label: "People you follow", table: "user_follows", owners: ["follower_id"], orderBy: ["following_id"], people: ["following_id"] },
  { key: "followers", label: "People who follow you", table: "user_follows", owners: ["following_id"], orderBy: ["follower_id"], people: ["follower_id"] },
  { key: "friendRequestsSent", label: "Friend requests you sent", table: "friend_requests", owners: ["requester_id"], orderBy: ["id"], people: ["recipient_id"] },
  { key: "friendRequestsReceived", label: "Friend requests you received", table: "friend_requests", owners: ["recipient_id"], orderBy: ["id"], people: ["requester_id"] },
  { key: "friends", label: "Your friends", table: "user_friendships", owners: ["user_a", "user_b"], orderBy: ["user_a", "user_b"], people: ["user_a", "user_b"] },
  { key: "savedPeople", label: "People you saved", table: "user_saves", owners: ["saver_id"], orderBy: ["id"], people: ["saved_id"] },
  { key: "blocked", label: "Accounts you blocked", table: "blocks", owners: ["blocker_id"], orderBy: ["id"], people: ["blocked_id"] },
  { key: "muted", label: "Accounts you muted", table: "user_mutes", owners: ["muter_id"], orderBy: ["id"], people: ["muted_id"] },
  { key: "restricted", label: "Accounts you restricted", table: "user_restrictions", owners: ["restrictor_id"], orderBy: ["id"], people: ["restricted_id"] },

  // ── Saved ───────────────────────────────────────────────────────────────
  { key: "collections", label: "Your collections", table: "collections", owners: ["owner_id"], orderBy: ["id"] },
  { key: "collectionItems", label: "What is in your collections", table: "collection_items", owners: [], via: { section: "collections", column: "collection_id" }, orderBy: ["id"] },
  { key: "savedPosts", label: "Posts you saved", table: "post_saves", owners: ["user_id"], orderBy: ["id"] },
  { key: "savedPlaces", label: "Places you saved", table: "saved_places", owners: ["user_id"], orderBy: ["id"] },
  { key: "wishlist", label: "Your wishlist", table: "wishlist_places", owners: ["user_id"], orderBy: ["id"] },

  // ── Trips and events ────────────────────────────────────────────────────
  { key: "trips", label: "Trips you own", table: "trips", owners: ["owner_id"], orderBy: ["id"] },
  { key: "tripMemberships", label: "Trips you are a member of", table: "trip_members", owners: ["user_id"], orderBy: ["trip_id"] },
  { key: "tripPlanItems", label: "Plan items you added to trips", table: "trip_plan_items", owners: ["creator_id"], orderBy: ["id"] },
  { key: "eventsHosted", label: "Events you host", table: "events", owners: ["host_id"], orderBy: ["id"] },
  { key: "eventRsvps", label: "Your event RSVPs", table: "event_rsvps", owners: ["user_id"], orderBy: ["event_id"] },

  // The optional private feedback table is introduced by migration4017.
  { key: "coordinationFeedback", label: "Your private coordination feedback", table: "telegraph_outcome_feedback", owners: ["user_id"], orderBy: ["plan_id"], columns: ["plan_id", "response", "created_at", "updated_at", "expires_at"] },

  // ── Safety ──────────────────────────────────────────────────────────────
  // Every table that holds a report a person filed is here (test X12). Each lists its
  // columns: what the person sent, and its status. An id the server worked out (who wrote the reported
  // post, which place a post had) is not something the person sent, so it is left out and nobody reported
  // is resolved into `people`.
  { key: "safetyReportsFiled", label: "Reports you filed with the report form, about a person, post, story, highlight, memory, shared moment, comment, message, event, review, Buddy listing, photo, video or place", table: "moderation_reports", owners: ["reporter_id"], orderBy: ["id"], columns: ["id", "subject_type", "subject_id", "category", "details", "image_url", "thread_id", "status", "created_at", "resolved_at"], omitWhy: "whose account the reported content belongs to and what the moderator wrote are left out, and " + STAFF },
  { key: "reportsFiled", label: "Reports you filed elsewhere in the app, such as from a chat, a profile menu or a review", table: "reports", owners: ["reporter_id"], orderBy: ["id"], columns: ["id", "target_type", "target_id", "reason_code", "reason_detail", "notes", "context_type", "context_id", "status", "created_at", "updated_at"], omitWhy: "the moderator's notes and triage severity are left out, and " + STAFF },
  { key: "eventReportsFiled", label: "Reports you filed about an event, or about someone at it", table: "event_reports", owners: ["reporter_id"], orderBy: ["id"], columns: ["id", "event_id", "report_type", "target_user_id", "reason", "notes", "status", "created_at"] },
  { key: "hiddenGemReportsFiled", label: "Reports you filed about a hidden gem", table: "hidden_gem_reports", owners: ["reporter_id"], orderBy: ["id"], columns: ["id", "gem_id", "reason", "notes", "status", "created_at"] },
  { key: "highlightReportsFiled", label: "Reports you filed about a highlight in an older version of the app", table: "highlight_reports", owners: ["reporter_id"], orderBy: ["id"], columns: ["id", "highlight_id", "reason", "created_at"] },
  { key: "hashtagReportsFiled", label: "Reports you filed about a hashtag", table: "hashtag_reports", owners: ["reporter_id"], orderBy: ["id"], columns: ["id", "hashtag_id", "reason", "created_at"] },
  { key: "communityPlaceReportsFiled", label: "Reports you filed about a place added by the community", table: "discovery_place_reports", owners: ["reporter_id"], orderBy: ["id"], columns: ["id", "place_id", "reason", "notes", "created_at"] },
  { key: "placePhotoReportsFiled", label: "Reports you filed that a photo does not show its place", table: "place_image_reports", owners: ["reported_by"], orderBy: ["id"], columns: ["id", "place_id", "image_url", "report_reason", "status", "created_at"], omitWhy: "how the report changed the photo's score is left out, and " + STAFF },
  { key: "wrongPlaceReportsFiled", label: "Reports you filed that a post shows the wrong place", table: "place_mismatch_reports", owners: ["reporter_id"], orderBy: ["id"], columns: ["id", "post_id", "reason", "status", "created_at"], omitWhy: "which place the post had and what was decided about it are left out, and " + STAFF },
  { key: "messageReportsFiled", label: "Older reports you filed about a message", table: "message_reports", owners: ["reporter_id"], orderBy: ["id"], columns: ["id", "message_id", "reason", "created_at"] },
  { key: "conversationReportsFiled", label: "Older reports you filed about a conversation", table: "thread_reports", owners: ["reporter_id"], orderBy: ["id"], columns: ["id", "thread_id", "reason", "created_at"] },
  // Confidential: only the one who filed it reads it here, and never support's own notes. The app also opens
  // a refund request in the traveller's name (services/payments/bookingPayments/refundRequests.ts).
  // Oldest first, not by the random id: test/db/rentBuddySafetyExitParity.db.test.ts compares this file.
  { key: "buddyBookingReportsFiled", label: "Reports and refund requests you filed about a Rent-a-Buddy booking; one that begins with \"Added by\" was opened for you when a booking was cancelled", table: "rent_buddy_support_reports", owners: ["reporter_id"], orderBy: ["created_at", "id"], columns: ["id", "booking_id", "category", "details", "status", "created_at", "resolved_at"], omitWhy: "what support wrote about it is left out, and " + STAFF },
  // The app files a no-show as a safety check-in; POST /report-no-show files it as a safety alert.
  { key: "buddySafetyCheckins", label: "Safety check-ins you made on a Rent-a-Buddy booking, with your words in `response`; a no-show you reported reads `could_not_find` or `no_show`", table: "rent_buddy_safety_checkins", owners: ["user_id"], orderBy: ["created_at", "id"], columns: ["id", "booking_id", "checkin_type", "response", "created_at"] },
  // What GET /rent-a-buddy/bookings/:bookingId/safety-events gives a person: every alert in their own name, never
  // one that names them as its subject, and never `venue_scam_complaint`. The server writes that one, and its
  // presence alone says that others complained too (ADMIN_ONLY_SAFETY_EVENT, routes/rentABuddySpec.ts). The types
  // are listed, so that a new one is not given out before somebody decided that.
  { key: "buddySafetyAlerts", label: "Rent-a-Buddy safety alerts in your name, with your words in `metadata` beside what the app noted about the booking; a no-show you reported can be here too", table: "rent_buddy_safety_events", owners: ["actor_user_id"], only: { column: "event_type", values: ["emergency_phrase_triggered", "feel_unsafe", "comfort_check_distress", "end_early", "harassment_reported", "nightlife_unsafe_end", "private_meetup_violation", "abandoned_booking", "no_show", "unapproved_extra_guest", "off_app_payment_attempt", "route_change_unapproved"] }, orderBy: ["created_at", "id"], columns: ["id", "booking_id", "event_type", "event_status", "metadata", "created_at"], omitWhy: "whom an alert was attributed to, what the safety team wrote, and notices that the app writes for the safety team alone are left out" },
  // Never the other person's: its reason can be an allegation (partyDisputeReason, routes/rentABuddy.ts).
  // `resolution_note` is written for both people to read.
  { key: "disputesRaised", label: "Disputes raised in your name on a Rent-a-Buddy booking; a no-show you reported becomes one when it is not settled in time", table: "rent_buddy_disputes", owners: ["raised_by"], orderBy: ["created_at", "id"], columns: ["id", "booking_id", "reason", "status", "resolution_note", "resolved_at", "created_at"] },
  { key: "cashAmountsReported", label: "Cash amounts you reported on a Rent-a-Buddy booking, every version of them, in the smallest unit of the currency (cents)", table: "rab_cash_reports", owners: ["actor"], orderBy: ["created_at", "booking_id", "transfer_id", "revision"], columns: ["booking_id", "transfer_id", "revision", "amount_minor", "currency", "direction", "created_at"], omitWhy: "what the other person on the booking reported is not your data to take", awaitsMigration: "4211_rab_segment_settlement.sql" },
  { key: "introductionReportsFiled", label: "Reports of unwanted contact you filed after a Rent-a-Buddy introduction", table: "rab_intro_contact_reports", owners: ["reporter"], orderBy: ["intro"], columns: ["intro", "recorded_at"], awaitsMigration: "4229_rab_pilot_outcomes.sql" },
  { key: "trailReportsFiled", label: "Reports you filed about a Trail", table: "trail_reports", owners: ["reported_by"], orderBy: ["id"], columns: ["id", "trail_id", "content_trail_id", "reason", "created_at"], omitWhy: "what was decided about the Trail is left out; the app does not tell that to anyone who reports one" },
  // The three tables beside a session are read through it, as the app does. An event's `metadata` is the server's own
  // note (a database error, a trip host's id, how many could not be told), and whether one contact was reached can
  // show that person's settings: the app tells neither (routes/safeReturn.ts), and the events say what was sent.
  { key: "safeReturnSessions", label: "Your Safe Return sessions, with the note you left in `emergency_note`", table: "safe_return_sessions", owners: ["user_id"], orderBy: ["created_at", "id"] },
  { key: "safeReturnContacts", label: "Whom you chose to be told in each Safe Return session", table: "safe_return_contacts", owners: [], via: { section: "safeReturnSessions", column: "session_id" }, orderBy: ["created_at", "id"], columns: ["id", "session_id", "contact_user_id", "contact_name", "contact_phone", "contact_email", "contact_method", "can_receive_live_location", "created_at"], omitWhy: "whether and when each of them was reached is left out", people: ["contact_user_id"] },
  { key: "safeReturnEvents", label: "What happened in each Safe Return session, such as a start, a missed check-in or an alert", table: "safe_return_events", owners: [], via: { section: "safeReturnSessions", column: "session_id" }, orderBy: ["created_at", "id"], columns: ["id", "session_id", "event_type", "created_at"], omitWhy: "the server's technical notes on each event are left out" },
  { key: "safeReturnShares", label: "With whom you shared your live location in a Safe Return session, and when", table: "safe_return_live_shares", owners: [], via: { section: "safeReturnSessions", column: "session_id" }, orderBy: ["created_at", "id"], columns: ["id", "session_id", "recipient_user_id", "recipient_contact_id", "status", "started_at", "expires_at", "stopped_at", "created_at"], omitWhy: "where you were is part of your location history, which is not in this file", people: ["recipient_user_id"] },
  { key: "appeals", label: "Your appeals", table: "appeals", owners: ["appellant_id"], orderBy: ["id"], columns: ["id", "target_type", "target_id", "reason", "evidence_url", "state", "resolution_note", "created_at", "updated_at"], omitWhy: STAFF },
];

export const EXPORT_SECTIONS: readonly ExportSection[] = Object.freeze(SECTIONS.map((s) => Object.freeze(s)));

/** Said in the file, so nobody takes the file for more than it is. */
export const NOT_INCLUDED: readonly string[] = Object.freeze([
  "Messages. Your conversations are not in this file yet, and neither are the chats of your Rent-a-Buddy bookings; ask for them through the privacy contact in the privacy policy.",
  "Photo and video files. Posts, stories, highlights and postcards list their media by link; the files themselves are not inside this download. A photo you sent with a report is listed the same way, by its web address or its storage name: the first in the report's `image_url`, later ones on lines of its `details` that begin with \"Photo: \".",
  "What Compass has learned about you. Download that from Compass memory in the app; it is a separate export.",
  "Location history, also where you were during a Safe Return, safety check-ins outside Rent-a-Buddy, Rent-a-Buddy bookings and payments, disputes that the other person on a booking raised, Trail requests, offers and fares, Roam plans and applications, trip invites, your notifications, and any other record not listed in `sections`. Ask for them through the privacy contact in the privacy policy.",
  "Technical receipts that stop a story from being shared twice. They hold an upload's name, a fingerprint of the request and the story's id, and are deleted with your account.",
  "Other people's data, staff notes, and who on the Rumazi team handled a report or appeal.",
]);

export const EXPORT_FORMAT = "portava.personal-data-export";
export const EXPORT_VERSION = 1;
/** PostgREST answers at most this many rows per request (Supabase's default max-rows). */
export const PAGE_SIZE = 1000;
/** Rows per section before the export says `truncated` rather than keep reading. */
export const MAX_ROWS_PER_SECTION = 50_000;
const IN_CHUNK = 200;
const CONCURRENCY = 4;

type Row = Record<string, unknown>;

export interface SectionSummary { key: string; label: string; rows: number; truncated: boolean; omitted?: string }

export interface PersonalDataExport {
  format: typeof EXPORT_FORMAT;
  version: typeof EXPORT_VERSION;
  generatedAt: string;
  userId: string;
  /** False only when a section hit MAX_ROWS_PER_SECTION; a failed read never yields an export at all. */
  complete: boolean;
  sections: SectionSummary[];
  data: Record<string, Row[]>;
  /** The handle and name of every other person a section names by id. */
  people: Record<string, { handle: string | null; name: string | null }>;
  notIncluded: readonly string[];
}

export class ExportReadError extends Error {
  constructor(readonly section: string, readonly cause: unknown) {
    super(`personal data export: the ${section} read failed`);
  }
}

/** Said in the summary of a section whose table is not there yet. */
const NOT_READ = "this part of the app was not ready when this file was made, so nothing was read from it";

/**
 * Is the table not there yet? Asked only of a section marked `awaitsMigration`. SCHEMA_MISSING is the service
 * client's own answer for a migration this database has not had (capability/v2SchemaCapability.ts).
 * SCHEMA_UNKNOWN, and every other error, is a read that failed.
 */
const isNotThereYet = (error: unknown) =>
  isAbsentTableError(error) || (error as { code?: unknown } | null)?.code === "SCHEMA_MISSING";

/**
 * Every page of one filtered read. `filter` adds the person-scoping clause
 * (`.eq(owner, id)` or `.in(column, parentIds)`); nothing is read without one.
 */
async function readAll(
  sc: SupabaseClient,
  s: ExportSection,
  filter: (q: any) => any,
): Promise<{ rows: Row[]; truncated: boolean; notRead?: boolean }> {
  const select = s.columns ? s.columns.join(", ") : "*";
  const rows: Row[] = [];
  for (let from = 0; from < MAX_ROWS_PER_SECTION; from += PAGE_SIZE) {
    let q = filter(sc.from(s.table).select(select));
    if (s.only) q = q.in(s.only.column, [...s.only.values]);
    for (const c of s.orderBy) q = q.order(c, { ascending: true });
    const { data, error } = await q.range(from, from + PAGE_SIZE - 1);
    if (error && s.awaitsMigration && isNotThereYet(error)) return { rows: [], truncated: false, notRead: true };
    if (error) throw new ExportReadError(s.key, error);
    const page = (data ?? []) as Row[];
    rows.push(...page);
    if (page.length < PAGE_SIZE) return { rows, truncated: false };
  }
  return { rows, truncated: true };
}

function strip(rows: Row[], omit: readonly string[] | undefined): Row[] {
  if (!omit || omit.length === 0) return rows;
  return rows.map((r) => {
    const out: Row = { ...r };
    for (const c of omit) delete out[c];
    return out;
  });
}

async function readSection(
  sc: SupabaseClient,
  s: ExportSection,
  userId: string,
  done: Map<string, Row[]>,
): Promise<{ rows: Row[]; truncated: boolean; notRead?: boolean }> {
  if (s.via) {
    const parentIds = (done.get(s.via.section) ?? []).map((r) => r.id).filter((v): v is string => typeof v === "string");
    const rows: Row[] = [];
    let truncated = false;
    for (let i = 0; i < parentIds.length; i += IN_CHUNK) {
      const chunk = parentIds.slice(i, i + IN_CHUNK);
      const r = await readAll(sc, s, (q) => q.in(s.via!.column, chunk));
      rows.push(...r.rows);
      truncated ||= r.truncated;
    }
    return { rows, truncated };
  }
  const rows: Row[] = [];
  const seen = new Set<string>();
  let truncated = false;
  for (const owner of s.owners) {
    const r = await readAll(sc, s, (q) => q.eq(owner, userId));
    if (r.notRead) return r;
    truncated ||= r.truncated;
    for (const row of r.rows) {
      // A row can name the person in two owner columns only in a malformed
      // table; key on the ordering columns so it is listed once either way.
      const k = s.orderBy.map((c) => String(row[c])).join("\u0000");
      if (seen.has(k)) continue;
      seen.add(k);
      rows.push(row);
    }
  }
  return { rows, truncated };
}

async function resolvePeople(sc: SupabaseClient, ids: string[]): Promise<PersonalDataExport["people"]> {
  const people: PersonalDataExport["people"] = {};
  for (let i = 0; i < ids.length; i += IN_CHUNK) {
    const chunk = ids.slice(i, i + IN_CHUNK);
    const { data, error } = await sc.from("profiles").select("id, handle, name").in("id", chunk);
    if (error) throw new ExportReadError("people", error); const named = await nameVisibilitySet(sc, chunk); // a file is no way around "Show my real name"
    for (const p of (data ?? []) as Array<{ id: string; handle: string | null; name: string | null }>) {
      people[p.id] = { handle: p.handle ?? null, name: named.has(p.id) ? p.name ?? null : null };
    }
  }
  return people;
}

/**
 * Build the person's export, or throw ExportReadError naming the first section
 * whose read failed. There is no partial result.
 */
export async function buildPersonalDataExport(
  sc: SupabaseClient,
  userId: string,
  now: () => Date = () => new Date(),
): Promise<PersonalDataExport> {
  const done = new Map<string, Row[]>();
  const truncatedKeys = new Set<string>();
  const notReadKeys = new Set<string>();

  // Parents first (a `via` section needs its parent's ids), a few at a time.
  const direct = EXPORT_SECTIONS.filter((s) => !s.via);
  const derived = EXPORT_SECTIONS.filter((s) => s.via);
  for (const batch of [direct, derived]) {
    for (let i = 0; i < batch.length; i += CONCURRENCY) {
      await Promise.all(batch.slice(i, i + CONCURRENCY).map(async (s) => {
        const r = await readSection(sc, s, userId, done);
        done.set(s.key, r.rows);
        if (r.truncated) truncatedKeys.add(s.key);
        if (r.notRead) notReadKeys.add(s.key);
      }));
    }
  }

  const otherIds = new Set<string>();
  for (const s of EXPORT_SECTIONS) {
    for (const c of s.people ?? []) {
      for (const row of done.get(s.key) ?? []) {
        const v = row[c];
        if (typeof v === "string" && v !== userId) otherIds.add(v);
      }
    }
  }
  const people = await resolvePeople(sc, [...otherIds].sort());

  const data: Record<string, Row[]> = {};
  const sections: SectionSummary[] = [];
  for (const s of EXPORT_SECTIONS) {
    data[s.key] = strip(done.get(s.key) ?? [], s.omit);
    const omitted = notReadKeys.has(s.key) ? NOT_READ : s.omitWhy;
    sections.push({
      key: s.key, label: s.label, rows: data[s.key].length, truncated: truncatedKeys.has(s.key),
      ...(omitted ? { omitted } : {}),
    });
  }

  return {
    format: EXPORT_FORMAT,
    version: EXPORT_VERSION,
    generatedAt: now().toISOString(),
    userId,
    complete: truncatedKeys.size === 0,
    sections,
    data,
    people,
    notIncluded: NOT_INCLUDED,
  };
}
