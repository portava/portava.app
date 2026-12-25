/**
 * Internal Portava share icon preview.
 *
 * Dev-only route for visually verifying the custom PortavaShareIcon at the
 * sizes/themes it will actually ship at (compact list row, feed action bar,
 * toolbar, share-sheet row, large control) before wiring it into product
 * surfaces. Does not change any production sharing behavior.
 */
import React, { useEffect } from 'react';
import { View, Text, StyleSheet, ScrollView, Pressable } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { Ionicons } from '@expo/vector-icons'; import { ionicon } from '../../src/components/icons/directional';
import { PortavaShareIcon } from '../../src/components/icons/PortavaShareIcon.tsx';
import { PortavaShareButton } from '../../src/components/share/PortavaShareButton.tsx';
import { PostEngagementBar } from '../../src/components/PostEngagementBar.tsx';
import { color, radius, space, type as t } from '../../src/theme/tokens.ts'; import { tr } from '../../src/i18n/index.ts';

const SIZES: { label: string; size: number }[] = [
  { label: tr('gems.compact14px'), size: 14 },
  { label: tr('gems.feedAction20px'), size: 20 },
  { label: tr('gems.toolbar22px'), size: 22 },
  { label: tr('gems.shareSheetRow24px'), size: 24 },
  { label: tr('gems.largeControl32px'), size: 32 },
];

function Swatch({ background, iconColor, title }: { background: string; iconColor: string; title: string }) {
  return (
    <View style={[styles.section, { backgroundColor: background }]}>
      <Text style={[styles.sectionTitle, { color: iconColor }]}>{title}</Text>
      <View style={styles.row}>
        {SIZES.map(({ label, size }) => (
          <View key={label} style={styles.cell}>
            <View style={styles.iconWell}>
              <PortavaShareIcon size={size} color={iconColor} />
            </View>
            <Text style={[styles.cellLabel, { color: iconColor }]}>{label}</Text>
          </View>
        ))}
      </View>
      <View style={styles.buttonRow}>
        <PortavaShareButton
          onPress={() => {}}
          iconSize={20}
          color={iconColor}
          accessibilityLabel={tr('gems.shareThisPostPreview')}
        />
        <Text style={[styles.cellLabel, { color: iconColor }, { flexShrink: 1 }]}>{tr('gems.portavasharebutton44x44HitTarget')}</Text>
      </View>
    </View>
  );
}

export default function ShareIconPreviewScreen() {
  useEffect(() => {
    if (!__DEV__) {
      router.replace('/gems');
    }
  }, []);

  if (!__DEV__) return null;

  return (
    <SafeAreaView style={styles.root} edges={['top']}>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.content}>
        <View style={styles.header}>
          <Pressable
            onPress={() => router.back()}
            style={styles.backButton}
            accessibilityRole="button"
            accessibilityLabel={tr('common.back')}
            hitSlop={8}
          >
            <Ionicons name={ionicon('arrow-back')} size={22} color={color.ink} />
          </Pressable>
          <View style={styles.headerCopy}>
            <Text style={styles.eyebrow}>{tr('gems.internalPreview')}</Text>
            <Text style={styles.title}>{tr('gems.portavaShareIcon')}</Text>
          </View>
        </View>

        <Text style={styles.intro}>
          {tr('gems.modernOpenConnectedAlmostCompleteLoop')


}
        </Text>

        <View style={[styles.section, { backgroundColor: color.paperRaised, alignItems: 'center' }]}>
          <Text style={styles.sectionTitle}>{tr('gems.hero160px')}</Text>
          <View style={{ borderWidth: 1, borderColor: '#ccc' }}>
            <PortavaShareIcon size={160} color={color.ink} />
          </View>
        </View>

        <Swatch background={color.paperRaised} iconColor={color.ink} title={tr('gems.lightSurfaceInk')} />
        <Swatch background={color.ink} iconColor={color.onInk} title={tr('gems.darkImmersiveSurfaceOnink')} />
        <Swatch background="#000000" iconColor="#FFFFFF" title={tr('gems.fullBleedMediaOverlayWhite')} />

        <View style={[styles.section, { backgroundColor: color.paperRaised }]}>
          <Text style={styles.sectionTitle}>
            {tr('gems.realPostengagementbarPulseDiscovery')}
          </Text>
          <Text style={[styles.intro, { marginBottom: 0 }]}>
            {tr('gems.thisActualSharedComponentNotRecreation')

}
          </Text>
          <View style={{ backgroundColor: color.paper, borderRadius: radius.md, padding: space.md }}>
            <PostEngagementBar
              postId="preview-post-id"
              stampCount={128}
              commentCount={42}
              shareCount={7}
              saveCount={3}
              isStampedByViewer={false}
              canStamp
              canComment
              canShare
            />
          </View>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.paper },
  content: { paddingHorizontal: space.lg, paddingBottom: space.xxxl, gap: space.lg },
  header: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingTop: space.sm },
  backButton: { padding: space.xs },
  headerCopy: { flex: 1, gap: space.xs },
  eyebrow: { ...t.stamp, color: color.signal },
  title: { ...t.title, color: color.ink },
  intro: { ...t.body, color: color.mute },
  section: { borderRadius: radius.md, padding: space.lg, gap: space.md },
  sectionTitle: { ...t.heading },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: space.lg },
  cell: { alignItems: 'center', gap: space.xs, width: 92 },
  iconWell: {
    width: 56,
    height: 56,
    borderRadius: radius.sm,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(128,128,128,0.35)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  cellLabel: { ...t.stamp, fontSize: 10, textAlign: 'center' },
  buttonRow: { flexDirection: 'row', alignItems: 'center', gap: space.md },
});
