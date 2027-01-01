/**
 * The sign of a stopped video, and the things that lie over the video beside it: the captions with what is said about
 * them, the buttons in the corners, a message. Nothing lies on the sign. It stands in the middle, and where something
 * takes the middle, on the nearest free place. A press anywhere on the video plays it, on the sign too.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { StyleSheet, View, useWindowDimensions, type LayoutChangeEvent, type StyleProp, type ViewStyle } from 'react-native';
import { Play } from 'lucide-react-native';
import { avatar } from '../../theme/tokens.ts';
import { displayWidth } from '../../theme/brand.ts';

export interface Size { width: number; height: number }
export interface Rect extends Size { x: number; y: number }
/** What says itself how large it is: the row of caption buttons, the words about the captions, the caption, the bar of the position, and the messages of the player. */
export type RoomPart = 'row' | 'words' | 'cue' | 'seek' | 'alert' | 'retry';
export type TellRoom = (part: RoomPart, size: Size | null) => void;

/** The caption buttons and the words about them: how far from the edges, and the room between them. */
export const ROW = { edge: 12, gap: 8, /** Beside the row is the button of the corner. */ corner: 50 };
/** How far up the foot of a caption is. */
export const CUE_FOOT = 76;
/**
 * How far up the things at the foot of a player begin. Full screen the bar of the position lies there (`seek`): the
 * language of the sound stands above it, and a caption or a message above both.
 */
export function playerFeet(seek: Size | undefined, dubbing: boolean) {
  if (!seek) return { audio: 12, cue: CUE_FOOT, alert: 50, retry: 150 };
  const audio = 12 + seek.height + 8, cue = audio + (dubbing ? 44 + 8 : 0);
  return { audio, cue, alert: cue, retry: cue + 100 };
}
/** "AI audio privacy" lies below the corner button (MediaDubbingManagementEntry). The words begin below it. */
const PRIVACY = { top: 62, right: 10 };
const privacyHeight = (fontScale: number) => Math.max(44, 20 * fontScale);
/** Where the words about the captions begin: under the row, and under that button. */
export const wordsTop = (rowHeight: number, fontScale: number) => Math.max(ROW.edge + rowHeight, PRIVACY.top + privacyHeight(fontScale)) + ROW.gap;

/** Everything that may lie over a video of this size. */
export function takenRoom(box: Size, sizes: Partial<Record<RoomPart, Size>>, { fullscreen, signedIn, dubbing, fontScale }: { fullscreen: boolean; signedIn: boolean; dubbing: boolean; fontScale: number }): Rect[] {
  const { width: w, height: h } = box, { row, words, cue, alert, retry } = sizes, across = w - 2 * ROW.edge;
  const seek = fullscreen ? sizes.seek : undefined, feet = playerFeet(seek, dubbing);
  const mute = avatar.s32, corner = avatar.s44, privacy = displayWidth('AI audio privacy') * 15 * fontScale + 32;
  return [
    fullscreen ? { x: w - 10 - mute, y: 10, width: mute, height: mute } : { x: w - 10 - mute, y: h - 10 - mute, width: mute, height: mute },
    ...(fullscreen ? [] : [{ x: w - 10 - corner, y: 10, width: corner, height: corner }]),
    ...(signedIn ? [{ x: w - PRIVACY.right - privacy, y: PRIVACY.top, width: privacy, height: privacyHeight(fontScale) }] : []),
    // The language of the sound, at the left of the foot. What it says there can be long.
    ...(dubbing ? [{ x: ROW.edge, y: h - feet.audio - 44, width: across - mute, height: 44 }] : []),
    ...(row ? [{ x: ROW.edge, y: ROW.edge, ...row }] : []),
    ...(words ? [{ x: ROW.edge, y: wordsTop(row?.height ?? 0, fontScale), ...words }] : []),
    ...(cue ? [{ x: (w - cue.width) / 2, y: h - feet.cue - cue.height, ...cue }] : []),
    ...(seek ? [{ x: (w - seek.width) / 2, y: h - 12 - seek.height, ...seek }] : []),
    ...(alert ? [{ x: 10, y: h - feet.alert - alert.height, ...alert }] : []),
    ...(retry ? [{ x: (w - retry.width) / 2, y: h - feet.retry - retry.height, ...retry }] : []),
  ];
}

