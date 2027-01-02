/**
 * LiveForYouStrip — the compact, bounded live mini-surface above the feed
 * (Wall spec §4/§35).
 *
 * Shows at most 4 horizontally browsable items and a single "See Live" action.
 * It is IGNORABLE by construction: when there is nothing fresh to show it
 * renders nothing at all, so normal scrolling is entirely unaffected (spec §40
 * non-negotiable #2). Live state is conveyed with TEXT, not colour alone
 * (spec §36), and a stale item never carries a live label (spec §4).
 */

import React from 'react';
import { View, Text, Pressable, ScrollView, StyleSheet } from 'react-native';
import { Radio, ChevronRight, MapPin } from 'lucide-react-native';
import { color, space, icon } from '../../../theme/tokens.ts';
import { webName } from '../../../lib/spokenOnWeb.ts';
import { trackLiveOpen, trackLiveShown } from '../services/wallAnalytics.ts';
import { HideCardMenu } from '../../../components/compass/HideCardMenu.tsx';
import { fromFeedback } from '../../../services/hiddenChoices.ts';
import { runWallAction } from './objects/wallItemShared.tsx';
import type { LiveForYouItem } from '../types/liveForYou.ts';
import type { WallProjection } from '../types/wallProjection.ts';
import { truthQualifierLabel } from '../types/wallProjection.ts';
import { CONFLICT_LABEL, normalizeConflictState } from '../../../lib/intel/conflict.ts';
import { useWallActionOptions } from './WallActionContext.tsx'; import { spokenValue } from '../../../lib/spokenValue.ts';

const MAX_ITEMS = 4;

/** A minimal projection stand-in so a live item's action can route + record. */
function liveActionCarrier(item: LiveForYouItem): WallProjection {
  return {
    projectionId: `live-${item.id}`,
    objectType: 'social_post',
    canonicalObjectId: item.subjectId,
    publishedAt: item.observedAt,
    visibility: 'public',
    place: item.subject,
    actions: [],
  };
}

function stateLabel(item: LiveForYouItem): string {
  // §10: a materially-conflicted claim never carries a Live label — it says so
  // in TEXT (spec §36), wherever Live now / Emerging would have rendered.
  if (normalizeConflictState(item.conflictState) === 'material') return CONFLICT_LABEL;
  // Sensing §108: a prediction must never render indistinguishably from an
  // observation. An event's schedule and a trip plan arrive as `predicted`, and
  // "Emerging" alone reads exactly like an observed emerging state — so the
  // carried truth class REPLACES the state word rather than decorating it.
  // Purely a function of the server's value; the client derives no world truth.
  const qualifier = truthQualifierLabel(item.truthClass);
  if (qualifier) return qualifier;
  return item.state === 'live' ? 'Live now' : 'Emerging';
}

