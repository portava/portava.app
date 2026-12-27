/**
 * Push-token registration service.
 *
 * Extracted from usePushToken.ts so the registration logic can be imported
 * and tested in Node.js without native Expo module bindings.
 *
 * Test slot: _setTestTokenProvider(fn) injects a mock token-fetching function.
 * This is the same pattern as _setTestCalendarDeps / _setTestClient elsewhere
 * in the codebase.
 */

function apiBase(): string {
  return process.env.EXPO_PUBLIC_API_BASE_URL ?? '';
}

// ── Test-slot ──────────────────────────────────────────────────────────────────

let _testTokenProvider: (() => Promise<string | null>) | null = null;

/**
 * Override the token-fetch function in tests.  Pass null to restore default
 * behaviour (delegates to real Supabase session).  Has zero effect in
 * production because tests never run in the Expo runtime.
 */
export function _setTestTokenProvider(fn: (() => Promise<string | null>) | null): void {
  _testTokenProvider = fn;
}

/** Exposed for testing only — do not call from production screens. */
export function _getApiBase(): string {
  return apiBase();
}

// ── Device timezone ────────────────────────────────────────────────────────────

/**
 * Resolve the device's IANA timezone (e.g. "Europe/Paris").
 * Returns null when the runtime can't report one.
 */
export function getDeviceTimezone(): string | null {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return tz && typeof tz === 'string' ? tz : null;
  } catch {
    return null;
  }
}

async function resolveAccessToken(): Promise<string | null> {
  if (_testTokenProvider) return _testTokenProvider();
  // Dynamic import keeps this module loadable in Node.js.
  const { freshToken } = await import('./apiToken.ts');
  return freshToken();
}

/**
 * Sync the device's IANA timezone to the server so quiet hours are evaluated
 * in the user's local time without any manual setup.
 *
 * PUT /api/me/notification-preferences  { timezone }
 *
 * Best-effort, same silent no-op rules as savePushToken. Also no-ops when the
 * device timezone can't be resolved.
 */
export async function saveDeviceTimezone(
  opts?: {
    /** Override the API base URL (for tests). */
    baseUrl?: string;
    /** Override the fetch implementation (for tests). */
    fetchImpl?: typeof fetch;
    /** Override the timezone (for tests). */
    timezone?: string;
  },
): Promise<void> {
  const base = opts?.baseUrl ?? apiBase();
  if (!base) return;

  const timezone = opts?.timezone ?? getDeviceTimezone();
  if (!timezone) return;

  const token = await resolveAccessToken();
  if (!token) return;

  const doFetch = opts?.fetchImpl ?? fetch;
  await doFetch(`${base}/api/me/notification-preferences`, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ timezone }),
  }).catch(() => {});
}

// ── Production function ────────────────────────────────────────────────────────

/**
 * Register a push token with the API server.
 *
 * POST /api/me/devices  { pushToken, platform: 'expo' }
 *
 * Silent no-op when:
 *   - EXPO_PUBLIC_API_BASE_URL is not set
 *   - The user session cannot be resolved to an access token
 *   - The network request fails (errors are swallowed — registration is best-effort)
 *
 * Answers whether the server confirmed the registration, so the caller can try again (D38-1: the server leaves out a
 * phone whose registering session has ended, so a phone that signed in again must get its registration through).
 */
export async function savePushToken(
  pushToken: string,
  opts?: {
    /** Override the API base URL (for tests). */
    baseUrl?: string;
    /** Override the fetch implementation (for tests). */
    fetchImpl?: typeof fetch;
    /** Override the registered crypto-device id lookup (for tests). */
    deviceId?: string | null;
    /**
     * OD-1012-LAY-4a: THIS build's iOS time-sensitive capability, from the
     * build's own entitlement gate (safeNotifications `iosTimeSensitiveAvailable()`).
     * Sent as `capabilities.iosTimeSensitive`; the server requests the
     * time-sensitive level only for a device that reported true. Omitted =
     * nothing reported = ordinary delivery.
     */
    iosTimeSensitive?: boolean;
    /**
     * This app knows the server's timed layover reminders: its own alerts have the same name and it takes them back when
     * the server's arrive (layoverReturnAlerts.ts). The server pushes those reminders only to a phone that said so with
     * its last registration, so it is said with every one. Omitted = an older app, which warns by itself.
     */
    layoverReturnReminders?: boolean;
  },
): Promise<boolean> {
  const base = opts?.baseUrl ?? apiBase();
  if (!base) return false;
  const signIn = _signOuts; // N53, N64: read before the token is fetched; the answer belongs to the sign-in that asked

  // Resolve auth token — use the injected test provider or the real Supabase session.
  let token: string | null;
  if (_testTokenProvider) {
    token = await _testTokenProvider();
  } else {
    // Dynamic import keeps this module loadable in Node.js.
    const { freshToken } = await import('./apiToken.ts');
    token = await freshToken();
  }

  if (!token) return false;
  const owner = accountOf(token);

  const doFetch = opts?.fetchImpl ?? fetch;
  const registration = await doFetch(`${base}/api/me/devices`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(await cryptoDeviceHeader(opts)) },
    body: JSON.stringify({ pushToken, platform: 'expo', ...(typeof opts?.iosTimeSensitive === 'boolean' || typeof opts?.layoverReturnReminders === 'boolean'
      ? { capabilities: { iosTimeSensitive: opts.iosTimeSensitive, layoverReturnReminders: opts.layoverReturnReminders } } : {}) }), // JSON leaves out what is undefined
  }).catch(() => null); await rememberRegisteredDevice(registration, owner, signIn); return (registration as { ok?: boolean } | null)?.ok === true && signIn === _signOuts; // TM-social PLAT-F20: sign-out needs this device's row id
}

