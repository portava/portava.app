/** Where a link leads that names no page: an old address, or one typed wrong. */
import React from 'react';
import { ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Stack, router } from 'expo-router';
import { FitHeading } from '../src/components/auth/FitHeading.tsx';
import { RoundButton } from '../src/components/auth/RoundButton.tsx';
import { CityPhoto } from '../src/components/ui/CityPhoto.tsx';
import { FrontStatusBar } from '../src/components/ui/FrontStatusBar.tsx';
import { RumaziMark } from '../src/components/ui/RumaziMark.tsx';
import { brand } from '../src/theme/brand.ts';

/** As wide as the words get, and the room beside them. */
const COLUMN = 640, EDGE = 24;

export default function NotFoundScreen() {
  const { width, height, fontScale } = useWindowDimensions();
  /** Then the words reach up to where the photograph is otherwise clear. */
  const full = height < 520 || fontScale > 1.4;
  return (
    <CityPhoto scene="road" shade={full ? 'even' : 'hero'} width={Math.min(width, 1000)} height={Math.min(height, 1000)} style={styles.page}>
      <Stack.Screen options={{ title: 'Page not found' }} />
      <FrontStatusBar style="light" />
      <SafeAreaView edges={['top', 'bottom']} style={styles.page}>
        {/* It scrolls only where it has to: in a low window, or with very large print. */}
        <ScrollView style={styles.page} contentContainerStyle={styles.column} bounces={false} showsVerticalScrollIndicator={false}>
          <View style={styles.mark}><RumaziMark size={38} inverse /></View>
          <FitHeading title="Page not found" width={Math.min(width, COLUMN) - 2 * EDGE} max={Math.min(124, height * 0.2)} letters={9} color={brand.paper} />
          <Text style={styles.words}>The link may be old or incomplete.</Text>
          <RoundButton title="Go to the start page" onPress={() => router.replace('/')} style={styles.button} />
        </ScrollView>
      </SafeAreaView>
    </CityPhoto>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  column: { flexGrow: 1, width: '100%', maxWidth: COLUMN, alignSelf: 'center', justifyContent: 'flex-end', paddingHorizontal: EDGE, paddingTop: 20, paddingBottom: 24 },
  mark: { flexGrow: 1, paddingBottom: 24 },
  words: { color: brand.paper, fontSize: 19, lineHeight: 27, fontWeight: '500', letterSpacing: -0.35, marginTop: 6 },
  button: { marginTop: 26 },
});
