/**
 * NotificationPrivacyGuard
 *
 * Sanitises notification titles and bodies before they are stored or delivered.
 *
 * Rules enforced:
 *   1. Strip exact GPS coordinates from title/body (lat/lng patterns).
 *   2. Replace private stay locations with a vague label.
 *   3. Block delivery to users whose membership was removed from a trip.
 *   4. Block location notices about a sender who is hidden by the invisible-mode rule (lib/invisibleMode.ts).
 *   5. Hide reporter identity in trust notifications.
 *   6. Exclude live-share coordinates from push previews.
 *   7. Block delivery of private plan location to pending (invited) users.
 */
import type { SupabaseClient } from "@supabase/supabase-js"; import { isEndedMembership } from "../../domain/trips/invariants/tripMembership.js";
import { logger as rootLogger } from "../../lib/logger.js"; import { withPrivateCopy } from "../../lib/locationPrivateCopy.js"; import { SERVER_LOCALES, SOURCE_LOCALE, tr, type ServerLocale } from "../../i18n/index.js"; import { noticeLocale } from "./noticeLanguage.js";

import { resolveInvisibleMode, type InvisibleModeInputs } from "../../lib/invisibleMode.js";

const logger = rootLogger.child({ service: "NotificationPrivacyGuard" });

// ── GPS coordinate stripper ───────────────────────────────────────────────────
// Matches common coordinate patterns: "12.3456, -78.9012" or "(lat: 12.34, lng: -78.90)"
const GPS_PATTERN = /[-+]?\d{1,3}\.\d{4,}[,\s]+[-+]?\d{1,3}\.\d{4,}/g;
const LAT_LNG_LABEL_PATTERN = /\b(lat(itude)?|lng|lon(gitude)?)\s*[:=]\s*[-+]?\d+\.\d+/gi;

export function stripGPSCoordinates(text: string, mark = '[location]'): string {
  return text
    .replace(GPS_PATTERN, mark)
    .replace(LAT_LNG_LABEL_PATTERN, mark);
}

// ── Context checked categories that need privacy rules ────────────────────────
const LOCATION_CATEGORIES = new Set(['location', 'safe_return']);
/** Notices that tell a person where another person is, made by the system and not sent by that person. */
const PRESENCE_EVENT_TYPES = new Set(['location.nearby_traveler']);
const TRUST_CATEGORIES = new Set(['trust']);

// ── Privacy context input ─────────────────────────────────────────────────────
export interface PrivacyContext {
  recipientId: string;
  senderId?: string;
  category: string;
  eventType: string;
  tripId?: string;
  isLiveShare?: boolean;
  isPushPreview?: boolean; /** The language `title` and `body` are written in, where the caller knows it. */ locale?: ServerLocale;
}

// ── Sanitised result ──────────────────────────────────────────────────────────
export interface SanitisedNotification {
  title: string;
  body: string;
  blocked: boolean;
  blockReason?: string;
  /** With `blocked`: the block is not a decision. A setting could not be read, so nothing may be sent NOW; a caller
   *  that can try again must not treat it as a final refusal (review of 7d0ab60e4, N20). */
  unreadable?: true;
  privacyLevel: 'standard' | 'sensitive' | 'ghost_hidden';
}

export class NotificationPrivacyGuard {
  constructor(private readonly db: SupabaseClient) {}

  /**
   * Sanitise a notification before delivery.
   * Returns { blocked: true } when the notification must be silently dropped.
   */
  async sanitise(
    title: string,
    body: string,
    ctx: PrivacyContext,
  ): Promise<SanitisedNotification> {
    // 1. Strip GPS from both fields regardless of category
    let safeTitle = stripGPSCoordinates(title, removedMark(ctx));
    let safeBody  = stripGPSCoordinates(body, removedMark(ctx));

    // 2. Suppress live-share exact coordinates in push previews
    if (ctx.isLiveShare && ctx.isPushPreview) {
      safeBody = await hiddenShareText(this.db, safeBody, ctx);
    }

    // 3. Trust notifications: hide reporter identity (apply to both title and body)
    if (TRUST_CATEGORIES.has(ctx.category)) {
      const sanitizeText = (text: string) => text
        .replace(/reported by [^.\n]+/gi, 'reported by a community member')
        .replace(/reporter\s*:[^\n]+/gi, 'reporter: [protected]');
      safeTitle = sanitizeText(safeTitle);
      safeBody  = sanitizeText(safeBody);
    }

    // 4. Ghost Mode: suppress location/status notifications about ghost users
    if (ctx.senderId && LOCATION_CATEGORIES.has(ctx.category)) {
      const ghost = await this.ghostModeOf(ctx.senderId, ctx.category, ctx.eventType);
      if (ghost !== 'visible') {
        logger.info('PrivacyGuard: blocked — sender is hidden');
        return { title: safeTitle, body: safeBody, blocked: true, blockReason: 'ghost_mode', privacyLevel: 'ghost_hidden', ...(ghost === 'unreadable' ? { unreadable: true as const } : {}) };
      }
    }

    // 5. Removed trip member: stop receiving trip/plan updates
    if (ctx.tripId && (ctx.category === 'trips' || ctx.category === 'plans')) {
      const member = await this.tripRoleOf(ctx.recipientId, ctx.tripId);
      if (member === 'unreadable' || member === null || member === 'removed') {
        logger.info('PrivacyGuard: blocked — recipient removed from trip');
        // N31: a failed read still blocks, and says that it is no decision (as for the Ghost Mode setting).
        return { title: safeTitle, body: safeBody, blocked: true, blockReason: 'removed_from_trip', privacyLevel: 'standard', ...(member === 'unreadable' ? { unreadable: true as const } : {}) };
      }
    }

    // 6. Pending (invited) users: block private plan location delivery
    if (ctx.tripId && ctx.category === 'plans' && ctx.eventType === 'plan.item_added') {
      const member = await this.tripRoleOf(ctx.recipientId, ctx.tripId);
      if (member === 'unreadable' || member === 'invited') {
        logger.info('PrivacyGuard: blocked — recipient is pending trip member');
        return { title: safeTitle, body: safeBody, blocked: true, blockReason: 'pending_member', privacyLevel: 'sensitive', ...(member === 'unreadable' ? { unreadable: true as const } : {}) };
      }
    }

    const privacyLevel: 'standard' | 'sensitive' | 'ghost_hidden' =
      LOCATION_CATEGORIES.has(ctx.category) ? 'sensitive' : 'standard';

    return { title: safeTitle, body: safeBody, blocked: false, privacyLevel };
  }

