/**
 * AppHeader — consolidated shared header component.
 *
 * Variants:
 *  primary  — large page title that participates in scroll layout; right action row.
 *  detail   — round back button + the page's name, large, its last word hanging + optional right actions; stack screens.
 *  search   — focused search TextInput replaces the title; cancel button.
 *  modal    — the same bar with a close (X) button; pages that came up over another one.
 *  overlay  — semi-transparent absolutely-positioned header for full-screen media.
 *
 * Safe-area top insets are applied internally. Consumer screens must NOT add
 * redundant paddingTop above this component.
 *
 * rightActions accepts up to 3 items. Pass a self-contained component (e.g.
 * NotificationBell) with onPress omitted — it renders bare without an extra
 * wrapping Pressable so its own touch handler remains active.
 *
 * overflowActions appear in a bottom sheet triggered by a MoreHorizontal icon
 * that is appended automatically after rightActions when the array is non-empty.
 */
import React, { useState } from 'react';
import {
  View, Text, Platform, Pressable, TextInput, StyleSheet,
  useWindowDimensions,
} from 'react-native'; import { Modal } from './Modal.tsx';
import Animated from 'react-native-reanimated';
import type { AnimatedStyle } from 'react-native-reanimated';
import type { ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft, ChevronLeft, X, MoreHorizontal } from 'lucide-react-native';
import { TiltHeading } from './TiltHeading.tsx';
import { brand, corner, displayText, displayWidth } from '../../theme/brand.ts';
import { lineGrowth } from '../../theme/textRoom.ts';
import { color, space, radius, type as t, maxTextScale } from '../../theme/tokens.ts';

/** The round buttons of a stack page's bar, and its distance from the edge of the screen. */
const ROUND = 44, EDGE = 20;
/** The status bar's room. The floor is for iPhones whose inset arrives late; a browser has nothing up there. */
const barTop = (inset: number) => (Platform.OS === 'web' ? inset + space.md : Math.max(inset + space.xs, 54));

/** Exported so overlay consumers (e.g. media mode selector) can offset content. */
export const OVERLAY_HEADER_HEIGHT = 44;

/**
 * Where the bar of the `overlay` header begins: right under the status bar. Where there is none (a browser) it keeps a
 * small margin. It used to be 54 at the least, which left an empty band above the title wherever the status bar is lower.
 */
const overlayBarTop = (insetsTop: number) => insetsTop + (insetsTop > 0 ? 0 : 12);

/**
 * Total on-screen height of the `overlay` header bar, including its top
 * safe-area padding. Consumers MUST use this helper — not
 * `insets.top + OVERLAY_HEADER_HEIGHT` — to compute where content below the
 * header should start. Using the raw sum silently under-counts the header's
 * real height where `insets.top` is 0, causing the header title to visually
 * overlap whatever is positioned "below" it.
 */
export function getOverlayHeaderTotalHeight(insetsTop: number): number {
  return overlayBarTop(insetsTop) + OVERLAY_HEADER_HEIGHT;
}

export type AppHeaderVariant = 'primary' | 'detail' | 'search' | 'modal' | 'overlay';

export interface AppHeaderAction {
  /**
   * Icon element or fully self-contained component. When `onPress` is provided
   * the element is wrapped in a Pressable; when omitted it renders bare
   * (use for components like NotificationBell that own their press handling).
   */
  icon: React.ReactNode;
  onPress?: () => void;
  accessibilityLabel?: string;
}

export interface AppHeaderOverflowItem {
  label: string;
  onPress: () => void;
  destructive?: boolean;
}

export interface AppHeaderSearchProps {
  value: string;
  onChangeText: (v: string) => void;
  placeholder?: string;
  onCancel?: () => void;
  autoFocus?: boolean;
}

export interface AppHeaderProps {
  variant: AppHeaderVariant;
  title?: string;
  /** Optional leading mark in the primary header. */
  titleMark?: React.ReactNode;
  /** Secondary line shown below the title (primary and detail only). */
  subtitle?: string;
  /**
   * Back chevron (detail/overlay) or ✕ (modal) on the left.
   * When omitted no left affordance is rendered.
   */
  onBack?: () => void;
  /** Up to 3 action slots on the right. */
  rightActions?: AppHeaderAction[];
  /** Shown in a bottom sheet via an auto-appended MoreHorizontal icon. */
  overflowActions?: AppHeaderOverflowItem[];
  /** search variant only — controls the TextInput. */
  searchProps?: AppHeaderSearchProps;
  /** overlay variant: use a fully transparent background instead of the tint. */
  transparent?: boolean; /** overlay variant (census-media §31.13): a tint in place of the default 0.28 black, e.g. one under which the white title clears 4.5:1 over any frame. Ignored when `transparent`. Absent: renders exactly as before. */ overlayTint?: string;
  /**
   * primary variant only — Reanimated animated style (from useCollapsingHeader's
   * `largeHeaderStyle`) applied to the wrapper so the large title fades and
   * slides upward as the compact sticky bar fades in during down-scroll.
   */
  animatedStyle?: AnimatedStyle<ViewStyle>;
  /** primary variant only: light words and no ground of its own, for a header that lies on a photograph or on ink. */
  onPhoto?: boolean;
  /** detail and modal: the name small and still, for a page whose own headline stands right below. */
  quiet?: boolean;
}

