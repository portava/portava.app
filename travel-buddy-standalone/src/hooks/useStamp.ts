/**
 * useStamp — optimistic stamp/unstamp hook with rollback.
 *
 * Wraps the entity-stamp API. On tap the count and isStamped flip
 * immediately; if the server refuses they roll back, and it is said. If no
 * usable answer came, the server may have the stamp all the same: its state is
 * read again and drawn as it is.
 *
 * A page whose own answer carries no stamp state leaves `initialIsStamped` out,
 * and the hook reads it. Such pages used to pass "0, not stamped", so every
 * stamp looked lost once the page was opened again.
 *
 * Shared between StampButton and any custom stamp surface.
 */
import { useState, useCallback, useRef, useEffect } from 'react';
import { notDone } from '../lib/notDone.ts';
import { readStampState, stampEntity, unstampEntity, type EntityStampAnswer, type EntityStampResult } from '../services/stamps.ts'; import { stepCount } from '../lib/unreadCount.ts';

export interface UseStampOptions {
  entityType: string;
  entityId: string;
  initialCount?: number | null; // null = the server could not read it (census-media §47)
  /** Left out: this page's own answer does not carry the stamp state, so read it. */
  initialIsStamped?: boolean;
  /** False where the caller draws another controller's state and this one is idle. */
  enabled?: boolean;
}

export interface UseStampReturn {
  count: number | null; // null = unread; an optimistic step keeps it unread
  isStamped: boolean;
  /** True while the API call is in-flight (prevents double-taps). */
  isLoading: boolean;
  /** True while the state is read for the first time, and where this person may not read it: draw no count, not even the unread mark. */
  countHidden?: boolean;
  /**
   * Toggle stamp state. Resolves after the API call completes (or fails)
   * with the FINAL confirmed { isStamped, count } — callers that need the
   * authoritative post-toggle state (e.g. an animation's onComplete) should
   * use this return value rather than re-reading component state via a ref,
   * which can race ahead of a still-in-flight request.
   */
  toggle: () => Promise<{ isStamped: boolean; count: number | null }>;
}

/**
 * What an add-only gesture (a double tap on the content) did.
 *   'added'   — this call started the stamp: the one positive cue belongs to it.
 *   'already' — the item is stamped, or its stamp is on the way: nothing is written.
 *   'busy'    — a removal is still on the way: nothing is written, and no cue may be shown.
 */
export type StampAddOutcome = 'added' | 'already' | 'busy';

export interface UseStampController extends UseStampReturn {
  /** Stamps if the item is not stamped. Never removes a stamp. */
  add: () => StampAddOutcome;
}

/** The state the server has now, null when it cannot be read, or 'refused' when this person may not read it. Never throws. */
async function askAgain(entityType: string, entityId: string): Promise<EntityStampResult | 'refused' | null> {
  try {
    const now = await readStampState(entityType, entityId);
    return now.ok ? now.data : now.refused ? 'refused' : null;
  } catch { return null; }
}

export function useStamp({
  entityType,
  entityId,
  initialCount = null,
  initialIsStamped,
  enabled = true,
}: UseStampOptions): UseStampController {
  const mustRead = enabled && initialIsStamped === undefined;
  const [count, setCount]       = useState<number | null>(initialCount);
  const [isStamped, setIsStamped] = useState(initialIsStamped ?? false);
  const [isLoading, setIsLoading] = useState(false);
  const [countHidden, setCountHidden] = useState(mustRead);

  const key = `${entityType}:${entityId}`;
  const active = useRef({ key, generation: 0 });
  const inFlight = useRef<Promise<{ isStamped: boolean; count: number | null }> | null>(null);
  /** Direction of the request in flight: true = adding. Read only while `inFlight` is set. */
  const adding = useRef(false);
  /** Presses so far: a first read that a press has overtaken is not applied. */
  const presses = useRef(0);
  /** Whether the state drawn is one that the page or the server gave. */
  const known = useRef(!mustRead);
  if (active.current.key !== key) {
    active.current = { key, generation: active.current.generation + 1 };
    inFlight.current = null;
  }
  useEffect(() => {
    setCount(initialCount); setIsStamped(initialIsStamped ?? false); setIsLoading(false); setCountHidden(mustRead); known.current = !mustRead;
    if (!mustRead) return;
    const { generation } = active.current, before = presses.current;
    void askAgain(entityType, entityId).then((now) => {
      if (active.current.key !== key || active.current.generation !== generation || presses.current !== before) return;
      if (now === 'refused') return; // nothing is drawn beside the button, and a press is answered by the server
      if (now) { setIsStamped(now.isStamped); setCount(now.count); known.current = true; }
      setCountHidden(false); // unread: the count stays null and is drawn as unread, and a press still stamps
    });
    // Reset only when the entity changes; an optimistic count owns this entity until settled.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, mustRead]);
  useEffect(() => () => { active.current.generation += 1; inFlight.current = null; }, []);

  const toggle = useCallback(() => {
    // The ref closes the same-render double-tap gap before React commits loading.
    if (inFlight.current) return inFlight.current;
    const generation = active.current.generation;
    const current = () => active.current.key === key && active.current.generation === generation;
    const wasStamped = isStamped;
    const prevCount = count;
    adding.current = !wasStamped;
    presses.current += 1;
    setIsLoading(true);
    setIsStamped(!wasStamped);
    setCount(stepCount(prevCount, !wasStamped));
    const work = (async () => {
      try {
        let result: EntityStampAnswer;
        try {
          result = wasStamped
            ? await unstampEntity(entityType, entityId)
            : await stampEntity(entityType, entityId);
        } catch { result = { ok: false, message: 'Network error', unclear: true }; }
        // No usable answer is not a refusal: what the server has now decides. So it
        // does after a refusal, where the press overtook the first read of the state.
        const now = result.ok ? result.data : result.unclear || !known.current ? await askAgain(entityType, entityId) : null;
        const settled = now === 'refused' ? null : now;
        const final = settled ?? { isStamped: wasStamped, count: prevCount };
        if (current()) {
          if (settled) known.current = true;
          setCountHidden(!known.current && now === 'refused');
          setIsStamped(final.isStamped); setCount(final.count);
          if (final.isStamped === wasStamped) notDone(wasStamped ? 'remove your stamp' : 'stamp this');
        }
        return final;
      } finally {
        if (current()) { setIsLoading(false); inFlight.current = null; }
      }
    })();
    inFlight.current = work;
    return work;
  }, [isStamped, count, entityType, entityId, key]);

  // A double tap may only add, and says what it did so the caller shows a cue
  // for an add it started and for nothing else.
  const add = useCallback((): StampAddOutcome => {
    // The ref, not `isStamped`: two gestures in one frame both see the render before the first of them.
    if (inFlight.current) return adding.current ? 'already' : 'busy';
    if (isStamped) return 'already';
    void toggle();
    return 'added';
  }, [isStamped, toggle]);

  return { count, isStamped, isLoading, countHidden, toggle, add };
}
