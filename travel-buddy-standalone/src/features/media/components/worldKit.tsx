/**
 * What every page of the media world is set with. Its ground is ink and photographs carry it, so there are few pieces:
 * a heading whose last word hangs, the heading of a part of a page, a round button, a filter chip, an unequal mosaic of
 * pictures and the shape a page has while it loads. Nothing here draws a box: words stand on the ink, or on a measured
 * shade over a picture. Every colour is measured by __tests__/mediaContrast.test.ts.
 */
import React, { useEffect, useRef, useState } from 'react';
import { Animated, Easing, Platform, Pressable, StyleSheet, Text, View, useWindowDimensions, type LayoutChangeEvent, type PressableProps, type StyleProp, type ViewStyle } from 'react-native';
import type { LucideIcon } from 'lucide-react-native';
import { useReducedMotionSetting } from '../../wall/hooks/useReducedMotionSetting.ts';
import { headlineOf, headlineSize } from '../../../components/auth/FitHeading.tsx';
import { TiltHeading } from '../../../components/ui/TiltHeading.tsx';
import { brand, displayWidth, voice } from '../../../theme/brand.ts';
import { color, radius } from '../../../theme/tokens.ts';
import { webState } from '../../../lib/spokenOnWeb.ts';

/** From the edge of the screen to the words. */
export const EDGE = 20;
/** The widest a column of words gets, beside the navigation of a wide window. */
export const COLUMN = 720;
/** Between two pictures of a mosaic. */
export const GAP = 6;
/** The room under the last thing of a page: the tab bar floats there when the world is a tab. */
export const FOOT = 132;

/** The shade behind the words on a picture, and the darker one where a state colour or a warning is among them. */
export const PHOTO_WORDS = ['rgba(20,20,22,0.86)', 'rgba(20,20,22,0.94)'] as const;
export const PHOTO_STATES = ['rgba(20,20,22,0.90)', 'rgba(20,20,22,0.96)'] as const;

/** The width a block really has. The window is wider than the page wherever the navigation stands beside it. */
export function useRoom(max = Infinity): [number, (event: LayoutChangeEvent) => void] {
  const window = useWindowDimensions();
  const [width, setWidth] = useState(0);
  return [Math.min(max, width || window.width), (event) => setWidth(event.nativeEvent.layout.width)];
}

interface PageHeadProps {
  /** The headline. Its last word hangs. */
  title: string;
  /** What a screen reader says for it, where that names more than the headline does. */
  label?: string;
  line?: string;
  max?: number;
  children?: React.ReactNode;
}

/** The headline of a page or a lens, as large as its longest word allows, and the one sentence under it. */
export function PageHead({ title, label, line, max = 56, children }: PageHeadProps) {
  const [room, onLayout] = useRoom(COLUMN);
  const { fontScale } = useWindowDimensions();
  const { lead, accent, lines } = headlineOf(title, 14);
  return (
    <View style={kit.head} onLayout={onLayout}>
      <TiltHeading lead={lead} accent={accent} label={label ?? title} size={headlineSize(lines, room - 2 * EDGE, max, fontScale)} color={color.onInk} />
      {line ? <Text style={kit.line}>{line}</Text> : null}
      {children}
    </View>
  );
}

/** The heading of a part of a page. */
export function PartHead({ title, line, style }: { title: string; line?: string | null; style?: StyleProp<ViewStyle> }) {
  return (
    <View style={[kit.part, style]}>
      <Text style={kit.partTitle} accessibilityRole="header">{title}</Text>
      {line ? <Text style={kit.line}>{line}</Text> : null}
    </View>
  );
}

interface RoundProps extends Omit<PressableProps, 'children' | 'style'> {
  icon: LucideIcon;
  /** Over a picture it is a piece of dark glass, on ink a raised step. */
  onPhoto?: boolean;
  style?: StyleProp<ViewStyle>;
}

/** A round button with an icon. Its name is its `accessibilityLabel`. */
export function RoundIcon({ icon: Icon, onPhoto, style, ...press }: RoundProps) {
  return (
    <Pressable accessibilityRole="button" hitSlop={6} {...press} style={({ pressed }) => [kit.round, onPhoto && kit.glass, style, pressed && kit.pressed]}>
      <Icon size={21} color={color.onInk} strokeWidth={2.2} />
    </Pressable>
  );
}

