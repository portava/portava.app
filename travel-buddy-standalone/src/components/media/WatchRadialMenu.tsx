/**
 * WatchRadialMenu — the quick menu over the video, opened by long-pressing its body.
 *
 * Four actions in a shallow arc, each a white circle with its name below it. With large text they stand in two rows:
 *   Save Gem · Add to Trip · Share to Telegraph · Find here
 *
 * Animates in with a scale + opacity spring. Auto-dismisses after 4 s with the screen reader off.
 * Each action tap routes to the appropriate flow and dismisses the menu.
 */
import React, { useEffect, useRef, useCallback } from 'react';
import {
  View,
  Text,
  Pressable,
  Animated,
  StyleSheet,
  useWindowDimensions,
  AccessibilityInfo, Platform,
} from 'react-native';
import { Gem, MapPinned, Megaphone, SearchCheck, type LucideIcon } from 'lucide-react-native';
import { brand } from '../../theme/brand.ts';
import { avatar } from '../../theme/tokens.ts';
import { useReducedMotionSetting } from '../../features/wall/hooks/useReducedMotionSetting.ts'; import { useWatchMenuKeys } from './watchMenuKeys.ts';

const ARC_ITEMS: Array<{
  key: string;
  label: string;
  /** How far it hangs below the middle of the arc. */
  drop: number;
  Icon: LucideIcon;
}> = [
  { key: 'gem', label: 'Save Gem', drop: 22, Icon: Gem },
  { key: 'trip', label: 'Add to Trip', drop: 0, Icon: MapPinned },
  { key: 'telegraph', label: 'Telegraph', drop: 0, Icon: Megaphone },
  { key: 'find', label: 'Find here', drop: 22, Icon: SearchCheck },
];
/** The widest of the names at the usual text size, with a little air. */
const ITEM_WIDTH = 82;

export interface WatchRadialMenuProps {
  visible: boolean;
  /** True when the traveler closed the menu without choosing an action. */
  onDismiss: (returnFocus: boolean) => void;
  onSaveGem: () => void;
  onAddToTrip: () => void;
  onShareTelegraph: () => void;
  onFindHere: () => void;
}

