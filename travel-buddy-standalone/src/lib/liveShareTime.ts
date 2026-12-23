/**
 * How long a trusted contact may still see an area (LiveShareRecipientView).
 *
 * The server says how many seconds are left. The phone only measures how much time has passed since it asked, so a wrong
 * phone clock neither ends an active share nor keeps an ended one.
 */

/** One moment on both of the phone's clocks. */
export interface Moment { wall: number; steady: number }

export function moment(): Moment {
  const wall = Date.now();
  return { wall, steady: globalThis.performance?.now?.() ?? wall };
}

/**
 * The larger of the two: the wall clock may be set back, and the steady one may stand still while the phone sleeps.
 * Too much only means that the server is asked again.
 */
export function elapsedMs(since: Moment): number {
  const now = moment();
  return Math.max(0, now.wall - since.wall, now.steady - since.steady);
}

/** No more than has really passed, for a claim that must not end too early: setting the clock forward adds nothing, and
 * time asleep may be missing. */
export function surelyElapsedMs(since: Moment): number {
  return Math.max(0, moment().steady - since.steady);
}

export interface TimeGrant { asked: Moment; ms: number }

/** Counted from before the question, so it never ends later than on the server. Null: no end. */
export function timeGrant(share: { expiresAt: string | null; secondsRemaining?: number | null }, asked: Moment): TimeGrant | null {
  if (share.expiresAt === null) return null;
  // An older server names only the time of the end, so there the phone's clock has to do.
  const ms = typeof share.secondsRemaining === 'number' ? share.secondsRemaining * 1000 : Date.parse(share.expiresAt) - asked.wall;
  return { asked, ms };
}

export function timeLeftMs(grant: TimeGrant | null): number {
  return grant === null ? Infinity : grant.ms - elapsedMs(grant.asked);
}

/** Resolves after `ms`, or at once when `signal` aborts; no timer stays behind. */
export function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    const done = () => { clearTimeout(timer); signal.removeEventListener('abort', done); resolve(); };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done);
  });
}
