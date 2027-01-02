/**
 * Telegraph §3 — the Shared Context Rail, at the top of a conversation.
 *
 * Spec:
 *   §2.2   the rail is the band between the header and the message stream
 *   §3     "show mutually relevant events, plans, Trips and related Portava
 *           objects created or joined by both sides"
 *   §11.1  "Use horizontal rails only for short, high-value context sets;
 *           provide 'See all' for expansion."
 *   §11.2  the five behaviours (expanded NOW / compact upcoming / collapsed
 *           summary / collapse on scroll / promoted change until acknowledged)
 *   §11.3  "Do not encode delivery/availability solely by color" — every band
 *           renders its WORD (`statusLabelFor`), the colour only reinforces it;
 *           "Provide reduced-motion behavior" — nothing in the rail moves by
 *           itself, the promoted change card included.
 *
 * All decisions live in `railBehavior.ts`; this file renders them. That split
 * is what lets §11.2 be tested without a device.
 */
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { CalendarDays } from 'lucide-react-native';
import { say, pressedLook } from '../ui/look.ts'; import { StripChip } from '../ui/StripChip.tsx';
import { useSession } from '../../../context/SessionContext.tsx';
import { onAuthChange } from '../../../services/auth.ts';
import { useTelegraphPalette, statusLabelFor, type TelegraphPalette } from '../theme/telegraphTheme.ts'; import { isCancelledItem } from './railBehavior.ts';
import { fetchSharedContext } from './api.ts';
import {
  detectCriticalChanges,
  resolveRailPresentation,
  type CriticalChange,
} from './railBehavior.ts'; import { detectChangesSinceSeen, nextSeenSnapshot, withCancellations, type SeenSnapshot } from './railBehavior.ts';
import { captureRailSeenScope, readRailSeen, writeRailSeen, type RailSeenScope } from './railSeenStore.ts';
import type {
  SharedContextItem,
  SharedContextResponse,
  TelegraphSharedContextProjection,
} from './types.ts'; import { spokenValue } from '../../../lib/spokenValue.ts';

export interface SharedContextRailProps {
  threadId: string;
  /** §11.2 row 4 — true once the message list has scrolled past the threshold. */
  scrolled?: boolean;
  /** Not shown for now, while the keyboard needs the room. It stays mounted and keeps what it knows. */
  hidden?: boolean;
  /** Tapping a card hands the object to whoever owns it; the rail never mutates. */
  onOpenObject?: (item: SharedContextItem) => void;
  onSeeAll?: (projection: TelegraphSharedContextProjection) => void;
  /**
   * The row of small buttons under the rail. It is always drawn, also while the rail has nothing to show, and it is
   * handed what the collapsed rail says, so that the two do not stand under each other as two strips about the same plans.
   */
  row?: (summary: string | null) => React.ReactNode;
  /** Test seam: pre-supplied response instead of a fetch. */
  initialResponse?: SharedContextResponse | null;
}

export function SharedContextRail(props: SharedContextRailProps) {
  const { userId } = useSession();
  const authEpoch = useRef(0);
  const observedOwner = useRef(userId);
  const [authState, setAuthState] = useState<{ userId: string | null; epoch: number } | null>(null);
  useLayoutEffect(() => {
    const unsubscribe = onAuthChange((nextUserId) => {
      if (observedOwner.current === nextUserId) return;
      observedOwner.current = nextUserId;
      authEpoch.current++;
      setAuthState({ userId: nextUserId, epoch: authEpoch.current });
    });
    return unsubscribe;
  }, []);
  const ownerId = authState && authState.userId !== userId ? null : userId;
  const epoch = authState?.epoch ?? 0;
  const scope = useMemo(() => ({ ownerId, threadId: props.threadId, epoch }), [ownerId, props.threadId, epoch]);
  const currentScope = useRef(scope);
  currentScope.current = scope;
  const initialScope = useRef(scope);
  const isScopeCurrent = useCallback(() => currentScope.current === scope && authEpoch.current === scope.epoch, [scope]);
  if (!ownerId) return <>{props.row?.(null)}</>;
  return <ScopedSharedContextRail
    {...props}
    key={JSON.stringify([ownerId, props.threadId, epoch])}
    ownerId={ownerId}
    isScopeCurrent={isScopeCurrent}
    initialResponse={initialScope.current === scope ? props.initialResponse : null}
  />;
}

