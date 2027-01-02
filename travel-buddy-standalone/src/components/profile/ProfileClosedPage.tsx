/**
 * The page of a person whose passport is not on it: nobody has this name, it is closed to this viewer, or it did not
 * load. One sentence at the foot of an ink page, or of a photograph, and at most one way on.
 */
import React from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { SceneName } from '../../lib/visuals/cityPhotos.ts';
import { brand, displayText, fitDisplay, voice, displayWidth } from '../../theme/brand.ts';
import { PassportSecurityPattern } from '../passport/PassportSecurityPattern.tsx';
import { PassportViewerBar } from '../passport/PassportViewerPages.tsx';
import { CityPhoto } from '../ui/CityPhoto.tsx';
import { FrontStatusBar } from '../ui/FrontStatusBar.tsx';
import { TiltHeading } from '../ui/TiltHeading.tsx';
import { hangLast } from './hangLast.ts';

interface ProfileClosedPageProps {
  /** On the bar. */
  bar: string;
  onBack: () => void;
  right?: React.ReactNode;
  /** The sentence. Its last word hangs. */
  title: string;
  /** `false` keeps the sentence level. */
  hang?: boolean;
  body?: string;
  action?: { label: string; onPress: () => void; busy?: boolean };
  scene?: SceneName;
}

export function ProfileClosedPage({ bar, onBack, right, title, hang = true, body, action, scene }: ProfileClosedPageProps) {
  const { width, fontScale } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const { lead, accent } = hangLast(title);
  const size = Math.round(Math.min(fitDisplay([lead, accent], Math.min(width, 720) - 52, 74) / Math.max(1, Math.min(fontScale, 1.35)), (Math.min(width, 720) - 52) / displayWidth(accent) / Math.max(1, fontScale))); // with larger text the word that hangs stays on its line
  return (
    <View style={s.page}>
      <FrontStatusBar style="light" />
      {scene ? <CityPhoto scene={scene} shade="hero" width={1200} height={1800} style={StyleSheet.absoluteFill} />
        : <PassportSecurityPattern color="#3E3E46" size={Math.min(620, width * 1.3)} style={s.rosette} />}
      <PassportViewerBar title={bar} onBack={onBack} right={right} clear />
      <ScrollView contentContainerStyle={[s.body, { paddingBottom: insets.bottom + 40 }]} showsVerticalScrollIndicator={false}>
        {hang ? <TiltHeading lead={lead} accent={accent} size={size} color={brand.paper} />
          : <Text style={[displayText(Math.min(size, 50)), s.level]} accessibilityRole="header">{title}</Text>}
        {body ? <Text style={s.words}>{body}</Text> : null}
        {action ? (
          <Pressable accessibilityRole="button" accessibilityLabel={action.label} accessibilityState={{ busy: Boolean(action.busy), disabled: Boolean(action.busy) }} disabled={action.busy}
            onPress={action.onPress} style={({ pressed }) => [s.action, pressed && s.pressed]}>
            {action.busy ? <ActivityIndicator color={brand.ink} /> : <Text style={s.actionWords}>{action.label}</Text>}
          </Pressable>
        ) : null}
      </ScrollView>
    </View>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: brand.ink, overflow: 'hidden' },
  rosette: { right: '-30%', bottom: undefined, top: -40 },
  body: { flexGrow: 1, justifyContent: 'flex-end', paddingHorizontal: 24, paddingTop: 40, width: '100%', maxWidth: 720, alignSelf: 'center' },
  level: { color: brand.paper, marginBottom: 8 },
  words: { fontSize: 20, lineHeight: 27, letterSpacing: -0.4, fontWeight: '600', color: brand.paper, maxWidth: 460, marginTop: 6 },
  action: { minHeight: 56, marginTop: 26, paddingHorizontal: 26, paddingVertical: 14, borderRadius: 28, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.paper, maxWidth: 460 },
  actionWords: { ...voice.button, fontSize: 18, lineHeight: 22, color: brand.ink },
  pressed: { opacity: 0.88, transform: [{ scale: 0.975 }] },
});
