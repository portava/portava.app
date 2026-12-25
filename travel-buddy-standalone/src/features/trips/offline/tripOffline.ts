/**
 * §18 offline on the client — the bundle stored, the queue kept, the replay
 * on reconnect. census-trips TR334 (the client's half), TR343, TR349,
 * TR421, TR432.
 *
 * WHAT THE CLIENT KEEPS AND WHAT IT MAY SAY
 * ==========================================
 * The server issues a signed, versioned bundle (§18.1); the client stores it
 * as issued — signature and all — and never re-signs or edits it, because
 * the server checks that signature on replay. What the client can judge is
 * the bundle's age and version, with the same rule the server uses
 * (`bundleStaleness`, a mirror of TripOfflineBundle.ts): expired, or behind
 * the trip's current version, is STALE, said as such, and still shown —
 * §18.1: the last certified context beats no context, as long as it is not
 * drawn as current.
 *
 * THE QUEUE IS §18.3'S, NOT A RETRY LOOP
 * ======================================
 * A queued operation carries its own idempotency key and the trip version it
 * was made against. On reconnect the server decides per operation — replay,
 * revalidate, reject — and the client applies THAT decision: a replayed or
 * duplicate operation leaves the queue as done; a rejected one leaves it
 * with the server's reason; a conflicted one (TRIP_VERSION_CONFLICT) leaves
 * it as a conflict the user must look at, never as an overwrite; one the
 * server asks to revalidate stays, marked, until the user confirms it
 * against the current trip; one refused because the kernel is off stays,
 * unmarked, for a later reconnect. Nothing is replayed twice by the client
 * on its own authority.
 */
import {currentDiscoveryScope, isCurrentDiscoveryScope, viewerKeyForToken, type DiscoveryScope} from '../../../services/discoveryViewerScope.ts';
import { isConfigured, apiBase, bearerToken } from '../shared/auth.ts'; import { appLocale, formatStoredInstant, tr } from '../../../i18n/index.ts'; import { failedRequestText } from '../../../lib/failedRequestText.ts';

/* ── types, the server's ────────────────────────────────────────────────── */

export interface BundleContents {
  nextCommitments: { id: string; type: string; title: string | null; startsAt: string | null; requiredArrivalAt: string | null; placeName: string | null }[];
  activePlan: { id: string; title: string; status: string; dayDate: string | null; startsAt: string | null; endsAt: string | null; locationName: string | null } | null;
  plans: { id: string; title: string; status: string; dayDate: string | null; startsAt: string | null; endsAt: string | null; locationName: string | null; /** Only of somebody else's private plan: whether this person may finish it. */ mayChange?: boolean }[];
  meetingPoints: { id: string; label: string; lat: number; lng: number; meetAt: string | null; purpose: string; myArrivalState: string | null }[];
  criticalAddresses: { kind: string; id: string; title: string; address: string; at: string | null }[];
  /** §18.1's "selected route": §62's route chain, the trip's own plan in order. Null when the server could not read it, and `notCarried.selectedRoute` says why. */
  selectedRoute: {
    decisionId: string; partySize: number; disclosure: string;
    stops: { planItemId: string; title: string | null; startsAt: string | null; endsAt: string | null; locationName: string | null }[];
    hops: { from: string; to: string; departAt: string | null; boundMinutes: number | null; expectedMinutes: number | null; unknownReason: string | null; arrivalAtBound: string | null; expectedArrivalAt: string | null; band: string | null }[];
    unplaced: { planItemId: string; reason: string }[];
  } | null;
  /** §18.1's "most recent certified context": the §7.3 windows as the engine last read them, with the decision they were read as. */
  certifiedContext: {
    sourceTripVersion: number; certifiedAt: string; reading: string;
    freeWindows: { id: string; beginsAt: string; endsAt: string; durationMinutes: number; certified: boolean; confidence: string; participants: string[]; afterCommitmentId: string | null; beforeCommitmentId: string | null; reservedMinutes: number | null }[] | null;
    windowsDecisionId: string | null;
    windowsReading: string;
  };
}
export interface TripOfflineBundle {
  viewerId?: string;
  bundleSchemaVersion: number;
  tripId: string;
  sourceTripVersion: number;
  generatedAt: string;
  expiresAt: string;
  contents: BundleContents;
  notCarried: Record<string, string>;
}
export interface SignedBundle { bundle: TripOfflineBundle; signature: string; algorithm: string; readings?: Record<string, string> }

