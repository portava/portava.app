/**
 * SafeReturnSetupSheet — open-effect logic.
 *
 * Extracted from the component's `useEffect([visible])` so that the critical
 * branches can be covered by node:test without a React renderer:
 *
 * `runOpenEffect` (pure, no timeout):
 *   A) active session exists   → call onStarted(id) + onClose, leave modal hidden
 *   A2) the session is PENDING → open the modal on that timer: monitoring has
 *       not started, so it is neither a running timer nor "no timer"
 *   B) no active session       → signal that the modal should open (form path)
 *   B0) Safe Return is switched off → onSwitchedOff + onClose: no form can work
 *   B2) the read FAILED        → open the form fail-open, marked unresolved
 *   C) getActiveSession throws → signal that the modal should open (fail-open)
 *
 * `startCheckedOpenEffect` (full effect with safety-net timeout):
 *   Wraps runOpenEffect with a configurable safety-net timeout so that the
 *   trigger button cannot get permanently stuck when the network stalls.
 *   Returns a handle with `cancel()` (cleanup) and `isLive()` (state query).
 *
 * Both exports are deliberately dependency-free (no React, no React Native, no
 * supabase) so they can be imported by node:test + tsx/esm with no shimming.
 *
 * Run tests with:
 *   node --import tsx/esm --test \
 *     src/components/__tests__/SafeReturnSetupSheet.openEffect.test.ts
 */

export interface ActiveSession {
  id: string;
  /** Absent in older fixtures; only an explicit 'pending' changes the outcome. */
  status?: string;
}

export interface OpenEffectCallbacks {
  onStarted?: (sessionId: string) => void;
  /** Safe Return is switched off on the server. The person must be told, because no form opens. */
  onSwitchedOff?: () => void;
  onClose: () => void;
  getActiveSession: () => Promise<{ session: ActiveSession | null; unavailable?: true; featureEnabled?: boolean }>;
}

export interface OpenEffectResult {
  /** True when the form modal should become visible. False when an active
   *  session was found and the caller was redirected via onStarted + onClose. */
  modalShouldOpen: boolean;
  /** A timer was created but never started: show it, not the form or a running timer. */
  pending?: ActiveSession;
  /** The check could not be made: the form opens, visibly unresolved and retryable. */
  unresolved?: true;
}

/**
 * Core logic of SafeReturnSetupSheet's `useEffect` when `visible` flips to
 * `true`. Call this from the component instead of inlining the logic so that
 * the branches can be exercised directly in tests.
 *
 * Does NOT mutate React state — callers act on the returned `modalShouldOpen`
 * flag (and the side effects produced via `onStarted` / `onClose`).
 */
export async function runOpenEffect(opts: OpenEffectCallbacks): Promise<OpenEffectResult> {
  const { onStarted, onSwitchedOff, onClose, getActiveSession } = opts;

  try {
    const { session, unavailable, featureEnabled } = await getActiveSession();

    if (session?.status === 'pending') return { modalShouldOpen: true, pending: session };
    if (session) {
      // Active session found — redirect instead of showing the form.
      onStarted?.(session.id);
      onClose();
      return { modalShouldOpen: false };
    }

    if (featureEnabled === false) {
      onSwitchedOff?.();
      onClose();
      return { modalShouldOpen: false };
    }

    // No active session — let the form open.
    return unavailable ? { modalShouldOpen: true, unresolved: true } : { modalShouldOpen: true };
  } catch {
    // Network / server error — fail-open so the user can still attempt setup.
    return { modalShouldOpen: true, unresolved: true };
  }
}

// ── startCheckedOpenEffect ─────────────────────────────────────────────────────

export interface CheckedOpenEffectCallbacks {
  /** Called with `true` when the check starts and `false` when it resolves. */
  onCheckingChange?: (checking: boolean) => void;
  onStarted?: (sessionId: string) => void;
  /** See `OpenEffectCallbacks`. */
  onSwitchedOff?: () => void;
  onClose: () => void;
  getActiveSession: () => Promise<{ session: ActiveSession | null; unavailable?: true; featureEnabled?: boolean }>;
  /**
   * Called when no active session was found and the form modal should become
   * visible. This is the point where the component should set `modalVisible`
   * and start loading contacts. The result says whether a pending timer was
   * found or the check was unresolved.
   */
  onModalShouldOpen?: (result: OpenEffectResult) => void;
  /**
   * Called when the safety-net timeout fires and `onTimeout` is provided.
   * When this is set, `onClose` is NOT called by the timeout path — the
   * caller is responsible for showing brief feedback and then opening the
   * form (fail-open). `isLive()` stays `true` while the caller lingers so
   * it can be used as a cancellation guard in the follow-up timer.
   * If omitted, the original behaviour is preserved: the timeout calls
   * `onCheckingChange(false)` + `onClose()`.
   */
  onTimeout?: () => void;
}

