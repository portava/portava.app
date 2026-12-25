/**
 * NotificationService
 *
 * Core CRUD for the notifications pipeline:
 *   create → privacy guard → dedup → preference check → persist
 *   list   → paginated, filterable
 *   markRead (single + all)
 *   dismiss
 *   expire  → cleanup job integration
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { isPostgrestBackedClient } from "../../lib/supabase.js";
import { retryClassFor } from "../../lib/push.js"; import { noticeSwitch } from "../../lib/compassNoticeSwitches.js";
import { PushRetryQueue, holdPushClaim } from "../../lib/pushRetryQueue.js";
import { logger as rootLogger } from "../../lib/logger.js";
import { NotificationPrivacyGuard, type PrivacyContext } from "./NotificationPrivacyGuard.js";
import { NotificationPreferenceService } from "./NotificationPreferenceService.js";
import { NotificationDeduplicationService, isCausalEventId, type NotificationLedgerFence } from "./NotificationDeduplicationService.js";
import { renderTemplate, getTemplate, type NotificationCategory, type NotificationChannel, type NotificationPriority } from "./NotificationTemplateService.js"; import { SOURCE_LOCALE, type ServerLocale } from "../../i18n/index.js"; import { noticeLocale, textIn, type LocalText } from "./noticeLanguage.js";

const logger = rootLogger.child({ service: "NotificationService" });

export interface CreateNotificationInput {
  /** Internal producer identity only. Never copy from a public request; existing PK makes concurrent inserts atomic. */
  idempotentId?: string;
  /**
   * The producer will hand the stored row to NotificationRouter at once. For a safety notice the
   * push claim is then stored BEFORE the notice, so a process that dies between storing and
   * routing leaves a claim the retry worker carries out. Never set it for a notice that is
   * stored and deliberately not routed: the worker would push it two minutes later.
   * `createDetailed(…, 'send')` implies it.
   */
  claimPush?: boolean;
  userId: string;
  eventType: string;
  params?: Record<string, LocalText>; /** The language of `userId`, from a producer that read it for several people at once (noticeLocales). Without it, it is looked up here. */ locale?: ServerLocale;
  // overrides from template defaults:
  title?: LocalText;
  body?: LocalText;
  category?: NotificationCategory;
  priority?: NotificationPriority;
  channels?: string[];
  actionUrl?: string;
  imageUrl?: string;
  sourceType?: string;
  sourceId?: string;
  actorId?: string;
  metadata?: Record<string, unknown>;
  expiresAt?: string;
  // privacy context extras:
  tripId?: string;
  senderId?: string;
  isLiveShare?: boolean; /** OD-1012-LAY-1: an ESSENTIAL warning (a layover "leave now"). Only an exact duplicate in the ledger suppresses it — an UNREADABLE ledger does not. */ essential?: boolean;
  /** OD-1012-LAY-1 (V-L99 D1): rows written before this instant are not duplicates of this one (NotificationDeduplicationService rule 4). */
  dedupNotBefore?: string | 'unknown'; /** census-telegraph T397: the underlying event (NotificationDeduplicationService.causalEventIdOf). Persisted as metadata.causal_event_id; a second notification about the same event, in any category, is a duplicate. */ causalEventId?: string;
}

/** Why `create` wrote nothing — `createDetailed` says which, `create` keeps answering null. */
export type NotificationCreateRefusal = 'missing_fields' | 'duplicate' | 'privacy_blocked' | 'privacy_unreadable' | 'insert_failed' | /** the person switched this kind of Compass notice off */ 'switched_off';

export interface NotificationRow {
  id: string;
  userId: string;
  category: string;
  eventType: string;
  priority: string;
  title: string;
  body: string;
  actionUrl: string | null;
  imageUrl: string | null;
  sourceType: string | null;
  sourceId: string | null;
  actorId: string | null;
  metadata: Record<string, unknown>;
  privacyLevel: string;
  readAt: string | null;
  dismissedAt: string | null;
  expiresAt: string | null;
  createdAt: string;
}