function ScopedSharedContextRail({
  threadId,
  scrolled = false,
  hidden = false,
  onOpenObject,
  onSeeAll, row,
  initialResponse = null,
  ownerId,
  isScopeCurrent,
}: SharedContextRailProps & { ownerId: string; isScopeCurrent: () => boolean }) {
  const palette = useTelegraphPalette();
  const styles = useMemo(() => makeStyles(palette), [palette]);

  const [response, setResponse] = useState<SharedContextResponse | null>(initialResponse);
  // T264: the last projection shown by THIS mount, and what this account last SAW in this conversation on this device.
  const lastShown = useRef<{ projection: TelegraphSharedContextProjection | null; seen: SeenSnapshot | null; scope: RailSeenScope | null; found: CriticalChange[] }>({ projection: null, seen: null, scope: null, found: [] });
  const [changes, setChanges] = useState<CriticalChange[]>([]);
  const [acknowledged, setAcknowledged] = useState<string[]>([]);
  const acknowledgedRef = useRef<string[]>([]);
  const [loading, setLoading] = useState(initialResponse === null);
  const [failed, setFailed] = useState(false);

  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const isCurrent = useCallback(() => mounted.current && isScopeCurrent(), [isScopeCurrent]);

  useEffect(() => {
    let active = true;
    let ownerScope: RailSeenScope | null = null;
    const requestCurrent = () => active && isCurrent() && (ownerScope?.isCurrent() ?? true);
    const load = async () => {
      try {
        ownerScope = await captureRailSeenScope(threadId, ownerId);
        if (!ownerScope || !requestCurrent()) {
          ownerScope?.dispose();
          return;
        }
        setLoading(true);
        const result = await fetchSharedContext(threadId);
        if (!requestCurrent()) return;
        if (!result.ok || result.data.sharedContext.conversationId !== threadId) {
          setFailed(true);
          return;
        }
        const current = result.data.sharedContext;
        // §11.2 row 5 across an absence: compare with what was last SEEN here (kept per account), so a plan moved or
        // called off while the member was away is promoted when they return; with no record, only this mount's last fetch.
        const stored = await readRailSeen(ownerScope);
        if (!requestCurrent()) return;
        const seen = stored.state === 'seen' ? stored.snapshot : null;
        const found = seen ? detectChangesSinceSeen(seen, current) : detectCriticalChanges(lastShown.current.projection, current); found.push(...withCancellations(found, seen, lastShown.current.projection, result.data.cancellations).slice(found.length)); // T264: an event the server no longer shows, called off — from its cancellation notice
        // An unreadable record is not "never seen": nothing is written over it.
        const scope = stored.state === 'none' || stored.state === 'seen' ? ownerScope : null;
        lastShown.current = { projection: current, seen, scope, found };
        if (scope) void writeRailSeen(scope, nextSeenSnapshot(seen, current, found, acknowledgedRef.current));
        setChanges(found);
        setResponse(result.data);
        setFailed(false);
      } catch {
        if (requestCurrent()) setFailed(true);
      } finally {
        if (active && isCurrent()) setLoading(false);
      }
    };
    if (initialResponse === null) void load();
    return () => { active = false; ownerScope?.dispose(); };
  }, [initialResponse, isCurrent, ownerId, threadId]);

  const acknowledge = useCallback((key: string) => {
    const shown = lastShown.current;
    if (!isCurrent() || !shown.scope?.isCurrent() || !shown.found.some((change) => change.changeKey === key)) return;
    if (!acknowledgedRef.current.includes(key)) acknowledgedRef.current = [...acknowledgedRef.current, key];
    setAcknowledged(acknowledgedRef.current);
    // T264: an acknowledged change is seen — the record takes the new value, so it is not promoted again.
    if (shown.projection) void writeRailSeen(shown.scope, nextSeenSnapshot(shown.seen, shown.projection, shown.found, acknowledgedRef.current));
  }, [isCurrent]);

  if (loading && !response) {
    return (
      <>
        <View style={[styles.loadingWrap, hidden && styles.hidden]} accessible accessibilityState={{ busy: true }} accessibilityLabel="Loading shared context">
          <ActivityIndicator size="small" color={palette.mute} />
        </View>
        {row?.(null)}
      </>
    );
  }
  if (failed || !response) return <>{null}{row?.(null)}</>;

  const presentation = resolveRailPresentation({
    projection: response.sharedContext,
    railMode: response.railMode,
    collapsedSummary: response.collapsedSummary,
    incomplete: response.incomplete,
    scrolled,
    acknowledgedChangeKeys: acknowledged,
    criticalChanges: changes,
  });

  if (presentation.mode === 'EMPTY' && !presentation.promotedChange) return <>{null}{row?.(null)}</>;

  const change = presentation.promotedChange;
  const openAll = () => { if (isCurrent()) onSeeAll?.(response.sharedContext); };
  // Collapsed, the rail is one word: a small button of its own, or a part of the one its row already has.
  const collapsed = presentation.mode === 'MINIMIZED' || presentation.mode === 'COLLAPSED_SUMMARY';
  const summary = collapsed && !row ? (
    <StripChip
      testID={presentation.mode === 'MINIMIZED' ? 'telegraph-rail-minimized' : 'telegraph-rail-summary'}
      accessibilityLabel={`Shared context: ${presentation.summary || 'shared plans'}`}
      onPress={openAll} Icon={CalendarDays}
      label={presentation.summary || 'Shared context'}
    />
  ) : null;
  // With its one word in the row, an empty rail would only leave a gap.
  const own = Boolean(change || presentation.incomplete || summary || !collapsed);

  return (
    <>
    <View style={[styles.wrap, (hidden || !own) && styles.hidden]} testID="telegraph-shared-context-rail">
      {change ? (
        <View
          testID="telegraph-rail-change-card"
          style={styles.changeCard}
          accessibilityRole="alert"
          accessibilityLabel={`${changeWord(change)}: ${change.title}`}
        >
          <View style={styles.changeWords}>
            <Text style={styles.changeWord}>{changeWord(change)}</Text>
            <Text style={styles.changeTitle} numberOfLines={1}>
              {change.title}
            </Text>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Acknowledge change"
            onPress={() => acknowledge(change.changeKey)}
            style={({ pressed }) => [styles.ackButton, pressed && pressedLook]}
          >
            <Text style={styles.ackText}>Got it</Text>
          </Pressable>
        </View>
      ) : null}

      {summary ? <View style={styles.summary}>{summary}</View> : null}

      {presentation.mode === 'EXPANDED_NOW' || presentation.mode === 'COMPACT_UPCOMING' ? (
        <ScrollView keyboardShouldPersistTaps="handled"
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.railRow}
          testID="telegraph-rail-cards"
        >
          {presentation.cards.map((item, index) => (
            <RailCard
              key={item.objectId}
              item={item}
              expanded={presentation.mode === 'EXPANDED_NOW' && index === 0}
              styles={styles}
              onPress={() => { if (isCurrent()) onOpenObject?.(item); }}
            />
          ))}
          {presentation.seeAllCount > 0 ? (
            <Pressable
              testID="telegraph-rail-see-all"
              accessibilityRole="button"
              accessibilityLabel={`See all shared context, ${presentation.seeAllCount} more`}
              onPress={() => { if (isCurrent()) onSeeAll?.(response.sharedContext); }}
              style={styles.seeAll}
            >
              <Text style={styles.seeAllText}>See all · {presentation.seeAllCount}</Text>
            </Pressable>
          ) : null}
        </ScrollView>
      ) : null}

      {presentation.incomplete ? (
        <Text style={styles.incomplete} testID="telegraph-rail-incomplete">
          Some shared context could not be loaded
        </Text>
      ) : null}
    </View>
    {row?.(collapsed && !hidden ? presentation.summary || null : null)}
    </>
  );
}