// ── Device unregistration on sign-out — TM-social PLAT-F20 ───────────────────
//
// POST /me/devices answers `{ ok, deviceId, removalKey }` (routes/notifications.ts)
// and DELETE /me/devices/:id removes that row for the signed-in user only. Until
// this block, the id was thrown away and sign-out never deleted the row, so
// the server kept pushing the previous account's notifications to a device
// that no longer belonged to that session.
//
// D38-1 (47-item check; owner decision of 2026-12-22, a secondary safeguard:
// the server itself leaves out a phone whose session has ended). The id used
// to live in memory only, and a removal that failed at sign-out was dropped:
//   - after a restart whose registration call failed, the app had no id and
//     sign-out answered 'none' without asking the server;
//   - when the API failed or took longer than the bound, nothing ever tried
//     again, because the outgoing session was gone.
// So the id and the removal key of the last successful registration are kept
// on the phone, sign-out falls back to them, and a removal that did not
// succeed is finished later through POST /devices/:id/unregister, which takes
// the key instead of a session (finishPendingPushRemoval). Nothing is ever
// sent with an outgoing account's credentials after sign-out.

/** One registration this phone made: the server's row, the key that removes it without a session, and whose it is. */
interface KeptRegistration { deviceId: string; removalKey: string | null; owner: string | null }
/** `current` is the signed-in account's registration; `pending` are registrations still to be removed. No session and no password is ever kept. */
interface StoredRegistration { current: KeptRegistration | null; pending: KeptRegistration[] }

/** Where the registration is kept on the phone. Injected in tests; the app uses the secure store. */
export interface RegistrationStore { get(): Promise<string | null>; set(value: string): Promise<void>; clear(): Promise<void> }

/**
 * The secure store accepts only letters, digits, '.', '-' and '_' in a name and refuses anything else before it
 * touches the keychain (review N44: the first name here had a colon, so on a phone nothing was ever kept).
 */
export const REGISTRATION_KEY = 'portava.push_registration_v1';
/** More pending removals than this and the oldest is forgotten: the server's own check is the first line. */
const PENDING_MAX = 8;
let _testStore: RegistrationStore | null = null;

/** Test seam: where the registration is kept. Pass null to restore the secure store. */
export function _setTestRegistrationStore(store: RegistrationStore | null): void { _testStore = store; }

async function registrationStore(): Promise<RegistrationStore> {
  if (_testStore) return _testStore;
  const { getSecure, setSecure, deleteSecure } = await import('../lib/secureStore.ts');
  return { get: () => getSecure(REGISTRATION_KEY), set: (v) => setSecure(REGISTRATION_KEY, v), clear: () => deleteSecure(REGISTRATION_KEY) };
}

function keptOf(v: unknown): KeptRegistration | null {
  const r = v as Partial<KeptRegistration> | null;
  if (!r || typeof r.deviceId !== 'string' || !r.deviceId) return null;
  return { deviceId: r.deviceId, removalKey: typeof r.removalKey === 'string' && r.removalKey ? r.removalKey : null, owner: typeof r.owner === 'string' && r.owner ? r.owner : null };
}

async function readStored(): Promise<StoredRegistration> {
  try {
    const raw = await (await registrationStore()).get();
    const v = raw ? (JSON.parse(raw) as { current?: unknown; pending?: unknown }) : null;
    if (!v) return { current: null, pending: [] };
    return { current: keptOf(v.current), pending: (Array.isArray(v.pending) ? v.pending : []).map(keptOf).filter((k): k is KeptRegistration => k !== null) };
  } catch { return { current: null, pending: [] }; }
}

