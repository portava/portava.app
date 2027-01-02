/**
 * PostCardStampBurst — the stamp mark of a post card.
 *
 * Rendered and animated entirely INSIDE the post card that was stamped. The
 * parent post card must set `overflow: 'hidden'` so the mark can never paint
 * outside the card's bounds.
 *
 * Usage: mount once inside a card (it covers the card), then call
 * `ref.current?.play(point)` with the touch point in the card's own
 * coordinates. Without a point the mark lands in the middle. Placement, motion,
 * reduced motion and the one haptic are StampImpression's, shared with Watch.
 *
 * (Until 2027-01-02 this burst always played in the middle of the card, with a
 * scale and fade of its own, wherever the card had been tapped.)
 */
import React, { forwardRef, useImperativeHandle, useRef } from 'react';
import { StyleSheet, View } from 'react-native';
import { color } from '../../theme/tokens.ts';
import { StampIcon } from './StampIcon.tsx';
import { StampImpression, type StampImpressionHandle, type StampImpressionOptions } from './StampImpression.tsx';
import type { ImpressionPoint } from '../../lib/stampImpressionPlacement.ts';

export interface PostCardStampBurstHandle {
  /** Lands the mark at `point` (card coordinates), or in the middle without one. */
  play: (point?: ImpressionPoint | null, options?: StampImpressionOptions) => void;
}

interface PostCardStampBurstProps {
  /**
   * 'onMedia' (default): the white mark, for a card whose picture fills it.
   * 'onPaper': the vermilion mark, for a text-only card — a white mark on the
   * paper ground could not be seen.
   */
  tone?: 'onMedia' | 'onPaper';
}

const BURST_SIZE = 96;

export const PostCardStampBurst = forwardRef<PostCardStampBurstHandle, PostCardStampBurstProps>(({ tone = 'onMedia' }, ref) => {
  const mark = useRef<StampImpressionHandle>(null);

  useImperativeHandle(ref, () => ({
    play: (point, options) => { mark.current?.play(point, options); },
  }), []);

  return (
    <StampImpression ref={mark} markWidth={BURST_SIZE} markHeight={BURST_SIZE} testID="post-card-stamp-burst">
      <View style={[s.burst, tone === 'onMedia' && s.lifted]}>
        <StampIcon size={BURST_SIZE} active color={tone === 'onPaper' ? color.signal : 'rgba(255,255,255,0.95)'} />
      </View>
    </StampImpression>
  );
});

PostCardStampBurst.displayName = 'PostCardStampBurst';

const s = StyleSheet.create({
  burst: {
    width: BURST_SIZE,
    height: BURST_SIZE,
    alignItems: 'center',
    justifyContent: 'center',
  },
  lifted: {
    shadowColor: '#000',
    shadowOpacity: 0.35,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 3 },
  },
});
