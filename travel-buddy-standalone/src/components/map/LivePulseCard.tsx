/**
 * LivePulseCard — the §3 bottom Live Pulse card.
 *
 * Spec §3: "Bottom Live Pulse card summarizes the most important nearby
 * change." One card, not a feed: the map canvas dominates the screen and
 * "cards should not permanently consume half the viewport."
 *
 * The card is the user-facing end of the §26 bridge. Tapping it hands the
 * caller a `MapDeepLinkState` built by `pulseItemToMapState` — the same
 * translation the rest of the app uses — so a Pulse card and the map it opens
 * cannot disagree about what the user just tapped. Which item is "most
 * important" is decided by `selectHeadlinePulseItem`, a pure function in that
 * same module, so the choice is deterministic and testable rather than baked
 * into this component's render.
 *
 * Dark-mode-first per §4: near-black/navy chrome, a rounded translucent card,
 * bright semantic accents, and touch targets at or above 44 px.
 */
import React, { useMemo } from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { HideCardMenu } from '../compass/HideCardMenu.tsx'; import { fromFeedback } from '../../services/hiddenChoices.ts'; import { Activity, ChevronRight, ShieldCheck, X } from 'lucide-react-native';
import { space, radius, avatar } from '../../theme/tokens.ts';
import { brand, corner } from '../../theme/brand.ts';
import { mapChrome } from '../../theme/mapChrome.ts';
import { MAP_EDGE, mapInk, mapLook } from './mapLook.ts';
import {
  pulseItemToMapState,
  selectHeadlinePulseItem,
} from '../../features/map/pulse/pulseMapBridge.ts';
import type {
  MapDeepLinkState,
  PulseSubjectGeo,
} from '../../features/map/pulse/pulseMapBridge.ts';
import {
  livePulseItemKey,
  dismissLivePulseItem,
  isLivePulseDismissed,
  isLivePulseDismissible,
} from '../../services/livePulse.ts';
import type { LivePulseItem } from '../../services/livePulse.ts'; import { spokenValue } from '../../lib/spokenValue.ts';

export interface LivePulseCardProps {
  /** Candidate Pulse items; the card picks the single most important one. */
  items: readonly LivePulseItem[];
  /**
   * Geography for the chosen item, resolved by the caller. Without it the deep
   * link still switches mode but does not move the camera — which is the honest
   * behaviour, rather than flying to the user's own dot.
   */
  resolveGeo?: (item: LivePulseItem) => PulseSubjectGeo | null;
  /** Called with the §26 map state for the tapped item. */
  onDeepLink: (state: MapDeepLinkState, item: LivePulseItem) => void;
  /** The owner checks that the served batch is still current before dismissing. */
  onDismiss?: (item: LivePulseItem) => void;
  /** Bottom inset so the card clears the safe area / action rail. */
  bottomInset?: number;
}

