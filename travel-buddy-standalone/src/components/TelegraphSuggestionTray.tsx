/**
 * TelegraphSuggestionTray — collapsible tray above the chat composer.
 *
 * - Fetches suggestions on mount and whenever a new message is sent.
 * - Restores active suggestions from the server after focus and app restarts.
 * - Never displays a cached card without current permission.
 * - Renders 1–2 TelegraphChatCard components.
 * - When 3+ suggestions span 2+ categories, shows dynamic filter chips so the
 *   user can narrow the tray in-place (category facet; OR within the facet).
 * - Shows nothing when list is empty (no spinner, no error banner).
 * - Fails silently if the API errors.
 */
import React, { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import { View, Text, StyleSheet, Animated, ScrollView, Pressable } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Clock } from 'lucide-react-native';
import { space, radius, type as t, icon } from '../theme/tokens.ts';
import { useTelegraphTheme, type TelegraphPalette } from '../features/telegraph/theme/telegraphTheme.ts';
import { TelegraphChatCard } from './TelegraphChatCard.tsx';
import {
  getTelegraphSuggestions,
  dismissSuggestion,
  addSuggestionToPlan,
  getSuggestionMeetupPrefill,
  startTimePoll,
  type TelegraphSuggestion,
} from '../services/telegraphChat.ts';
import { scopedTelegraphCacheKey, sweepTelegraphCache, telegraphCacheKey, TELEGRAPH_CACHE_TTL_MS } from '../services/telegraphSuggestionCache.ts';
import { isAccountScopedStorageEnabled } from '../config/accountScopedStorageFlag.ts';
import { usePrivateFocusEffect, usePrivateSurfaceKey } from '../hooks/usePrivateSurfaceKey.ts';
import { captureMessagingOwnerRequest } from '../services/messagingOwnerRequest.ts';
import type { PortavaTripIntent } from '../features/telegraph/composer/portavaTripPickerApi.ts'; import { codeLabel, tr } from '../i18n/index.ts';

const MAX_CACHED = 10;

/** Show the filter chip row only once there are enough cards to be worth narrowing. */
const MIN_SUGGESTIONS_FOR_FILTERS = 3;

/**
 * The word for a category, on a filter chip.
 *
 * A suggestion carries only the code of its category. The server has ten of
 * them (CATEGORY_FOR_INTENT in its telegraphChatSuggestions.ts):
 *
 *   food, nightlife, beach, attraction, transport,
 *   activity, meetup, plan, poll, availability.
 *
 * The words are in the `codes` language file, where the card looks them up
 * too, so that a chip and its cards say the same. A code that this version
 * does not know is shown in its own words.
 *
 * A poll is the exception: the chip says what the poll is about.
 */
function labelFor(category: string): string {
  return category === 'poll'
    ? tr('telegraph.timePoll')
    : codeLabel(category);
}

// Leaving or deleting a thread must outlast a cache write already in flight.
let cacheClears = 0;

// A cache hit can label a reauthorized card, never supply the contents.
// Purge unowned plaintext even when account-scoped storage is switched off.
async function rememberCards(visit: PortavaTripIntent, cards: TelegraphSuggestion[], tripEndDate?: string | null) {
  const clears = cacheClears;
  const legacy = telegraphCacheKey(visit.threadId);
  const key = scopedTelegraphCacheKey(visit.threadId, visit.owner.ownerId);
  try {
    await AsyncStorage.removeItem(legacy);
    if (!visit.isCurrent()) return false;
    if (!isAccountScopedStorageEnabled() || !cards.length || (tripEndDate && Date.parse(tripEndDate) < Date.now())) {
      await AsyncStorage.removeItem(key);
      return false;
    }
    const raw = await AsyncStorage.getItem(key);
    if (!visit.isCurrent() || clears !== cacheClears) return false;
    const ids = cards.slice(0, MAX_CACHED).map(card => card.id);
    await AsyncStorage.setItem(key, JSON.stringify({version:2, ids, savedAt:Date.now()}));
    const prior = raw && JSON.parse(raw);
    return prior?.version === 2 && Date.now() - prior.savedAt < TELEGRAPH_CACHE_TTL_MS
      && ids.every(id => prior.ids?.includes(id));
  } catch { return false; }
}

