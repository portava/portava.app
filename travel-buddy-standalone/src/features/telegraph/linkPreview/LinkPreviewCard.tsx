/**
 * census-telegraph T404 — a stored link preview, drawn under its message.
 *
 * Text only (Q-LP5). Display the original host even after a redirect (Q-LP8).
 * Rendering never contacts the site (T446). A tap requests a browser handoff.
 */
import React, { useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { radius, space, type as t } from '../../../theme/tokens.ts';
import { useTelegraphStyles, type TelegraphPalette } from '../theme/telegraphTheme.ts';
import type { LinkPreview } from './linkPreviewApi.ts';
import { spokenValue } from '../../../lib/spokenValue.ts';
import { openInAppBrowser } from '../../../lib/inAppBrowser.ts';
import { browserSessionStore } from '../../../lib/browserSessionStore.ts';

export function LinkPreviewCard({ preview, mine }: { preview: LinkPreview; mine: boolean }) {
  const styles = useTelegraphStyles(makeStyles);
  const title = preview.title.trim() || preview.host;
  const site = preview.siteName.trim() || preview.host;
  const attempt = useRef(0);
  const [failed, setFailed] = useState<{ url: string; generation: number }>();
  const retry = failed?.url === preview.url && failed.generation === browserSessionStore.getGeneration();
  const open = async () => {
    const generation = browserSessionStore.getGeneration();
    const id = ++attempt.current;
    setFailed(undefined);
    const opened = await openInAppBrowser(preview.url, { source: { title: 'Telegraph', subtitle: title } });
    if (!opened && attempt.current === id && generation === browserSessionStore.getGeneration()) {
      setFailed({ url: preview.url, generation });
    }
  };
  return (
    <Pressable
      style={[styles.card, mine && styles.cardMine]}
      onPress={open}
      accessibilityHint={retry ? 'Link didn’t open. Tap to retry.' : undefined}
      accessibilityRole="link"
      accessibilityLabel={`${title}, ${preview.host}`} accessibilityValue={spokenValue([site !== preview.host && site !== title && site, preview.description.trim()].filter(Boolean).join(', '))}
      testID="telegraph-link-preview"
    >
      <View style={[styles.edge, mine && styles.edgeMine]} />
      <View style={styles.text}>
        <Text style={[styles.site, mine && styles.siteMine]} numberOfLines={1}>{site}</Text>
        <Text style={[styles.title, mine && styles.titleMine]} numberOfLines={2}>{title}</Text>
        {preview.description.trim() ? (
          <Text style={[styles.description, mine && styles.descriptionMine]} numberOfLines={2}>{preview.description.trim()}</Text>
        ) : null}
        <Text style={[styles.host, mine && styles.siteMine]} numberOfLines={1} testID="telegraph-link-preview-host">{preview.host}</Text>
        {retry && <Text accessibilityLiveRegion="polite" style={[styles.site, mine && styles.siteMine]}>Link didn’t open. Tap to retry.</Text>}
      </View>
    </Pressable>
  );
}

const makeStyles = (p: TelegraphPalette) => StyleSheet.create({
  card: { flexDirection: 'row', marginTop: 6, borderRadius: radius.sm, backgroundColor: p.chipFill, overflow: 'hidden', maxWidth: 260 },
  cardMine: { backgroundColor: 'rgba(255,255,255,0.14)' },
  edge: { width: 3, backgroundColor: p.operational },
  edgeMine: { backgroundColor: p.sentTextMute },
  text: { flex: 1, paddingHorizontal: space.sm, paddingVertical: 6, gap: 2 },
  site: { ...t.small, fontSize: 11, color: p.mute, fontWeight: '600' },
  siteMine: { color: p.sentTextMute },
  title: { ...t.small, color: p.recvText, fontWeight: '700' },
  titleMine: { color: p.sentText },
  description: { ...t.small, fontSize: 12, color: p.mute },
  descriptionMine: { color: p.sentTextMute },
  host: { ...t.small, fontSize: 10, color: p.mute },
});
