/**
 * WatchRadialMenu — arc quick-menu triggered by long-pressing the video body.
 *
 * Four actions fanning in an arc:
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
  Dimensions,
  AccessibilityInfo,
} from 'react-native';
import { Gem, MapPinned, Megaphone, SearchCheck } from 'lucide-react-native';
import { radius, type as t, avatar, dot} from '../../theme/tokens.ts'; import { tr } from '../../i18n/index.ts';

const { width: SCREEN_W, height: SCREEN_H } = Dimensions.get('window');

// Arc layout: 4 items spread over ~135° centred pointing up-left from screen centre
// Positions relative to the anchor (screen centre)
const ARC_RADIUS = 90;
const ARC_ITEMS: Array<{
  key: string;
  label: string;
  angleDeg: number;
  bgColor: string;
  icon: (size: number, col: string) => React.ReactNode;
}> = [
  {
    key: 'gem',
    label: tr('media.saveGem'),
    angleDeg: 210,
    bgColor: '#8558EC', // census-media §31.12: #8B5CF6 x 0.96, the lightest same-hue fill under which the white 8 px label reads 4.5:1
    icon: (sz, col) => <Gem size={sz} color={col} />,
  },
  {
    key: 'trip',
    label: tr('media.addToTrip'),
    angleDeg: 255,
    bgColor: '#D64127', // census-media §31.12: `signal` x 0.84, likewise (a Media-local colour; the token is unchanged)
    icon: (sz, col) => <MapPinned size={sz} color={col} />,
  },
  {
    key: 'telegraph',
    label: tr('media.telegraph'),
    angleDeg: 300,
    bgColor: '#0B7DB1', // census-media §31.12: #0EA5E9 x 0.76, likewise
    icon: (sz, col) => <Megaphone size={sz} color={col} />,
  },
  {
    key: 'find',
    label: tr('media.findHere'),
    angleDeg: 345,
    bgColor: '#0C875E', // census-media §31.12: #10B981 x 0.73, likewise
    icon: (sz, col) => <SearchCheck size={sz} color={col} />,
  },
];

function degToRad(deg: number) {
  return (deg * Math.PI) / 180;
}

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
      Animated.timing(scaleAnim, { toValue: 0, duration: 160, useNativeDriver: true }),
      Animated.timing(opacityAnim, { toValue: 0, duration: 160, useNativeDriver: true }),
    ]).start(() => onDismiss(returnFocus));
  }, [scaleAnim, opacityAnim, onDismiss]);

  useEffect(() => {
    if (visible) {
      closing.current = false;
      Animated.parallel([
        Animated.spring(scaleAnim, {
          toValue: 1,
          friction: 5,
          tension: 200,
          useNativeDriver: true,
        }),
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
  }, [visible, scaleAnim, opacityAnim, dismiss]);

  if (!visible) return null;

  const callbacks: Record<string, () => void> = {
    gem: onSaveGem,
    trip: onAddToTrip,
    telegraph: onShareTelegraph,
    find: onFindHere,
  };

  // Anchor: slightly above vertical centre
  const anchorX = SCREEN_W / 2;
  const anchorY = SCREEN_H * 0.52;

  return (
    // Full-screen backdrop (tap to dismiss)
    <View testID="watch-radial-menu" style={StyleSheet.absoluteFill} accessibilityViewIsModal
      onAccessibilityEscape={() => dismiss(true)}>
      <Pressable style={StyleSheet.absoluteFill} onPress={() => dismiss(true)}
        accessibilityRole="button" accessibilityLabel={tr('media.closeMenu')} />
      <Animated.View
        style={[
          s.container,
          { opacity: opacityAnim, transform: [{ scale: scaleAnim }] },
        ]}
        pointerEvents="box-none"
      >
        {/* Centre hub */}
        <View
          style={[
            s.hub,
            { start: anchorX - 22, top: anchorY - 22 },
          ]}
        >
          <View style={s.hubInner} />
        </View>

        {/* Arc items */}
        {ARC_ITEMS.map((item) => {
          const rad = degToRad(item.angleDeg);
          const x = anchorX + ARC_RADIUS * Math.cos(rad) - 28;
          const y = anchorY + ARC_RADIUS * Math.sin(rad) - 28;
          return (
            <Pressable
              key={item.key}
              style={[
                s.arcBtn,
                { start: x, top: y, backgroundColor: item.bgColor },
              ]}
              onPress={() => {
                if (closing.current) return;
                dismiss(false);
                callbacks[item.key]?.();
              }}
              accessibilityRole="button"
              accessibilityLabel={item.label}
            >
              {item.icon(18, '#fff')}
              <Text style={s.arcLabel}>{item.label}</Text>
            </Pressable>
          );
        })}
      </Animated.View>
    </View>
  );
}

const s = StyleSheet.create({
  container: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(0,0,0,0.35)',
  },
  hub: {
    position: 'absolute',
    width: avatar.s44, height: avatar.s44,
    borderRadius: avatar.s44 / 2,
    backgroundColor: 'rgba(255,255,255,0.18)',
    borderWidth: 2,
    borderColor: 'rgba(255,255,255,0.5)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  hubInner: {
    width: dot.s10,
    height: dot.s10,
    borderRadius: dot.s10 / 2,
    backgroundColor: '#fff',
  },
  arcBtn: {
    position: 'absolute',
    width: avatar.s56, height: avatar.s56,
    borderRadius: avatar.s56 / 2,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
    shadowColor: '#000',
    shadowOpacity: 0.35,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 3 },
    elevation: 6,
  },
  arcLabel: {
    ...t.stamp,
    color: '#fff',
    fontSize: 8,
    fontWeight: '700',
    textAlign: 'center',
    lineHeight: 10,
  },
});
