/**
 * useCardRecheck: a recommendation card that stays in view goes within five seconds after it was withdrawn.
 *
 * A list reads itself again on a return, a pull or a change, and never while somebody just looks at it. This asks in
 * between, for the cards that are on the screen now and for nothing else, whether they may stay. It never fetches a list:
 * a withdrawn card leaves, and every other card keeps its place, its object and its receipt.
 *
 *  - Only while the app is active, the page is in front and a card that can be withdrawn is in view.
 *  - One question at a time. The next one waits for the answer.
 *  - No answer removes nothing. After each failure the wait doubles, up to a minute; an answer ends that.
 *  - A change of account or a sign-out drops the question that is on its way.
 */
import { createContext, useContext, useEffect, useRef, useState, type RefObject } from 'react';
import { Dimensions, type View } from 'react-native';
import { EventViewportContext } from '../features/eventMenu/EventMenuScrollView.tsx';
import { measureNativeViewport, type NativeMeasurement } from '../features/eventMenu/viewport.ts';
import { useMediaSurfaceActivity } from './useMediaSurfaceActivity.ts';

export const RECHECK_MS = 3_000;
export const RECHECK_MAX_MS = 60_000;
/** As many as the server takes in one question. */
const MOST_CARDS = 40;
const MEASURE_MS = 250;

interface CardInView {
  key: string;
  card: RefObject<View | null>;
  hosts: ReadonlyArray<() => NativeMeasurement | null> | null;
}
/** The cards that a list has on the page now, in or out of view. */
export type CardsInView = Set<CardInView>;
export const CardsInViewContext = createContext<CardsInView | null>(null);

/** One list's cards. Hand it to CardsInViewContext around the list and to useCardRecheck. */
export function useCardsInView(): CardsInView {
  return useState<CardsInView>(() => new Set())[0];
}

export const cardInViewKey = (surface: string, item: string) => `${surface}:${item}`;

/** Called by the card itself. Outside of such a list it does nothing. */
export function useCardInView(surface: string, item: string, card: RefObject<View | null>): void {
  const cards = useContext(CardsInViewContext);
  const hosts = useContext(EventViewportContext);
  useEffect(() => {
    if (!cards) return;
    const entry: CardInView = { key: cardInViewKey(surface, item), card, hosts };
    cards.add(entry);
    return () => { cards.delete(entry); };
  }, [cards, hosts, surface, item, card]);
}

/** The keys in view. A card whose place the phone does not tell in time counts: to ask about it harms nobody. */
function keysInView(cards: readonly CardInView[]): Promise<Set<string>> {
  const { width, height } = Dimensions.get('window');
  const sample: Parameters<typeof measureNativeViewport>[5] = new Map();
  return new Promise((resolve) => {
    const open = new Set(cards);
    const seen = new Set<string>();
    const finish = () => { clearTimeout(late); resolve(seen); };
    const late = setTimeout(() => { for (const one of open) seen.add(one.key); open.clear(); finish(); }, MEASURE_MS);
    for (const one of cards) {
      const node = one.card.current as unknown as NativeMeasurement | null;
      const told = (visible: boolean) => {
        if (!open.delete(one)) return;
        if (visible) seen.add(one.key);
        if (open.size === 0) finish();
      };
      if (node && one.hosts) measureNativeViewport(node, one.hosts, width, height, told, sample);
      else told(false);
    }
    if (cards.length === 0) finish();
  });
}

export interface CardRecheck {
  /** 'open': there are no cards to measure; what can be asked about fills the screen. */
  cards: CardsInView | 'open' | null | undefined;
  /** The cards that can be withdrawn: from the key of the card to the name the server knows it by. */
  askable: ReadonlyMap<string, string>;
  /** Whose cards these are. Null: nobody is signed in, and nothing is asked. */
  viewer: string | null;
  /** The names that may stay, or null when the server did not say. */
  ask: (names: string[], signal: AbortSignal) => Promise<ReadonlySet<string> | null>;
  /** The names that were withdrawn. */
  withdraw: (names: ReadonlySet<string>) => void;
}

export function useCardRecheck({ cards, askable, viewer, ask, withdraw }: CardRecheck): void {
  const { active, isCurrent } = useMediaSurfaceActivity(() => {}, { requireActive: true });
  const latest = useRef({ askable, ask, withdraw });
  useEffect(() => { latest.current = { askable, ask, withdraw }; });
  // Outlives a stay in the background, so that leaving and returning cannot ask twice at once or skip a wait.
  const pace = useRef({ viewer, busy: false, wait: RECHECK_MS, at: Date.now() });
  const on = active && !!cards && askable.size > 0 && viewer !== null;

  useEffect(() => {
    const now = pace.current;
    if (now.viewer !== viewer) Object.assign(now, { viewer, wait: RECHECK_MS, at: Date.now() });
    if (!on || !cards) return;
    const ended = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const again = () => {
      if (ended.signal.aborted) return;
      clearTimeout(timer);
      timer = setTimeout(() => { void check(); }, Math.max(0, now.at + now.wait - Date.now()));
    };
    const check = async () => {
      now.at = Date.now();
      if (now.busy || !isCurrent()) { again(); return; }
      now.busy = true;
      try {
        const { askable: open } = latest.current;
        const inView = cards === 'open' ? open.keys() : await keysInView([...cards].filter((one) => open.has(one.key)));
        const names = [...new Set([...inView].flatMap((key) => latest.current.askable.get(key) ?? []))];
        if (ended.signal.aborted || !isCurrent()) return;
        // A map can show more pins than fit into one question: the rest follows at once, in the next one.
        for (let from = 0; from < names.length; from += MOST_CARDS) {
          const some = names.slice(from, from + MOST_CARDS);
          const still = await latest.current.ask(some, ended.signal).catch(() => null);
          if (ended.signal.aborted) return;
          now.wait = still ? RECHECK_MS : Math.min(now.wait * 2, RECHECK_MAX_MS);
          if (!still) return;
          const gone = some.filter((name) => !still.has(name));
          if (gone.length > 0) latest.current.withdraw(new Set(gone));
        }
      } finally {
        now.busy = false;
        // A server that answers slowly is not asked again at once.
        now.at = Math.max(now.at, Date.now() - RECHECK_MS + 1_000);
        again();
      }
    };
    again();
    return () => { ended.abort(); clearTimeout(timer); };
  }, [on, cards, viewer, isCurrent]);
}