export type BundleRead =
  | { state: 'ok'; signed: SignedBundle }
  | { state: 'off' }
  | { state: 'revoked' }
  | { state: 'unavailable'; detail: string; reason?: string };

export interface BundleStaleness { stale: boolean; because: 'expired' | 'version_behind' | null; detail: string }

/** The server's rule, mirrored (TripOfflineBundle.ts bundleStaleness). */
export function bundleStaleness(b: Pick<TripOfflineBundle, 'sourceTripVersion' | 'generatedAt' | 'expiresAt'>, now: number, currentTripVersion: number | null): BundleStaleness {
  const expires = Date.parse(b.expiresAt);
  if (!Number.isFinite(expires) || now > expires) {
    return { stale: true, because: 'expired', detail: tr('tripLive.theOfflineCopyExpiredLastCertifiedContext', { expiresAt: formatStoredInstant(b.expiresAt) }) };
  }
  if (currentTripVersion !== null && b.sourceTripVersion < currentTripVersion) {
    return { stale: true, because: 'version_behind', detail: tr('tripLive.theOfflineCopyReadTripVersionTrip', { sourceTripVersion: b.sourceTripVersion, currentTripVersion }) };
  }
  return { stale: false, because: null, detail: tr('tripLive.theOfflineCopyCurrentReadVersionValid', { sourceTripVersion: b.sourceTripVersion, expiresAt: formatStoredInstant(b.expiresAt) }) };
}

function looksLikeSigned(b: unknown): b is SignedBundle {
  const s = b as Partial<SignedBundle> | null;
  const bd = s?.bundle as Partial<TripOfflineBundle> | undefined;
  return !!s && typeof s === 'object' && typeof s.signature === 'string' && !!bd && typeof bd.tripId === 'string'
    && typeof bd.sourceTripVersion === 'number' && typeof bd.generatedAt === 'string' && typeof bd.expiresAt === 'string'
    && !!bd.contents && Array.isArray(bd.contents.plans) && Array.isArray(bd.contents.criticalAddresses);
}

async function discardRevokedCopy(tripId:string,scope:DiscoveryScope,status:number,body:{reason?:string;error?:string}|null) {
  if (!((status===403 && body?.reason==='TRIP_AUTH_NOT_CREW') || (status===404 && body?.error==='not_found'))) return false;
  const key=storageKey('bundle',tripId,scope);
  latestBundleRead.delete(key);
  await (await store()).removeItem(key);
  await (await store()).removeItem(storageKey('version',tripId,scope));
  const map = await import('../../map/cache/offlineBaseMap.ts');
  await map.removeBaseMapRegion('trip:'+encodeURIComponent(scope.viewer!)+':'+tripId);
  return true;
}

export async function fetchOfflineBundle(tripId: string): Promise<BundleRead> {
  if (!isConfigured() || !apiBase()) return { state: 'off' };
  const scope = currentDiscoveryScope();
  const token = await bearerToken();
  if (!token || !signedIn(scope) || viewerKeyForToken(token) !== scope.viewer || !isCurrentDiscoveryScope(scope)) return { state: 'off' };
  const key=storageKey('bundle',tripId,scope);
  const request=Symbol();
  latestBundleRead.set(key,request);
  try {
    const res = await fetch(`${apiBase()}/api/trips/${tripId}/offline-bundle`, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { error?: string; reason?: string; message?: string } | null;
      if (await discardRevokedCopy(tripId,scope,res.status,body)) return {state:'revoked'};
      if (res.status === 404 && (body?.error === 'feature_disabled' || body?.reason === 'FEATURE_DISABLED')) return { state: 'off' };
      return { state: 'unavailable', detail: body?.message ?? `HTTP ${res.status}`, reason: body?.reason };
    }
    const body: unknown = await res.json().catch(() => null);
    if (!looksLikeSigned(body) || body.bundle.tripId !== tripId ||
      (body.bundle.viewerId !== undefined && 'u:'+body.bundle.viewerId !== scope.viewer) || latestBundleRead.get(key)!==request || !isCurrentDiscoveryScope(scope)) return { state: 'unavailable', detail: tr('tripLive.unreadableResponse') };
    issuedTo.set(body,{scope,request});
    return { state: 'ok', signed: body };
  } catch (e: any) {
    return { state: 'unavailable', detail: failedRequestText(e) };
  }
}