export function WatchRadialMenu({
  visible,
  onDismiss,
  onSaveGem,
  onAddToTrip,
  onShareTelegraph,
  onFindHere,
}: WatchRadialMenuProps) {
  const scaleAnim   = useRef(new Animated.Value(0)).current;
  const opacityAnim = useRef(new Animated.Value(0)).current;
  const { width, fontScale } = useWindowDimensions(), still = useReducedMotionSetting();
  const autoDismissTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // The buttons stay mounted while the menu animates out. Accept one choice.
  const closing = useRef(false);

  const dismiss = useCallback((returnFocus: boolean) => {
    if (closing.current) return;
    closing.current = true;
    if (autoDismissTimer.current) {
      clearTimeout(autoDismissTimer.current);
      autoDismissTimer.current = null;
    }
    Animated.parallel([
      ...(still ? [] : [Animated.timing(scaleAnim, { toValue: 0, duration: 160, useNativeDriver: true })]),
      Animated.timing(opacityAnim, { toValue: 0, duration: 160, useNativeDriver: true }),
    ]).start(() => onDismiss(returnFocus));
  }, [scaleAnim, opacityAnim, onDismiss, still]);

  useEffect(() => {
    if (visible) {
      closing.current = false;
      if (still) scaleAnim.setValue(1);
      Animated.parallel([
        ...(still ? [] : [Animated.spring(scaleAnim, {
          toValue: 1,
          friction: 5,
          tension: 200,
          useNativeDriver: true,
        })]),
        Animated.timing(opacityAnim, {
          toValue: 1,
          duration: 180,
          useNativeDriver: true,
        }),
      ]).start();
      // Give assistive navigation as much time as it needs. A live change
      // takes priority over a delayed initial response. Default to manual
      // dismissal if the platform cannot report the setting.
      let live = true;
      let changed = false;
      function schedule(reader: boolean) {
        if (!live) return;
        if (autoDismissTimer.current) clearTimeout(autoDismissTimer.current);
        autoDismissTimer.current = reader ? null : setTimeout(() => dismiss(false), 4000);
      }
      const subscription = AccessibilityInfo.addEventListener('screenReaderChanged', enabled => {
        changed = true;
        schedule(enabled);
      });
      void AccessibilityInfo.isScreenReaderEnabled().then(enabled => {
        if (!changed) schedule(enabled);
      }).catch(() => {});
      return () => {
        live = false;
        subscription.remove();
        if (autoDismissTimer.current) clearTimeout(autoDismissTimer.current);
        autoDismissTimer.current = null;
      };
    } else {
      scaleAnim.setValue(0);
      opacityAnim.setValue(0);
    }
  }, [visible, scaleAnim, opacityAnim, dismiss, still]);

  // In a browser, holding Enter on the video opens it. The keyboard then stays in the menu until it closes, and the video
  // has the focus back before a chosen entry does its work. There the menu is a dialog with a name, so that a screen reader
  // says where the focus went.
  const menu = useRef<View>(null);
  const close = useCallback(() => dismiss(true), [dismiss]);
  const focusVideo = useWatchMenuKeys(visible, menu, close);
  const inBrowser = Platform.OS === 'web' ? { role: 'dialog' as const, 'aria-label': 'Quick menu' } : null;

  if (!visible) return null;

  const callbacks: Record<string, () => void> = {
    gem: onSaveGem,
    trip: onAddToTrip,
    telegraph: onShareTelegraph,
    find: onFindHere,
  };

  const itemWidth = Math.round(ITEM_WIDTH * Math.max(1, Math.min(fontScale, 1.8)));
  const oneRow = ARC_ITEMS.length * itemWidth <= width - 24;

  return (
    // Full-screen backdrop (tap to dismiss)
    <View ref={menu} testID="watch-radial-menu" {...inBrowser} style={StyleSheet.absoluteFill} accessibilityViewIsModal
      onAccessibilityEscape={() => dismiss(true)}>
      <Pressable style={StyleSheet.absoluteFill} onPress={() => dismiss(true)} onAccessibilityTap={() => dismiss(true) /* VoiceOver: an item lies over the middle */}
        accessibilityRole="button" accessibilityLabel="Close menu" />
      <Animated.View
        style={[s.container, { opacity: opacityAnim }]}
        pointerEvents="box-none"
      >
        <Animated.View
          pointerEvents="box-none"
          style={[s.fan, { maxWidth: oneRow ? undefined : 2 * itemWidth + 8, transform: [{ scale: scaleAnim }] }]}
        >
          {ARC_ITEMS.map(({ key, label, drop, Icon }) => (
            <Pressable
              key={key}
              style={({ pressed }) => [s.item, { width: itemWidth, marginTop: oneRow ? drop : 0 }, pressed && s.pressed]}
              onPress={() => {
                if (closing.current) return;
                dismiss(false); focusVideo();
                callbacks[key]?.();
              }}
              accessibilityRole="button"
              accessibilityLabel={label}
            >
              <View style={s.circle}><Icon size={24} color={brand.ink} strokeWidth={2.2} /></View>
              <Text style={s.label}>{label}</Text>
            </Pressable>
          ))}
        </Animated.View>
      </Animated.View>
    </View>
  );
}

const s = StyleSheet.create({
  container: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center', justifyContent: 'center',
    backgroundColor: 'rgba(20,20,22,0.66)', // census-media §31.12: the names stand on it; it clears 4.5:1 over a white frame
  },
  fan: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', alignItems: 'flex-start', rowGap: 18, columnGap: 0 },
  item: { alignItems: 'center', gap: 7 },
  pressed: { opacity: 0.86, transform: [{ scale: 0.975 }] },
  circle: {
    width: avatar.s56, height: avatar.s56, borderRadius: avatar.s56 / 2,
    alignItems: 'center', justifyContent: 'center', backgroundColor: brand.paper,
  },
  label: { fontSize: 14, lineHeight: 18, fontWeight: '700', letterSpacing: -0.3, textAlign: 'center', color: brand.paper },
});