const SIZES = [avatar.s56, avatar.s44, avatar.s32], AIR = 6;
const free = (box: Size, taken: readonly Rect[], x: number, y: number, size: number) =>
  x >= AIR && y >= AIR && x + size <= box.width - AIR && y + size <= box.height - AIR
  && taken.every(r => x + size + AIR <= r.x || x >= r.x + r.width + AIR || y + size + AIR <= r.y || y >= r.y + r.height + AIR);

/** The free place nearest to the middle. A smaller sign near it is better than the full one far away. null: there is none. */
export function playSignAt(box: Size, taken: readonly Rect[]): { x: number; y: number; size: number } | null {
  let best: { x: number; y: number; size: number } | null = null, least = Infinity;
  for (const size of SIZES) {
    const cx = (box.width - size) / 2, cy = (box.height - size) / 2;
    const xs = [cx, ...taken.flatMap(r => [r.x - AIR - size, r.x + r.width + AIR])], ys = [cy, ...taken.flatMap(r => [r.y - AIR - size, r.y + r.height + AIR])];
    for (const x of xs) for (const y of ys) {
      const cost = Math.hypot(x - cx, y - cy) + 4 * (SIZES[0]! - size);
      if (cost < least && free(box, taken, x, y, size)) { best = { x, y, size }; least = cost; }
    }
  }
  return best;
}

/** What lies over the video, as it says so itself (`Takes`, or an `onLayout` with `sizeOf`). */
export function useRoom() {
  const [sizes, setSizes] = useState<Partial<Record<RoomPart, Size>>>({});
  const tell = useCallback<TellRoom>((part, size) => setSizes(was => {
    const before = was[part];
    if (size ? before?.width === size.width && before.height === size.height : !before) return was;
    return { ...was, [part]: size ? { width: size.width, height: size.height } : undefined };
  }), []);
  return { sizes, tell };
}

/** A box over the video that never takes a touch and says how large it is, and when it is gone. */
export function Takes({ part, tell, style, children }: { part: RoomPart; tell?: TellRoom; style?: StyleProp<ViewStyle>; children: React.ReactNode }) {
  useEffect(() => () => tell?.(part, null), [part, tell]);
  return <View pointerEvents="none" style={style} onLayout={tell ? (e: LayoutChangeEvent) => tell(part, e.nativeEvent.layout) : undefined}>{children}</View>;
}

/**
 * The sign. It stays where it is as long as that place is free: the captions are asked for again every ten seconds and are
 * gone while that takes, and a sign that jumped to the middle and back each time would be worse than one a little beside it.
 */
export function PlaySign({ box, ...room }: { box: Size; sizes: Partial<Record<RoomPart, Size>>; fullscreen: boolean; signedIn: boolean; dubbing: boolean }) {
  return <Sign key={`${box.width}x${box.height}`} box={box} {...room} />;
}
function Sign({ box, sizes, ...rest }: React.ComponentProps<typeof PlaySign>) {
  const { fontScale } = useWindowDimensions(), taken = takenRoom(box, sizes, { ...rest, fontScale }), measured = box.width > 0 && box.height > 0;
  const [at, setAt] = useState<ReturnType<typeof playSignAt>>(null);
  const placeIn = (room: readonly Rect[]) => (at && free(box, room, at.x, at.y, at.size) ? at : playSignAt(box, room));
  // A wide video on a phone is so low that a caption leaves no place. There the sign stands on the caption, or nothing would say that the video is stopped.
  const next = !measured ? null : placeIn(taken) ?? placeIn(takenRoom(box, { ...sizes, cue: undefined }, { ...rest, fontScale }));
  if (next?.x !== at?.x || next?.y !== at?.y || next?.size !== at?.size) setAt(next);
  if (measured && !next) return null;
  const size = next?.size ?? SIZES[0]!;
  return <View style={[next ? StyleSheet.absoluteFill : s.middle, s.onTop]} pointerEvents="none">
    <View testID="video-play-sign" style={[s.sign, { width: size, height: size, borderRadius: size / 2 }, next && { position: 'absolute', left: next.x, top: next.y }]}>
      <Play size={size / 2} color="#fff" fill="#fff" />
    </View>
  </View>;
}

const s = StyleSheet.create({
  middle: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center' },
  /** The caption is drawn after it. */
  onTop: { zIndex: 1 },
  sign: { backgroundColor: 'rgba(17,17,15,0.55)', alignItems: 'center', justifyContent: 'center' },
});