/** The least size at which a page's name still reads as its headline. A longer one stands still, in two lines. */
const LEAST_TITLE = 19, MOST_TITLE = 28;

/** The name of a stack page: as large as its one line allows, the last word hanging at the angle of the logo. */
function PageName({ title, taken }: { title: string; /** What the buttons of the bar take of its width. */ taken: number }) {
  const { width, fontScale } = useWindowDimensions();
  const scale = Math.max(1, fontScale), most = MOST_TITLE * Math.min(scale, maxTextScale.title);
  const drawn = Math.min(most, Math.floor((width - 2 * EDGE - taken) / displayWidth(title)));
  if (drawn < LEAST_TITLE) {
    return <View style={s.longRoom}><Text accessibilityRole="header" style={s.longName} numberOfLines={2} maxFontSizeMultiplier={maxTextScale.title}>{title}</Text></View>;
  }
  const cut = title.trim().lastIndexOf(' '), size = drawn / scale;
  return (
    <TiltHeading inline label={title} lead={cut > 0 ? title.trim().slice(0, cut) : undefined} accent={title.trim().slice(cut + 1)}
      size={size} accentColor={brand.strong} style={{ marginTop: Math.max(0, (ROUND - displayText(drawn).lineHeight!) / 2) }} />
  );
}