interface ChipProps extends Omit<PressableProps, 'children' | 'style'> {
  title: string;
  count?: number | null;
  selected?: boolean;
  icon?: LucideIcon;
  onPhoto?: boolean;
}

/** One of several to choose from. The chosen one is white. */
export function WorldChip({ title, count, selected = false, icon: Icon, onPhoto, ...press }: ChipProps) {
  const ink = selected ? color.ink : color.onInk;
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ selected }} {...webState({ selected })} {...press}
      style={({ pressed }) => [kit.chip, onPhoto && kit.glass, selected && kit.chipOn, pressed && kit.pressed]}>
      {Icon ? <Icon size={16} color={ink} strokeWidth={2.4} /> : null}
      <Text style={[kit.chipText, { color: ink }]}>{title}</Text>
      {count != null ? <Text style={[kit.chipText, kit.count, { color: ink }]}>{count}</Text> : null}
    </Pressable>
  );
}

/** The size at which a name stands in `lines` lines of `width`, between `min` and `max`. Its longest word is never broken. */
export function nameSize(name: string, width: number, max: number, min = 17, lines = 2): number {
  const words = name.split(/\s+/).map(displayWidth), all = displayWidth(name);
  return Math.max(min, Math.min(max, Math.floor(width / Math.max(...words, all / (lines * 0.86)))));
}

/** The one thing to do in a part of a page, white on ink. */
export function WorldAction({ title, icon: Icon, style, ...press }: Omit<PressableProps, 'children' | 'style'> & { title: string; icon?: LucideIcon; style?: StyleProp<ViewStyle> }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={title} {...press} style={({ pressed }) => [kit.action, style, press.disabled && kit.off, pressed && kit.pressed]}>
      {Icon ? <Icon size={18} color={color.ink} strokeWidth={2.4} /> : null}
      <Text style={kit.actionText}>{title}</Text>
    </Pressable>
  );
}

export interface Box { x: number; y: number; width: number; height: number }

/**
 * Where the pictures of an unequal mosaic lie. A band is one tall picture beside two low ones, two of different width,
 * the same the other way round, or one across. What is left over at the end always fills its band, so there is no hole.
 * No picture is lower than `low`, the room its words need, nor narrower than a name needs. With very large print every
 * picture has a band of its own.
 */
export function layMosaic(count: number, width: number, { low = 112, scale = 1 }: { low?: number; scale?: number } = {}): { boxes: Box[]; height: number } {
  const boxes: Box[] = [], large = Math.max(1, scale), least = Math.round(low * large), unit = Math.min(width, 520);
  const broad = Math.min(Math.round((width - GAP) * 0.6), width - GAP - Math.min(148, Math.floor((width - GAP) / 2))), slim = width - GAP - broad;
  let y = 0, left = count, band = 0;
  const add = (x: number, top: number, w: number, h: number) => boxes.push({ x, y: y + top, width: w, height: h });
  while (left > 0) {
    const flip = band % 2 === 1, one = left === 1 || large > 1.35;
    if (one) {
      const h = Math.max(least, Math.round(unit * 0.62));
      add(0, 0, width, h);
      y += h + GAP; left -= 1;
    } else if (left === 2 || left === 4 || (left > 4 && band % 3 === 1)) {
      const h = Math.max(least, Math.round(unit * 0.56));
      add(0, 0, flip ? broad : slim, h);
      add((flip ? broad : slim) + GAP, 0, flip ? slim : broad, h);
      y += h + GAP; left -= 2;
    } else {
      const tall = Math.max(2 * least + GAP, Math.round(unit * 0.86));
      const upper = Math.min(tall - GAP - least, Math.max(least, Math.round((tall - GAP) * (flip ? 0.42 : 0.56))));
      add(flip ? slim + GAP : 0, 0, broad, tall);
      add(flip ? 0 : broad + GAP, 0, slim, upper);
      add(flip ? 0 : broad + GAP, upper + GAP, slim, tall - GAP - upper);
      y += tall + GAP; left -= 3;
    }
    band++;
  }
  return { boxes, height: Math.max(0, y - GAP) };
}