export function LivePulseCard({
  items,
  resolveGeo,
  onDeepLink,
  onDismiss,
  bottomInset = 0,
}: LivePulseCardProps) {
  const item = useMemo(
    () => selectHeadlinePulseItem(items ?? [], (i) => isLivePulseDismissible(i) && isLivePulseDismissed(livePulseItemKey(i))),
    [items],
  );

  if (!item) return null;

  const isSafety = item.item_type === 'safe_return';
  const dismissible = isLivePulseDismissible(item);
  const reasons = (item.reason_labels ?? []).slice(0, 2);

  const handlePress = () => {
    const geo = resolveGeo?.(item) ?? null;
    onDeepLink(pulseItemToMapState(item, geo), item);
  };

  const handleDismiss = () => {
    if (onDismiss) onDismiss(item);
    else dismissLivePulseItem(livePulseItemKey(item));
  };

  return (
    <View
      style={[s.wrap, { paddingBottom: Math.max(bottomInset, space.md) }]}
      pointerEvents="box-none"
    >
      <View style={[s.card, isSafety && s.cardSafety]}>
        {/* Keep the menu and dismiss target outside the map button's accessibility group. */}
        <Pressable
          style={({ pressed }) => [s.row, pressed && mapLook.pressed]}
          onPress={handlePress}
          accessibilityRole="button"
          accessibilityLabel={`${item.status_label}: ${item.title}. Show on map`} accessibilityValue={spokenValue([!!item.people_count && item.people_count > 0 && `${item.people_count} here`, item.subtitle, ...reasons].filter(Boolean).join(', '))}
          accessibilityActions={dismissible ? [{ name: 'dismiss', label: 'Dismiss this update' }] : undefined}
          onAccessibilityAction={({ nativeEvent }) => {
            if (dismissible && nativeEvent.actionName === 'dismiss') handleDismiss();
          }}
        >
          <View style={s.iconWrap}>
            {isSafety ? (
              <ShieldCheck size={22} color={brand.ink} strokeWidth={2.4} />
            ) : (
              <Activity size={22} color={brand.ink} strokeWidth={2.4} />
            )}
          </View>

          <View style={s.body}>
            <View style={s.statusRow}>
              <Text style={[s.status, isSafety && s.statusSafety]} numberOfLines={1}>
                {item.status_label.charAt(0).toUpperCase() + item.status_label.slice(1)}
              </Text>
              {item.people_count != null && item.people_count > 0 && (
                <Text style={s.people} numberOfLines={1}>
                  {item.people_count} here
                </Text>
              )}
            </View>

            <Text style={s.title} numberOfLines={2}>
              {item.title}
            </Text>

            {item.subtitle ? (
              <Text style={s.subtitle} numberOfLines={1}>
                {item.subtitle}
              </Text>
            ) : null}

            {reasons.length > 0 && (
              <View style={s.reasonRow}>
                {reasons.map((r) => (
                  <View key={r} style={s.reasonChip}>
                    <Text style={s.reasonText} numberOfLines={1}>
                      {r}
                    </Text>
                  </View>
                ))}
              </View>
            )}
          </View>

          <View style={s.chevron} pointerEvents="none">
            <ChevronRight size={20} color={mapInk.quiet} strokeWidth={2.4} />
          </View>
        </Pressable>
        <View style={s.tail}>
          <HideCardMenu card={fromFeedback(item.feedback)} label={`Hide or mute from ${item.title}`} style={s.tailBtn} tint={mapInk.quiet} />
          {dismissible && (
            <Pressable
              onPress={handleDismiss}
              style={s.tailBtn}
              accessibilityRole="button"
              accessibilityLabel="Dismiss this update"
            >
              <X size={18} color={mapInk.quiet} strokeWidth={2.4} />
            </Pressable>
          )}
        </View>
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { paddingHorizontal: MAP_EDGE },
  card: {
    backgroundColor: mapChrome.surface,
    borderRadius: corner.card,
    borderWidth: 1,
    borderColor: mapChrome.hairlineStrong,
    flexDirection: 'row',
    alignItems: 'flex-start',
    paddingRight: 6,
    ...mapChrome.float,
  },
  // §5: safety takes visual precedence over popularity or activity.
  cardSafety: { borderColor: brand.orange, borderWidth: 2.5 },
  row: { flex: 1, paddingVertical: 12, paddingLeft: 12, flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  iconWrap: { width: avatar.s46, height: avatar.s46, borderRadius: avatar.s46 / 2, backgroundColor: brand.orange, alignItems: 'center', justifyContent: 'center' },
  body: { flex: 1 },
  statusRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  status: { flexShrink: 1, fontSize: 14, lineHeight: 18, fontWeight: '700', letterSpacing: -0.2, color: mapInk.accent },
  statusSafety: { color: mapInk.words },
  people: { fontSize: 14, lineHeight: 18, fontWeight: '600', letterSpacing: -0.2, color: mapInk.quiet },
  title: { fontSize: 18, lineHeight: 22, fontWeight: '800', letterSpacing: -0.5, color: mapInk.words },
  subtitle: { fontSize: 14, lineHeight: 18, letterSpacing: -0.1, color: mapInk.quiet },
  reasonRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 7 },
  reasonChip: { backgroundColor: mapChrome.surfaceInset, borderRadius: radius.pill, paddingHorizontal: 11, paddingVertical: 4 },
  reasonText: { fontSize: 13, lineHeight: 17, fontWeight: '600', letterSpacing: -0.1, color: mapInk.words },
  chevron: { minHeight: 44, justifyContent: 'center' },
  tail: { flexDirection: 'row', alignItems: 'center', marginTop: 12 },
  tailBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
});