export interface CheckedOpenEffectOptions {
  /**
   * Safety-net timeout in milliseconds. If `getActiveSession` doesn't resolve
   * before this fires, `onCheckingChange(false)` + `onClose()` are called so
   * the trigger button never appears permanently stuck. Defaults to 5 000 ms.
   */
  timeoutMs?: number;
}

export interface CheckedOpenEffectHandle {
  /**
   * Cancel the in-flight effect — call from the useEffect cleanup function
   * (i.e. when `visible` flips back to false or the component unmounts).
   * Clears the safety-net timer, prevents any pending callbacks from firing,
   * and calls `onCheckingChange(false)` to reset the caller's indicator.
   */
  cancel: () => void;
  /**
   * Returns whether the effect is still live (not yet cancelled or timed out).
   * Useful for callers that do async work after `onModalShouldOpen` fires and
   * need to guard subsequent state mutations.
   */
  isLive: () => boolean;
}

/**
 * Full open-effect runner: wraps `runOpenEffect` with a safety-net timeout so
 * the trigger button cannot get permanently stuck when the network stalls.
 *
 * Lifecycle:
 *   1. Immediately calls `onCheckingChange(true)`.
 *   2. Awaits `runOpenEffect` (which calls `getActiveSession`).
 *   3a. If `getActiveSession` resolves before `timeoutMs`:
 *       – Clears the timer.
 *       – Calls `onCheckingChange(false)`.
 *       – Calls `onModalShouldOpen()` when no active session was found.
 *   3b. If `timeoutMs` elapses first (stalled network):
 *       – Sets `live = false` so the in-flight promise cannot fire callbacks.
 *       – Calls `onCheckingChange(false)` + `onClose()`.
 *
 * @returns A handle with `cancel()` and `isLive()`. Pass `handle.cancel` as
 *   the useEffect cleanup function.
 */
export function startCheckedOpenEffect(
  callbacks: CheckedOpenEffectCallbacks,
  { timeoutMs = 5_000 }: CheckedOpenEffectOptions = {},
): CheckedOpenEffectHandle {
  const { onCheckingChange, onStarted, onSwitchedOff, onClose, getActiveSession, onModalShouldOpen, onTimeout } = callbacks;
  let live = true;
  // Set to true when the safety-net timeout fires. Prevents the still-in-flight
  // promise from calling onCheckingChange(false) or onModalShouldOpen after the
  // timeout handler has already taken over (avoiding a double-open race).
  let timedOut = false;

  const timeoutId = setTimeout(() => {
    if (!live) return;
    timedOut = true;
    if (onTimeout) {
      // Caller manages fail-open feedback; keep live = true so isLive() can
      // still be used as a cancellation guard in the caller's linger timer.
      onTimeout();
    } else {
      // Legacy fall-back: dismiss silently so the trigger button unsticks.
      live = false;
      onCheckingChange?.(false);
      onClose();
    }
  }, timeoutMs);

  (async () => {
    onCheckingChange?.(true);

    let result: OpenEffectResult = { modalShouldOpen: true, unresolved: true };
    try {
      result = await runOpenEffect({
        onStarted: (id) => { if (live && !timedOut) onStarted?.(id); },
        onSwitchedOff: () => { if (live && !timedOut) onSwitchedOff?.(); },
        onClose: () => { if (live && !timedOut) onClose(); },
        getActiveSession,
      });
    } catch {
      // runOpenEffect has its own try/catch; this guard prevents a permanently
      // stuck indicator in the unlikely event it throws anyway.
    } finally {
      clearTimeout(timeoutId);
      // Only reset the checking indicator if the timeout hasn't already taken
      // over — the caller's linger timer will call onCheckingChange(false).
      if (live && !timedOut) onCheckingChange?.(false);
    }

    if (!live || timedOut) return;
    if (result.modalShouldOpen) onModalShouldOpen?.(result);
  })();

  return {
    cancel: () => {
      live = false;
      clearTimeout(timeoutId);
      onCheckingChange?.(false);
    },
    isLive: () => live,
  };
}