interface MosaicProps<T> {
  items: readonly T[];
  keyOf: (item: T, index: number) => string;
  children: (item: T, box: Box) => React.ReactNode;
  /** The room at both sides. */
  edge?: number;
  /** The least height at which the words of one picture fit. */
  low?: number;
}

/** Pictures of different size, laid without a gap. */
export function Mosaic<T>({ items, keyOf, children, edge = EDGE, low }: MosaicProps<T>) {
  const [room, onLayout] = useRoom(COLUMN);
  const { fontScale } = useWindowDimensions();
  const { boxes, height } = layMosaic(items.length, Math.max(200, room - 2 * edge), { low, scale: fontScale });
  return (
    <View style={[kit.column, { height }]} onLayout={onLayout}>
      {items.map((item, i) => (
        <View key={keyOf(item, i)} style={{ position: 'absolute', left: edge + boxes[i].x, top: boxes[i].y, width: boxes[i].width, height: boxes[i].height }}>
          {children(item, boxes[i])}
        </View>
      ))}
    </View>
  );
}

/**
 * The shape of what is coming, breathing. It stands still with reduced motion. A screen reader hears the one label.
 */
export function Waiting({ label, children }: { label: string; children: React.ReactNode }) {
  const still = useReducedMotionSetting();
  const breath = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    if (still) { breath.setValue(1); return; }
    const native = Platform.OS !== 'web', easing = Easing.inOut(Easing.quad);
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(breath, { toValue: 0.45, duration: 820, easing, useNativeDriver: native, isInteraction: false }),
      Animated.timing(breath, { toValue: 1, duration: 820, easing, useNativeDriver: native, isInteraction: false }),
    ]));
    loop.start();
    return () => loop.stop();
  }, [still, breath]);
  return (
    <Animated.View accessible accessibilityRole="progressbar" accessibilityLabel={label} accessibilityState={{ busy: true }} style={[{ flex: 1, opacity: breath }]}>
      {children}
    </Animated.View>
  );
}

/** One piece of that shape. */
export const Blank = ({ style }: { style?: StyleProp<ViewStyle> }) => <View style={[kit.blank, style]} />;

export const kit = StyleSheet.create({
  /** Pages of the world: the words of all parts begin at one line, and stay in a column in a wide window. */
  page: { paddingTop: 14, paddingBottom: FOOT, gap: 44 },
  column: { width: '100%', maxWidth: COLUMN, alignSelf: 'center' },
  inset: { width: '100%', maxWidth: COLUMN, alignSelf: 'center', paddingHorizontal: EDGE },

  head: { width: '100%', maxWidth: COLUMN, alignSelf: 'center', paddingHorizontal: EDGE, gap: 6 },
  part: { width: '100%', maxWidth: COLUMN, alignSelf: 'center', paddingHorizontal: EDGE, gap: 4, marginBottom: 16 },
  partTitle: { ...voice.section, color: color.onInk },
  line: { color: color.onInkMute, fontSize: 16, lineHeight: 22, letterSpacing: -0.2 },
  small: { color: color.onInkMute, fontSize: 14, lineHeight: 19, letterSpacing: -0.1 },
  name: { ...voice.card, color: color.onInk },

  round: { width: 44, height: 44, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(250,249,246,0.10)' },
  glass: { backgroundColor: 'rgba(20,20,22,0.62)' },
  pressed: { opacity: 0.8, transform: [{ scale: 0.975 }] },

  chip: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 7, paddingHorizontal: 17, borderRadius: radius.pill, backgroundColor: 'rgba(250,249,246,0.10)' },
  chipOn: { backgroundColor: color.onInk },
  chipText: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.3 },
  count: { fontWeight: '600', fontVariant: ['tabular-nums'] },
  chips: { gap: 8, paddingHorizontal: EDGE },

  action: { minHeight: 46, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, paddingHorizontal: 20, borderRadius: radius.pill, backgroundColor: color.onInk },
  actionText: { ...voice.button, color: color.ink },
  off: { opacity: 0.6 },

  blank: { backgroundColor: brand.inkLine, borderRadius: 14 },
});