let _storeFaultSaid = false;
async function writeStored(v: StoredRegistration): Promise<void> {
  try { const store = await registrationStore(); if (v.current || v.pending.length) await store.set(JSON.stringify(v)); else await store.clear(); }
  catch {
    // Storage is best effort (the server's own check is the first line), but a phone that never keeps anything must
    // be visible: said once, and never with the value.
    if (!_storeFaultSaid) { _storeFaultSaid = true; console.warn('[push] the push registration could not be kept on this device'); }
  }
}

// Every change reads, changes and writes in turn: a registration answer and a sign-out can arrive together.
let _changes: Promise<void> = Promise.resolve();
function change(edit: (s: StoredRegistration) => void): Promise<void> {
  _changes = _changes.then(async () => { const s = await readStored(); edit(s); await writeStored(s); }).catch(() => {});
  return _changes;
}
function addPending(s: StoredRegistration, k: KeptRegistration): void {
  s.pending = [...s.pending.filter((p) => p.deviceId !== k.deviceId), k].slice(-PENDING_MAX);
}

/** The account an access token speaks for (its `sub`), read without verifying: it only labels what this phone keeps. */
function accountOf(token: string): string | null {
  try {
    const part = token.split('.')[1];
    const decode = (globalThis as { atob?: (v: string) => string }).atob;
    if (!part || !decode) return null;
    const b64 = part.replace(/-/g, '+').replace(/_/g, '/');
    const sub = (JSON.parse(decode(b64 + '='.repeat((4 - (b64.length % 4)) % 4))) as { sub?: unknown }).sub;
    return typeof sub === 'string' && sub ? sub : null;
  } catch { return null; }
}

/** The account of the session as it is now, from its access token; null when there is none or it cannot be read. */
async function outgoingAccount(): Promise<string | null> {
  try {
    const token = _testTokenProvider ? await _testTokenProvider() : await (await import('./apiToken.ts')).freshToken();
    return token ? accountOf(token) : null;
  } catch { return null; }
}

// Review N61. A sign-out can fail after the registration was removed (the auth server refuses or cannot be reached,
// and the session stays). The person is then still signed in with no registration, and the hook believes it is
// registered. The caller says so here, and the mounted hook registers again.
const _registrationRequests = new Set<() => void>();
/** The mounted hook listens here. Returns the function that stops listening. */
export function onPushRegistrationRequested(listener: () => void): () => void { _registrationRequests.add(listener); return () => { _registrationRequests.delete(listener); }; }
/** Call after a sign-out that removed the registration and then did not sign out: this phone must be registered again. */
export function requestPushRegistration(): void { for (const listener of [..._registrationRequests]) { try { listener(); } catch { /* a listener's fault is its own */ } } }

let _registeredDeviceId: string | null = null;
/** Whose registration the id in memory is, when the access token said. */
let _registeredOwner: string | null = null;
/** Counts sign-outs. A registration answer from before the latest one belongs to an account that has left. */
let _signOuts = 0;

async function rememberRegisteredDevice(res: unknown, owner: string | null, signIn: number): Promise<void> {
  const r = res as { ok?: boolean; json?: () => Promise<unknown> } | null;
  if (!r || r.ok !== true || typeof r.json !== 'function') return;
  const body = (await r.json().catch(() => null)) as { deviceId?: unknown; removalKey?: unknown } | null;
  if (!body || typeof body.deviceId !== 'string' || !body.deviceId) return;
  const entry: KeptRegistration = { deviceId: body.deviceId, removalKey: typeof body.removalKey === 'string' && body.removalKey ? body.removalKey : null, owner };
  if (signIn !== _signOuts) {
    // N53: the answer arrived during or after the sign-out of the account that asked. The server holds a registration
    // nobody here is signed in for: it is removed like a removal that failed, unless a later sign-in already owns that row.
    await change((s) => { if (s.current?.deviceId !== entry.deviceId) addPending(s, entry); });
    return;
  }
  _registeredDeviceId = entry.deviceId; _registeredOwner = owner;
  await change((s) => {
    // A registration this phone still holds for another row (another account, or an address that changed) is not
    // forgotten: it is removed with its own key. The row registered now is never left pending.
    if (s.current && s.current.deviceId !== entry.deviceId) addPending(s, s.current);
    s.pending = s.pending.filter((p) => p.deviceId !== entry.deviceId);
    s.current = entry;
  });
}