export interface ListNotificationsOptions {
  userId: string;
  category?: string;
  priority?: string;
  unreadOnly?: boolean;
  limit?: number;
  offset?: number;
  before?: { createdAt: string; id: string } | null;
  since?: string;
}

export function rowToDto(r: any): NotificationRow {
  return {
    id:           r.id,
    userId:       r.user_id,
    category:     r.category,
    eventType:    r.event_type,
    priority:     r.priority,
    title:        r.title,
    body:         r.body,
    actionUrl:    r.action_url ?? null,
    imageUrl:     r.image_url ?? null,
    sourceType:   r.source_type ?? null,
    sourceId:     r.source_id ?? null,
    actorId:      r.actor_id ?? null,
    metadata:     r.metadata ?? {},
    privacyLevel: r.privacy_level ?? 'standard',
    readAt:       r.read_at ?? null,
    dismissedAt:  r.dismissed_at ?? null,
    expiresAt:    r.expires_at ?? null,
    createdAt:    r.created_at,
  };
}

export class NotificationService {
  private readonly guard: NotificationPrivacyGuard;
  private readonly prefService: NotificationPreferenceService;
  private readonly dedup: NotificationDeduplicationService;

  constructor(private readonly db: SupabaseClient) {
    this.guard = new NotificationPrivacyGuard(db);
    this.prefService = new NotificationPreferenceService(db);
    this.dedup = new NotificationDeduplicationService(db);
  }

  /**
   * Create a notification through the full pipeline:
   * template render → privacy guard → dedup → preference check → persist.
   * Returns the created row or null if blocked/deduped.
   */
  async create(input: CreateNotificationInput): Promise<NotificationRow | null> {
    return (await this.createDetailed(input)).row;
  }

