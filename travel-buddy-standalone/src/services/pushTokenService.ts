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
  },
): Promise<boolean> {
  const base = opts?.baseUrl ?? apiBase();
  if (!base) return false;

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

  const doFetch = opts?.fetchImpl ?? fetch;
  const registration = await doFetch(`${base}/api/me/devices`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(await cryptoDeviceHeader(opts)) },
    body: JSON.stringify({ pushToken, platform: 'expo', ...(typeof opts?.iosTimeSensitive === 'boolean' ? { capabilities: { iosTimeSensitive: opts.iosTimeSensitive } } : {}) }),
  }).catch(() => null); await rememberRegisteredDevice(registration); return (registration as { ok?: boolean } | null)?.ok === true; // TM-social PLAT-F20: sign-out needs this device's row id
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

interface StoredRegistration { deviceId: string; removalKey: string | null; pendingRemoval: boolean }

/** Where the registration is kept on the phone. Injected in tests; the app uses the secure store. */
export interface RegistrationStore { get(): Promise<string | null>; set(value: string): Promise<void>; clear(): Promise<void> }

const REGISTRATION_KEY = 'portava:push_registration_v1';
let _testStore: RegistrationStore | null = null;

/** Test seam: where the registration is kept. Pass null to restore the secure store. */
export function _setTestRegistrationStore(store: RegistrationStore | null): void { _testStore = store; }

async function registrationStore(): Promise<RegistrationStore> {
  if (_testStore) return _testStore;
  const { getSecure, setSecure, deleteSecure } = await import('../lib/secureStore.ts');
  return { get: () => getSecure(REGISTRATION_KEY), set: (v) => setSecure(REGISTRATION_KEY, v), clear: () => deleteSecure(REGISTRATION_KEY) };
}

async function readStored(): Promise<StoredRegistration | null> {
  try {
    const raw = await (await registrationStore()).get();
    const v = raw ? (JSON.parse(raw) as Partial<StoredRegistration>) : null;
    if (!v || typeof v.deviceId !== 'string' || !v.deviceId) return null;
    return { deviceId: v.deviceId, removalKey: typeof v.removalKey === 'string' && v.removalKey ? v.removalKey : null, pendingRemoval: v.pendingRemoval === true };
  } catch { return null; }
}

async function writeStored(v: StoredRegistration | null): Promise<void> {
  try { const store = await registrationStore(); if (v) await store.set(JSON.stringify(v)); else await store.clear(); }
  catch { /* storage is best effort: the server's own check is the first line */ }
}

let _registeredDeviceId: string | null = null;

async function rememberRegisteredDevice(res: unknown): Promise<void> {
  const r = res as { ok?: boolean; json?: () => Promise<unknown> } | null;
  if (!r || r.ok !== true || typeof r.json !== 'function') return;
  const body = (await r.json().catch(() => null)) as { deviceId?: unknown; removalKey?: unknown } | null;
  if (!body || typeof body.deviceId !== 'string' || !body.deviceId) return;
  _registeredDeviceId = body.deviceId;
  // A new registration replaces whatever was kept, a pending removal included: the server gave this phone's address to
  // the account that just registered, and an older key no longer matches the renewed row.
  await writeStored({ deviceId: body.deviceId, removalKey: typeof body.removalKey === 'string' && body.removalKey ? body.removalKey : null, pendingRemoval: false });
}

/** The notification_devices row this app registered in this session, if any. */
export function getRegisteredDeviceId(): string | null {
  return _registeredDeviceId;
}

/** Test seam — reset the remembered device id (memory only; the kept copy is the test store's). */
export function _resetRegisteredDevice(): void {
  _registeredDeviceId = null;
}

/**
 * Remove this device's push registration BEFORE the session is torn down —
 * DELETE /me/devices/:id needs the outgoing user's bearer token.
 *
 * Best-effort by design: sign-out must never be blocked by the network, so the
 * call is bounded by `timeoutMs` and every failure is swallowed. The outcome is
 * returned so it can be observed (and tested) rather than assumed:
 *   'none'     — no registration is known, in memory or kept on the phone
 *   'removed'  — the server confirmed the delete
 *   'failed'   — the server refused or the network failed
 *   'timeout'  — no answer within the bound; sign-out proceeds anyway
 * After 'failed' and 'timeout' the removal is kept as pending and finished by
 * finishPendingPushRemoval.
 */
export async function unregisterPushDeviceOnSignOut(opts?: {
  /** Defaults to notifications.unregisterDevice (DELETE /api/me/devices/:id). */
  unregister?: (deviceId: string) => Promise<boolean>;
  timeoutMs?: number;
}): Promise<'none' | 'removed' | 'failed' | 'timeout'> {
  const budget = opts?.timeoutMs ?? 4000;
  const deadline = Date.now() + budget;
  const fromMemory = _registeredDeviceId;
  // D38-1: after a restart whose registration failed, the id is only on the phone. The read shares the bound.
  const kept = fromMemory ? null : await Promise.race([readStored(), new Promise<null>((resolve) => setTimeout(() => resolve(null), Math.min(budget, 500)))]);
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
  if (outcome === 'removed') { _registeredDeviceId = null; await settleStored(deviceId, 'removed'); }
  else await settleStored(deviceId, 'pending');
  return outcome;
}

/** Bring the kept copy in line with a sign-out's outcome, unless a newer registration has replaced it. */
async function settleStored(deviceId: string, to: 'removed' | 'pending'): Promise<void> {
  const kept = await readStored();
  if (!kept || kept.deviceId !== deviceId) return;
  await writeStored(to === 'removed' ? null : { ...kept, pendingRemoval: true });
}

/**
 * Finish a removal that did not succeed at sign-out. POST /api/devices/:id/unregister { removalKey }: no session,
 * the key the registration answered with is the authority. Call it when the app starts and when it reconnects.
 *   'none'     — nothing is pending
 *   'removed'  — the server confirmed, or says there is no such registration left
 *   'gave_up'  — the server refuses the key (the row was registered again since), or this registration never
 *                got a key (an older server): nothing more this phone can do, and the pending mark is dropped
 *   'failed'   — no answer or a server fault: still pending, try again later
 */
export async function finishPendingPushRemoval(opts?: { baseUrl?: string; fetchImpl?: typeof fetch }): Promise<'none' | 'removed' | 'gave_up' | 'failed'> {
  const kept = await readStored();
  if (!kept || !kept.pendingRemoval) return 'none';
  if (!kept.removalKey) { await dropPending(kept); return 'gave_up'; }
  const base = opts?.baseUrl ?? apiBase();
  if (!base) return 'failed';
  const doFetch = opts?.fetchImpl ?? fetch;
  const res = await doFetch(`${base}/api/devices/${encodeURIComponent(kept.deviceId)}/unregister`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ removalKey: kept.removalKey }),
  }).catch(() => null);
  const status = (res as { status?: number } | null)?.status;
  if (res && (res as { ok?: boolean }).ok === true) { await dropPending(kept); return 'removed'; }
  if (status === 403 || status === 400 || status === 404) { await dropPending(kept); return 'gave_up'; }
  return 'failed';
}

/** Drop the kept copy if it is still the one that was read. */
async function dropPending(was: StoredRegistration): Promise<void> {
  const now = await readStored();
  if (now && now.deviceId === was.deviceId && now.pendingRemoval) await writeStored(null);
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

