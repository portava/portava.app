/**
 * LensStateView — shared loading / empty / error surface for lens screens.
 *
 * Central to graceful degradation (task requirement): when a projection
 * endpoint is absent (parallel backend PR not deployed) or returns nothing, the
 * lens renders a CLEAN empty state — never a crash, never a blank screen, never
 * a fake-live placeholder (§46.2). Cached/absent data is labeled honestly (§39).
 *
 * Loading has the shape of what is coming. Empty and failed are the postcards of
 * Roam, with blank cards where something could not be loaded.
 */
import React from 'react';
import { ScrollView, Text, View, StyleSheet, useWindowDimensions } from 'react-native';
import { CloudOff } from 'lucide-react-native';
import { PostcardFan } from '../../../components/media/PostcardFan.tsx';
import { RoamMessage } from '../../../components/media/RoamMessage.tsx';
import type { LoadStatus } from '../state/worldState.ts';
import { Blank, EDGE, FOOT, GAP, Waiting, WorldAction, kit } from './worldKit.tsx';

export interface LensStateViewProps {
  status: LoadStatus;
  /** Title for the empty/error surface. */
  title?: string;
  /** Supporting copy for the empty/error surface. */
  message?: string;
  onRetry?: () => void;
  /** What a loading page will look like: pictures (the default), a list, or one picture with its words. */
  shape?: 'pictures' | 'rows' | 'lead';
  /** Part of a page that scrolls by itself and has a headline of its own: it takes no more room than it needs, and no
   *  word of it hangs, since the one of the headline does. */
  inline?: boolean;
}

export function LensStateView({ status, title, message, onRetry, shape = 'pictures', inline = false }: LensStateViewProps) {
  const { height, fontScale } = useWindowDimensions();
  if (status === 'loading') {
    return <View style={inline ? styles.inline : styles.page}><Waiting label="Loading"><Shape shape={shape} /></Waiting></View>;
  }

  const isError = status === 'error';
  const heading = title ?? (isError ? 'Could not load this view' : 'Nothing here yet');
  const body =
    message ??
    (isError
      ? 'We could not load this right now. Please try again.'
      : 'This fills up as people share what they see. Check back soon.');

  if (inline) {
    return (
      <View style={[kit.inset, styles.part]}>
        <View style={styles.fan}>
          <PostcardFan ground="ink" height={Math.round(Math.max(96, Math.min(200, height * 0.17)) / Math.max(1, Math.min(fontScale, 1.5)))} blank={isError} icon={isError ? CloudOff : undefined} />
        </View>
        <View style={styles.partWords}>
          <Text style={kit.partTitle} accessibilityRole="header" accessibilityLabel={heading}>{heading}</Text>
          <Text style={kit.line}>{body}</Text>
        </View>
        {onRetry ? <WorldAction title="Try again" onPress={onRetry} style={styles.again} /> : null}
      </View>
    );
  }
  return (
    <ScrollView keyboardShouldPersistTaps="handled" style={styles.page} contentContainerStyle={styles.whole} alwaysBounceVertical={false} showsVerticalScrollIndicator={false}>
      <RoamMessage compact title={heading} line={body} missing={isError ? CloudOff : undefined}
        action={onRetry ? { label: 'Try again', onPress: onRetry } : undefined} />
    </ScrollView>
  );
}

function Shape({ shape }: { shape: 'pictures' | 'rows' | 'lead' }) {
  if (shape === 'rows') {
    return (
      <View style={[kit.inset, styles.rows]}>
        <Blank style={styles.title} />
        {[0, 1, 2, 3, 4].map((i) => (
          <View key={i} style={styles.row}>
            <Blank style={styles.thumb} />
            <View style={styles.rowWords}><Blank style={[styles.name, { width: `${72 - i * 9}%` }]} /><Blank style={styles.small} /></View>
          </View>
        ))}
      </View>
    );
  }
  if (shape === 'lead') {
    return (
      <View style={styles.lead}>
        <Blank style={styles.leadPhoto} />
        <View style={[kit.inset, styles.leadWords]}><Blank style={styles.title} /><Blank style={styles.small} /></View>
      </View>
    );
  }
  return (
    <View style={[kit.inset, styles.rows]}>
      <Blank style={styles.title} />
      <View style={styles.pair}>
        <Blank style={styles.tall} />
        <View style={styles.stack}><Blank style={styles.fill} /><Blank style={styles.fill} /></View>
      </View>
      <Blank style={styles.wide} />
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, overflow: 'hidden' },
  inline: { minHeight: 420, overflow: 'hidden' },
  part: { gap: 20 },
  fan: { maxWidth: 480 },
  partWords: { gap: 6 },
  again: { alignSelf: 'flex-start', minHeight: 50, paddingHorizontal: 24 },
  whole: { flexGrow: 1, justifyContent: 'center', paddingTop: 24, paddingBottom: FOOT },
  rows: { gap: 18, paddingTop: 12 },
  title: { width: '62%', height: 44, marginBottom: 6 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 16 },
  thumb: { width: 72, height: 72, borderRadius: 18 },
  rowWords: { flex: 1, gap: 9 },
  name: { height: 20, borderRadius: 8 },
  small: { width: '44%', height: 14, borderRadius: 7 },
  lead: { flex: 1, gap: 22 },
  leadPhoto: { height: '62%', borderRadius: 0 },
  leadWords: { gap: 10, paddingHorizontal: EDGE },
  pair: { flexDirection: 'row', gap: GAP, height: 300 },
  tall: { flex: 6, borderRadius: 24 },
  stack: { flex: 4, gap: GAP },
  fill: { flex: 1, borderRadius: 24 },
  wide: { height: 190, borderRadius: 24 },
});