  /**
   * `create`, saying WHY nothing was written. A caller that reports the outcome
   * (the layover return warning) must not call an insert failure a duplicate:
   * one is "already sent", the other is "lost".
   */
  async createDetailed(input: CreateNotificationInput, mode: 'store' | 'send' = 'store'): Promise<{ row: NotificationRow; refusal: null; dispatchQueued?: true } | { row: null; refusal: NotificationCreateRefusal }> {
    // 1. Render template or use override values. In English first: whether there are words at all does not depend on the language.
    let title    = textIn(SOURCE_LOCALE, input.title ?? '');
    let body     = textIn(SOURCE_LOCALE, input.body ?? '');
    let category = input.category;
    let priority = input.priority;
    let channels = input.channels;
    let actionUrl = input.actionUrl;

    if (input.eventType) {
      const rendered = renderTemplate(input.eventType, paramsIn(SOURCE_LOCALE, input.params));
      if (rendered) {
        if (!title)    title    = rendered.title;
        if (!body)     body     = rendered.body;
        if (!category) category = rendered.category;
        if (!priority) priority = rendered.priority;
        if (!channels) channels = rendered.channels as string[];
        if (!actionUrl) actionUrl = rendered.actionUrl;
      }
    }

    if (!title || !body || !category) {
      logger.warn('NotificationService.create: missing title/body/category');
      return { row: null, refusal: 'missing_fields' };
    }
    const allowed = await noticeSwitch(this.db, input.userId, input.eventType); if (allowed !== 'allowed') return { row: null, refusal: allowed === 'off' ? 'switched_off' : 'privacy_unreadable' }; // the five switches of the Compass Preferences page; other notices are not asked about
    // 2. Deduplication check, with the reader's language beside it: the notice does not wait for one after the other.
    const language = input.locale ?? noticeLocale(this.db, input.userId); const dedupResult = await this.dedup.check({
      userId:     input.userId,
      category,
      eventType:  input.eventType,
      sourceType: input.sourceType,
      sourceId:   input.sourceId, ...(input.essential === true ? { essential: true } : {}),
      ...(input.dedupNotBefore !== undefined ? { notBefore: input.dedupNotBefore } : {}), ...(input.causalEventId !== undefined ? { causalEventId: input.causalEventId } : {}), // T397
    });
    if (dedupResult.isDuplicate) {
      logger.debug('NotificationService: deduped');
      return { row: null, refusal: 'duplicate' };
    }
    const locale = await language; if (locale !== SOURCE_LOCALE) ({ title, body } = wordsIn(locale, input));
    // 3. Privacy guard
    //
    // ── isPushPreview MUST ASK THE ORACLE THE ROUTER ASKS ────────────────────
    // This used to be `channels?.includes('push')`, i.e. the channel list the
    // CALLER passed (or the template default when the caller passed none).
    // NotificationRouter does not read that list at all: it re-derives delivery
    // channels from TEMPLATES and falls back to ['in_app','push'] when the
    // eventType has no template. So the two disagreed in exactly the case that
    // matters:
    //
    //   eventType with no template  -> renderTemplate() returns null
    //                               -> `channels` stays undefined
    //                               -> isPushPreview === undefined (falsy)
    //                               -> rule 2 of the guard never fires, the
    //                                  live-share body is stored verbatim…
    //                               -> …and the router pushes it, because its
    //                                  own fallback for an unknown template IS
    //                                  ['in_app','push'].
    //
    // A caller passing an explicit `channels: ['in_app']` produced the same
    // leak for a templated push event. `input.channels` does NOT restrict
    // delivery — nothing downstream reads it — so it may only ever WIDEN the
    // push-preview assumption, never narrow it.
    const deliveryChannels: string[] =
      (getTemplate(input.eventType)?.defaultChannels as string[] | undefined) ?? ['in_app', 'push'];
    const isPushPreview = deliveryChannels.includes('push') || (channels ?? []).includes('push');

    const privacyCtx: PrivacyContext = {
      recipientId: input.userId,
      senderId:    input.senderId,
      category,
      eventType:   input.eventType,
      tripId:      input.tripId,
      isLiveShare: input.isLiveShare,
      isPushPreview, locale,
    };
    const sanitised = await this.guard.sanitise(title, body, privacyCtx);
    if (sanitised.blocked && sanitised.unreadable) {
      // Review of 06c40a305, N26: a setting that could not be read is no decision. Nothing is stored and nothing is
      // sent, as before, but the caller is told to try again, and for a safety notice it is an error, not a block.
      const safety = retryClassFor({ category, eventType: input.eventType }) === 'safety';
      (safety ? logger.error : logger.warn).call(logger, { eventType: input.eventType }, 'NotificationService: a privacy setting could not be read; nothing was stored or sent, the caller must try again');
      return { row: null, refusal: 'privacy_unreadable' };
    }
    if (sanitised.blocked) {
      logger.info('NotificationService: blocked by privacy guard');
      return { row: null, refusal: 'privacy_blocked' };
    }

    // 4. Persist the row — always store notifications that pass privacy/dedup rules
    // so the Activity Center and audit trail remain complete.  Channel preferences
    // (in_app/push/email/telegraph) are enforced in NotificationRouter after the
    // row exists, allowing independent per-channel control even when in_app is off.
    // The claim comes first (review of 2026-12-19, finding 1). The notice's id is fixed here so the claim can name it.
    const claimsPush = (mode === 'send' || input.claimPush === true) && deliveryChannels.includes('push')
      && retryClassFor({ category, eventType: input.eventType }) === 'safety';
    const noticeId = input.idempotentId ?? (claimsPush ? randomUUID() : undefined);
    const claims = new PushRetryQueue(this.db);
    const claim = claimsPush && noticeId ? await claims.startEarlyClaim({
      notificationId: noticeId, userId: input.userId, title: sanitised.title, body: sanitised.body, eventType: input.eventType,
      category, priority: priority ?? 'normal', actionUrl: actionUrl ?? null, noticeStored: false,
    }) : null;
    /** Nothing was stored for certain: the claim goes. After an unconfirmed insert it stays; the worker finds the notice or finds none. */
    const unclaim = async (): Promise<void> => { if (claim) await claims.endFirstDispatch(claim); };
    const row: Record<string, unknown> = {
      ...(noticeId ? { id: noticeId } : {}),
      user_id:       input.userId,
      category,
      event_type:    input.eventType,
      priority:      priority ?? 'normal',
      title:         sanitised.title,
      body:          sanitised.body,
      action_url:    actionUrl ?? null,
      image_url:     input.imageUrl ?? null,
      source_type:   input.sourceType ?? null,
      source_id:     input.sourceId ?? null,
      actor_id:      input.actorId ?? null,
      metadata:      isCausalEventId(input.causalEventId) ? { ...(input.metadata ?? {}), causal_event_id: input.causalEventId } : (input.metadata ?? {}), // T397: the identity the next producer's dedupe finds
      privacy_level: sanitised.privacyLevel,
      expires_at:    input.expiresAt ?? null,
    };

    // Cross-process: the dedup decision above is re-checked and the row written in ONE transaction, under the recipient's
    // lock (insertUnlessDuplicate, file foot). A concurrent producer that won between our read and this write makes us a duplicate.
    const { senderId, tripId, isLiveShare } = input;
    const guarded = await insertUnlessDuplicate(this.db, row, dedupResult.fence ?? [],
      mode === 'send' ? { senderId, tripId, isLiveShare } : undefined);
    if (guarded.kind === 'duplicate') { logger.debug({ reason: guarded.reason }, 'NotificationService: deduped at insert'); await unclaim(); return { row: null, refusal: 'duplicate' }; }
    if (guarded.kind === 'missing' && isPostgrestBackedClient(this.db)) {
      logger.error({ why: guarded.why }, 'NotificationService: guarded writer unavailable');
      await unclaim();
      return { row: null, refusal: 'insert_failed' };
    }
    const { data, error } = guarded.kind === 'missing'
      ? await this.db.from('notifications').insert(row).select('*').single()
      : guarded;

    if (error || typeof data?.id !== 'string' || !data.id.trim() || data.user_id !== input.userId) {
      logger.error('NotificationService.create: DB insert unconfirmed');
      return { row: null, refusal: 'insert_failed' };
    }

    logger.info('NotificationService: created');
    const stored = rowToDto(data); warnWhenClocksDiffer(stored.createdAt); // review of 2026-12-19 (low): a server clock ahead of the database's shortens every push lifetime (46 s ahead: every incoming call refused as too old)
    if (claim) holdPushClaim(stored, claim);
    return { row: stored, refusal: null, ...(guarded.kind === 'written' && guarded.queued ? { dispatchQueued: true as const } : {}) };
  }

