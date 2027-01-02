import React from 'react';
import { View, Text, StyleSheet, useWindowDimensions } from 'react-native';
import type { TimedCaptionCue } from '../../services/media/captions.ts';
import { CAPTION_PADDING, captionType } from './roamBars.ts'; import { CUE_FOOT, Takes, type TellRoom } from '../ui/PlaySign.tsx';

export interface CaptionPlaybackStatus { isLoaded: boolean; positionMillis?: number }

/** What is being said at this moment, or nothing. */
export function wordsNow(cues: TimedCaptionCue[], status: CaptionPlaybackStatus | null): string {
  const position = status?.isLoaded ? status.positionMillis : undefined;
  if (position === undefined || !Number.isFinite(position) || position < 0) return '';
  return cues.filter((cue) => cue.startMs <= position && position < cue.endMs).map((cue) => cue.text).join('\n');
}

/** `placed`: whoever draws it has a place for it (WatchCue). Everywhere else it stands low over the video, in the middle, and `foot` above its lower edge. */
export function TimedCaptionOverlay({ cues, status, placed = false, tell, foot = CUE_FOOT }: { cues: TimedCaptionCue[]; status: CaptionPlaybackStatus | null; placed?: boolean; tell?: TellRoom; foot?: number }) {
  const { width, height } = useWindowDimensions(), text = wordsNow(cues, status);
  if (!text) return null;
  const caption = <View style={styles.panel}><Text testID="timed-caption" accessible accessibilityLabel={text} style={[styles.text, captionType(width, height), !placed && styles.inTheMiddle]}>{text}</Text></View>;
  return placed ? caption : <Takes part="cue" tell={tell} style={[styles.overlay, { bottom: foot }]}>{caption}</Takes>;
}

const styles = StyleSheet.create({
  overlay: { position: 'absolute', left: 16, right: 16, alignItems: 'center' },
  /** Nearly solid: whatever the video shows behind it, white words keep 13 to 1 on it. */
  panel: { maxWidth: '100%', paddingHorizontal: 14, paddingVertical: CAPTION_PADDING, borderRadius: 18, backgroundColor: 'rgba(20,20,22,0.88)' },
  text: { color: '#fff', fontWeight: '700', letterSpacing: -0.3 },
  inTheMiddle: { textAlign: 'center' },
});
