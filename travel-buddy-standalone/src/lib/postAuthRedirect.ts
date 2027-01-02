/**
 * postAuthRedirect — remembers the screen a signed-out person was trying to
 * open, so signing in (or finishing onboarding) lands them back on it.
 *
 * Without it, a trip invite link opened while signed out showed "Sign in to
 * join", and signing in dropped the person on the Pulse tab with the invite
 * gone: they had to find and tap the link again.
 *
 * The path is kept in memory for this app session only, expires after
 * REDIRECT_TTL_MS, and remains available through onboarding. The destination
 * screen clears it once it has loaded signed in.
 *
 * Only an in-app path is accepted: it must start with a single "/".
 */

export const REDIRECT_TTL_MS = 30 * 60 * 1000;

let pending: { path: string; at: number } | null = null;

export function isSafeInAppPath(path: unknown): path is string {
  return typeof path === 'string' && path.startsWith('/') && !path.startsWith('//') && !/[\s\\]/.test(path);
}

export function setPostAuthRedirect(path: string, now: number = Date.now()): void {
  pending = isSafeInAppPath(path) ? { path, at: now } : null;
}

export function getPostAuthRedirect(now: number = Date.now()): string | null {
  if (!pending) return null;
  if (now - pending.at > REDIRECT_TTL_MS) {
    pending = null;
    return null;
  }
  return pending.path;
}

export function clearPostAuthRedirect(): void {
  pending = null;
  login?.resolve(null);
  login = null;
}

/** Where to go after signing in: the remembered screen, else the tabs. */
export function postAuthDestination(now: number = Date.now()): string {
  return getPostAuthRedirect(now) ?? '/(tabs)';
}

// AccountStatusGate can unmount SignIn while a successful interactive login
// is still reading the profile. Share just that navigation decision across
// the remount. Only the mounted, authenticated screen can issue a replace.
type SignInRoute = { userId: string; onboarding: boolean };
let login: { ready: Promise<SignInRoute | null>; resolve: (route: SignInRoute | null) => void } | null = null;

export function beginSignInRoute() {
  login?.resolve(null);
  let resolve!: (route: SignInRoute | null) => void;
  const ready = new Promise<SignInRoute | null>(done => { resolve = done; });
  const attempt = { ready, resolve };
  login = attempt;
  return (route: SignInRoute | null) => {
    if (login !== attempt) return;
    // Even a cancelled attempt can have a newly mounted viewer waiting.
    // That viewer still needs the ordinary restored-session destination.
    resolve(route);
  };
}

// The account and age gates can rebuild the navigation stack on the home
// screen while the Sign In screen is still awaiting its profile read.
// Resume only an interactive login with an explicit, unexpired destination.
export function hasPendingLinkLogin(): boolean {
  return login !== null && getPostAuthRedirect() !== null;
}

export function routeSignedInViewer(userId: string, replace: (path: string) => void) {
  const attempt = login;
  if (!attempt) {
    replace(postAuthDestination());
    return;
  }
  let mounted = true;
  void attempt.ready.then(route => {
    if (!mounted || login !== attempt) return;
    login = null;
    replace(route?.userId === userId && route.onboarding ? '/(auth)/onboarding' : postAuthDestination());
  });
  return () => { mounted = false; };
}