export interface TelegraphSuggestionTrayProps {
  threadId: string;
  /** Acknowledged plain-text send only. */
  messageId?: string;
  /**
   * Optional trip end date (ISO string). If today is past this date the cached
   * suggestions are discarded on load.
   */
  tripEndDate?: string | null;
  /** Called when user taps "Add to Plan" — receives suggestion + needs tripId from caller. */
  onAddToPlan?: (suggestion: TelegraphSuggestion, intent: PortavaTripIntent) => Promise<string | null>;
  /** Called when user taps "Create Meetup" — receives prefill data. */
  onCreateMeetup?: (prefill: import('../services/telegraphChat').MeetupPrefill) => void;
  /** Called when user taps "View Ideas" / "View Place" */
  onViewPlace?: (suggestion: TelegraphSuggestion) => void;
}

export function TelegraphSuggestionTray(props: TelegraphSuggestionTrayProps) {
  const scope = usePrivateSurfaceKey();
  return <CurrentTray key={JSON.stringify([scope, props.threadId])} {...props} />;
}

function CurrentTray({
  threadId,
  messageId,
  tripEndDate,
  onAddToPlan,
  onCreateMeetup,
  onViewPlace,
}: TelegraphSuggestionTrayProps) {
  const { palette, styles } = useTelegraphTheme(makeStyles);
  const [suggestions, setSuggestions] = useState<TelegraphSuggestion[]>([]);
  const [stale, setStale] = useState(false);
  const [activeFilters, setActiveFilters] = useState<string[]>([]);
  const prevMessage = useRef<string | undefined>(undefined);
  const opacity = useRef(new Animated.Value(0)).current;
  const [visit, setVisit] = useState<(PortavaTripIntent & { withdraw: () => void }) | null>(null);
  const [issue, setIssue] = useState('');
  const generation = useRef(0);
  const retired = useRef(new Map<string, number>());
  const pending = useRef(new Set<string>());
  // Cards whose write has left this device, with the advice to show if its
  // result is never learned. A card with only its picker open is not here.
  const sent = useRef(new Map<string, string>());

  const showTray = useCallback(
    (cards: TelegraphSuggestion[]) => {
      setSuggestions(cards);
      if (cards.length > 0) {
        Animated.timing(opacity, {
          toValue: 1,
          duration: 200,
          useNativeDriver: true,
        }).start();
      } else {
        opacity.setValue(0);
      }
    },
    [opacity],
  );

  // Opening any conversation cleans up after the ones never opened again.
  // This tray remounts on account, session and thread replacement.
  useEffect(() => {
    const owner = captureMessagingOwnerRequest();
    let mounted = true;
    void sweepTelegraphCache(AsyncStorage, threadId, owner?.ownerId ?? null,
      () => mounted && owner?.isCurrent() === true).catch(() => {});
    return () => { mounted = false; };
  }, [threadId]);

  usePrivateFocusEffect(useCallback(() => {
    const owner = captureMessagingOwnerRequest();
    const controller = new AbortController();
    const {signal} = controller;
    const current = ++generation.current;
    if (!owner) return () => {};
    const isCurrent = () => !signal.aborted && generation.current === current && owner.isCurrent();
    const active = {owner, threadId, generation:current, signal, isCurrent, withdraw: () => {
      if (!isCurrent()) return;
      controller.abort();
      setVisit(null);
      setSuggestions([]);
      // Aborting a sent write leaves its result unknown. That advice, or advice
      // already on screen, outlives the cards until the next visit.
      const advice = [...sent.current.values()].pop();
      if (advice) setIssue(advice);
      setStale(false);
      void AsyncStorage.removeItem(scopedTelegraphCacheKey(threadId, owner.ownerId)).catch(() => {});
    }};
    setVisit(active);
    const generate = messageId && messageId !== prevMessage.current ? messageId : undefined;
    prevMessage.current = messageId;
    void getTelegraphSuggestions(threadId, generate, active).then(cards => {
      if (!isCurrent()) return;
      for (const [id,expiry] of retired.current) if (expiry <= Date.now()) retired.current.delete(id);
      const fresh = cards.filter(card => !retired.current.has(card.id) && !pending.current.has(card.id));
      showTray(fresh);
      void rememberCards(active, fresh, tripEndDate).then(previous => {
        if (isCurrent()) setStale(previous);
      });
    });
    return () => {
      controller.abort();
      setVisit(null);
      setSuggestions([]);
      setStale(false);
      setIssue('');
    };
  }, [threadId, messageId, showTray, tripEndDate]));

  useEffect(() => {
    if (!suggestions.length) return;
    const until = Math.min(...suggestions.map(card => Date.parse(card.expires_at))) - Date.now();
    const timer = setTimeout(() => {
      setSuggestions(rows => rows.filter(card => Date.parse(card.expires_at) > Date.now()));
    }, Math.min(2_147_483_647, Math.max(0, until)));
    return () => clearTimeout(timer);
  }, [suggestions]);

  // A second device can withdraw permission without a focus change. The
  // picker shares this visit, so retire the visit if its cards are no longer
  // authorized. Never regenerate, restore a dismissed card or replay a write.
  // The server omits a card once its own write lands, so a sent card is not
  // evidence either way; it leaves the tray when that request settles. A just
  // settled one is in `retired` before the tray repaints without it.
  useEffect(() => {
    if (!visit || !suggestions.length) return;
    let stopped = false;
    const check = async () => {
      if (stopped || !visit.isCurrent()) return;
      const allowed = await getTelegraphSuggestions(threadId, undefined, visit);
      if (stopped || !visit.isCurrent()) return;
      const unchanged = suggestions.every(card => sent.current.has(card.id) || retired.current.has(card.id) || allowed.some(next =>
        next.id === card.id && next.trip_id === card.trip_id &&
        next.action_type === card.action_type && next.expires_at === card.expires_at &&
        next.title === card.title && next.reason === card.reason && next.category === card.category &&
        next.intent_type === card.intent_type && next.location_context === card.location_context &&
        next.time_context === card.time_context));
      if (!unchanged) { visit.withdraw(); return; }
      timer = setTimeout(check, 60_000);
    };
    let timer = setTimeout(check, 60_000);
    return () => { stopped = true; clearTimeout(timer); };
  }, [suggestions, threadId, visit]);

  // Distinct categories present in the current suggestions, in first-seen order.
  const categories = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const s of suggestions) {
      if (!seen.has(s.category)) {
        seen.add(s.category);
        out.push(s.category);
      }
    }
    return out;
  }, [suggestions]);

  // Drop any active filter whose category is no longer present after a reload.
  useEffect(() => {
    setActiveFilters((prev) => {
      const next = prev.filter((c) => categories.includes(c));
      return next.length === prev.length ? prev : next;
    });
  }, [categories]);

  // OR within the single category facet: a card matches if no filter is active
  // or its category is one of the selected ones.
  const visible = useMemo(() => {
    if (activeFilters.length === 0) return suggestions;
    const set = new Set(activeFilters);
    return suggestions.filter((s) => set.has(s.category));
  }, [suggestions, activeFilters]);

  const showFilters =
    categories.length >= 2 && suggestions.length >= MIN_SUGGESTIONS_FOR_FILTERS;
  const filtersActive = activeFilters.length > 0;

  function toggleFilter(category: string) {
    setActiveFilters((prev) =>
      prev.includes(category)
        ? prev.filter((c) => c !== category)
        : [...prev, category],
    );
  }

  function clearFilters() {
    setActiveFilters([]);
  }

  async function actOn(card: TelegraphSuggestion, dismiss = false) {
    if (!visit?.isCurrent() || pending.current.has(card.id) || retired.current.has(card.id)
      || Date.parse(card.expires_at) <= Date.now()) return;
    const current = () => visit.isCurrent() && Date.parse(card.expires_at) > Date.now();
    const context = {...visit, isCurrent:current};
    pending.current.add(card.id);
    let confirmed = false;
    let warning = tr('telegraph.couldntConfirmChangeReopenConversation');
    try {
      if (dismiss) {
        sent.current.set(card.id, warning);
        confirmed = await dismissSuggestion(threadId, card.id, context);
      } else if (card.action_type === 'add_to_plan') {
        const tripId = card.trip_id ?? await onAddToPlan?.(card, context);
        if (!tripId || !current()) return;
        warning = tr('telegraph.couldntConfirmAdditionCheckTripPlan');
        sent.current.set(card.id, warning);
        confirmed = (await addSuggestionToPlan(threadId, card.id, tripId, {title:card.title}, context)).ok;
      } else if (card.action_type === 'create_meetup') {
        if (!onCreateMeetup) return;
        sent.current.set(card.id, warning);
        const prefill = await getSuggestionMeetupPrefill(threadId, card.id, context);
        if (prefill && current() && (card.trip_id ?? null) === prefill.tripId) {
          onCreateMeetup(prefill);
          confirmed = true;
        }
      } else if (card.action_type === 'start_time_poll') {
        warning = tr('telegraph.couldntConfirmPollCheckConversation');
        sent.current.set(card.id, warning);
        confirmed = (await startTimePoll(threadId, card.id, undefined, context)).ok;
      } else if (onViewPlace) {
        onViewPlace(card);
        confirmed = true;
      }
    } finally {
      pending.current.delete(card.id);
      const issued = sent.current.delete(card.id);
      // The primary action may have landed even when its reply was lost or
      // the secondary retire write failed. Never automatically repeat it.
      if (confirmed || issued) {
        retired.current.set(card.id, Date.parse(card.expires_at));
        if (visit.isCurrent()) {
          setSuggestions(rows => rows.filter(row => row.id !== card.id));
          if (!confirmed) setIssue(warning);
        }
      }
    }
  }

  function handleDismiss(id: string) {
    const card = suggestions.find(row => row.id === id);
    if (card) void actOn(card, true);
  }

  // Without a visit only the advice left by a withdrawal can remain.
  if ((visit && !visit.isCurrent()) || (!suggestions.length && !issue)) return null;

  return (
    <Animated.View style={[styles.tray, { opacity }]}>
      {issue ? <Text accessibilityRole="alert" style={styles.chipTextIdle}>{issue}</Text> : null}
      {stale && suggestions.length > 0 && (
        <View style={styles.staleRow}>
          <Clock size={icon.s14} color={palette.faint} />
          <Text style={styles.staleLabel}>{tr('telegraph.fromEarlier')}</Text>
        </View>
      )}
      {showFilters && (
        <View style={styles.filterSection}>
          <ScrollView keyboardShouldPersistTaps="handled"
            horizontal
            showsHorizontalScrollIndicator={false}
            style={styles.filterScroll}
            contentContainerStyle={styles.filterRow}
          >
            {categories.map((c) => {
              const active = activeFilters.includes(c);
              return (
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ selected: Boolean(active) }}
                  key={c}
                  onPress={() => toggleFilter(c)}
                  hitSlop={6}
                  style={[styles.chip, active ? styles.chipActive : styles.chipIdle]}
                >
                  <Text
                    style={[
                      styles.chipText,
                      active ? styles.chipTextActive : styles.chipTextIdle,
                    ]}
                  >
                    {labelFor(c)}
                  </Text>
                </Pressable>
              );
            })}
            {filtersActive && (
              <Pressable
                onPress={clearFilters}
                hitSlop={6}
                style={[styles.chip, styles.chipClear]}
              >
                <Text style={[styles.chipText, styles.chipClearText]}>{tr('common.clear')}</Text>
              </Pressable>
            )}
          </ScrollView>
          {filtersActive && (
            <Text style={styles.countBadge}>
              {tr('telegraph.of', { count: visible.length, count2: suggestions.length })}
            </Text>
          )}
        </View>
      )}
      {visible.map((s) => (
        <TelegraphChatCard
          key={s.id}
          suggestion={s}
          onDismiss={handleDismiss}
          onAction={card => actOn(card)}
        />
      ))}
    </Animated.View>
  );
}