  async list(opts: ListNotificationsOptions): Promise<{ notifications: NotificationRow[]; total: number; hasMore: boolean }> {
    const limit = Math.min(opts.limit ?? 20, 100);
    const offset = opts.offset ?? 0;
    const now = new Date().toISOString();
    const before = opts.before;
    const filtered = (head = false) => {
      const counted = head || !before;
      let query = this.db.from('notifications')
        .select(head ? 'id' : '*', counted ? { count: 'exact', head } : {})
        .eq('user_id', opts.userId)
        .is('dismissed_at', null)
        .or(`expires_at.is.null,expires_at.gt.${now}`);
      if (opts.category) query = query.eq('category', opts.category);
      if (opts.priority) query = query.eq('priority', opts.priority);
      if (opts.unreadOnly) query = query.is('read_at', null);
      if (opts.since) query = query.gt('created_at', opts.since);
      return query;
    };
    const graceMs = legacyOffsetGraceMs();
    if (!before && offset > 0 && graceMs > 0) return this.listOffsetPageWithRetiredRows(opts, limit, offset, graceMs);
    const rows = filtered().order('created_at', { ascending: false }).order('id', { ascending: false });
    if (!before) {
      // Existing offset callers and the first page keep their single read.
      const { data, error, count } = await rows.range(offset, offset + limit - 1);
      if (error) throw new Error(error.message);
      const notifications = (data ?? []).map(rowToDto);
      const total = count ?? 0;
      return { notifications, total, hasMore: notifications.length > 0 && offset + notifications.length < total };
    }

    // A filtered cursor count would only describe the tail. Keep the full
    // inbox total via a parallel HEAD and use one lookahead row for progress
    // so independent count changes never truncate or extend the walk.
    const { createdAt, id } = before;
    const [tail, full] = await Promise.all([
      rows.or(`created_at.lt.${createdAt},and(created_at.eq.${createdAt},id.lt.${id})`).limit(limit + 1),
      filtered(true),
    ]);
    if (tail.error) throw new Error(tail.error.message);
    if (full.error || full.count == null) throw new Error('Notification count unavailable');
    const data = tail.data ?? [];
    return { notifications: data.slice(0, limit).map(rowToDto), total: full.count, hasMore: data.length > limit };
  }