function changeWord(change: CriticalChange): string {
  return change.reason === 'CANCELLED' ? 'Cancelled' : 'Time changed';
}

function eventAttendanceLabel(item: SharedContextItem): string | null {
  if (item.objectType !== 'EVENT') return null;
  const attendance = item.eventAttendance;
  if (!Array.isArray(attendance) || attendance.some((person) =>
    !person || typeof person.userId !== 'string' || !person.userId.trim() ||
    typeof person.label !== 'string' || !person.label.trim())) return 'Attendance unavailable';
  if (attendance.length === 0) return 'No visible Going members from this conversation';
  return `Going from this conversation: ${attendance.map((person) => person.label).join(', ')}`;
}

function RailCard({
  item,
  expanded,
  styles,
  onPress,
}: {
  item: SharedContextItem;
  expanded: boolean;
  styles: ReturnType<typeof makeStyles>;
  onPress: () => void;
}) {
  const cancelled = isCancelledItem(item); const bandWord = cancelled ? 'Cancelled' : statusLabelFor(item.orderBand);
  const attendance = eventAttendanceLabel(item);
  return (
    <Pressable
      accessibilityState={{ expanded: Boolean(expanded) }}
      accessibilityRole="button"
      accessibilityLabel={`${bandWord}: ${item.title}${attendance ? `. ${attendance}` : ''}`} accessibilityValue={spokenValue(item.availableActions.slice(0, expanded ? 3 : 1).map(prettyAction).join(', '))}
      onPress={onPress}
      style={({ pressed }) => [styles.card, expanded ? styles.cardExpanded : null, pressed && styles.cardPressed]}
      testID={`telegraph-rail-card-${item.objectId}`}
    >
      {/* §11.3: the band is a WORD first; its colour only reinforces it. */}
      <Text style={[styles.bandWord, cancelled && styles.bandWordQuiet]}>{bandWord}</Text>
      <Text style={styles.cardTitle} numberOfLines={expanded ? 2 : 1}>
        {item.title}
      </Text>
      {attendance ? <Text style={styles.cardAttendance}>{attendance}</Text> : null}
      {item.availableActions.length > 0 ? (
        <Text style={styles.cardActions} numberOfLines={1}>
          {item.availableActions.slice(0, expanded ? 3 : 1).map(prettyAction).join(' · ')}
        </Text>
      ) : null}
    </Pressable>
  );
}