/* ── storage, injectable ────────────────────────────────────────────────── */

export interface KeyValueStore {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}
let _store: KeyValueStore | null = null;
/** Test seam: a store to use instead of AsyncStorage; null restores. */
export function _setStore(s: KeyValueStore | null): void { _store = s; }
export function memoryStore(): KeyValueStore {
  const m = new Map<string, string>();
  return { async getItem(k) { return m.get(k) ?? null; }, async setItem(k, v) { m.set(k, v); }, async removeItem(k) { m.delete(k); } };
}
async function store(): Promise<KeyValueStore> {
  if (_store) return _store;
  const mod = await import('@react-native-async-storage/async-storage');
  return (mod.default ?? mod) as unknown as KeyValueStore;
}
const issuedTo = new WeakMap<SignedBundle,{scope:DiscoveryScope;request:symbol}>();
const latestBundleRead = new Map<string,symbol>();
const signedIn = (scope:DiscoveryScope) => Boolean(scope.viewer?.startsWith('u:'));
function storageKey(kind:'bundle'|'queue'|'version',tripId:string,scope:DiscoveryScope) {
  if (!signedIn(scope)) throw new Error(tr('tripLive.signAccessOfflineTrip'));
  return 'trips:offline:'+kind+':v2:'+encodeURIComponent(scope.viewer!)+':'+tripId;
}

export interface StoredBundle { signed: SignedBundle; storedAt: string; replayVersion?: number }

export async function storeBundle(tripId: string, signed: SignedBundle, now = Date.now()): Promise<StoredBundle> {
  const issued = issuedTo.get(signed);
  const scope = issued?.scope ?? currentDiscoveryScope();
  const storage=await store();
  if (!isCurrentDiscoveryScope(scope) || signed.bundle.tripId !== tripId) throw new Error(tr('tripLive.tripOrAccountChanged'));
  const rec: StoredBundle = { signed, storedAt: new Date(now).toISOString() };
  const key=storageKey('bundle',tripId,scope);
  if (issued && latestBundleRead.get(key)!==issued.request) throw new Error(tr('tripLive.theSavedCopySuperseded'));
  await storage.setItem(key, JSON.stringify(rec));
  return rec;
}
export async function loadStoredBundle(tripId: string): Promise<StoredBundle | null> {
  const scope = currentDiscoveryScope();
  if (!signedIn(scope)) return null;
  const storage=await store();
  const [raw,latest]=await Promise.all([storage.getItem(storageKey('bundle',tripId,scope)),storage.getItem(storageKey('version',tripId,scope))]);
  if (!raw || !isCurrentDiscoveryScope(scope)) return null;
  try {
    const rec = JSON.parse(raw) as StoredBundle;
    if (!looksLikeSigned(rec?.signed) || rec.signed.bundle.tripId !== tripId || typeof rec.storedAt !== 'string') return null;
    return Number.isSafeInteger(Number(latest)) && Number(latest)>rec.signed.bundle.sourceTripVersion
      ? {...rec,replayVersion:Number(latest)} : rec;
  } catch { return null; }
}

/* ── the queue ──────────────────────────────────────────────────────────── */

export interface QueuedTripOperation {
  operationId: string;
  tripId: string;
  expectedTripVersion: number | null;
  type: string;
  payload: Record<string, unknown>;
  clientOccurredAt: string;
  idempotencyKey: string;
}
export type QueuedState = 'pending' | 'revalidate' | 'held' | 'conflict';
export interface QueuedEntry { op: QueuedTripOperation; state: QueuedState; /** What the server said. Our own words for a state are the card's: the queue is stored. */ note: string | null; conflictVersion?: number }
export interface SettledEntry { op: QueuedTripOperation; outcome: 'replayed' | 'duplicate' | 'rejected' | 'conflict'; reasonCode: string | null; detail: string | null }

export const QUEUE_MAX_OPERATIONS = 50;