  /**
   * A later OFFSET page for a client that cannot send a cursor (mobile builds
   * before the cursor walk count `offset += limit` and stop at `offset >= total`).
   * A row that left the inbox after such a walk began moves every older row up
   * one place, so the next offset steps over a notice the person never saw.
   *
   * With the grace window enabled, rows dismissed,
   * expired or (for an unread list) read inside that many seconds keep their
   * PLACE in the ordering this page is cut from, and are left out of the answer.
   * The places before the offset are then the ones the client already counted.
   * `total` on these pages counts those retired places too, because the client
   * stops at `offset >= total`; a page can be shorter than `limit`, or empty.
   * A row that is gone from the table (the expiry sweep) holds no place, and a
   * walk slower than the window is not protected. First pages and cursor pages
   * never come here.
   *
   * The server cannot tell when an offset walk began, so a row retired inside
   * the window BEFORE the walk's first page holds a place too. Later pages then
   * start that many rows early and repeat rows the client already has (it
   * merges by id). If such a row ages out of the window between two pages of
   * one walk, the places move up and that walk skips one row: rarer than the
   * skip this closes, but not zero. A minimum client version is the full fix.
   */
  private async listOffsetPageWithRetiredRows(
    opts: ListNotificationsOptions, limit: number, offset: number, graceMs: number,
  ): Promise<{ notifications: NotificationRow[]; total: number; hasMore: boolean }> {
    const nowMs = Date.now();
    const cutoff = new Date(nowMs - graceMs).toISOString();
    let query = this.db.from('notifications')
      .select('*', { count: 'exact' })
      .eq('user_id', opts.userId)
      .or(`dismissed_at.is.null,dismissed_at.gt.${cutoff}`)
      .or(`expires_at.is.null,expires_at.gt.${cutoff}`);
    if (opts.category) query = query.eq('category', opts.category);
    if (opts.priority) query = query.eq('priority', opts.priority);
    if (opts.unreadOnly) query = query.or(`read_at.is.null,read_at.gt.${cutoff}`);
    if (opts.since) query = query.gt('created_at', opts.since);
    const { data, error, count } = await query
      .order('created_at', { ascending: false }).order('id', { ascending: false })
      .range(offset, offset + limit - 1);
    if (error) throw new Error(error.message);
    if (count == null) throw new Error('Notification count unavailable');
    const placed = data ?? [];
    const notifications = placed.filter((r: any) => r.dismissed_at == null
      && (r.expires_at == null || Date.parse(r.expires_at) > nowMs)
      && (!opts.unreadOnly || r.read_at == null)).map(rowToDto);
    return { notifications, total: count, hasMore: notifications.length > 0 && offset + placed.length < count };
  }

  async getUnreadCount(userId: string): Promise<number> {
    const now = new Date().toISOString();
    const { count, error } = await (this.db
      .from('notifications')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', userId)
      .is('read_at', null)
      .is('dismissed_at', null)
      .or(`expires_at.is.null,expires_at.gt.${now}`) as any);
    // A badge is a display affordance, so 0 stays the fallback rather than an
    // exception that would 500 the header of every screen. But an UNREADABLE
    // table used to be indistinguishable from "nothing unread" in the logs as
    // well as in the response — a traceless zero. It is now recorded.
    if (error) {
      logger.error('NotificationService.getUnreadCount: read failed; reporting 0 unread');
      return 0;
    }
    return count ?? 0;
  }

