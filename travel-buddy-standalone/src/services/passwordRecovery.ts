import type { Session } from '@supabase/supabase-js';
import { supabase } from '../lib/supabase.ts';
import { recoveryLinkAction, routeOf, RECOVERY_ROUTE } from '../lib/recoveryLink.ts';
import { messagingSessionIdentity as identity } from './messagingOwnerRequest.ts';
import { matchesCurrentSession, sessionBoundAuth } from './apiToken.ts';
import { changePassword } from './auth.ts';
import { unregisterPushDeviceOnSignOut, requestPushRegistration } from './pushTokenService.ts';

type Identity = NonNullable<ReturnType<typeof identity>>;
type Recovery = Identity & { readonly expiresAt: number };
type Phase = 'waiting' | 'ready' | 'submitting' | 'expired' | 'ending' | 'retrySignOut' | 'done';
type Snapshot = { phase: Phase; grant: Recovery | null; error?: string };

// In-memory evidence for one reset. Never store the URL, token or password.
let snapshot: Snapshot = { phase: 'waiting', grant: null };
const listeners = new Set<() => void>();
export function recoverySnapshot() { return snapshot; }
export function subscribeRecovery(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    const released = snapshot;
    // Allow an immediate React resubscription, but never keep an abandoned
    // form usable on a later visit. Already dispatched writes still settle.
    void Promise.resolve().then(() => {
      if (!listeners.size && released.phase === 'ready') dismissRecovery(released);
    });
  };
}
function publish(phase: Phase, grant: Recovery | null = null, error?: string) {
  snapshot = { phase, grant, error };
  for (const listener of listeners) listener();
}
function same(a: Identity | null, b: Identity | null) {
  return !!a && !!b && a.ownerId === b.ownerId && a.sessionId === b.sessionId;
}
export function dismissRecovery(previous: Snapshot) {
  if (snapshot === previous) publish('expired');
}

// The root observer survives account and age checks. A form mounted before
// those checks finish can disappear when the account changes. Keep a verified
// reset pending until the gated navigator can actually present it.
export function presentRecovery(ownerId: string | null): boolean {
  const { phase, grant } = snapshot;
  if (phase !== 'waiting' || !grant || !ownerId || grant.ownerId !== ownerId) return false;
  if (Date.now() >= grant.expiresAt) {
    publish('expired');
    return false;
  }
  publish('ready', grant);
  return true;
}

export function observeRecovery(requestPresentation: () => void) {
  let observing = true;
  type Exchange = { before?: Identity | null; repeated?: boolean; seen: Identity | null; conflict: boolean; recovery: boolean };
  let exchange: Exchange | null = null;
  function grant(session: Session | null) {
    const who = identity(session);
    const expiresAt = (session?.expires_at ?? 0) * 1000;
    if (!who || !Number.isFinite(expiresAt) || expiresAt <= Date.now()) return publish('expired');
    publish('waiting', { ...who, expiresAt });
    requestPresentation();
  }

  const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
    if (!observing || event === 'INITIAL_SESSION') return;
    const who = identity(session);
    if (exchange) {
      // The login that was there before the link: at a cold start the SDK announces it again, or
      // that it has ended, while the link is already being handled. That is no second login.
      if (exchange.before === undefined) return;
      if (!exchange.seen && same(exchange.before, who)) { exchange.repeated = true; return; }
      if (!who || (exchange.seen && !same(exchange.seen, who))) exchange.conflict = true;
      exchange.seen = who;
      if (event === 'PASSWORD_RECOVERY') exchange.recovery = true;
      return;
    }
    if (event === 'PASSWORD_RECOVERY') return grant(session);
    if (event === 'SIGNED_OUT' && snapshot.phase === 'ending') return publish('done');
    if (snapshot.phase === 'done' && session) return publish('expired');
    if (snapshot.grant && (event === 'SIGNED_OUT' || !same(snapshot.grant, who))) publish('expired');
  });

  async function handleLink(url: string) {
    if (!observing || exchange || snapshot.phase === 'submitting' || snapshot.phase === 'ending') return;
    const action = recoveryLinkAction(url);
    if (!action) {
      if (routeOf(url) === RECOVERY_ROUTE) publish('expired');
      return;
    }
    const pending: Exchange = { seen: null, conflict: false, recovery: false };
    exchange = pending;
    publish('waiting');
    try {
      // Waits for the SDK's own start, in which it reads, refreshes or gives up the stored login.
      let before: Identity | null = null;
      await matchesCurrentSession((session) => { before = identity(session); return true; });
      pending.before = before;
      if (!observing) return;
      const result = action.kind === 'pkce'
        ? await supabase.auth.exchangeCodeForSession(action.code)
        : await supabase.auth.setSession({ access_token: action.accessToken, refresh_token: action.refreshToken });
      if (!observing) return;
      // The native implicit exchange emits SIGNED_IN. Only accept it as
      // part of this exact reset link and its matching SDK acknowledgement.
      // PKCE must additionally carry the SDK's recovery event. A link opened twice
      // belongs to the login that is already there.
      const announced = pending.seen ?? (pending.repeated ? pending.before! : null);
      if (result.error || pending.conflict || !same(announced, identity(result.data.session))
        || (action.kind === 'pkce' && !pending.recovery)) return publish('expired');
      grant(result.data.session);
    } catch {
      if (observing) publish('expired');
    } finally {
      exchange = null;
    }
  }
  return { handleLink, dispose() {
    observing = false;
    subscription.unsubscribe();
    publish('waiting');
  } };
}

export async function endRecovery(grant: Recovery) {
  if (snapshot.grant !== grant || snapshot.phase !== 'retrySignOut') return;
  publish('ending', grant);
  let removalMade = false;
  try {
    const current = await matchesCurrentSession(session => same(grant, identity(session)));
    if (snapshot.grant !== grant) return;
    if (!current) return publish('expired');
    // D38-1, review N54: this sign-out removes the push registration too (bounded; a failure is finished later).
    await unregisterPushDeviceOnSignOut({ timeoutMs: 2500 }).catch(() => 'failed');
    removalMade = true;
    // Review N61, N66: whenever no sign-out follows the removal (the grant was replaced, the sign-out was refused or
    // threw), somebody is still signed in on this phone, and the registration removed above is made again.
    if (snapshot.grant !== grant) { requestPushRegistration(); return; }
    const { error } = await supabase.auth.signOut();
    if (error) requestPushRegistration();
    if (snapshot.grant === grant) publish(error ? 'retrySignOut' : 'done', error ? grant : null);
  } catch {
    if (removalMade) requestPushRegistration();
    if (snapshot.grant === grant) publish('retrySignOut', grant);
  }
}

export async function submitRecovery(grant: Recovery, password: string) {
  if (snapshot.grant !== grant || snapshot.phase !== 'ready') return;
  if (Date.now() >= grant.expiresAt) return publish('expired');
  publish('submitting', grant);
  const matches = (session: Session) => snapshot.grant === grant && Date.now() < grant.expiresAt && same(grant, identity(session));
  try {
    const bound = await sessionBoundAuth(matches);
    if (snapshot.grant !== grant) return;
    if (!bound || Date.now() >= grant.expiresAt) return publish('expired');
    const result = await changePassword(password, bound);
    if (snapshot.grant !== grant) return;
    if (result.error) return publish('ready', grant, 'The password update was not confirmed. Please try again.');
    if (result.userId !== grant.ownerId) return publish('expired');
    publish('retrySignOut', grant);
    await endRecovery(grant);
  } catch {
    if (snapshot.grant === grant) publish('ready', grant, 'Could not verify this session. Please try again.');
  }
}