function prettyAction(a: string): string {
  return a
    .toLowerCase()
    .split('_')
    .map((w, i) => (i === 0 ? w.charAt(0).toUpperCase() + w.slice(1) : w))
    .join(' ');
}

function makeStyles(p: TelegraphPalette) {
  return StyleSheet.create({
    hidden: { display: 'none' },
    wrap: { paddingBottom: 8, gap: 8 },
    loadingWrap: { paddingVertical: 10, alignItems: 'center' },
    railRow: { paddingHorizontal: 12, gap: 8 },
    card: { minWidth: 172, maxWidth: 236, borderRadius: 20, backgroundColor: p.soft, paddingHorizontal: 14, paddingTop: 11, paddingBottom: 12, gap: 2 },
    cardExpanded: { minWidth: 256, maxWidth: 312 },
    cardPressed: { opacity: 0.8 },
    bandWord: { ...say.small, fontWeight: '700', color: p.operational },
    bandWordQuiet: { color: p.mute },
    cardTitle: { ...say.name, color: p.recvText },
    cardAttendance: { ...say.small, color: p.mute },
    cardActions: { ...say.small, fontWeight: '700', color: p.recvText, marginTop: 4 },
    seeAll: { justifyContent: 'center', paddingHorizontal: 18, borderRadius: 20, backgroundColor: p.soft },
    seeAllText: { ...say.button, fontSize: 14, lineHeight: 18, color: p.recvText },
    summary: { alignSelf: 'flex-start', marginHorizontal: 12 },
    changeCard: {
      flexDirection: 'row', alignItems: 'center', gap: 10, marginHorizontal: 12, borderRadius: 20, paddingLeft: 14, paddingRight: 8, paddingVertical: 8,
      // §11.1: stronger attention is RESERVED for safety and urgent change.
      // This card is the urgent-change case, and the only place in the rail
      // that uses it.
      backgroundColor: p.attentionSoft,
    },
    changeWords: { flex: 1, minWidth: 0, gap: 1 },
    changeWord: { ...say.small, fontWeight: '800', color: p.attentionText },
    changeTitle: { ...say.name, fontSize: 16, color: p.recvText },
    ackButton: { minHeight: 44, borderRadius: 22, justifyContent: 'center', paddingHorizontal: 18, backgroundColor: p.attention },
    ackText: { ...say.button, color: p.attentionOn },
    incomplete: { ...say.small, color: p.mute, paddingHorizontal: 16 },
  });
}

export default SharedContextRail;
