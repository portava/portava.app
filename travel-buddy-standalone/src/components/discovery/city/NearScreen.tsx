import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Dimensions, View } from 'react-native';

/** Tells the sections of a long page that it was scrolled. */
export interface ScrollTrack { moved: () => void; listen: (hear: () => void) => () => void }

const EVERY_MS = 120;

export function createScrollTrack(): ScrollTrack {
  const listeners = new Set<() => void>();
  let waiting: ReturnType<typeof setTimeout> | null = null;
  return {
    moved: () => {
      if (waiting || listeners.size === 0) return;
      waiting = setTimeout(() => { waiting = null; for (const hear of [...listeners]) hear(); }, EVERY_MS);
    },
    listen: (hear) => {
      listeners.add(hear);
      return () => { listeners.delete(hear); };
    },
  };
}

/**
 * Starts what is in it when it comes within half a screen of the lower edge, and never before: every section of the
 * city page asks the server something of its own. Until then it holds `room`, so that the sections below it do not
 * all lie at one place and start together.
 */
export function NearScreen({ track, room = 260, children }: { track: ScrollTrack; room?: number; children: React.ReactNode }) {
  const box = useRef<View>(null);
  const [near, setNear] = useState(false);
  const look = useCallback(() => {
    box.current?.measureInWindow((_left, top, width) => {
      if (width > 0 && top < Dimensions.get('window').height * 1.5) setNear(true); // no width: its page is behind another one
    });
  }, []);
  useEffect(() => (near ? undefined : track.listen(look)), [near, track, look]);
  return (
    <View ref={box} collapsable={false} onLayout={near ? undefined : look} style={near ? undefined : { minHeight: room }}>
      {near ? children : null}
    </View>
  );
}
