/**
 * Reads what is on in the viewer's city for the All view of Roam's grid: the events of the Events tab and the gems of
 * the Gems page. Neither is waited for long, and one that cannot be read is left out: the posts are shown without it.
 */
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { ResolvedLocationContext } from '../../context/locationContextValue.ts';
import { useBlockedIds } from '../../context/BlockedIdsContext.tsx';
import { useSession } from '../../context/SessionContext.tsx';
import { useGemsFeed } from '../../hooks/useGemsFeed.ts';
import { useScreenFocused } from '../../hooks/useScreenFocused.ts';
import { listEvents, type EventListItem } from '../../services/events.ts';
import { fromEvent, isHiddenCard, useHiddenChoices, type HideableCard } from '../../services/hiddenChoices.ts';
import { captureMessagingOwnerRequest } from '../../services/messagingOwnerRequest.ts';
import { useMinuteClock } from '../pulse/useMinuteClock.ts';
import type { Activity } from '../pulse/cityBeat.ts';
import { activityOf, nowWords, orderExtras, type NowWords, type RoamExtra } from './roamWeave.ts';

/** As long as on Pulse: then the events are read again when the page is in front. */
const STALE_MS = 5 * 60_000;
/** The posts wait this long for the rest of the city. Later than that would push tiles away that are being looked at. */
const PATIENCE_MS = 900;
const LIMIT = 20;
const NO_EVENTS: EventListItem[] = [];

const hideableGem = (gem: { tags?: string[]; location?: { placeType: string | null } | null }): HideableCard => ({ category: gem.location?.placeType, topics: gem.tags });

export interface RoamWeave {
  /** In the order in which they are woven in. */
  extras: RoamExtra[];
  /** True once it is known what there is, or once it took too long. */
  settled: boolean;
  now: number;
  words: NowWords | null;
  refresh: () => void;
}

/** `wanted`: nothing is asked for before the All view was open once. `gems`: the Gems page is switched on. */
export function useRoamWeave({ wanted, gems: withGems }: { wanted: boolean; gems: boolean }): RoamWeave {
  const place = useContext(ResolvedLocationContext)?.place.city?.trim() || null;
  const [asked, setAsked] = useState(wanted);
  if (wanted && !asked) setAsked(true);
  const city = asked ? place : null;
  const focused = useScreenFocused(), now = useMinuteClock(focused);
  const viewer = useSession()?.userId ?? null;
  const hidden = useHiddenChoices(), { blockedIds, blockerIds } = useBlockedIds();

  const [batch, setBatch] = useState<{ city: string; events: EventListItem[] } | null>(null);
  /** The city whose events were asked for and answered, or not. */
  const [answered, setAnswered] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null), readAt = useRef({ city: '', at: 0 });
  const readEvents = useCallback(async () => {
    request.current?.abort();
    const owner = captureMessagingOwnerRequest();
    if (!city || !owner) { setAnswered(city); return; }
    const controller = new AbortController(), current = () => request.current === controller && owner.isCurrent();
    request.current = controller;
    readAt.current = { city, at: Date.now() };
    // Every state that may be shown, because "started" is what is on now. What is over the server leaves out by itself.
    const result = await listEvents({ state: 'all', city, limit: LIMIT }, { owner, signal: controller.signal, isCurrent: current }).catch(() => null);
    if (!current()) return;
    if (result?.ok) setBatch({ city, events: result.data?.events ?? [] });
    setAnswered(city);
  }, [city]);
  useEffect(() => {
    if (focused && (readAt.current.city !== city || Date.now() - readAt.current.at > STALE_MS)) void readEvents();
  }, [focused, city, readEvents, now]);
  useEffect(() => () => { request.current?.abort(); request.current = null; readAt.current = { city: '', at: 0 }; }, []);

  const gemsFeed = useGemsFeed({ areaMode: 'this_city', category: null, city: withGems ? city : null });
  const { items: servedGems, refresh: refreshGems } = gemsFeed;

  const events = batch && batch.city === city ? batch.events : NO_EVENTS;
  const shown = useMemo(() => {
    const blocked = (id: string | null | undefined) => !!id && (blockedIds.has(id) || blockerIds.has(id));
    return {
      // Their own, and what they said yes to or saved, is no suggestion: that stays, as on the Events tab.
      events: events.filter((event) => !blocked(event.hostId) && (event.isHost || !!event.myRsvp || event.isSaved === true || !isHiddenCard(hidden, fromEvent(event)))),
      gems: servedGems.filter((gem) => !blocked(gem.creator?.id) && !!gem.gemId && (gem.creator?.id === viewer || !isHiddenCard(hidden, hideableGem(gem)))),
    };
  }, [events, servedGems, hidden, blockedIds, blockerIds, viewer]);
  // The order is the one of the moment they arrived. A minute that passes changes the words on a tile, not its place.
  const extras = useMemo(() => orderExtras(shown.events, shown.gems, Date.now()), [shown]);
  const activities = useMemo(() => extras.flatMap((extra): Activity[] => (extra.kind === 'event' ? [activityOf(extra.event)!] : [])), [extras]);
  const words = useMemo(() => nowWords(activities, now, city), [activities, now, city]);

  const [waited, setWaited] = useState<string | null>(null);
  useEffect(() => {
    if (!city) return;
    const timer = setTimeout(() => setWaited(city), PATIENCE_MS);
    return () => clearTimeout(timer);
  }, [city]);
  const refresh = useCallback(() => { void readEvents(); if (withGems && city) refreshGems(); }, [readEvents, refreshGems, withGems, city]);
  return { extras, now, words, refresh, settled: !city || waited === city || (answered === city && !gemsFeed.loading) };
}
