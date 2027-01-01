import { POST_REFERENCE_MEDIA_TYPE } from '../../src/services/postDestinations.ts';
import { PostReferenceCover } from '../../src/components/PostReferenceCard.tsx';
/**
 * Archived Highlights — /highlights/archived
 *
 * Highlights/Memories Development Architecture Spec v1 §21:
 *   "Delete, archive, do-not-resurface, and 'keep but do not personalize' are
 *    different operations and must remain separate in both data model and UX."
 *   Archive: "Retain canonical Memory; remove from normal browsing unless
 *    EXPLICITLY REQUESTED."
 *
 * This screen is the explicit request. `GET /highlights/archived` is the only
 * read on the Highlights surface that returns archived rows, and it had no
 * client at all — so an owner who archived a Highlight would have had no way
 * back to it, which makes Archive a delete wearing a softer word.
 *
 * ── TWO THINGS IT REFUSES TO DO ────────────────────────────────────────────
 *
 * 1. IT DOES NOT REPORT A FAILED READ AS AN EMPTY ARCHIVE. The route refuses
 *    with `degraded_unavailable` rather than serving an empty list, for exactly
 *    this screen's benefit: "you have archived nothing" is a claim about
 *    somebody's retained record, and printing it for an outage tells them their
 *    archive was lost. The refusal is rendered as itself, with a retry.
 *
 * 2. IT DOES NOT OFFER DELETE. Un-archive is the action here. Collapsing the
 *    two on one screen is the §21 sentence above, undone.
 *
 * ── §12 PROVENANCE, ADDED HERE ─────────────────────────────────────────────
 *
 * Each row can be expanded to ask `GET /highlights/:id/sources` what the
 * Highlight is built from (census H93). It is collapsed by default and fetched
 * only on expand: that read is one owner-scoped request per Highlight, and a
 * list issuing N of them on mount would have to render something for every row
 * before any answer arrived — and the only honest thing to render then is
 * "unknown", which teaches a reader to ignore the field. See
 * `src/hooks/useHighlightSources.ts`.
 *
 * EXACTLY ONE ROW IS EXPANDED AT A TIME, which is also why the requests cannot
 * fan out: opening a second row closes the first.
 */
import React, { useCallback, useEffect, useState } from 'react';
import {
  View, Text, Pressable, ScrollView, StyleSheet, Alert,
} from 'react-native';
import { returnToPreviousScreen } from '../../src/components/ui/RouteBackButton.tsx';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Archive, RotateCcw } from 'lucide-react-native';
import { layout } from '../../src/theme/tokens';
import { brand, corner, voice } from '../../src/theme/brand.ts';
import { ArchiveButton, ArchiveEmpty, ArchiveHead, ArchiveTile, archiveWords } from '../../src/components/ArchiveWall.tsx';
import { choice, sheet } from '../../src/components/ui/formKit.tsx';
import { EmptyState } from '../../src/components/ui/EmptyState.tsx';
import { ShimmerBox } from '../../src/components/ui/ShimmerBox.tsx';
import { DisplayMediaImage } from '../../src/components/ui/DisplayMediaImage'; import { MemoryCover } from '../../src/components/ui/MemoryCover.tsx';
import { HighlightSourcesDisclosure } from '../../src/components/highlights/HighlightSourcesDisclosure'; import { errorCopy } from '../../src/lib/errorCopy.ts';
import {
  fetchArchivedHighlights,
  unarchiveHighlight,
  type Highlight,
  type HighlightErrorKind,
} from '../../src/services/highlights';

/**
 * What the owner is told, per refusal reason. `degraded_unavailable` is the
 * server's own word for "the read could not be performed" and is retryable;
 * it is deliberately not folded into a generic failure, because the retry is
 * worth offering for that one and misleading for `unauthenticated`.
 */
function messageFor(kind: HighlightErrorKind | undefined, message?: string): string {
  switch (kind) {
    case 'degraded_unavailable':
      return 'We couldn’t load your archived highlights. Please try again in a moment.';
    case 'network_unreachable':
      return 'You appear to be offline, so we couldn’t check your archive.';
    case 'unauthenticated':
      return 'Please sign in again to see your archive.';
    case 'config_error':
      return 'Your archive isn’t available on this build.';
    default:
      return errorCopy(message, 'We couldn’t load your archived highlights.');
  }
}

