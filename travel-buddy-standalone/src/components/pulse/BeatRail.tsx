import React, { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { Platform, StyleSheet, View, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { runOnJS, useAnimatedStyle, useSharedValue } from 'react-native-reanimated';
import { EventMenuScrollView, EventViewport } from '../../features/eventMenu/EventMenuScrollView.tsx';
import { keepInFront, type Activity } from './cityBeat.ts';
import { BeatTicket, type BeatTicketProps } from './BeatTicket.tsx';
import { shiftFor, withinTrack } from './railMotion.ts';
import { GAP, PITCH, RAIL_EDGE, TICKET, type BeatMotion } from './useBeatMotion.ts';

interface BeatRailProps extends Pick<BeatTicketProps, 'now' | 'liveSession' | 'citySession' | 'onActionDone'> {
  activities: readonly Activity[];
  motion: BeatMotion;
  still: boolean;
}

/** The tickets under the line. They drift by themselves, or, where nothing may, lie still in a row to swipe. */
export function BeatRail(props: BeatRailProps) {
  return props.still ? <StillRail {...props} /> : <DriftingRail {...props} />;
}

function StillRail({ activities, motion, still, ...ticket }: BeatRailProps) {
  const { offset } = motion;
  useEffect(() => { offset.set(0); }, [offset]); // a new list begins at its start, wherever the drifting one was
  return (
    <EventMenuScrollView horizontal showsHorizontalScrollIndicator={false} testID="beat-rail-still" contentContainerStyle={s.row} style={s.list}
      scrollEventThrottle={32} onScroll={(event: NativeSyntheticEvent<NativeScrollEvent>) => { offset.set(event.nativeEvent.contentOffset.x); }}>
      {activities.map(one => (
        <View key={one.id} style={s.place}><BeatTicket activity={one} time={motion.time} still={still} {...ticket} /></View>
      ))}
    </EventMenuScrollView>
  );
}

function DriftingRail({ activities, motion, still, ...ticket }: BeatRailProps) {
  const { offset, velocity, held, over, track } = motion;
  const clip = useRef<View>(null), dragged = useRef(false), from = useSharedValue(0);
  /** The ticket that has the keyboard. The rail waits for it, also when a mouse goes over it and away. */
  const reading = useRef<string | null>(null);
  const total = activities.length * PITCH;

  // Others left, came or changed places: the ticket in front stays where the eye has it.
  const order = useRef<string[]>([]);
  const ids = activities.map(one => one.id), key = ids.join();
  useLayoutEffect(() => {
    const before = order.current;
    order.current = ids;
    if (before.length && before.join() !== key) offset.set(withinTrack(keepInFront(offset.get(), before, ids, PITCH), track));
    // The one under the mouse has gone, and nothing will ever say that the mouse has left it.
    if (reading.current !== null && !ids.includes(reading.current)) reading.current = null;
    if (before.some(id => !ids.includes(id))) over.set(reading.current !== null);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` is `ids`
  }, [key, offset, over, track]);

  const drag = useMemo(() => {
    const begin = () => { dragged.current = true; };
    // The browser sends the click after the drag. It must still find this standing.
    const end = () => { setTimeout(() => { dragged.current = false; }, 60); };
    return Gesture.Pan()
      .activeOffsetX([-8, 8])
      .failOffsetY([-12, 12]) // up and down belongs to the page
      .onBegin(() => { held.value = true; velocity.value = 0; })
      .onStart(event => { from.value = offset.value + event.translationX; runOnJS(begin)(); })
      .onUpdate(event => { offset.value = withinTrack(from.value - event.translationX, track); })
      .onEnd(event => { velocity.value = Math.max(-2400, Math.min(2400, -event.velocityX)); })
      .onFinalize(() => { held.value = false; runOnJS(end)(); });
  }, [from, held, offset, track, velocity]);

  const bring = (index: number) => {
    reading.current = ids[index] ?? null;
    over.set(true);
    // At once, as a browser moves a row that it scrolls itself: on its way there the ticket was mostly outside the window.
    offset.set(withinTrack(index * PITCH, track));
    // The browser scrolls to what has the focus, also inside a box that cannot be scrolled.
    if (Platform.OS === 'web' && clip.current) (clip.current as unknown as { scrollLeft: number }).scrollLeft = 0;
  };
  return (
    <EventViewport viewportRef={clip}>
      <GestureDetector gesture={drag} touchAction="pan-y" userSelect="none">
        <View ref={clip} collapsable={false} style={[s.row, s.clip]} testID="beat-rail">
          {activities.map((one, index) => (
            <Place key={one.id} left={RAIL_EDGE + index * PITCH} total={total} motion={motion}>
              <BeatTicket activity={one} time={motion.time} still={still} {...ticket}
                isTap={() => !dragged.current} onRest={rests => { over.set(rests || reading.current !== null); }}
                onFocus={() => { bring(index); }} onBlur={() => { reading.current = null; over.set(false); }} />
            </Place>
          ))}
        </View>
      </GestureDetector>
    </EventViewport>
  );
}

/**
 * One place in the row. It is moved to the other end while it is out of sight, so no ticket is ever drawn twice. Each is
 * moved on its own and not the row under them: a phone finds no touch on what lies outside the box of its parent.
 */
function Place({ left, total, motion: { offset, track }, children }: { left: number; total: number; motion: BeatMotion; children: React.ReactNode }) {
  const style = useAnimatedStyle(() => ({ transform: [{ translateX: shiftFor(left, offset.value, total, PITCH, track.loops) - offset.value }] }));
  return <Animated.View style={[s.place, style]}>{children}</Animated.View>;
}

const s = StyleSheet.create({
  clip: { overflow: 'hidden', marginTop: 14 },
  list: { flexGrow: 0, marginTop: 14 },
  row: { flexDirection: 'row', gap: GAP, paddingHorizontal: RAIL_EDGE },
  place: { width: TICKET, flexShrink: 0 },
});