  /**
   * Every predicate in this guard answers "should this notification be
   * suppressed", and each one must return the SUPPRESSING value when it cannot
   * tell. supabase-js resolves on a database error rather than throwing, so
   * `data` is null both when the user has no preference row and when the table
   * could not be read -- and the second case used to mean "not ghost", sending
   * a location-bearing notification about someone who had deliberately hidden
   * their location, precisely while the database was unhealthy.
   *
   * A suppressed notification is recoverable; a leaked location is not.
   */
  private async ghostModeOf(userId: string, category: string, eventType: string): Promise<'hidden' | 'visible' | 'unreadable'> {
    try {
      const own = this.db
        .from('location_preferences')
        .select('location_mode, sharing_paused, discovery_visibility')
        .eq('user_id', userId)
        .maybeSingle();
      // The Compass copy only decides presence notices: a safety alert must not wait for that read.
      const { data, error } = await (category !== 'safe_return' && PRESENCE_EVENT_TYPES.has(eventType) ? withPrivateCopy(this.db, userId, own) : own);
      if (error) {
        logger.error('PrivacyGuard: ghost-mode read failed; treating as GHOST and suppressing');
        return 'unreadable';
      }
      // N34 (owner, 2026-12-22): the sender is hidden by the supported rule, lib/invisibleMode.ts (location off,
      // sharing paused, or discoverable to nobody). `location_mode = 'ghost'` was looked for here, a value the column
      // cannot hold, so this rule never applied to a stored choice. Safe Return notices are left as they were (only an
      // unreadable read holds them): whether a hidden sender's safety alert is held back is not decided, and a safety
      // exemption is not removed without a decision.
      if (category === 'safe_return') return 'visible';
      // Review N50: the rule is for notices that tell somebody where the sender is without the sender having sent
      // them (presence). A share the sender started themselves (a Safe Return live share, a location sent in a chat)
      // is the sender's own act towards a chosen person: it is not held back, as it was not before N34. Whether a
      // location sent in a chat by a hidden sender should be held is with the owner (N51).
      if (!PRESENCE_EVENT_TYPES.has(eventType)) return 'visible';
      return resolveInvisibleMode({ prefs: data as InvisibleModeInputs['prefs'], prefsError: null }).invisible ? 'hidden' : 'visible';
    } catch (err) {
      logger.error('PrivacyGuard: ghost-mode read threw; treating as GHOST and suppressing');
      return 'unreadable';
    }
  }

  /**
   * The recipient's role in the trip: the role, null when there is no row (removed or never a member), or
   * 'unreadable'. A failed read used to be indistinguishable from "no row" (removed) and from "invited"; both block,
   * as before, and the caller is now told which blocks are no decision (review of ec99d466e, N31).
   */
  private async tripRoleOf(userId: string, tripId: string): Promise<string | null | 'unreadable'> {
    try {
      const { data, error } = await this.db
        .from('trip_members')
        .select('role, status')
        .eq('user_id', userId)
        .eq('trip_id', tripId)
        .maybeSingle();
      if (error) {
        logger.error('PrivacyGuard: trip-member read failed; suppressing');
        return 'unreadable';
      }
      if (!data || isEndedMembership(data)) return null;
      return String((data as { role?: unknown }).role ?? '');
    } catch (err) {
      logger.error('PrivacyGuard: trip-member read threw; suppressing');
      return 'unreadable';
    }
  }
}

const removedMark = (ctx: PrivacyContext): string => tr(ctx.locale ?? SOURCE_LOCALE, 'safety.locationRemoved');

/**
 * The fixed text that stands for a live-share body on a lock screen, in the recipient's language. A stored notice
 * passes here again before it is pushed: it already has this text, and keeps it as it was written.
 */
async function hiddenShareText(db: SupabaseClient, body: string, ctx: PrivacyContext): Promise<string> {
  if (SERVER_LOCALES.some((locale) => tr(locale, 'safety.liveShareHidden') === body)) return body;
  return tr(ctx.locale ?? await noticeLocale(db, ctx.recipientId), 'safety.liveShareHidden');
}