/** The notification_devices row this app registered in this session, if any. */
export function getRegisteredDeviceId(): string | null {
  return _registeredDeviceId;
}

/** Test seam — reset the remembered device id (memory only; the kept copy is the test store's). */
export function _resetRegisteredDevice(): void {
  _registeredDeviceId = null; _registeredOwner = null;
}

/**
 * Remove this device's push registration BEFORE the session is torn down —
 * DELETE /me/devices/:id needs the outgoing user's bearer token.
 *
 * Best-effort by design: sign-out must never be blocked by the network, so the
 * call is bounded by `timeoutMs` and every failure is swallowed. The outcome is
 * returned so it can be observed (and tested) rather than assumed:
 *   'none'     — no registration of the outgoing account is known, in memory or kept on the phone
 *   'removed'  — the server confirmed the delete
 *   'failed'   — the server refused or the network failed
 *   'timeout'  — no answer within the bound; sign-out proceeds anyway
 * After 'failed' and 'timeout' the removal is kept as pending and finished by
 * finishPendingPushRemoval. Every sign-out path calls this (review N54).
 */
export async function unregisterPushDeviceOnSignOut(opts?: {
  /** Defaults to notifications.unregisterDevice (DELETE /api/me/devices/:id). */
  unregister?: (deviceId: string) => Promise<boolean>;
  timeoutMs?: number;
  /** The outgoing account. A kept registration of another account is never removed under this one's session (review N52). */
  userId?: string | null;
}): Promise<'none' | 'removed' | 'failed' | 'timeout'> {
  _signOuts += 1;
  const budget = opts?.timeoutMs ?? 4000;
  const deadline = Date.now() + budget;
  // Review N63: a caller that does not say who is leaving (the account-access and password-recovery sign-outs) is
  // answered from the session's own token, within a short bound; unknown stays unknown and changes nothing.
  const outgoing = opts?.userId ?? await Promise.race([outgoingAccount(), new Promise<null>((resolve) => setTimeout(() => resolve(null), Math.min(budget, 500)))]);
  if (_registeredDeviceId && _registeredOwner && outgoing && _registeredOwner !== outgoing) {
    // The id in memory is from an earlier account whose removal failed (it is pending with its own key). This
    // account's session cannot remove it: the server would answer "ok" and remove nothing (review N52).
    _registeredDeviceId = null; _registeredOwner = null;
  }
  const fromMemory = _registeredDeviceId;
  // D38-1: after a restart whose registration failed, the id is only on the phone. The read shares the bound.
  const kept = fromMemory ? null : (await Promise.race([readStored(), new Promise<null>((resolve) => setTimeout(() => resolve(null), Math.min(budget, 500)))]))?.current ?? null;
  if (kept && kept.owner && outgoing && kept.owner !== outgoing) {
    // Somebody else's registration, left by a sign-out that never removed it. This session cannot remove it (the
    // server would answer "ok" and remove nothing): it waits for its own key.
    await change((s) => { if (s.current?.deviceId === kept.deviceId) { addPending(s, s.current); s.current = null; } });
    return 'none';
  }
  const deviceId = fromMemory ?? kept?.deviceId ?? null;
  if (!deviceId) return 'none';
  const unregister =
    opts?.unregister ??
    (async (id: string) => {
      const { unregisterDevice } = await import('./notifications.ts');
      return unregisterDevice(id);
    });
  let expired = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => { expired = true; resolve('timeout'); }, Math.max(0, deadline - Date.now()));
  });
  // One short retry while the outgoing session still owns this registration.
  // Never schedule background work with an outgoing account's credentials.
  const attempt = async (): Promise<'removed' | 'failed'> => {
    for (let n = 0; n < 2; n++) {
      if (n) {
        if (expired || Date.now() + 200 >= deadline) break;
        await new Promise<void>(resolve => setTimeout(resolve, 200));
        if (expired || Date.now() >= deadline || _registeredDeviceId !== fromMemory) break;
      }
      try { if (await unregister(deviceId)) return 'removed'; }
      catch { /* A network failure can be transient. */ }
    }
    return 'failed';
  };
  const outcome = await Promise.race([attempt(), timeout]);
  if (timer) clearTimeout(timer);
  // A registration made while this ran belongs to whoever registered; it is neither forgotten nor marked.
  if (_registeredDeviceId !== fromMemory) return outcome;
  // After a failure the id stays in memory, so a repeated sign-out of the same account asks again; another account's sign-out does not (above).
  if (outcome === 'removed') { _registeredDeviceId = null; _registeredOwner = null; }
  await change((s) => {
    if (outcome === 'removed') s.pending = s.pending.filter((p) => p.deviceId !== deviceId);
    if (s.current?.deviceId !== deviceId) return;
    if (outcome !== 'removed') addPending(s, s.current);
    s.current = null;
  });
  return outcome;
}

