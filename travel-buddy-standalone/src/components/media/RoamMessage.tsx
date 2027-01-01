import React, { useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import type { LucideIcon } from 'lucide-react-native';
import { brand } from '../../theme/brand.ts';
import { FitHeading } from '../auth/FitHeading.tsx';
import { RoundButton } from '../auth/RoundButton.tsx';
import { PostcardFan } from './PostcardFan.tsx';

interface RoamMessageProps {
  /** The headline. Its last word hangs. Without one the page is still loading. */
  title?: string;
  line?: string;
  /** `main`: what the page is for, as wide as the page. Any other leaves room for the round button of the tab beside it. */
  action?: { label: string; onPress: () => void; icon?: LucideIcon; main?: boolean };
  /** Something went wrong: the postcards are blank, and the front one says what is missing. */
  missing?: LucideIcon;
  /** What a screen reader says while there is nothing yet. The cards wait where they will lie with the words below them. */
  loading?: string;
  ground?: 'ink' | 'paper';
  /** Between two rows of filters and the tab bar: everything is smaller. So it is on a short phone. */
  compact?: boolean;
}

/** What Roam shows in the place of videos, posts or gems: postcards, the headline, one line and one thing to do. */
export function RoamMessage({ title, line, action, missing, loading, ground = 'ink', compact: tight }: RoamMessageProps) {
  const window = useWindowDimensions();
  const compact = tight || window.height < 720;
  const [width, setWidth] = useState(Math.min(window.width, COLUMN));
  const room = width - 2 * SIDE;
  // Larger words need the height more than the pictures do.
  const fan = Math.round(Math.max(96, Math.min(260, room * 0.7, window.height * (compact ? 0.17 : 0.28))) / Math.max(1, Math.min(window.fontScale, 1.5)));
  const onInk = ground === 'ink';
  return (
    <View style={[s.column, compact && s.compact, window.height < 620 && s.short]} onLayout={event => setWidth(event.nativeEvent.layout.width)}>
      <PostcardFan height={fan} ground={ground} blank={!!missing || !!loading} icon={missing}>
        {loading ? <ActivityIndicator size="large" accessible accessibilityLabel={loading} color={brand.orange} /> : null}
      </PostcardFan>
      {title ? (
        <View style={s.words}>
          <FitHeading title={title} width={room} max={window.height < 620 ? 38 : compact ? 46 : 64} letters={14}
            color={onInk ? brand.paper : brand.ink} accentColor={onInk ? brand.accent : brand.strong} />
          {line ? <Text style={[s.line, { color: onInk ? brand.onInk : brand.secondary }]}>{line}</Text> : null}
        </View>
      ) : null}
      {action ? (
        <RoundButton title={action.label} accessibilityLabel={action.label} icon={action.icon} iconFirst onPress={action.onPress}
          look={action.main ? 'main' : onInk ? 'light' : 'ink'} style={action.main ? undefined : [s.aside, { maxWidth: room - 72 }]} />
      ) : null}
      {loading ? <View style={{ height: compact ? 170 : 250 }} /> : null}
    </View>
  );
}

const COLUMN = 480, SIDE = 24;

const s = StyleSheet.create({
  column: { width: '100%', maxWidth: COLUMN, alignSelf: 'center', paddingHorizontal: SIDE, gap: 22 },
  compact: { gap: 16 },
  short: { gap: 10 },
  aside: { alignSelf: 'flex-start', paddingHorizontal: 26 },
  words: { gap: 8, marginTop: 6 },
  line: { fontSize: 17, lineHeight: 24, letterSpacing: -0.25 },
});
