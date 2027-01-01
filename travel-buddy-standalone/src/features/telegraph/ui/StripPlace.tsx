import React, { useRef, useState } from 'react';
import { ScrollView, View, useWindowDimensions } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { useTelegraphPalette } from '../theme/telegraphTheme.ts';

const FADE = 26;
/** What is left of the ordinary strips, at least, beside a long call for help: enough to see that they are there. */
const GLIMPSE = 44;

/**
 * The one place above a conversation for what surrounds it: safety, the connection, the booking, shared plans, the
 * plan under way. Together they never take more than about half of the page (`urgent`, while somebody asked for help)
 * and less otherwise, so the words of the people always have room. On a short screen a call for help may take a little
 * more, so that its buttons stand in the first view.
 *
 * `safety` has a part of its own above the others: nothing that is scrolled below it can carry it away, and on a short
 * page the ordinary strips give up their room first. Each part scrolls by itself and fades out where it goes on.
 */
export function StripPlace({ urgent, safety, children }: { urgent?: boolean; safety?: React.ReactNode; children: React.ReactNode }) {
  const short = useWindowDimensions().height < 700;
  return (
    <View style={{ width: '100%', maxWidth: 760, alignSelf: 'center', flexGrow: 0, flexShrink: 0, maxHeight: !urgent ? '42%' : short ? '62%' : '54%' }}>
      {safety ? <Part first testID="telegraph-safety-place">{safety}</Part> : null}
      <Part testID="telegraph-strips">{children}</Part>
    </View>
  );
}

function Part({ first, testID, children }: { first?: boolean; testID: string; children: React.ReactNode }) {
  const palette = useTelegraphPalette();
  const at = useRef({ content: 0, box: 0, y: 0 });
  const [look, setLook] = useState({ goesOn: false, keep: 0 });
  // Drawn anew only when the answer changes, not on every step of a scroll.
  const measured = (change: Partial<typeof at.current>) => {
    const { content, box, y } = Object.assign(at.current, change);
    const goesOn = content - box - y > 6, keep = Math.min(content, GLIMPSE);
    setLook((was) => (was.goesOn === goesOn && was.keep === keep ? was : { goesOn, keep }));
  };
  return (
    <View style={first ? { flexGrow: 0, flexShrink: 1 } : { flexGrow: 0, flexShrink: 1000, minHeight: look.keep }}>
      <ScrollView style={{ flexGrow: 0, flexShrink: 1 }} keyboardShouldPersistTaps="handled" nestedScrollEnabled testID={testID} scrollEventThrottle={64}
        onLayout={(e) => measured({ box: e.nativeEvent.layout.height })}
        onContentSizeChange={(_width, content) => measured({ content })}
        onScroll={(e) => measured({ y: e.nativeEvent.contentOffset.y })}>
        {children}
      </ScrollView>
      {look.goesOn ? <LinearGradient pointerEvents="none" colors={[palette.surface + '00', palette.surface]} style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: FADE }} /> : null}
    </View>
  );
}
