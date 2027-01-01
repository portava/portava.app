/**
 * The controls of a video on Watch: captions, the language of the sound, and its owner's tools for both.
 *
 * On Watch a layer over the video takes every touch, and the bars of the tab lie over that. A control drawn inside the
 * video could be seen there and never pressed. So the video, which knows their state, hands its controls on (WatchSlot),
 * and the words over it, which have the room and lie above that layer, show them: one row above Trip and Event
 * (WatchControls). The timed caption goes the same way and stands above the words (WatchCue). Where no words lie over
 * the video they stay inside it, as in every other player.
 */
import React, { useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react';
import { Platform, ScrollView, StyleSheet, Text, useWindowDimensions, View, type StyleProp, type TextProps, type ViewStyle } from 'react-native';
import { Pause } from 'lucide-react-native';
import { brand } from '../../theme/brand.ts'; import { space } from '../../theme/tokens.ts';
import { CAPTION_PADDING } from './roamBars.ts'; import { ROW as EDGE, Takes, wordsTop, type TellRoom } from '../ui/PlaySign.tsx';

type Part = 'cue' | 'captions' | 'audio' | 'recovery' | 'privacy';
interface Slot { hosted: boolean; parts: Partial<Record<Part, readonly React.ReactNode[]>> }

const NONE: Slot = { hosted: false, parts: {} };
const slots = new Map<string, Slot>(), listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const read = (id: string | undefined) => (id === undefined ? NONE : slots.get(id) ?? NONE);

function host(id: string, hosted: boolean) {
  if (hosted) slots.set(id, { hosted, parts: {} }); else slots.delete(id);
  listeners.forEach(listener => listener());
}
function hand(id: string, part: Part, nodes: readonly React.ReactNode[] | null) {
  const slot = read(id);
  if (!slot.hosted || (nodes === null && !(part in slot.parts))) return;
  const parts = { ...slot.parts };
  if (nodes === null) delete parts[part]; else parts[part] = nodes;
  slots.set(id, { hosted: true, parts });
  listeners.forEach(listener => listener());
}

/** Whether words lie over this video that show its controls. */
export const useOnWatch = (id: string | undefined) => useSyncExternalStore(subscribe, () => read(id).hosted, () => false);
/** Whether the video handed this part on. The captions are on while it hands on a `cue`, also between two of them. */
export const useWatchHas = (id: string, part: Part) => useSyncExternalStore(subscribe, () => part in read(id).parts, () => false);
/** Whether words of a caption stand there right now. */
export const useWatchSpeaks = (id: string) => useSyncExternalStore(subscribe, () => !!read(id).parts.cue?.length, () => false);

const outOfSight = new Set<string>();
/** The list draws the next videos ahead. Which of them is the one on the screen, the video knows and the words over it do not. */
export function useTellSight(id: string, seen: boolean) {
  useEffect(() => {
    if (seen) return;
    outOfSight.add(id); listeners.forEach(listener => listener());
    return () => { outOfSight.delete(id); listeners.forEach(listener => listener()); };
  }, [id, seen]);
}
/** In a browser the Tab key would go on into the buttons over a video that nobody sees yet, and scroll to it. */
export function useInertOutOfSight(id: string): object | undefined {
  const unseen = useSyncExternalStore(subscribe, () => outOfSight.has(id), () => false);
  return Platform.OS === 'web' && unseen ? { inert: true } : undefined;
}

/** Its children, inside the video in a box of this style, or handed on to the words over it. The captions have a row of their own there. */
export function WatchSlot({ id, part, style, tell, children }: { id?: string; part: Part; style?: StyleProp<ViewStyle>; tell?: TellRoom; children: React.ReactNode }) {
  'use no memo';
  const hosted = useOnWatch(id);
  useLayoutEffect(() => { if (id !== undefined && hosted) hand(id, part, React.Children.toArray(children)); });
  useLayoutEffect(() => () => { if (id !== undefined) hand(id, part, null); }, [id, part]);
  if (hosted) return null;
  if (part === 'captions') return <InThePlayer tell={tell}>{children}</InThePlayer>;
  return style ? <View style={style}>{children}</View> : <>{children}</>;
}

const ROW: readonly Part[] = ['captions', 'audio', 'recovery', 'privacy'];
const isWords = (node: React.ReactNode) => React.isValidElement(node) && node.type === Text;
const small = (node: React.ReactNode) => (React.isValidElement<TextProps>(node) ? React.cloneElement(node, { style: [node.props.style, s.smallWords] }) : node);

/**
 * The captions in every other player: one row that scrolls sideways, as on Watch, up to the button in the corner. A column
 * of them reached down to the middle, where the sign of a stopped video is. What there is to say lies under it, below the
 * button for AI audio, and lets a finger through to the video. In a low player, such as a wide video on the Wall, it is
 * smaller and ends before the button for the sound, or its second line would be cut off.
 */
function InThePlayer({ tell, children }: { tell?: TellRoom; children: React.ReactNode }) {
  const { fontScale } = useWindowDimensions(), nodes = React.Children.toArray(children), words = nodes.filter(isWords), buttons = nodes.filter(node => !isWords(node));
  const [height, setHeight] = useState(44), [room, setRoom] = useState(Infinity), low = room < 60 * fontScale + EDGE.corner;
  useEffect(() => () => tell?.('row', null), [tell]);
  return <>
    <View style={s.playerRow} pointerEvents="box-none">
      <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" style={s.row} contentContainerStyle={s.inRow} testID="player-caption-row"
        onLayout={({ nativeEvent: { layout } }) => { setHeight(layout.height); tell?.('row', layout); }}>{buttons}</ScrollView>
    </View>
    {words.length ? <View style={[s.playerWords, { top: wordsTop(height, fontScale) }, low && s.lowWords]} pointerEvents="none" onLayout={({ nativeEvent }) => setRoom(nativeEvent.layout.height)}>
      <Takes part="words" tell={tell} style={s.block}>{low ? words.map(small) : words}</Takes>
    </View> : null}
  </>;
}

/**
 * The row of buttons, with what they have to say over it, above the row of the place (`children`). `own`: the permission
 * for AI audio belongs to whoever made the video, and is asked of nobody else. `oneRow`: on a low screen both rows are
 * one that scrolls sideways, or the words would be pushed under the bars. `lead` is the first button of that one row.
 */
export function WatchControls({ id, own, oneRow, lead, children }: { id: string; own: boolean; oneRow?: boolean; lead?: React.ReactNode; children?: React.ReactNode }) {
  useLayoutEffect(() => { host(id, true); return () => host(id, false); }, [id]);
  const { parts } = useSyncExternalStore(subscribe, () => read(id), () => NONE);
  const nodes = ROW.filter(part => own || part !== 'privacy').flatMap(part => (parts[part] ?? []).map((node, i) => ({ node, key: `${part}${i}` })));
  const words = nodes.filter(({ node }) => isWords(node)), buttons = nodes.filter(({ node }) => !isWords(node));
  // A pause takes the audio controls away, and one that began before a visit to another page the captions too. Their room stays, so that the words do not jump.
  const [had, setHad] = useState(false);
  if (buttons.length > 0 && !had) setHad(true);
  // With its key it stays the same when the first button of the captions comes in: an open sheet of "Event" closed at that moment.
  const place = <React.Fragment key="place">{children}</React.Fragment>;
  if (!had && nodes.length === 0 && !(oneRow && (lead || children))) return <>{[place]}</>;
  return <>{[
    <View key="row" style={s.block} pointerEvents="box-none">
      {words.map(({ node, key }) => <React.Fragment key={key}>{node}</React.Fragment>)}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" style={s.row} contentContainerStyle={s.inRow} testID="watch-video-controls">
        {oneRow ? lead : null}
        {buttons.map(({ node, key }) => <React.Fragment key={key}>{node}</React.Fragment>)}
        {oneRow ? children : null}
      </ScrollView>
    </View>,
    oneRow ? null : place,
  ]}</>;
}

/**
 * A stopped video says so in a word where its large mark would lie on others. A screen reader has it from the button
 * already: "Play video". `room`: how high the place is that it gets (pausedNoteAt). It stands in the middle of it. That
 * place does not grow with large text, so where the word is too high for it the two bars say it alone.
 */
export function PausedNote({ style, room }: { style?: StyleProp<ViewStyle>; room?: number }) {
  const { fontScale } = useWindowDimensions(), line = 18 * fontScale, word = room === undefined || line + 2 <= room, inner = word ? line : 14;
  const edge = room === undefined ? 3 : Math.max(1, Math.min(word ? 3 : 4, (room - inner) / 2 - 1));
  return <View pointerEvents="none" style={[s.paused, !word && s.pausedAlone, { paddingVertical: edge }, room !== undefined && { marginTop: Math.max(0, (room - inner) / 2 - edge) }, style]} testID="watch-paused" aria-hidden importantForAccessibility="no-hide-descendants">
    <Pause size={word ? 11 : 14} color={brand.ink} fill={brand.ink} />{word ? <Text style={s.pausedText}>Paused</Text> : null}
  </View>;
}

/**
 * What is being said right now: just above the words, and never over the bars. A caption that needs more than the room in
 * between begins right below the bars and reaches down over the first of the words: on its own dark ground it is read
 * either way. A stopped video says so on the upper edge of it, above its first line, or in its place while nothing is said.
 */
export function WatchCue({ id, below, above, width, paused = false }: { id: string; /** Where the bars end. */ below: number; /** How far up the words reach. */ above: number; width: number; paused?: boolean }) {
  const { parts } = useSyncExternalStore(subscribe, () => read(id), () => NONE);
  const said = !!parts.cue?.length;
  if (!said && !paused) return null;
  return (
    <View pointerEvents="none" style={[s.cue, { top: below, bottom: above, width }]}>
      <View style={s.fromTheFoot}>
        {paused ? <PausedNote style={said && s.onTheEdge} /> : null}
        {parts.cue}
      </View>
    </View>
  );
}

/** The look of the buttons in the row: that of Trip and Event right below them. */
export const watchLook = StyleSheet.create({
  button: { minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingHorizontal: 15, borderRadius: 999, backgroundColor: 'rgba(255,255,255,0.12)' },
  /** It holds: the captions are on. */
  on: { backgroundColor: brand.paper },
  text: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.3, color: brand.paper },
  textOn: { color: brand.ink },
  message: { fontSize: 14, lineHeight: 19, fontWeight: '600', letterSpacing: -0.15, color: brand.paper },
});