export function AppHeader({
  variant,
  title,
  titleMark,
  subtitle,
  onBack,
  rightActions = [],
  overflowActions = [],
  searchProps,
  transparent = false, overlayTint,
  animatedStyle,
  onPhoto = false,
  quiet = false,
}: AppHeaderProps) {
  const insets = useSafeAreaInsets(), { width } = useWindowDimensions();
  const [overflowOpen, setOverflowOpen] = useState(false);

  const hasOverflow = overflowActions.length > 0;

  // ── Overflow bottom-sheet ─────────────────────────────────────────────────
  const overflowSheet = (
    <Modal
      visible={overflowOpen}
      transparent
      animationType="fade"
      onRequestClose={() => setOverflowOpen(false)}
    >
      <Pressable accessible={false} style={s.scrim} onPress={() => setOverflowOpen(false)}>
        <View style={[s.sheet, { paddingBottom: Math.max(insets.bottom, space.lg) }]}>
          {overflowActions.map((item, i) => (
            <Pressable accessibilityRole="button"
              key={i}
              style={({ pressed }) => [s.sheetItem, pressed && s.pressed]}
              onPress={() => { setOverflowOpen(false); item.onPress(); }}
            >
              <Text style={[s.sheetLabel, item.destructive && s.sheetDestructive]}>
                {item.label}
              </Text>
            </Pressable>
          ))}
          <Pressable accessibilityRole="button"
            style={({ pressed }) => [s.sheetCancel, pressed && s.pressed]}
            onPress={() => setOverflowOpen(false)}
          >
            <Text style={s.sheetCancelLabel}>Cancel</Text>
          </Pressable>
        </View>
      </Pressable>
    </Modal>
  );

  // ── Helpers ───────────────────────────────────────────────────────────────
  const stack = variant === 'detail' || variant === 'modal', slots = Math.min(3, rightActions.length) + (hasOverflow ? 1 : 0);
  // One or two actions are as round as the back button. More would push the page's name off its own bar, so they lie close together.
  const slotStyle = variant === 'primary' ? [s.actionSlot, s.primaryAction] : stack ? (slots > 2 ? s.closeAction : s.roundBtn) : s.actionSlot;
  const renderActions = (overflowIconColor: string = color.ink) => (
    <View style={[s.actionsRow, (onPhoto || (stack && slots < 3)) && s.actionsOnPhoto]}>
      {rightActions.slice(0, 3).map((action, i) =>
        action.onPress ? (
          <Pressable
            key={i}
            onPress={action.onPress}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={action.accessibilityLabel}
            style={slotStyle}
          >
            {action.icon}
          </Pressable>
        ) : (
          <View key={i} style={slotStyle}>{action.icon}</View>
        )
      )}
      {hasOverflow && (
        <Pressable
          style={slotStyle}
          onPress={() => setOverflowOpen(true)}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel="More options"
        >
          <MoreHorizontal size={22} color={overflowIconColor} />
        </Pressable>
      )}
    </View>
  );

  // ── primary ───────────────────────────────────────────────────────────────
  if (variant === 'primary') {
    const primaryInner = (
      <View style={[s.primary, { paddingTop: insets.top + space.sm }, onPhoto && s.primaryOnPhoto]}>
        <View style={s.primaryRow}>
          {titleMark}
          <Text accessibilityRole="header" style={[s.primaryTitle, onPhoto && s.onPhoto]} numberOfLines={1} maxFontSizeMultiplier={maxTextScale.title}>{title}</Text>
          {renderActions(onPhoto ? brand.paper : undefined)}
        </View>
        {subtitle ? <Text style={[s.subtitle, onPhoto && s.onPhoto]}>{subtitle}</Text> : null}
      </View>
    );
    return (
      <>
        {animatedStyle
          ? <Animated.View style={animatedStyle}>{primaryInner}</Animated.View>
          : primaryInner}
        {overflowSheet}
      </>
    );
  }

  // ── detail / modal ────────────────────────────────────────────────────────
  if (stack) {
    const Leave = variant === 'modal' ? X : ArrowLeft;
    const taken = (onBack ? ROUND + space.md : 0) + (slots === 0 ? 0 : space.md + (slots > 2 ? slots * 36 : slots * (ROUND + space.sm)));
    return (
      <>
        <View style={[s.stackOuter, { paddingTop: barTop(insets.top) }]}>
          <View style={s.stackBar}>
            {onBack && (
              <Pressable
                onPress={onBack}
                hitSlop={9}
                style={({ pressed }) => [s.roundBtn, pressed && s.pressed]}
                accessibilityLabel={variant === 'modal' ? 'Close' : 'Back'}
                accessibilityRole="button"
              >
                <Leave size={22} color={brand.ink} strokeWidth={2.3} />
              </Pressable>
            )}
            <View style={s.stackName}>
              {title && quiet ? <View style={s.longRoom}><Text accessibilityRole="header" style={s.quietName} numberOfLines={1} maxFontSizeMultiplier={Math.min(maxTextScale.title, lineGrowth(title, 17, Math.min(width, 720) - 2 * EDGE - taken))}>{title}</Text></View> : title ? <PageName title={title} taken={taken} /> : null}
              {subtitle ? <Text style={s.stackSubtitle}>{subtitle}</Text> : null}
            </View>
            {slots > 0 ? renderActions() : null}
          </View>
        </View>
        {overflowSheet}
      </>
    );
  }

  // ── search ────────────────────────────────────────────────────────────────
  if (variant === 'search') {
    return (
      <View style={[s.searchOuter, { paddingTop: insets.top }]}>
        <View style={s.searchRow}>
          <TextInput
            style={s.searchInput}
            value={searchProps?.value ?? ''}
            onChangeText={searchProps?.onChangeText}
            placeholder={searchProps?.placeholder ?? 'Search…'} accessibilityLabel={searchProps?.placeholder?.replace(/(…|\.{3})$/, '') ?? 'Search'}
            placeholderTextColor={color.muteStrong}
            returnKeyType="search"
            autoCorrect={false}
            autoCapitalize="none"
            autoFocus={searchProps?.autoFocus ?? true}
            clearButtonMode="while-editing"
          />
          <Pressable accessibilityRole="button"
            style={s.cancelBtn}
            onPress={searchProps?.onCancel}
            accessibilityLabel="Cancel search"
          >
            <Text style={s.cancelText}>Cancel</Text>
          </Pressable>
        </View>
      </View>
    );
  }

  // ── overlay ───────────────────────────────────────────────────────────────
  const overlayBg = transparent ? 'transparent' : 'rgba(0,0,0,0.28)';
  return (
    <>
      <View
        style={[s.overlayOuter, { paddingTop: overlayBarTop(insets.top), backgroundColor: overlayTint !== undefined && !transparent ? overlayTint : overlayBg }]}
        pointerEvents="box-none"
      >
        <View style={s.bar} pointerEvents="box-none">{/* the bar floats over the feed, so only its own buttons take touches: a plain bar swallowed every tap in its 44pt band, and what sat under it (the Watch feed's Create button, the Media tab's World pill) could be seen but never pressed */}
          {onBack && (
            <Pressable
              onPress={onBack}
              hitSlop={9}
              style={s.backBtn}
              accessibilityLabel="Back"
              accessibilityRole="button"
            >
              <ChevronLeft size={28} color="#fff" strokeWidth={2.4} />
            </Pressable>
          )}
          <View style={s.overlayTitleRoom} pointerEvents="none">
            <Text accessibilityRole="header" style={s.overlayTitle} numberOfLines={1} maxFontSizeMultiplier={maxTextScale.title}>{title}</Text>
          </View>
          {renderActions('#fff')}
        </View>
      </View>
      {overflowSheet}
    </>
  );
}