export function LiveForYouStrip({
  items,
  onSeeLive,
}: {
  items: LiveForYouItem[];
  onSeeLive?: () => void;
}) {
  const actionOptions = useWallActionOptions();
  const bounded = items.slice(0, MAX_ITEMS);

  React.useEffect(() => {
    if (bounded.length > 0) trackLiveShown(bounded.length);
  }, [bounded.length]);

  // Ignorable: nothing fresh → render nothing, feed is unaffected (§40).
  if (bounded.length === 0) return null;

  return (
    <View style={s.container} testID="wall-live-strip">
      <View style={s.head}>
        <View style={s.headLeft} accessible accessibilityRole="header">
          <Text style={s.headTitle}>Live for you</Text>
        </View>
        <Pressable
          onPress={onSeeLive}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel="See live"
          testID="wall-see-live"
        >
          <View style={s.seeLive}>
            <Text style={s.seeLiveText}>See Live</Text>
            <ChevronRight size={icon.s18} strokeWidth={2.4} color={color.ink} />
          </View>
        </Pressable>
      </View>

      <ScrollView keyboardShouldPersistTaps="handled"
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={s.scroll}
        accessibilityRole="list"
      >
        {bounded.map((item, idx) => (
          <View key={item.id} style={s.card}>
          <Pressable
            testID={`wall-live-item-${item.id}`}
            style={({ pressed }) => [s.cardBody, pressed && s.pressed]}
            onPress={() => {
              trackLiveOpen(item);
              if (item.action) void runWallAction(item.action, liveActionCarrier(item), actionOptions);
            }}
            accessibilityRole="button"
            // §36 "the horizontal Live For You list supports logical focus
            // order". Each card is ONE focusable element (its inner Texts are
            // merged into the card's own label rather than being separately
            // focusable), and the position is announced so a screen-reader user
            // knows where in the strip they are rather than hearing four
            // unanchored fragments.
            accessible
            // §37: the disclosure is part of the card's ONE spoken label, not
            // a separate focus stop — a screen-reader user must not have to
            // discover that the card is sponsored by exploring past it. It is
            // spoken FIRST, before the state word, for the same reason it is
            // rendered first: it changes how "Live now" should be heard.
            accessibilityLabel={`${
              item.promotionLabel ? `${item.promotionLabel}. ` : ''
            }${item.label}. ${stateLabel(item)}. ${idx + 1} of ${bounded.length}`}
            accessibilityHint="Opens this live item" accessibilityValue={spokenValue(item.subject?.name)} {...webName(`${
              item.promotionLabel ? `${item.promotionLabel}. ` : ''
            }${item.label}. ${stateLabel(item)}. ${idx + 1} of ${bounded.length}`, item.subject?.name)}
          >
            {item.promotionLabel ? (
              // §37 label half. The separation half already happened on the
              // server: a promotional source class cannot produce an observed
              // truth class, so this card's state word is already a
              // non-observation one. This says WHY, in text, above it.
              <Text
                style={[s.cardPromotion, s.besideMenu]}
                numberOfLines={1}
                importantForAccessibility="no"
                testID={`wall-live-promotion-${item.id}`}
              >
                {item.promotionLabel}
              </Text>
            ) : null}
            <View style={[s.stateRow, s.besideMenu]}>
              {/* Only what is seen right now has the mark of a live signal. The word beside it says the same. */}
              {stateLabel(item) === 'Live now' ? <Radio size={icon.s18} strokeWidth={2.4} color={color.signal} /> : null}
              <Text
                style={s.cardState}
                numberOfLines={1}
                importantForAccessibility="no"
                testID={`wall-live-state-${item.id}`}
              >
                {stateLabel(item)}
              </Text>
            </View>
            <Text style={s.cardLabel} numberOfLines={3} importantForAccessibility="no">
              {item.label}
            </Text>
            {item.subject ? (
              <View style={s.cardPlace} importantForAccessibility="no-hide-descendants">
                <MapPin size={icon.s16} strokeWidth={2.2} color={color.onInk} />
                <Text style={s.cardPlaceText} numberOfLines={1}>
                  {item.subject.name}
                </Text>
              </View>
            ) : null}
          </Pressable>
          <HideCardMenu card={fromFeedback(item.feedback)} label={`Hide or mute from ${item.label}`} style={s.menu} tint={color.onInk} />
          </View>
        ))}
      </ScrollView>
    </View>
  );
}

const s = StyleSheet.create({
  container: { paddingVertical: space.md },
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: space.lg,
    marginBottom: space.sm,
  },
  headLeft: { flexShrink: 1 },
  headTitle: { fontSize: 25, lineHeight: 30, fontWeight: '800', letterSpacing: -0.9, color: color.ink },
  seeLive: { flexDirection: 'row', alignItems: 'center', gap: 3, minHeight: 44 },
  seeLiveText: { fontSize: 16, lineHeight: 21, letterSpacing: -0.25, color: color.ink, fontWeight: '700' },
  scroll: { paddingHorizontal: space.lg, gap: space.sm },
  card: { width: 216, minHeight: 148, backgroundColor: color.ink, borderRadius: space.xl },
  cardBody: { flexGrow: 1, padding: space.lg, gap: space.sm },
  pressed: { opacity: 0.85 },
  menu: { position: 'absolute', top: space.xs, right: space.xs },
  besideMenu: { paddingRight: space.xxl }, // the menu stands in this corner
  stateRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: 24 },
  // §36 contrast. This is the ONE word on the card that says whether a state is
  // live, scheduled or out of date, so it has to be readable: near-white on ink.
  // `signal` marks the live signal beside it and never the word itself. §36
  // forbids conveying live state by colour alone, and the word carries it.
  cardState: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.15, color: color.onInk, flexShrink: 1 },
  // Quieter than the state word, still legible on ink, and deliberately NOT the accent: a sponsored
  // card must not be the most eye-catching thing in the strip (§35/§37).
  cardPromotion: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.15, color: color.onInkMute },
  cardLabel: { fontSize: 20, lineHeight: 25, letterSpacing: -0.6, color: color.onInk, fontWeight: '800' },
  cardPlace: { flexDirection: 'row', alignItems: 'center', gap: space.xs, marginTop: 'auto' },
  cardPlaceText: { fontSize: 15, lineHeight: 20, letterSpacing: -0.15, color: color.onInkMute, flexShrink: 1 },
});