  async markRead(userId: string, notificationId: string): Promise<boolean> {
    const outcome = await this.recordReceipt(userId, notificationId, "read");
    return outcome === "changed" || outcome === "unchanged";
  }

  async markAllRead(userId: string, category?: string): Promise<number | null> {
    let query = this.db
      .from('notifications')
      .update({ read_at: new Date().toISOString() }, { count: 'exact' })
      .eq('user_id', userId)
      .is('read_at', null)
      .is('dismissed_at', null);
    if (category) query = (query as any).eq('category', category);
    const { data, count, error } = await query.select('id');
    if (error) return null;
    return count ?? data?.length ?? null;
  }

  async dismiss(userId: string, notificationId: string): Promise<boolean> {
    const outcome = await this.recordReceipt(userId, notificationId, "dismiss");
    return outcome === "changed" || outcome === "unchanged";
  }

  /** Stamp an owned row once. A missing write receipt is ambiguous until an
   * owner-scoped read confirms an earlier stamp or a genuinely absent row. */
  async recordReceipt(
    userId: string, notificationId: string, action: "read" | "dismiss",
  ): Promise<"changed" | "unchanged" | "missing" | "unavailable"> {
    const column = action === "read" ? "read_at" : "dismissed_at";
    try {
      const write = await this.db.from("notifications")
        .update(action === "read" ? { read_at: new Date().toISOString() } : { dismissed_at: new Date().toISOString() })
        .eq("id", notificationId).eq("user_id", userId)
        .is(column, null).select("id").maybeSingle();
      if (write.error) return "unavailable";
      if (write.data?.id === notificationId) return "changed";
      if (write.data !== null) return "unavailable";

      const prior = await this.db.from("notifications").select("id, read_at, dismissed_at")
        .eq("id", notificationId).eq("user_id", userId).maybeSingle();
      if (prior.error) return "unavailable";
      if (prior.data === null) return "missing";
      return prior.data?.id === notificationId && prior.data[column] != null ? "unchanged" : "unavailable";
    } catch {
      return "unavailable";
    }
  }

  /** Hard-delete rows that have passed their expiry. Called by cleanup job. */
  async expireOldNotifications(): Promise<number> {
    const now = new Date().toISOString();
    const { count, error } = await (this.db
      .from('notifications')
      .delete()
      .lt('expires_at', now) as any).select('id', { count: 'exact' });
    if (error) {
      logger.error('NotificationService.expireOldNotifications: failed');
      return 0;
    }
    const deleted = count ?? 0;
    logger.info({ deleted }, 'NotificationService: expired old notifications');
    return deleted;
  }
}

/**
 * ── THE INSERT THAT RE-CHECKS ITS OWN DECISION ──────────────────────────────
 * `notification_insert_unless_duplicate(p_row, p_fence)` takes the recipient's
 * transaction-scoped advisory lock, re-evaluates every ledger rule the decision
 * passed (NotificationLedgerFence, NotificationDeduplicationService.ts foot) and
 * inserts only if all still pass, in the same transaction. Its answers:
 *   { outcome: 'created', row }       the stored row, exactly as `insert().select('*')` returns it
 *   { outcome: 'duplicate', reason }  a committed row now matches a rule: a suppressed duplicate
 * Any error is a STORAGE failure (`insert_failed`), never a duplicate: the
 * caller can retry it, and the retry is then judged by the same ledger.
 *
 * Production service clients require the writer and both receipts. Only
 * unversioned adapters can use a plain insert after a definite missing RPC.
 * Never repeat a write after an ambiguous response.
 */
const GUARDED_INSERT_FN = 'notification_insert_unless_duplicate';
type GuardedInsert = { kind: 'missing'; why: string } | { kind: 'duplicate'; reason: string } | { kind: 'written'; data: any; error: unknown; queued?: boolean };

