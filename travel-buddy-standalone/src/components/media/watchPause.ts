/**
 * Whether the person has stopped the video of Watch that is open, and what a touch changes about it.
 *
 * A finger that stays down stops the video for as long as it stays, and so does the menu opened without a finger.
 * `pausedBeforeHold` says how it was before, and is null while nobody holds. The hold reports its end at every touch, also
 * at a short tap that never became a hold, and that report comes before the tap itself: an end without a hold must change
 * nothing, or the video starts there and the tap stops it again.
 */
export interface WatchPause {
  /** A video waits for a tap instead of playing as soon as it is open. */
  tapToPlay: boolean;
  userPaused: boolean;
  pausedBeforeHold: boolean | null;
}

/**
 * How a stopped video says so. The large mark stands in the open part of the picture. While the captions are on, somebody
 * may have stopped it to read them, and the mark would lie on their words. On a low screen, with a long name of a place or
 * with a text that is opened, the words over the video leave no open part (`noRoom`). In all these cases a small "Paused"
 * says it beside the words (WatchItemOverlay). A film that cannot be played says that, and nothing may lie on it.
 */
export const pauseMark = ({ tapToPlay, userPaused }: WatchPause, captionsOn: boolean, noRoom: boolean, unavailable = false): 'tap to play' | 'large' | 'small' | null =>
  !userPaused || unavailable ? null : tapToPlay ? 'tap to play' : captionsOn || noRoom ? 'small' : 'large';

export const pauseAtStart = (tapToPlay: boolean): WatchPause => ({ tapToPlay, userPaused: tapToPlay, pausedBeforeHold: null });

/** "Tap to play" stops what plays, and a hold that is still on no longer starts it. Switched off, it starts nothing by itself. */
export const withTapToPlay = (now: WatchPause, tapToPlay: boolean): WatchPause => ({
  tapToPlay,
  userPaused: tapToPlay || now.userPaused,
  pausedBeforeHold: tapToPlay ? null : now.pausedBeforeHold,
});

/** Stopped or started for a reason other than a touch, such as leaving the video. */
export const pauseSet = (now: WatchPause, userPaused: boolean): WatchPause => ({ ...now, userPaused, pausedBeforeHold: null });

export const afterTap = (now: WatchPause): WatchPause => pauseSet(now, !now.userPaused);

export const whileHeld = (now: WatchPause): WatchPause => ({ ...now, pausedBeforeHold: now.userPaused, userPaused: true });

/** After a hold the video plays on. With "Tap to play", one that waited before goes on waiting. */
export const afterHold = (now: WatchPause): WatchPause =>
  now.pausedBeforeHold === null ? now : pauseSet(now, now.tapToPlay && now.pausedBeforeHold);
