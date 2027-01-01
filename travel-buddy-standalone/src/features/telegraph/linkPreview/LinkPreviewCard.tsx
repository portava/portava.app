/**
 * census-telegraph T404 — a stored link preview, drawn under its message.
 *
 * TEXT ONLY (owner question Q-LP5): the site, the title, a line of description
 * and the ORIGINAL host the server fetched (Q-LP8 — a redirect never changes
 * which host is shown). There is no image on the wire and none is drawn, so
 * drawing this makes no request to the linked site (T446). The link opens only
 * on the viewer's own tap, exactly as the same URL in the message text would.
 */
import React from 'react';
import { Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import { ArrowUpRight } from 'lucide-react-native';
import { say } from '../ui/look.ts';
import { useTelegraphTheme, type TelegraphPalette } from '../theme/telegraphTheme.ts';
import type { LinkPreview } from './linkPreviewApi.ts'; import { spokenValue } from '../../../lib/spokenValue.ts';

export function LinkPreviewCard({ preview, mine }: { preview: LinkPreview; mine: boolean }) {
  const { palette, styles } = useTelegraphTheme(makeStyles);
  const title = preview.title.trim() || preview.host;
  const site = preview.siteName.trim() || preview.host;
  return (
    <Pressable
      style={[styles.card, mine && styles.cardMine]}
      onPress={() => { Linking.openURL(preview.url).catch(() => {}); }}
      accessibilityRole="link"
      accessibilityLabel={`${title}, ${preview.host}`} accessibilityValue={spokenValue([site !== preview.host && site !== title && site, preview.description.trim()].filter(Boolean).join(', '))}
      testID="telegraph-link-preview"
    >
      <View style={styles.text}>
        <Text style={[styles.site, mine && styles.siteMine]} numberOfLines={1}>{site}</Text>
        <Text style={[styles.title, mine && styles.titleMine]} numberOfLines={2}>{title}</Text>
        {preview.description.trim() ? (
          <Text style={[styles.description, mine && styles.descriptionMine]} numberOfLines={2}>{preview.description.trim()}</Text>
        ) : null}
        <Text style={[styles.host, mine && styles.siteMine]} numberOfLines={1} testID="telegraph-link-preview-host">{preview.host}</Text>
      </View>
      <ArrowUpRight size={18} strokeWidth={2.3} color={mine ? palette.sentText : palette.recvText} />
    </Pressable>
  );
}

const makeStyles = (p: TelegraphPalette) => StyleSheet.create({
  card: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 8, marginHorizontal: -6, borderRadius: 16, backgroundColor: p.scheme === 'dark' ? p.chipFill : p.surfaceRaised, overflow: 'hidden', paddingHorizontal: 12, paddingVertical: 10 },
  cardMine: { backgroundColor: 'rgba(255,255,255,0.14)' },
  text: { flex: 1, minWidth: 0, gap: 2 },
  site: { ...say.tiny, fontWeight: '600', color: p.mute },
  siteMine: { color: p.sentTextMute },
  title: { ...say.button, color: p.recvText },
  titleMine: { color: p.sentText },
  description: { ...say.small, color: p.mute },
  descriptionMine: { color: p.sentTextMute },
  host: { ...say.tiny, color: p.mute },
});