function uuid(): string {
  const c = (globalThis as any).crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  const h = () => Math.floor(Math.random() * 0x10000).toString(16).padStart(4, '0');
  return `${h()}${h()}-${h()}-4${h().slice(1)}-${(8 + Math.floor(Math.random() * 4)).toString(16)}${h().slice(1)}-${h()}${h()}${h()}`;
}

export async function loadQueue(tripId:string, scope=currentDiscoveryScope()):Promise<QueuedEntry[]> {
  if (!signedIn(scope) || !isCurrentDiscoveryScope(scope)) return [];
  const raw = await (await store()).getItem(storageKey('queue',tripId,scope));
  if (!raw || !isCurrentDiscoveryScope(scope)) return [];
  try { const q=JSON.parse(raw); return Array.isArray(q) ? q.filter(e=>e?.op?.tripId===tripId) : []; } catch { return []; }
}
const queueWrites = new Map<string,Promise<void>>();
async function editQueue<T>(tripId:string,scope:DiscoveryScope,edit:(rows:QueuedEntry[])=>{rows:QueuedEntry[];result:T;replayVersion?:number}):Promise<T> {
  const key = storageKey('queue',tripId,scope);
  const work = (queueWrites.get(key) ?? Promise.resolve()).then(async()=>{
    const storage = await store();
    const rows = await loadQueue(tripId,scope);
    if (!isCurrentDiscoveryScope(scope)) throw new Error(tr('tripLive.theSignedTravelerChanged'));
    const update = edit(rows);
    // Persist the acknowledged version before removing completed operations.
    // A crash between writes replays the original keys, never a new completion.
    if (update.replayVersion !== undefined && Number.isSafeInteger(update.replayVersion)) {
      const marker=storageKey('version',tripId,scope);
      const previous=Number(await storage.getItem(marker));
      if (!isCurrentDiscoveryScope(scope)) throw new Error(tr('tripLive.theSignedTravelerChanged'));
      if (update.replayVersion>previous) await storage.setItem(marker,String(update.replayVersion));
    }
    await storage.setItem(key,JSON.stringify(update.rows));
    return update.result;
  });
  const done = work.then(()=>{},()=>{});
  queueWrites.set(key,done);
  try { return await work; }
  finally { if (queueWrites.get(key)===done) queueWrites.delete(key); }
}

/**
 * Queue an operation to replay on reconnect. The version it was made against
 * comes from the stored bundle when one exists — §18.4's canonical version as
 * the client last saw it — so a later replay can be a conflict, never an
 * overwrite. Refused, not truncated, past the server's queue limit.
 */
export async function enqueueOperation(
  tripId: string,
  input: { type: string; payload?: Record<string, unknown>; idempotencyKey?: string; expectedTripVersion?: number | null; now?: number; operationId?: string },
): Promise<{ ok: true; entry: QueuedEntry } | { ok: false; reason: 'QUEUE_FULL'|'ACCOUNT_CHANGED'; detail: string }> {
  const scope=currentDiscoveryScope();
  if (!signedIn(scope)) return {ok:false,reason:'ACCOUNT_CHANGED',detail:tr('tripLive.signBeforeQueuingTripChange')};
  const stored = input.expectedTripVersion === undefined ? await loadStoredBundle(tripId) : null;
  const op: QueuedTripOperation = {
    operationId: input.operationId ?? uuid(), tripId, type: input.type, payload: input.payload ?? {},
    expectedTripVersion: input.expectedTripVersion !== undefined ? input.expectedTripVersion : (stored?.signed.bundle.sourceTripVersion ?? null),
    clientOccurredAt: new Date(input.now ?? Date.now()).toISOString(),
    idempotencyKey: input.idempotencyKey ?? `offline:${tripId}:${input.operationId ?? uuid()}`,
  };
  const entry: QueuedEntry = { op, state: 'pending', note: null };
  try {
    return await editQueue<Awaited<ReturnType<typeof enqueueOperation>>>(tripId,scope,rows=>{
      if(rows.length>=QUEUE_MAX_OPERATIONS) return {rows,result:{ok:false,reason:'QUEUE_FULL',detail:tr('tripLive.reconnectBeforeQueuingMoreChanges')}};
      return {rows:[...rows,entry],result:{ok:true,entry}};
    });
  } catch (error) {
    if(isCurrentDiscoveryScope(scope)) throw error;
    return {ok:false,reason:'ACCOUNT_CHANGED',detail:tr('tripLive.theSignedTravelerChanged')};
  }
}

