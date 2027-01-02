/**
 * /media/add-gem — dedicated Add a Gem creation screen.
 *
 * Mounted as a modal route (presentationStyle: modal / transparent overlay).
 * The AddGemForm component handles the two-step flow:
 *   Step 1 — Media pick (photo/video, gated by upload flags)
 *   Step 2 — Place + details form with canonical place picker
 *
 * Opened from:
 *   - The Media tab FAB when in Gems mode
 *   - The MediaQuickCreateSheet "Add a Gem" row
 *   - GemsItemOverlay "Add a Gem" entry point (Gems mode overlay)
 */
import React from 'react';
import { View, StyleSheet } from 'react-native';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context'; import { FrontStatusBar } from '../../src/components/ui/FrontStatusBar.tsx';
import { brand, corner } from '../../src/theme/brand.ts';
import { usePrivateSurfaceKey } from '../../src/hooks/usePrivateSurfaceKey.ts';
import { AddGemForm } from '../../src/components/media/AddGemForm';

export default function AddGemScreen() {
  const insets = useSafeAreaInsets();
  const viewer = usePrivateSurfaceKey();

  const dismissed = React.useRef(false);
  function dismiss() {
    if (dismissed.current) return;
    dismissed.current = true;
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/(tabs)/media' as any);
    }
  }

  return (
    <View style={[styles.root, { paddingTop: insets.top }]}><FrontStatusBar style="light" />
      <View style={styles.sheet}>
        <AddGemForm
          key={viewer}
          onClose={dismiss}
          onSuccess={() => {
            // Stay on the processing/done screen; dismiss handled inside form
          }}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: 'rgba(20,20,22,0.6)' },
  // On a wide screen the sheet keeps the width of a form one can read.
  sheet: { flex: 1, width: '100%', maxWidth: 720, alignSelf: 'center', marginTop: 14, overflow: 'hidden', backgroundColor: brand.paper, borderTopLeftRadius: corner.card, borderTopRightRadius: corner.card },
});
