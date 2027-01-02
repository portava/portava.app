/**
 * The share button of the highlight viewer (services/highlightShare.ts does the work).
 *
 * What was started for one highlight ends when the viewer goes on, closes, leaves the screen or opens a list, and when
 * the account changes. So nothing opens later over another highlight or a list, or for somebody else.
 */
import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Alert } from 'react-native';
import {
  HIGHLIGHT_SHARE_BUTTONS, HIGHLIGHT_SHARE_STARTED, HIGHLIGHT_SHARE_TEXTS, shareHighlight, type HighlightShareProblem, type HighlightShareResult,
} from '../services/highlightShare.ts';
import { highlightShareDevice } from '../services/highlightShareDevice.ts';
import type { Highlight } from '../services/highlights.ts';
import { useAccountKey } from './useAccountKey.ts';
import { noteShareSheet } from './useUnderShareSheet.ts';

/** For so long after it was asked for, a share sheet may still be on its way. The first one on a slow phone takes seconds. */
export const SHEET_COMES_MS = 3000;
/** For so long after it was said to have closed, it may still be there. */
export const SHEET_GOES_MS = 1000;

/** `loading`: also while a browser waits for a second press. `comes`: the share sheet was asked for. `open`: it is there,
 * is just leaving, or has closed without a word (see highlightShareDevice.ts). */
type Stage = 'loading' | 'comes' | 'open';
interface Run { stage: Stage; stop: AbortController; timer?: ReturnType<typeof setTimeout> }

/** `highlight`: the one that can be shared now, or null. */
export function useHighlightShare(highlight: Pick<Highlight, 'id' | 'mediaUrl' | 'mediaType'> | null) {
  const account = useAccountKey();
  const [stage, setStage] = useState<Stage | null>(null);
  // Not only the state: two presses can come before the next drawing.
  const run = useRef<Run | null>(null);
  const waiting = useRef<(() => void) | null>(null);

  const enter = useCallback((mine: Run, next: Stage | null) => {
    clearTimeout(mine.timer);
    const was = mine.stage !== 'loading', is = next === 'comes' || next === 'open';
    if (next) mine.stage = next; else run.current = null;
    setStage(next);
    if (was !== is) noteShareSheet(is); // the pages behind keep the viewer for so long
  }, []);
  const drop = useCallback(() => {
    waiting.current = null;
    if (!run.current) return;
    run.current.stop.abort();
    enter(run.current, null);
  }, [enter]);

  const id = highlight?.id;
  useLayoutEffect(() => drop, [id, account, drop]);

  const share = useCallback(() => {
    if (!highlight || (run.current && run.current.stage !== 'open')) return;
    drop(); // Nobody reaches the button under an open sheet. So one that has not said that it closed has closed.
    const mine: Run = { stage: 'loading', stop: new AbortController() };
    run.current = mine;
    setStage('loading');
    AccessibilityInfo.announceForAccessibility(HIGHLIGHT_SHARE_STARTED); // Android does not say by itself that a button became busy
    const end = (problem?: HighlightShareProblem) => {
      enter(mine, null);
      if (problem) Alert.alert(HIGHLIGHT_SHARE_TEXTS[problem].title, HIGHLIGHT_SHARE_TEXTS[problem].message);
      const next = waiting.current;
      waiting.current = null;
      next?.();
    };
    const onSheet = () => {
      enter(mine, 'comes');
      mine.timer = setTimeout(() => enter(mine, 'open'), SHEET_COMES_MS);
    };
    const done = (result: HighlightShareResult) => {
      if (run.current !== mine) return;
      if (result.state === 'closed') {
        enter(mine, 'open');
        mine.timer = setTimeout(() => end(), SHEET_GOES_MS);
      } else if (result.state === 'press_again') {
        enter(mine, 'loading');
        Alert.alert(HIGHLIGHT_SHARE_TEXTS.press_again.title, HIGHLIGHT_SHARE_TEXTS.press_again.message, [
          { text: HIGHLIGHT_SHARE_BUTTONS.cancel, style: 'cancel', onPress: () => done({ state: 'cancelled' }) },
          { text: HIGHLIGHT_SHARE_BUTTONS.share, onPress: () => { if (run.current !== mine) return; onSheet(); void result.open().then(done); } },
        ]);
      } else end(result.state === 'failed' ? result.problem : undefined);
    };
    void shareHighlight(highlight, { signal: mine.stop.signal, onSheet }, highlightShareDevice()).then(done);
  }, [highlight, enter, drop]);

  /** For what closes the viewer by itself: at once, or when the share sheet above it has closed (see `holds`). */
  const afterSheet = useCallback((act: () => void) => {
    if (run.current && run.current.stage !== 'loading') waiting.current = act; else act();
  }, []);

  /** A touch has reached the viewer. So the sheet above it has closed, also when nobody said so. */
  const touched = useCallback(() => {
    if (run.current?.stage !== 'open') return;
    const next = waiting.current;
    drop();
    next?.();
  }, [drop]);

  return {
    share, afterSheet, touched,
    /** The file is being fetched. */
    busy: stage === 'loading',
    /** The share sheet comes up. A press now would reach what lies behind it. */
    covered: stage === 'comes',
    /** The viewer waits: iOS closes a share sheet instead of the viewer below it, and the app then takes no more touches. */
    holds: stage !== null,
  };
}