export default function ArchivedHighlightsScreen() {
  const insets = useSafeAreaInsets();
  const [highlights, setHighlights] = useState<Highlight[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  /** §12 provenance. At most one open at a time — see the header. */
  const [sourcesOpenId, setSourcesOpenId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    const r = await fetchArchivedHighlights();
    setLoading(false);
    if (!r.ok || !r.data) {
      // NOT `setHighlights([])`. See the header: an outage must not print as
      // an empty archive.
      setHighlights(null);
      setError(messageFor(r.errorKind, r.message));
      return;
    }
    setHighlights(r.data);
  }, []);

  useEffect(() => { void load(); }, [load]);

  const restore = useCallback(async (id: string) => {
    setBusyId(id);
    const r = await unarchiveHighlight(id);
    setBusyId(null);
    if (!r.ok) {
      Alert.alert('Not restored', messageFor(r.errorKind, r.message));
      return;
    }
    // The row leaves this list because the server accepted the write, not
    // because it was tapped.
    setHighlights((prev) => (prev ?? []).filter((h) => h.id !== id));
  }, []);

  return (
    <View style={[s.screen, { paddingTop: insets.top }]}>
      <ScrollView contentContainerStyle={[s.page, { paddingBottom: insets.bottom + 40 }]} testID={(highlights ?? []).length > 0 && !loading && !error ? 'archived-highlights-list' : undefined}>
        <ArchiveHead lead="Archived" accent="highlights" onBack={() => returnToPreviousScreen('/(tabs)/passport')} />
        {loading ? (
          <View style={s.list} testID="archived-highlights-loading" accessible accessibilityLabel="Loading your archived highlights" accessibilityState={{ busy: true }}>
            <ShimmerBox height={280} borderRadius={corner.card} />
            <ShimmerBox height={280} borderRadius={corner.card} />
          </View>
        ) : error ? (
          <View style={s.problem} testID="archived-highlights-unavailable">
            <Text style={s.problemText}>{error}</Text>
            <Pressable onPress={() => void load()} style={({ pressed }) => [sheet.main, pressed && choice.pressed]} accessibilityRole="button" testID="archived-highlights-retry">
              <Text style={sheet.mainText}>Try again</Text>
            </Pressable>
          </View>
        ) : (highlights ?? []).length === 0 ? (
          <View testID="archived-highlights-empty">
            <ArchiveEmpty><EmptyState icon={Archive} title="Nothing archived" description="Archived highlights stay here until you restore them." /></ArchiveEmpty>
          </View>
        ) : (
          <View style={s.list}>
            {(highlights ?? []).map((h) => (
              <View key={h.id} style={s.card}>
                <ArchiveTile
                  style={s.tile}
                  testID={`archived-highlight-${h.id}`}
                  cover={h.mediaType === POST_REFERENCE_MEDIA_TYPE ? <View style={s.cover}><PostReferenceCover uri={h.mediaUrl} /></View> : <MemoryCover uri={h.mediaUrl} mediaType={h.mediaType} posterUri={h.mediaThumbnailUrl} style={s.cover}><DisplayMediaImage
                  uri={h.mediaUrl}
                  width="100%"
                  height="100%" thumbnailWidth={900} resizeMode="cover"
                  style={s.cover}
                  alt={h.caption ?? 'Archived highlight'}
                /></MemoryCover>}
                  words={<>
                    <Text style={archiveWords.titleLarge} numberOfLines={3}>{h.caption ?? 'Highlight'}</Text>
                    <Text style={archiveWords.note} numberOfLines={1}>
                      {[h.locationName, h.locationCity, h.locationCountry].filter(Boolean).join(', ') || 'No location'}
                    </Text>
                  </>}
                >
                  <ArchiveButton
                    name={busyId === h.id ? 'Restoring this highlight' : 'Restore this highlight'}
                    icon={RotateCcw}
                    busy={busyId === h.id}
                    disabled={busyId !== null}
                    light
                    onPress={() => void restore(h.id)}
                    testID={`archived-highlight-restore-${h.id}`}
                    style={s.restore}
                  ><Text style={archiveWords.button}>Restore</Text></ArchiveButton>
                </ArchiveTile>
                <HighlightSourcesDisclosure
                  highlightId={h.id}
                  expanded={sourcesOpenId === h.id}
                  onToggle={() => setSourcesOpenId((cur) => (cur === h.id ? null : h.id))}
                />
              </View>
            ))}
          </View>
        )}
      </ScrollView>
    </View>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: brand.paper },
  page: { width: '100%', maxWidth: layout.maxWidth, alignSelf: 'center', paddingHorizontal: 20, gap: 26 },
  list: { gap: 22 },
  card: { gap: 6 },
  tile: { minHeight: 290, borderRadius: corner.card },
  cover: { width: '100%', height: '100%' },
  restore: { position: 'absolute', top: 14, right: 14, paddingHorizontal: 17 },
  problem: { alignItems: 'flex-start', gap: 20 },
  problemText: { ...voice.card, fontWeight: '700', color: brand.ink },
});