const s = StyleSheet.create({
  block: { gap: EDGE.gap },
  row: { flexGrow: 0, alignSelf: 'flex-start', maxWidth: '100%' },
  inRow: { gap: 8, minHeight: 44 },
  playerRow: { position: 'absolute', top: EDGE.edge, left: EDGE.edge, right: EDGE.edge + EDGE.corner, alignItems: 'flex-start' },
  playerWords: { position: 'absolute', left: EDGE.edge, right: EDGE.edge, bottom: 0, alignItems: 'flex-start' },
  lowWords: { right: EDGE.corner },
  smallWords: { fontSize: 12, lineHeight: 16, paddingVertical: 5, paddingHorizontal: 12 },
  cue: { position: 'absolute', left: 0 },
  /** As high as the room, with the caption at its foot. A higher one grows down, because it hangs from the top. */
  fromTheFoot: { minHeight: '100%', justifyContent: 'flex-end', alignItems: 'flex-start', paddingHorizontal: space.lg },
  /** On the empty edge above the first line (CAPTION_PADDING), and no further in. */
  onTheEdge: { zIndex: 1, marginLeft: 12, marginBottom: 2 - CAPTION_PADDING },
  paused: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingLeft: 8, paddingRight: 10, borderRadius: 999, backgroundColor: brand.paper },
  pausedAlone: { alignSelf: 'flex-start', paddingLeft: 9, paddingRight: 9 },
  pausedText: { fontSize: 13, lineHeight: 18, fontWeight: '700', letterSpacing: -0.2, color: brand.ink },
});
