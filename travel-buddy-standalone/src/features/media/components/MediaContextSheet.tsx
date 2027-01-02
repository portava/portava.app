/**
 * MediaContextSheet — the §7 context sheet for one media item (spec §7 / §40
 * `MediaContextSheet.tsx`; census-media §19, MD314).
 *
 * Opened from the contextual viewer's ••• control. It answers "what is this
 * part of?" with the §7 context graph — who captured it, the place, the event,
 * the trip, the hidden gem, the shared moment, and when — each edge exactly as
 * the server resolved and gated it for THIS viewer (`state/mediaContextGraph`).
 * The client derives no edge: a trip the viewer may not see is not in the
 * server's refs, so it is not in the sheet. Every edge that has a canonical home
 * is a link to it, and "Where was this taken?" runs the §38 search that answers
 * it at the coarse precision the server allows.
 *
 * While the refs load, the edges the projection already carries (person, place,
 * time) are shown; if the refs cannot be read, the sheet says so rather than
 * implying the item belongs to nothing else.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { View, Text, Pressable, ScrollView, StyleSheet, useWindowDimensions } from 'react-native'; import { Modal } from '../../../components/ui/Modal.tsx';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ChevronRight, X } from 'lucide-react-native';
import { color } from '../../../theme/tokens.ts';
import { corner, voice } from '../../../theme/brand.ts';
import { COLUMN, EDGE, RoundIcon, WorldAction, kit } from './worldKit.tsx';
import type { MediaProjection } from '../types/media.ts';
import type { PerspectiveEntryContextKind } from '../state/perspectiveViewer.ts';
import { fetchMediaContextRefs } from '../services/mediaProjection.ts';
import {
  CONTEXT_EDGE_LABEL,
  buildContextGraph,
  whereTakenHref,
  type ContextRef,
} from '../state/mediaContextGraph.ts';

export interface MediaContextSheetProps {
  visible: boolean;
  media: MediaProjection;
  entry?: { kind: PerspectiveEntryContextKind; entityId: string | null; entityLabel: string | null } | null;
  onClose: () => void;
  /** Navigate to an edge's canonical home (the caller owns the router). */
  onNavigate?: (href: string) => void;
}

type RefsState = { status: 'loading' | 'ready' | 'unreadable'; refs: ContextRef[] };

export function MediaContextSheet({ visible, media, entry = null, onClose, onNavigate }: MediaContextSheetProps) {
  const insets = useSafeAreaInsets(), { height } = useWindowDimensions();
  const [refs, setRefs] = useState<RefsState>({ status: 'loading', refs: [] });

  useEffect(() => {
    if (!visible || !media.id) return;
    const controller = new AbortController();
    setRefs({ status: 'loading', refs: [] });
    void fetchMediaContextRefs(media.id, { signal: controller.signal }).then((r) => {
      if (controller.signal.aborted) return;
      setRefs(r.ok ? { status: 'ready', refs: r.data } : { status: 'unreadable', refs: [] });
    });
    return () => controller.abort();
  }, [visible, media.id]);

  const edges = useMemo(() => buildContextGraph({ media, refs: refs.refs, entry }), [media, refs.refs, entry]);

  const go = (href: string | null) => {
    if (!href || !onNavigate) return;
    onClose();
    onNavigate(href);
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose} statusBarTranslucent>
      <Pressable style={styles.backdrop} onPress={onClose} accessible={false} />
      <View style={[styles.sheet, { paddingBottom: insets.bottom + 20, maxHeight: Math.round(height * 0.86) }]} testID="media-context-sheet">
        <View style={styles.header}>
          <Text style={styles.title} accessibilityRole="header">What this is part of</Text>
          <RoundIcon icon={X} onPress={onClose} accessibilityLabel="Close" />
        </View>

        <ScrollView style={styles.scroll} showsVerticalScrollIndicator={false} alwaysBounceVertical={false}>
          {edges.map((e) => (
            <Pressable
              key={`${e.kind}-${e.id ?? e.label}`}
              testID={`media-context-edge-${e.kind}`}
              style={({ pressed }) => [styles.row, pressed && kit.pressed]}
              disabled={!e.href || !onNavigate}
              onPress={() => go(e.href)}
              accessibilityRole={e.href ? 'button' : 'text'}
            >
              <View style={styles.edge}>
                <Text style={styles.edgeKind}>{CONTEXT_EDGE_LABEL[e.kind]}</Text>
                <Text style={styles.edgeLabel} numberOfLines={2}>
                  {e.label}
                </Text>
              </View>
              {e.href && onNavigate ? <ChevronRight size={22} color={color.faint} strokeWidth={2.4} /> : null}
            </Pressable>
          ))}

          {refs.status === 'unreadable' ? (
            <Text style={styles.note} testID="media-context-unreadable">
              Some of this item's context could not be read just now. It may belong to more than is shown.
            </Text>
          ) : null}

          {onNavigate ? <WorldAction title="Where was this taken?" onPress={() => go(whereTakenHref(media.id))} style={styles.where} testID="media-context-where-taken" /> : null}

          <Text style={styles.footer}>
            Context is resolved by Rumazi. You only see the parts you are allowed to see, never a precise location.
          </Text>
        </ScrollView>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)' },
  sheet: { width: '100%', maxWidth: COLUMN, alignSelf: 'center', backgroundColor: '#161614', borderTopLeftRadius: corner.card, borderTopRightRadius: corner.card, paddingTop: 20 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, paddingLeft: EDGE, paddingRight: 14, paddingBottom: 6 },
  title: { ...voice.section, color: color.onInk, flexShrink: 1 },
  scroll: { flexGrow: 0 },
  row: { minHeight: 64, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: EDGE, paddingVertical: 8 },
  edge: { flex: 1, gap: 1 },
  edgeKind: { color: color.onInkMute, fontSize: 14, lineHeight: 19, fontWeight: '600', letterSpacing: -0.1 },
  edgeLabel: { ...voice.card, color: color.onInk },
  note: { color: color.warn, fontSize: 15, lineHeight: 21, fontWeight: '600', paddingHorizontal: EDGE, marginTop: 10 },
  where: { alignSelf: 'flex-start', marginHorizontal: EDGE, marginTop: 16 },
  footer: { color: color.faint, fontSize: 14, lineHeight: 20, paddingHorizontal: EDGE, marginTop: 18 },
});