export interface ReplayOutcome {
  state: 'replayed';
  currentVersion: number | null;
  counts: Record<string, number>;
  settled: SettledEntry[];
  /** Still in the queue after the server's decisions, with why. */
  remaining: QueuedEntry[];
  reading: string | null;
}
export type ReplayResult = ReplayOutcome | {state:'revoked'} | { state: 'nothing_queued' } | { state: 'off' } | { state: 'unavailable'; detail: string; reason?: string };

interface ServerResult { currentVersion?: number; operationId: string; type: string; decision: 'replay' | 'revalidate' | 'reject'; ok?: boolean; duplicate?: boolean; reasonCode?: string | null; detail?: string | null; version?: number }

/** Apply the server's per-operation decisions to the queue — pure, pinned. */
export function applyReplayResults(queue: QueuedEntry[], results: ServerResult[]): { remaining: QueuedEntry[]; settled: SettledEntry[] } {
  const byId = new Map(results.map((r) => [r.operationId, r]));
  const remaining: QueuedEntry[] = []; const settled: SettledEntry[] = [];
  for (const e of queue) {
    // A delayed duplicate response cannot consume an edit awaiting human review.
    if (e.state === 'conflict') { remaining.push(e); continue; }
    const r = byId.get(e.op.operationId);
    if (!r) { remaining.push(e); continue; }
    if (r.decision === 'replay' && r.ok) { settled.push({ op: e.op, outcome: r.duplicate ? 'duplicate' : 'replayed', reasonCode: null, detail: r.detail ?? null }); continue; }
    if (r.reasonCode === 'TRIP_VERSION_CONFLICT') {
      settled.push({op:e.op,outcome:'conflict',reasonCode:r.reasonCode,detail:r.detail ?? null});
      remaining.push({op:e.op,state:'conflict',note:r.detail ?? null,
        ...(Number.isSafeInteger(r.currentVersion) ? {conflictVersion:r.currentVersion} : {})});
      continue;
    }
    if (r.decision === 'reject') { settled.push({ op: e.op, outcome: 'rejected', reasonCode: r.reasonCode ?? 'TRIP_OFFLINE_QUEUE_REJECTED', detail: r.detail ?? null }); continue; }
    if (r.decision === 'revalidate') { remaining.push({ ...e, state: 'revalidate', note: r.detail ?? null }); continue; }

    if (r.reasonCode === 'TRIP_KERNEL_UNAVAILABLE') { remaining.push({ ...e, state: 'held', note: r.detail ?? null }); continue; }
    settled.push({ op: e.op, outcome: 'rejected', reasonCode: r.reasonCode ?? null, detail: r.detail ?? null });
  }
  return { remaining, settled };
}