function guardedInsertMissing(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  // A missing function *inside* the guard must never downgrade the write.
  return code === 'PGRST202' || (code === '42883' &&
    /^function (?:public\.)?notification_insert_unless_duplicate\(/i.test(String((error as { message?: string }).message)));
}

async function insertUnlessDuplicate(db: SupabaseClient, row: Record<string, unknown>, fence: NotificationLedgerFence[],
  dispatch?: Pick<CreateNotificationInput, 'senderId' | 'tripId' | 'isLiveShare'>): Promise<GuardedInsert> {
  let answer: { data: any; error: unknown };
  if (typeof (db as { rpc?: unknown }).rpc !== 'function') return { kind: 'missing', why: 'client has no rpc' };
  try {
    answer = await db.rpc(GUARDED_INSERT_FN, { p_row: row, p_fence: fence, ...(dispatch ? { p_dispatch: dispatch } : {}) });
  } catch (err) {
    return { kind: 'written', data: null, error: err };
  }
  if (answer.error && guardedInsertMissing(answer.error)) return { kind: 'missing', why: 'function not installed' };
  if (answer.error) return { kind: 'written', data: null, error: answer.error };
  const out = answer.data as { outcome?: unknown; reason?: unknown; row?: unknown; queued?: unknown } | null;
  if (out?.outcome === 'duplicate') return { kind: 'duplicate', reason: typeof out.reason === 'string' ? out.reason : 'duplicate' };
  if (out?.outcome === 'created' && (!dispatch || out.queued === true)) {
    return { kind: 'written', data: out.row ?? null, error: null, queued: !!dispatch };
  }
  return { kind: 'written', data: null, error: new Error('guarded insert: unrecognised answer') };
}

/**
 * NOTIFICATION_LEGACY_OFFSET_GRACE_SECONDS: how long a retired row keeps its
 * place for offset walkers (listOffsetPageWithRetiredRows). Default five minutes.
 * Zero or invalid disables the window. Capped at one hour.
 */
export function legacyOffsetGraceMs(env: Record<string, string | undefined> = process.env): number {
  const seconds = Number(env['NOTIFICATION_LEGACY_OFFSET_GRACE_SECONDS']?.trim() || '300');
  return Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, 3600) * 1000 : 0;
}

/**
 * A push's age is this server's clock minus the notice's `created_at`, which the DATABASE set.
 * The row was stored a moment ago, so the two should agree to within the request's own time.
 * When they differ by more than CLOCK_DIFFERENCE_WARN_MS a warning says so, at most once a
 * minute: lifetimes are then too short (server ahead) or too long (server behind) by that much.
 */
export const CLOCK_DIFFERENCE_WARN_MS = 5_000;
let lastClockWarningMs = 0;
export function warnWhenClocksDiffer(createdAt: string, nowMs: number = Date.now(), warn: (fields: Record<string, unknown>, message: string) => void = logger.warn.bind(logger)): boolean {
  const stored = Date.parse(createdAt);
  if (!Number.isFinite(stored)) return false;
  const aheadMs = nowMs - stored;
  if (Math.abs(aheadMs) <= CLOCK_DIFFERENCE_WARN_MS || nowMs - lastClockWarningMs < 60_000) return false;
  lastClockWarningMs = nowMs;
  warn({ serverAheadMs: aheadMs }, 'NotificationService: this server\'s clock and the database\'s differ; every push lifetime is off by that much');
  return true;
}
/** @internal Only call from tests. */
export function _resetClockWarning(): void { lastClockWarningMs = 0; }

const paramsIn = (locale: ServerLocale, params: Record<string, LocalText> | undefined): Record<string, string> =>
  Object.fromEntries(Object.entries(params ?? {}).map(([name, text]) => [name, textIn(locale, text)]));

/** The notice in the language of its reader. The producer's own words win over the template's, as in createDetailed. */
function wordsIn(locale: ServerLocale, input: CreateNotificationInput): { title: string; body: string } {
  const rendered = renderTemplate(input.eventType, paramsIn(locale, input.params), locale);
  return {
    title: textIn(locale, input.title ?? '') || (rendered?.title ?? ''),
    body:  textIn(locale, input.body ?? '') || (rendered?.body ?? ''),
  };
}
