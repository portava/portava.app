/**
 * useCardStamp — how a post card answers a stamp (audit A0, 2027-01-02).
 *
 * The card's double tap and the stamp button in its action row share one
 * useStamp (the caller's), and the card draws ONE mark for an accepted add:
 *
 *   - a double tap ADDS only, and the mark lands where the finger was, inside
 *     this card (the card is measured at that moment; if that fails or is
 *     late, the mark lands in place);
 *   - a double tap on a card that is already stamped shows the mark again to
 *     confirm it, with no haptic and no request (the Pulse rule since before
 *     this change: a second double tap can never remove a stamp);
 *   - a double tap while a removal is still on its way shows nothing;
 *   - the button's add lands the mark in the middle of the card's picture;
 *     a text-only card has no picture, so the button answers on itself.
 *
 * Before, the burst always played in the middle of the whole card, wherever
 * the card was tapped, and also for a double tap that had added nothing.
 */
import { useCallback, useRef } from 'react';
import type { View } from 'react-native';
import { landStampInside } from '../lib/stampFeedback.ts';
import type { TapPoint } from '../lib/stampImpressionPlacement.ts';
import type { PostCardStampBurstHandle } from '../components/stamps/PostCardStampBurst.tsx';
import type { UseStampController } from './useStamp.ts';

export interface UseCardStampOptions {
  stamp: Pick<UseStampController, 'add'>;
  /** False where this viewer may not stamp the post: the gesture does nothing. */
  canStamp: boolean;
  /**
   * Height of the card's picture, which starts at the card's top edge. Null
   * for a text-only card.
   */
  mediaHeight: number | null;
}

export interface UseCardStampReturn {
  /** Attach to the card's outer view: the mark is placed in its coordinates. */
  cardRef: React.RefObject<View | null>;
  /** Attach to the card's PostCardStampBurst. */
  burstRef: React.RefObject<PostCardStampBurstHandle | null>;
  /** The card's double tap. */
  onDoubleTap: (tap?: TapPoint) => void;
  /**
   * For the stamp button's `onLocalBurst`. Undefined for a text-only card, so
   * the button gives its own haptic and no mark is drawn over the text.
   */
  onButtonStamped: (() => void) | undefined;
}

export function useCardStamp({ stamp, canStamp, mediaHeight }: UseCardStampOptions): UseCardStampReturn {
  const cardRef = useRef<View | null>(null);
  const burstRef = useRef<PostCardStampBurstHandle | null>(null);

  const onDoubleTap = useCallback((tap?: TapPoint) => {
    if (!canStamp) return;
    const outcome = stamp.add();
    if (outcome === 'busy') return;
    const haptic = outcome === 'added';
    landStampInside(cardRef.current, tap, (point) => burstRef.current?.play(point, { haptic }));
  }, [canStamp, stamp]);

  const inPicture = useCallback(() => {
    if (mediaHeight === null) return;
    burstRef.current?.play({ y: mediaHeight / 2 }, { haptic: true });
  }, [mediaHeight]);

  return { cardRef, burstRef, onDoubleTap, onButtonStamped: mediaHeight === null ? undefined : inPicture };
}
