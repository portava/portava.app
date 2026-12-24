/**
 * Reminders — local, device-only reminder repository.
 *
 * v1 scope (see attached_assets brief):
 *  - ABSOLUTE INSTANT ONLY. `remindAt` is a fixed ISO timestamp computed once
 *    at create/edit time (e.g. "24h before the trip's departure instant").
 *    It never recomputes against the device's current timezone. Floating/
 *    local-time reminders ("9am wherever I am") are a different trigger type
 *    for a later version — do not add a mode flag for it here.
 *  - Local persistent repository ONLY. Reminders live in AsyncStorage on this
 *    device and are honestly presented as device-local, not account-synced.
 *    Reinstalling the app or switching devices loses them — that's expected
 *    for v1, not a bug. Cross-device sync is an explicit later backend task.
 *  - One scheduled `expo-notifications` local notification per reminder.
 *    `notificationId` tracks it so edits/completion/deletion can cancel the
 *    old notification instead of leaving an orphan.
 *
 * Both layouts store flat JSON arrays. Only explicitly owned rows are visible. All mutating
 * functions are read-modify-write over the whole array — reminder counts are
 * small (a personal list, not a feed), so this is simpler and safer than a
 * partial-update scheme.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { isAccountScopedStorageEnabled } from '../config/accountScopedStorageFlag.ts';
import { captureLocalAccount } from './accountId.ts';
import { ANONYMOUS_VIEWER, currentDiscoveryScope, isCurrentDiscoveryScope } from './discoveryViewerScope.ts'; import { appLocale, tr } from '../i18n/index.ts';

export const REMINDERS_STORAGE_KEY = '@travel_buddy/reminders_v1';

// The switch chooses where new reminders go. Existing rows stay in place.
// No account may claim pre-upgrade data by being the first to read it.
function scopedRemindersKey(accountId: string): string {
  return `@travel_buddy/reminders_scoped_v1:${accountId}`;
}

/** Minimal notification-scheduling surface this service needs. */
export interface NotifierLike {
  scheduleAt(date: Date, content: { title: string; body?: string; data?: Record<string, unknown> }, allowPrompt?: boolean): Promise<string | null>;
  pending(): Promise<Map<string, string> | null>;
  cancel(id: string | null | undefined): Promise<void>;
}

// Test seam: bypass safeNotifications.ts entirely, which statically imports
// 'react-native' and cannot be loaded in a pure Node.js node:test environment
// (esbuild "Unexpected typeof" on react-native/index.js). Production code
// dynamic-imports safeNotifications lazily instead — mirrors the
// getAuthToken() lazy-import pattern in discoveryBookmarks.ts.
let _testNotifier: NotifierLike | null = null;
export function _setTestNotifier(notifier: NotifierLike | null): void {
  _testNotifier = notifier;
}

async function getNotifier(): Promise<NotifierLike> {
  if (_testNotifier) return _testNotifier;
  const mod = await import('../lib/safeNotifications.ts');
  return {
    scheduleAt: (date, content, allowPrompt) => mod.scheduleLocalNotificationAt(date, content, {}, allowPrompt),
    pending: mod.pendingPersonalReminders,
    cancel: mod.cancelScheduledNotification,
  };
}

/** What a reminder is attached to. `custom` means no attachment — a freeform reminder. */
export type ReminderTargetType = 'trip' | 'plan_item' | 'saved_place' | 'custom';