/**
 * Finish the removals that did not succeed at sign-out. POST /api/devices/:id/unregister { removalKey }: no session,
 * the key the registration answered with is the authority, so it also runs while another account is signed in.
 * Call it when the app starts, after a sign-out and when the app comes back to the front.
 *   'none'     — nothing is pending
 *   'removed'  — the server confirmed, or says there is no such registration left
 *   'gave_up'  — the server refuses the key (the row was registered again since), or the registration never
 *                got a key (an older server): nothing more this phone can do, and it is dropped
 *   'failed'   — no answer, a server fault or "too many requests" for at least one: still pending, try again later
 */
export async function finishPendingPushRemoval(opts?: { baseUrl?: string; fetchImpl?: typeof fetch }): Promise<'none' | 'removed' | 'gave_up' | 'failed'> {
  const { pending } = await readStored();
  if (!pending.length) return 'none';
  const base = opts?.baseUrl ?? apiBase();
  const doFetch = opts?.fetchImpl ?? fetch;
  const drop = (k: KeptRegistration) => change((s) => { s.pending = s.pending.filter((p) => !(p.deviceId === k.deviceId && p.removalKey === k.removalKey)); });
  let removed = false, failed = false;
  for (const k of pending) {
    if (!k.removalKey) { await drop(k); continue; }
    if (!base) { failed = true; continue; }
    const res = await doFetch(`${base}/api/devices/${encodeURIComponent(k.deviceId)}/unregister`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ removalKey: k.removalKey }),
    }).catch(() => null);
    const status = (res as { status?: number } | null)?.status;
    if (res && (res as { ok?: boolean }).ok === true) { await drop(k); removed = true; }
    else if (status === 403 || status === 400 || status === 404) await drop(k);
    else failed = true;
  }
  return failed ? 'failed' : removed ? 'removed' : 'gave_up';
}

/**
 * The kept registration of a login that ended without a sign-out goes the way of a removal that failed: a login that
 * was not to be remembered is gone when the app is ended, and with it the session that could have removed the row.
 * Call it only when it is certain who is signed in: `signedIn` answers with the account, or null when nobody is and
 * the phone keeps no login. It is asked at the moment of the change, so a sign-in meanwhile keeps its registration.
 * A store that cannot be read changes nothing.
 */
export async function removeEndedRegistration(signedIn: () => string | null, opts?: { baseUrl?: string; fetchImpl?: typeof fetch }): Promise<void> {
  let ended = false;
  _changes = _changes.then(async () => {
    const raw = await (await registrationStore()).get(); // unlike readStored, a refusal ends this
    const now = signedIn();
    if (now === null) _signOuts += 1; // an answer still under way belongs to a login that has ended (N53)
    if (!raw) return;
    const s = await readStored();
    if (!s.current || signedIn() !== now) return;
    if (now !== null && (!s.current.owner || s.current.owner === now)) return;
    if (_registeredDeviceId === s.current.deviceId) { _registeredDeviceId = null; _registeredOwner = null; }
    addPending(s, s.current); s.current = null; ended = true;
    await writeStored(s);
  }).catch(() => {});
  await _changes;
  if (ended) await finishPendingPushRemoval(opts);
}

// ── Telegraph §30A.7 (census-telegraph T401) ─────────────────────────────────
// The push registration names the crypto device that registered it
// (x-portava-device-id, the id cryptoIdentity stored on register). The server
// resolves it against this account's own devices and links the token to it, so
// revoking THIS device from another one drops THIS token and no other. Absent
// (no crypto identity yet, or the lookup fails) → no header, and the server
// reports that token as an unlinked gap on revocation rather than guessing.
const DEVICE_ID_HEADER = 'x-portava-device-id';

async function cryptoDeviceHeader(opts?: { deviceId?: string | null }): Promise<Record<string, string>> {
  try {
    let id: string | null;
    if (opts && 'deviceId' in opts) id = opts.deviceId ?? null;
    else {
      const { getRegisteredDeviceId: registeredCryptoDeviceId } = await import('../lib/cryptoIdentity.ts');
      id = await registeredCryptoDeviceId();
    }
    return id ? { [DEVICE_ID_HEADER]: id } : {};
  } catch {
    return {};
  }
}