/** Removes any cached suggestions for the given thread (call on thread delete). */
export async function clearTelegraphSuggestionsCache(threadId: string): Promise<void> {
  cacheClears += 1;
  const owner = captureMessagingOwnerRequest();
  const keys = [telegraphCacheKey(threadId)];
  if (owner) keys.push(scopedTelegraphCacheKey(threadId, owner.ownerId));
  await Promise.all(keys.map(key => AsyncStorage.removeItem(key).catch(() => {})));
}

// census T123/T124: the scheme's palette; a selected filter is ordinary emphasis (teal).
const makeStyles = (p: TelegraphPalette) => StyleSheet.create({
  tray: {
    paddingHorizontal: space.md,
    paddingTop: space.sm,
    paddingBottom: 4,
    gap: space.sm,
    borderTopWidth: 1,
    borderTopColor: p.operational + '22',
    backgroundColor: p.surface,
  },
  staleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs,
    marginBottom: -space.xs,
  },
  staleLabel: {
    ...t.stamp,
    color: p.faint,
    textTransform: 'uppercase',
  },
  filterSection: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
  },
  filterScroll: {
    flex: 1,
  },
  filterRow: {
    gap: space.xs,
    alignItems: 'center',
    paddingEnd: space.xs,
  },
  chip: {
    paddingHorizontal: space.sm,
    paddingVertical: 5,
    borderRadius: radius.sm,
    borderWidth: 1,
  },
  chipIdle: {
    backgroundColor: 'transparent',
    borderColor: p.haze,
  },
  chipActive: {
    backgroundColor: p.operational,
    borderColor: p.operational,
  },
  chipClear: {
    backgroundColor: 'transparent',
    borderColor: 'transparent',
    paddingHorizontal: space.xs,
  },
  chipText: {
    ...t.small,
    fontWeight: '600',
  },
  chipTextIdle: {
    color: p.mute,
  },
  chipTextActive: {
    color: p.operationalOn,
  },
  chipClearText: {
    color: p.operational,
    fontWeight: '700',
  },
  countBadge: {
    ...t.stamp,
    color: p.faint,
  },
});