/** Replay the queue through POST /operations with the stored bundle, and keep what the server said to keep. */
export async function replayQueue(tripId: string, opts: { onlyPending?: boolean } = {}): Promise<ReplayResult> {
  const scope=currentDiscoveryScope();
  const queue = await loadQueue(tripId,scope);
  const toSend = queue.filter(e => e.state !== 'conflict' && (!(opts.onlyPending ?? true) || e.state !== 'revalidate'));
  if (toSend.length === 0) return { state: 'nothing_queued' };
  if (!isConfigured() || !apiBase()) return { state: 'off' };
  const token = await bearerToken();
  if (!token || viewerKeyForToken(token)!==scope.viewer || !isCurrentDiscoveryScope(scope)) return {state:'off'};
  const stored = await loadStoredBundle(tripId);
  if (!isCurrentDiscoveryScope(scope)) return {state:'off'};
  try {
    const res = await fetch(`${apiBase()}/api/trips/${tripId}/operations`, {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ operations: toSend.map((e) => e.op), ...(stored ? { bundle: { bundle: stored.signed.bundle, signature: stored.signed.signature } } : {}) }),
    });
    const body = (await res.json().catch(() => null)) as { tripId?: string; results?: ServerResult[]; currentVersion?: number; counts?: Record<string, number>; reading?: string; error?: string; reason?: string; message?: string } | null;
    if (!res.ok) {
      if (await discardRevokedCopy(tripId,scope,res.status,body)) return {state:'revoked'};
      if (res.status === 404 && (body?.error === 'feature_disabled' || body?.reason === 'FEATURE_DISABLED')) return { state: 'off' };
      return { state: 'unavailable', detail: body?.message ?? `HTTP ${res.status}`, reason: body?.reason };
    }
    if (!body || (body.tripId!==undefined && body.tripId!==tripId) || !Array.isArray(body.results)) return { state: 'unavailable', detail: tr('tripLive.unreadableResponse') };
    const sent = new Set(toSend.map(entry=>entry.op.operationId));
    const results = body.results.filter(r=>sent.has(r.operationId)).map(r => ({
      ...r, currentVersion: r.currentVersion ?? body.currentVersion ?? undefined,
    }));
    const {remaining,settled} = await editQueue(tripId,scope,rows=>{
      const result=applyReplayResults(rows,results);
      return {rows:result.remaining,result,replayVersion:body.currentVersion};
    });
    return { state: 'replayed', currentVersion: typeof body.currentVersion === 'number' ? body.currentVersion : null, counts: body.counts ?? {}, settled, remaining, reading: body.reading ?? null };
  } catch (e: any) {
    return { state: 'unavailable', detail: failedRequestText(e) };
  }
}

// Resolve only a definitive version refusal. Uncertain operations retain their
// original idempotency key until the owner returns a decision.
export async function resolveOfflineConflict(tripId:string, operationId:string, reviewedVersion:number | 'discard'):Promise<boolean> {
  const scope=currentDiscoveryScope();
  if (!signedIn(scope)) return false;
  return editQueue(tripId,scope,rows=>{
    const index=rows.findIndex(e=>e.state==='conflict' && e.op.operationId===operationId);
    const entry=rows[index];
    if (!entry) return {rows,result:false};
    const next=rows.slice();
    if (reviewedVersion==='discard') next.splice(index,1);
    else {
      if (!Number.isSafeInteger(reviewedVersion) || reviewedVersion < (entry.conflictVersion ?? 0) ||
          reviewedVersion <= (entry.op.expectedTripVersion ?? -1)) return {rows,result:false};
      const id=uuid();
      next[index]={state:'pending',note:null,op:{...entry.op,expectedTripVersion:reviewedVersion,
        operationId:id,idempotencyKey:'offline:'+tripId+':'+id,clientOccurredAt:new Date().toISOString()}};
    }
    return {rows:next,result:true};
  });
}

/** A revalidated operation is re-queued as pending with the version the user confirmed against. */
export async function revalidateOperation(tripId: string, operationId: string, currentTripVersion: number): Promise<boolean> {
  const scope=currentDiscoveryScope();
  if(!signedIn(scope)) return false;
  return editQueue(tripId,scope,rows=>{
    let found=false;
    const next=rows.map(entry=>{
      if(entry.op.operationId!==operationId || entry.state!=='revalidate') return entry;
      found=true;
      return {...entry,op:{...entry.op,expectedTripVersion:currentTripVersion},state:'pending' as const,note:null};
    });
    return {rows:next,result:found};
  });
}

/** After this person left the trip: nothing of it stays on their device, and what they had not sent is not sent any more. */
export async function forgetTripCopy(tripId:string):Promise<void> {
  const scope=currentDiscoveryScope();
  if (!signedIn(scope)) return;
  await editQueue(tripId,scope,()=>({rows:[],result:undefined}));
  await discardRevokedCopy(tripId,scope,404,{error:'not_found'}); // the same removal as when the server says that this person is not on the trip
}

/** Why this copy does not hold the whole plan, in the server's words; null when it does. */
export const plansUnread = (b: Pick<TripOfflineBundle, 'notCarried'>): string | null => (b.notCarried?.plans ? copyNote(b.notCarried.plans, tr('tripLive.plansNotChecked')) : b.notCarried?.reservations ? copyNote(b.notCarried.reservations, tr('tripLive.bookingsNotChecked')) : null);

/** Why something is not in the copy. The server signs its English words together with the copy; another language has its own. */
export function copyNote(signed: string, own: string): string {
  return appLocale() === 'en' ? signed : own;
}
