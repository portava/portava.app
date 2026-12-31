/**
 * One report per serve on a page that draws the same card in two places: moving at the top, and with all its buttons
 * further down.
 *
 * The first place that was seen keeps the report, the other goes quiet. Every answer of the server has its own ids, so
 * the next answer is reported again, once. Outside of a `ServeOnce` each card reports for itself, as it always did.
 */
import React, { createContext, useCallback, useContext, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { View } from 'react-native';
import { useVisibleEvent } from '../../features/eventMenu/useVisibleEvent.ts';
import { captureMessagingOwnerRequest } from '../../services/messagingOwnerRequest.ts';
import { recordCardEvidence } from '../../services/eventMenuEvidence.ts';

/** Who reported which serve. */
class Ledger {
  private readonly places = new Map<string, object>();
  private readonly listeners = new Set<() => void>();
  subscribe = (tell: () => void) => { this.listeners.add(tell); return () => { this.listeners.delete(tell); }; };
  by = (serve: string) => this.places.get(serve);
  /** True for the first one, who keeps it. */
  note = (serve: string, place: object) => {
    if (this.places.has(serve)) return false;
    this.places.set(serve, place);
    for (const tell of [...this.listeners]) tell();
    return true;
  };
}

const Shared = createContext<Ledger | null>(null);
const alone = () => () => {};

export function ServeOnce({ children }: { children: React.ReactNode }) {
  const ledger = useMemo(() => new Ledger(), []);
  return <Shared.Provider value={ledger}>{children}</Shared.Provider>;
}

/** For one drawing of a card: whether another drawing of the same serve was reported, and how to say that this one was. */
export function useServeOnce(serve: string | null) {
  const ledger = useContext(Shared), [place] = useState(() => ({}));
  const by = useSyncExternalStore(ledger?.subscribe ?? alone, () => (serve ? ledger?.by(serve) : undefined), () => undefined);
  return {
    taken: by !== undefined && by !== place,
    /** Asked at the moment of the report, which can come before the page was drawn again. */
    isTaken: () => !!serve && !!ledger?.by(serve) && ledger.by(serve) !== place,
    noted: () => { if (serve) ledger?.note(serve, place); },
    shared: ledger !== null,
  };
}

/** For what a button did: true for the first time that it did this for this serve, and always without a `ServeOnce`. */
export function useOutcomeOnce(): (outcome: string) => boolean {
  const ledger = useContext(Shared);
  return useCallback((outcome: string) => ledger?.note(`outcome ${outcome}`, ledger) ?? true, [ledger]);
}

/** `useVisibleEvent` for an event of the city's list, which this page can show at the top, as a card and in the list of the day. */
export function useVisibleEventOnce(id: string, response?: string): React.RefObject<View | null> {
  const once = useServeOnce(response ? JSON.stringify(['event', response, id]) : null);
  const latest = useRef(once);
  latest.current = once;
  // The owner is bound with the answer, as in useVisibleEvent itself: a later login must not report for this one.
  const publish = useMemo(() => {
    const owner = once.shared && response ? captureMessagingOwnerRequest() : null;
    if (!owner || !response) return undefined;
    return async () => {
      if (latest.current.isTaken()) return true;
      const accepted = await recordCardEvidence(id, response, 'visible_impression', owner);
      if (accepted) latest.current.noted();
      return accepted;
    };
  }, [id, response, once.shared]);
  return useVisibleEvent(id, once.taken ? undefined : response, publish);
}