export interface Reminder {
  savedPlaceKind?: 'place' | 'hidden_gem';
  id: string;
  title: string;
  note: string | null;
  /** Absolute instant this reminder fires at. Fixed at create/edit time — never recomputed. */
  remindAt: string;
  targetType: ReminderTargetType;
  /** null only for targetType === 'custom'. */
  targetId: string | null;
  /**
   * Parent trip id. Required (non-null) when targetType === 'plan_item',
   * because TripPlanItem has no standalone lookup — it's only resolvable
   * through GET /api/trips/:tripId/plan. Always null for other target types.
   */
  tripId: string | null;
  /** Human-readable label for the attached target, shown in the list/detail UI. */
  targetLabel: string | null;
  status: 'upcoming' | 'completed';
  /** expo-notifications identifier for the currently-scheduled local notification, if any. */
  notificationId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateReminderInput {
  savedPlaceKind?: 'place' | 'hidden_gem';
  title: string;
  note?: string | null;
  remindAt: string;
  targetType: ReminderTargetType;
  targetId?: string | null;
  tripId?: string | null;
  targetLabel?: string | null;
}

export interface EditReminderPatch {
  title?: string;
  note?: string | null;
  remindAt?: string;
}

/** Minimal subset of AsyncStorage needed by these helpers — mirrors savedPlacesMapFilterStorage's StorageLike. */
export interface StorageLike {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

function genId(): string {
  return `rem_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10) || "0"}`;
}

type Owner = NonNullable<ReturnType<typeof captureLocalAccount>>;
type Stored = Reminder & { localOwnerId?: string; /** The language of the words the phone holds. Absent = English: written before the app had another. */ notificationLanguage?: string };
type Bucket = { key: string; rows: Stored[] };
type Entry = { bucket: Bucket; row: Stored };

// A single device array can be touched by two screens or auth transitions.
// Capture ownership before entering the queue, never after a previous write.
const tails = new WeakMap<StorageLike, Promise<void>>();
function serialize<T>(storage: StorageLike, work: () => Promise<T>): Promise<T> {
  const result = (tails.get(storage) ?? Promise.resolve()).then(work);
  tails.set(storage, result.then(() => {}, () => {}));
  return result;
}

async function readFromKey(storage: StorageLike, key: string): Promise<Bucket> {
  const raw = await storage.getItem(key);
  const parsed: unknown = raw === null ? [] : JSON.parse(raw);
  if (!Array.isArray(parsed) || parsed.some(r => !r || typeof r !== 'object' || Array.isArray(r))) {
    throw new Error(tr('ui.reminderStorageIsUnreadable'));
  }
  return { key, rows: parsed };
}

async function readOwned(storage: StorageLike, owner: Owner) {
  const [shared, scoped] = await Promise.all([
    readFromKey(storage, REMINDERS_STORAGE_KEY),
    readFromKey(storage, scopedRemindersKey(owner.ownerId)),
  ]);
  const entries = new Map<string, Entry>();
  const ambiguous = new Set<string>();
  for (const bucket of [shared, scoped]) {
    for (const row of bucket.rows) {
      if (row.localOwnerId !== owner.ownerId || !row.id || typeof row.id !== 'string') continue;
      if (entries.has(row.id)) ambiguous.add(row.id);
      entries.set(row.id, { bucket, row });
    }
  }
  for (const id of ambiguous) entries.delete(id);
  return { entries, destination: isAccountScopedStorageEnabled() ? scoped : shared };
}

// A device write can commit before the bridge reports failure. Only exact
// persisted content acknowledges the operation in that case.
async function persist(storage: StorageLike, key: string, rows: Stored[]): Promise<void> {
  const raw = JSON.stringify(rows);
  try {
    await storage.setItem(key, raw);
  } catch (error) {
    if (await storage.getItem(key).catch(() => null) !== raw) throw error;
  }
}

function visible({ localOwnerId: _owner, notificationLanguage: _language, ...row }: Stored): Reminder {
  return row;
}

/** Corrupt or missing storage never grants access to unowned data. */
export async function loadReminders(storage: StorageLike = AsyncStorage): Promise<Reminder[]> {
  const owner = captureLocalAccount();
  if (!owner) return [];
  return serialize(storage, async () => {
    if (!owner.isCurrent()) return [];
    const { entries } = await readOwned(storage, owner);
    return owner.isCurrent() ? Array.from(entries.values(), e => visible(e.row)) : [];
  }).catch(() => []);
}

export async function getReminder(id: string, storage: StorageLike = AsyncStorage): Promise<Reminder | null> {
  const owner = captureLocalAccount();
  if (!owner) return null;
  const all = await loadReminders(storage);
  return owner.isCurrent() ? all.find(r => r.id === id) ?? null : null;
}

function requireOwner(owner: Owner | null): asserts owner is Owner {
  if (!owner?.isCurrent()) throw new Error(tr('ui.reminderUnavailableNoAccountSignedSession'));
}

// Lock screens can outlive a session. Resolve the private contents only
// inside the authenticated app and never send notes or target labels to OS.
function schedule(notifier: NotifierLike, row: Reminder, allowPrompt: boolean) {
  return notifier.scheduleAt(new Date(row.remindAt), {
    title: tr('system.reminder'),
    data: { reminderId: row.id, actionUrl: '/reminders/' + row.id },
  }, allowPrompt);
}

async function cancelConfirmed(notifier: NotifierLike, row: Reminder): Promise<void> {
  const id = row.notificationId;
  if (!id) return;
  const pending = await notifier.pending();
  if (!pending || (pending.has(id) && pending.get(id) !== row.id)) {
    throw new Error(tr('ui.couldNotVerifyScheduledReminder'));
  }
  if (!pending.has(id)) return;
  await notifier.cancel(id);
  const after = await notifier.pending();
  if (!after || after.has(id)) throw new Error(tr('ui.couldNotCancelScheduledReminder'));
}

// Persist in the original bucket. If native scheduling wins a race with a
// failed write, cancel only the fresh identifier. Startup reconciliation
// repairs a lost acknowledgement or a process exit between those steps.
async function commit(storage: StorageLike, owner: Owner, bucket: Bucket, previous: Stored | null,
  next: Stored | null, reschedule: boolean): Promise<Reminder | null> {
  requireOwner(owner);
  const notifier = await getNotifier();
  requireOwner(owner);
  let fresh: string | null = null;
  let cancelledPrevious = false;
  try {
    if (next && reschedule && next.status === 'upcoming') {
      fresh = await schedule(notifier, next, true);
      next.notificationId = fresh; next.notificationLanguage = appLocale();
      requireOwner(owner);
    }
    if (previous && (reschedule || !next || next.status === 'completed')) {
      if (!fresh || fresh !== previous.notificationId) {
        await cancelConfirmed(notifier, previous);
        cancelledPrevious = !!previous.notificationId;
      }
      requireOwner(owner);
    }
    const rows = bucket.rows.filter(r => r !== previous);
    if (next) rows.splice(previous ? bucket.rows.indexOf(previous) : rows.length, 0, next);
    await persist(storage, bucket.key, rows);
  } catch (error) {
    if (fresh && fresh !== previous?.notificationId) await notifier.cancel(fresh).catch(() => {});
    if (cancelledPrevious && owner.isCurrent()) {
      // Run behind this transaction. Never block the queue awaiting itself.
      void reconcileReminderNotifications(owner.ownerId, storage);
    }
    throw error;
  }
  requireOwner(owner);
  return next ? visible(next) : null;
}

export async function createReminder(input: CreateReminderInput, storage: StorageLike = AsyncStorage): Promise<Reminder> {
  if (input.targetType === 'plan_item' && !input.tripId) {
    throw new Error('Plan item reminders require a tripId — plan items have no standalone lookup.'); // i18n-ignore: a programming error, never shown
  }
  const owner = captureLocalAccount();
  requireOwner(owner);
  return serialize(storage, async () => {
    requireOwner(owner);
    const { destination } = await readOwned(storage, owner);
    const now = new Date().toISOString();
    const reminder: Stored = {
      id: genId(), localOwnerId: owner.ownerId,
      title: input.title, note: input.note ?? null, remindAt: input.remindAt,
      targetType: input.targetType, targetId: input.targetId ?? null,
      tripId: input.targetType === 'plan_item' ? (input.tripId ?? null) : null,
      targetLabel: input.targetLabel ?? null,
      ...(input.targetType === 'saved_place' && input.savedPlaceKind ? { savedPlaceKind: input.savedPlaceKind } : {}),
      status: 'upcoming', notificationId: null, createdAt: now, updatedAt: now,
    };
    return (await commit(storage, owner, destination, null, reminder, true))!;
  });
}

async function changeReminder(storage: StorageLike, id: string,
  change: (existing: Stored) => { next: Stored | null; reschedule?: boolean } | null): Promise<Reminder | null> {
  const owner = captureLocalAccount();
  if (!owner) return null;
  return serialize(storage, async () => {
    if (!owner.isCurrent()) return null;
    const { entries } = await readOwned(storage, owner);
    const entry = entries.get(id);
    if (!entry || !owner.isCurrent()) return null;
    const update = change(entry.row);
    if (!update) return visible(entry.row);
    if (update.next) update.next.updatedAt = new Date().toISOString();
    return commit(storage, owner, entry.bucket, entry.row, update.next, !!update.reschedule);
  });
}

export async function editReminder(id: string, patch: EditReminderPatch, storage: StorageLike = AsyncStorage): Promise<Reminder | null> {
  return changeReminder(storage, id, row => ({
    next: { ...row, title: patch.title ?? row.title, note: patch.note !== undefined ? patch.note : row.note,
      remindAt: patch.remindAt ?? row.remindAt },
    reschedule: patch.remindAt !== undefined && patch.remindAt !== row.remindAt,
  }));
}

export async function snoozeReminder(id: string, newRemindAt: string, storage: StorageLike = AsyncStorage): Promise<Reminder | null> {
  return changeReminder(storage, id, row => ({
    next: { ...row, remindAt: newRemindAt, status: 'upcoming' }, reschedule: true,
  }));
}

export async function completeReminder(id: string, storage: StorageLike = AsyncStorage): Promise<Reminder | null> {
  return changeReminder(storage, id, row => row.status === 'completed' ? null : {
    next: { ...row, status: 'completed', notificationId: null },
  });
}

export async function reopenReminder(id: string, storage: StorageLike = AsyncStorage): Promise<Reminder | null> {
  return changeReminder(storage, id, row => row.status === 'upcoming' ? null : {
    next: { ...row, status: 'upcoming' }, reschedule: true,
  });
}

export async function deleteReminder(id: string, storage: StorageLike = AsyncStorage): Promise<void> {
  await changeReminder(storage, id, () => ({ next: null }));
}

/** Call at auth publication and foreground. Compare the native queue with
 * committed rows, including after an interruption between OS and disk. Never
 * infer delivery or ask for permission while recovering. */
export async function reconcileReminderNotifications(userId: string | null, storage: StorageLike = AsyncStorage): Promise<boolean> {
  const owner = captureLocalAccount();
  const scope = currentDiscoveryScope();
  const current = () => userId === null
    ? (!scope.viewer || scope.viewer === ANONYMOUS_VIEWER) && !captureLocalAccount() && isCurrentDiscoveryScope(scope)
    : owner?.ownerId === userId && owner.isCurrent();
  return serialize(storage, async () => {
    if (!current()) return false;
    const notifier = await getNotifier();
    const pending = await notifier.pending();
    if (!pending || !current()) return false;
    const wanted = new Map<string, Entry>();
    if (owner) {
      const { entries } = await readOwned(storage, owner);
      for (const entry of entries.values()) {
        const { row } = entry;
        if (row.status === 'upcoming' && Date.parse(row.remindAt) > Date.now()) { // a null notificationId was saved without permission; it may be allowed now
          wanted.set(row.id, entry);
        }
      }
    }
    // The native inventory is restricted to personal reminders. Leave every
    // unrelated notification alone, including Trip and Layover schedules.
    const obsolete = Array.from(pending).filter(([id, key]) => wanted.get(key)?.row.notificationId !== id);
    for (const [id] of obsolete) {
      if (!current()) return false;
      await notifier.cancel(id);
    }
    const remaining = obsolete.length ? await notifier.pending() : pending;
    if (!remaining || obsolete.some(([id]) => remaining.has(id)) || !current()) return false;
    let complete = true;
    for (const { bucket, row } of wanted.values()) {
      if (!current()) return false;
      const held = row.notificationId && remaining.get(row.notificationId) === row.id ? row.notificationId : null; if (held && (row.notificationLanguage ?? 'en') === appLocale()) continue; // else it is missing, or speaks the language the app had before
      const fresh = await schedule(notifier, row, false);
      if (!fresh) { if (!held) complete = false; continue; }
      try {
        if (!current()) {
          await notifier.cancel(fresh);
          return false;
        }
        row.notificationId = fresh; row.notificationLanguage = appLocale();
        await persist(storage, bucket.key, bucket.rows);
      } catch (error) {
        await notifier.cancel(fresh).catch(() => {});
        throw error;
      } if (held) await notifier.cancel(held); // only now: until the new one is recorded, the old one counts
    }
    return complete && current();
  }).catch(() => false);
}

/** Preserve the scoped layout's explicit logout wipe. Guessed or unowned
 * records never enter that wipe. A failed OS receipt leaves the row intact. */
export async function clearScopedRemindersForLogout(userId: string, storage: StorageLike = AsyncStorage): Promise<boolean> {
  if (!isAccountScopedStorageEnabled() || !userId) return false;
  const scope = currentDiscoveryScope();
  return serialize(storage, async () => {
    const bucket = await readFromKey(storage, scopedRemindersKey(userId));
    const outgoing = bucket.rows.filter(row => row.localOwnerId === userId);
    if (!outgoing.length) return true;
    const notifier = await getNotifier();
    for (const row of outgoing) {
      if (!isCurrentDiscoveryScope(scope)) return false;
      await cancelConfirmed(notifier, row);
    }
    if (!isCurrentDiscoveryScope(scope)) return false;
    const keep = bucket.rows.filter(row => row.localOwnerId !== userId);
    if (keep.length) await persist(storage, bucket.key, keep);
    else await storage.removeItem(bucket.key);
    return true;
  }).catch(() => false);
}
