/**
 * StampItBurst — the stamp that lands on the video when somebody double-taps it: the orange ticket of the brand, at its
 * one angle, pressed down and gone again.
 *
 * It lands where the finger was (in the cell's own coordinates), kept whole inside the cell. Until 2027-01-02 it always
 * played in the middle of the cell while a second stamp flew to the middle of the window. Placement, motion, reduced
 * motion and the one haptic are StampImpression's, shared with the post card.
 *
 * Usage:
 *   const ref = useRef<StampItBurstHandle>(null);
 *   ref.current?.trigger({ x, y });
 *   <StampItBurst ref={ref} />
 */
import React, { useRef, forwardRef, useImperativeHandle } from 'react';
import { View, Text, StyleSheet, useWindowDimensions } from 'react-native';
import { brand, displayText, TILT_DEG } from '../../theme/brand.ts';
import { StampIcon } from '../stamps/StampIcon.tsx';
import { StampImpression, type StampImpressionHandle, type StampImpressionOptions } from '../stamps/StampImpression.tsx';
import type { ImpressionPoint } from '../../lib/stampImpressionPlacement.ts';
import { TicketShape } from '../ui/Ticket.tsx';

export interface StampItBurstHandle {
  /** Lands the ticket at `point` (cell coordinates), or in the middle without one. */
  trigger: (point?: ImpressionPoint | null, options?: StampImpressionOptions) => void;
}

const WIDTH = 190, HEIGHT = 128;

export const StampItBurst = forwardRef<StampItBurstHandle, object>(
  function StampItBurst(_props, ref) {
    const mark = useRef<StampImpressionHandle>(null);
    const { fontScale } = useWindowDimensions();

    useImperativeHandle(ref, () => ({
      trigger: (point, options) => { mark.current?.play(point, options); },
    }), []);

    return (
      <StampImpression ref={mark} markWidth={WIDTH} markHeight={HEIGHT} tilt={TILT_DEG} style={s.container} testID="watch-stamp-burst">
        <View style={StyleSheet.absoluteFill}><TicketShape width={WIDTH} height={HEIGHT} /></View>
        {/* In a View of its own: on the web a bare drawing lies under the ticket's shape. */}
        <View><StampIcon size={44} color={brand.ink} active /></View>
        <Text style={[displayText(Math.round(30 / Math.max(1, fontScale))), s.word]}>Stamped</Text>
      </StampImpression>
    );
  },
);

const s = StyleSheet.create({
  container: { zIndex: 100 },
  word: { color: brand.ink },
});
