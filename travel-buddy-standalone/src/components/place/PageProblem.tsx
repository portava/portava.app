import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft, type LucideIcon } from 'lucide-react-native';
import { brand, voice } from '../../theme/brand.ts';
import { TicketShape } from '../ui/Ticket.tsx';
import { FrontStatusBar } from '../ui/FrontStatusBar.tsx';
import { EDGE, PhotoButton, PillButton } from './PhotoPage.tsx';

/** The whole page where its thing could not be shown. The words are spoken again on every new attempt. */
export function PageProblem({ icon: Icon, words, attempt, onRetry, onBack, backLabel = 'Back', retryLabel = 'Try again', retryTestID, testID, name }: {
  icon: LucideIcon; words: string; attempt?: React.Key;
  /** Absent where trying again changes nothing. */
  onRetry?: () => void; onBack: () => void; backLabel?: string; retryLabel?: string; retryTestID?: string; testID?: string;
  /** What kind of page this would have been. */
  name?: string;
}) {
  const { top } = useSafeAreaInsets();
  return (
    <View style={[s.page, { paddingTop: top + 6 }]} testID={testID}>
      <FrontStatusBar style="dark" />
      <View style={s.bar}><PhotoButton icon={ArrowLeft} label={backLabel} onPress={onBack} soft />{name ? <Text style={s.name}>{name}</Text> : null}</View>
      <View style={s.body}>
        <View style={s.mark}>
          <View style={StyleSheet.absoluteFill}><TicketShape width={112} height={78} tilted /></View>
          <View><Icon size={40} strokeWidth={2.1} color={brand.ink} /></View>
        </View>
        <Text key={attempt} accessibilityRole="alert" accessibilityLiveRegion="assertive" style={s.words}>{words}</Text>
        {onRetry ? <PillButton tone="main" label={retryLabel} onPress={onRetry} testID={retryTestID} /> : null}
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: brand.paper },
  bar: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: EDGE - 4 },
  name: { fontSize: 18, lineHeight: 23, fontWeight: '800', letterSpacing: -0.5, color: brand.ink },
  body: { flex: 1, justifyContent: 'center', width: '100%', maxWidth: 520, alignSelf: 'center', paddingHorizontal: EDGE + 4, paddingBottom: 96, gap: 24 },
  mark: { width: 112, height: 78, alignItems: 'center', justifyContent: 'center', marginBottom: 6 },
  words: { ...voice.section, color: brand.ink },
});
