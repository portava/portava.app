// The signed-in session as the SDK would persist it (SecureStore) and observe it.
// Maintains the same observer registry initializeMessagingOwnerObserver() keeps
// (read by the REAL observedOwnerSnapshot.ts) and drives the REAL viewer scope.
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setDiscoveryViewerFromSession } from '../../../../../src/services/discoveryViewerScope.ts';
import { APP_DIR, counters } from './bridge.ts';
export type Session = { userId: string; sessionId: string; token: string };
const FILE = join(APP_DIR, 'secure-store', 'session.json');
const observerKey = Symbol.for('portava.messagingOwnerRequest.observer');
const registry = globalThis as any;
const authListeners = new Set<(event: string, session: unknown) => void>();
let current: Session | null = existsSync(FILE) ? JSON.parse(readFileSync(FILE, 'utf8')) : null;
export function initialize() {
  registry[observerKey] = { active: true, observed: true, revision: 0, identity: current ? { ownerId: current.userId, sessionId: current.sessionId } : null };
  setDiscoveryViewerFromSession(current?.userId ?? null);
}
export const session = () => current;
function change(event: string, next: Session | null) {
  current = next;
  if (next) { mkdirSync(join(APP_DIR, 'secure-store'), { recursive: true }); const tmp = `${FILE}.tmp`; writeFileSync(tmp, JSON.stringify(next)); const fd = openSync(tmp, 'r'); fsyncSync(fd); closeSync(fd); renameSync(tmp, FILE); }
  else rmSync(FILE, { force: true });
  const o = registry[observerKey];
  o.identity = next ? { ownerId: next.userId, sessionId: next.sessionId } : null; o.revision += 1;
  setDiscoveryViewerFromSession(next?.userId ?? null);
  for (const l of [...authListeners]) { try { l(event, next ? { user: { id: next.userId } } : null); } catch { /* ignore */ } }
}
export const signIn = (s: Session) => change('SIGNED_IN', s);
export const signOut = () => change('SIGNED_OUT', null);
export function onAuthStateChange(cb: (event: string, session: unknown) => void) {
  authListeners.add(cb); counters.authSubscriptions++;
  return { data: { subscription: { unsubscribe() { if (authListeners.delete(cb)) counters.authSubscriptions--; } } } };
}
