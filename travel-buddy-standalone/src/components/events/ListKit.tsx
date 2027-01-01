/** The frame of the lists of events, meetups and invitations: the bar, the headline whose last word hangs, and the states. */
import React from 'react';
import { ScrollView, StyleSheet, Text, View, useWindowDimensions, type ScrollViewProps } from 'react-native';
import { ArrowLeft } from 'lucide-react-native';
import { brand, corner, fitDisplay, voice } from '../../theme/brand.ts';
import { ShimmerBox } from '../ui/ShimmerBox.tsx';
import { TiltHeading } from '../ui/TiltHeading.tsx';
import { PAGE_EDGE, PillButton, RoundButton } from './EventKit.tsx';

interface ListPageProps extends ScrollViewProps {
  /** The height of the status bar. */
  top: number;
  bottom: number;
  onBack: () => void;
  /** The headline: `lead` stands, `accent` hangs. */
  lead: string;
  accent: string;
  /** What a screen reader calls the page. Default: the headline. */
  label?: string;
  /** Buttons at the right end of the bar. */
  actions?: React.ReactNode;
}

/** The bar with the way back stays, everything else scrolls. */
export function ListPage({ top, bottom, onBack, lead, accent, label, actions, children, contentContainerStyle, ...rest }: ListPageProps) {
  const { width, fontScale } = useWindowDimensions(), scale = Math.max(1, fontScale);
  // It grows with the reader's text size until its longest line fills the page. A broken word cannot hang.
  const size = fitDisplay([lead, accent], Math.min(width, 720) - PAGE_EDGE * 2, 50 * scale, 22) / scale;
  return (
    <View style={[s.page, { paddingTop: top }]}>
      <View style={s.bar}>
        <RoundButton icon={ArrowLeft} label="Back" onPress={onBack} />
        <View style={s.actions}>{actions}</View>
      </View>
      <ScrollView keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets contentContainerStyle={[s.body, { paddingBottom: bottom }, contentContainerStyle]} {...rest}>
        <TiltHeading lead={lead} accent={accent} label={label} size={size} accentColor={brand.strong} />
        {children}
      </ScrollView>
    </View>
  );
}

/** Rows that are on their way. */
export function ListWaiting({ photo = true, testID }: { photo?: boolean; testID?: string }) {
  return (
    <View style={s.waiting} testID={testID} accessible accessibilityRole="progressbar" accessibilityLabel="Loading">
      {[0, 1, 2].map(at => (
        <View key={at} style={s.waitingRow}>
          <ShimmerBox width={photo ? 118 : 74} height={photo ? 154 : 84} borderRadius={corner.tile} />
          <View style={s.waitingWords}>
            <ShimmerBox height={14} width="42%" borderRadius={7} />
            <ShimmerBox height={24} width="92%" borderRadius={9} />
            <ShimmerBox height={16} width="64%" borderRadius={7} />
          </View>
        </View>
      ))}
    </View>
  );
}

/** What could not be read, with the way to try again. `slim` stands above a list that is still shown. */
export function ListFault({ children, onRetry, slim, testID }: { children: React.ReactNode; onRetry: () => void; slim?: boolean; testID?: string }) {
  return (
    <View style={[s.fault, !slim && s.faultLarge]} testID={testID}>
      {slim ? null : <Text accessibilityRole="header" style={s.faultTitle}>That did not load</Text>}
      <Text accessibilityRole="alert" style={s.faultText}>{children}</Text>
      <PillButton small tone="ink" label="Retry" accessibilityLabel="Retry" onPress={onRetry} />
    </View>
  );
}

/** A heading over a part of a list, with how many there are. */
export function ListHeading({ children, count }: { children: string; count?: number }) {
  return (
    <View accessible accessibilityRole="header" accessibilityLabel={count === undefined ? children : `${children}, ${count}`} style={s.headingRow}>
      <Text style={s.heading}>{children}</Text>
      {count === undefined ? null : <Text style={[s.heading, s.count]}>{count}</Text>}
    </View>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: brand.paper },
  bar: { width: '100%', maxWidth: 720, alignSelf: 'center', flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, paddingHorizontal: 16, paddingTop: 10, paddingBottom: 8 },
  actions: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  body: { width: '100%', maxWidth: 720, alignSelf: 'center', paddingHorizontal: PAGE_EDGE, paddingTop: 14, gap: 26, flexGrow: 1 },
  waiting: { gap: 26 },
  waitingRow: { flexDirection: 'row', gap: 16 },
  waitingWords: { flex: 1, gap: 12, paddingTop: 8 },
  fault: { gap: 14, borderRadius: corner.ticket, padding: 20, backgroundColor: brand.soft },
  faultLarge: { padding: 24, paddingVertical: 28 },
  faultTitle: { ...voice.section, color: brand.ink },
  faultText: { fontSize: 16, lineHeight: 23, letterSpacing: -0.25, color: brand.ink },
  headingRow: { flexDirection: 'row', gap: 9, marginBottom: -6 },
  heading: { ...voice.section, color: brand.ink },
  count: { color: brand.secondary, fontVariant: ['tabular-nums'] },
});