// ── Styles ─────────────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  // ── primary ───────────────────────────────────────────────────────────────
  primary: {
    backgroundColor: color.paper,
    paddingLeft: 20,
    paddingRight: 16,
    paddingBottom: space.md,
  },
  primaryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 40,
    gap: space.sm,
  },
  primaryTitle: {
    flex: 1,
    fontSize: 29,
    lineHeight: 38,
    fontWeight: '900',
    letterSpacing: -1.1,
    color: brand.ink,
  },
  primaryOnPhoto: { backgroundColor: 'transparent' },
  onPhoto: { color: brand.paper },
  subtitle: {
    ...t.small,
    color: color.mute,
    marginTop: 2,
    marginBottom: 2,
  },

  // ── detail / modal ────────────────────────────────────────────────────────
  stackOuter: { backgroundColor: color.paper, paddingHorizontal: EDGE, paddingBottom: space.sm },
  stackBar: { flexDirection: 'row', alignItems: 'flex-start', minHeight: ROUND, gap: space.md },
  stackName: { flex: 1, minWidth: 0 },
  stackSubtitle: { ...t.small, color: brand.secondary },
  quietName: { fontSize: 17, lineHeight: 22, fontWeight: '800', letterSpacing: -0.35, color: brand.ink },
  longRoom: { minHeight: ROUND, justifyContent: 'center' },
  longName: { fontSize: LEAST_TITLE, lineHeight: 22, fontWeight: '800', letterSpacing: -0.5, color: brand.ink },
  roundBtn: { width: ROUND, height: ROUND, borderRadius: radius.pill, backgroundColor: brand.soft, alignItems: 'center', justifyContent: 'center' },
  closeAction: { width: 36, height: ROUND, alignItems: 'center', justifyContent: 'center' },
  pressed: { opacity: 0.6 },

  // ── the overlay's bar ─────────────────────────────────────────────────────
  bar: {
    height: OVERLAY_HEADER_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: space.lg,
  },
  backBtn: {
    marginLeft: -6,
  },

  // ── actions ───────────────────────────────────────────────────────────────
  actionsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 0,
  },
  // Over a photo each button has a dark disc of its own, and two discs that touch read as one shape.
  actionsOnPhoto: { gap: space.sm },
  primaryAction: {
    width: 44, height: 44,
  },
  actionSlot: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },

  // ── search ────────────────────────────────────────────────────────────────
  searchOuter: {
    backgroundColor: color.paper,
    paddingHorizontal: EDGE,
    paddingBottom: space.sm,
  },
  searchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    height: 52,
    gap: space.md,
  },
  searchInput: {
    flex: 1,
    height: 48,
    borderRadius: radius.pill,
    backgroundColor: brand.soft,
    paddingHorizontal: 20,
    fontSize: 16,
    lineHeight: undefined,
    color: color.ink,
  },
  cancelBtn: { minHeight: ROUND, justifyContent: 'center' },
  cancelText: { ...t.bodyStrong, color: brand.strong },

  // ── overlay ───────────────────────────────────────────────────────────────
  overlayOuter: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    zIndex: 20,
  },
  /** The large title of a page, as in the primary header, on the left of the picture. */
  overlayTitleRoom: { flex: 1, justifyContent: 'center' },
  overlayTitle: { fontSize: 29, lineHeight: 34, fontWeight: '900', letterSpacing: -1.1, color: '#fff' },

  // ── overflow sheet ────────────────────────────────────────────────────────
  scrim: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.42)',
    justifyContent: 'flex-end',
  },
  sheet: {
    backgroundColor: color.paper,
    borderTopLeftRadius: corner.card,
    borderTopRightRadius: corner.card,
    paddingTop: space.xl,
    paddingHorizontal: EDGE,
    gap: space.xs,
  },
  sheetItem: { minHeight: 52, justifyContent: 'center', paddingHorizontal: space.xs },
  sheetLabel: { fontSize: 18, lineHeight: 23, fontWeight: '700', letterSpacing: -0.35, color: brand.ink },
  sheetDestructive: { color: brand.strong },
  sheetCancel: { minHeight: 52, marginTop: space.md, borderRadius: radius.pill, backgroundColor: brand.soft, alignItems: 'center', justifyContent: 'center' },
  sheetCancelLabel: { ...t.bodyStrong, color: brand.ink },
});
