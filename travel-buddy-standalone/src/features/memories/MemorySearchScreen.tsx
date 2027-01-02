/**
 * MemorySearchScreen — §15 retrieval, from a person's side.
 *
 * Highlights/Memories Development Architecture Spec v1 §15 ("Memory Retrieval
 * and Search"), §18 (derivatives are registered and revocable), §28.11 (never
 * swallow a failure into plausible-looking empty history).
 * Census H110–H114.
 *
 * ── WHAT THIS SCREEN IS CAREFUL ABOUT ──────────────────────────────────────
 *
 * 1. IT NEVER SAYS "NOTHING FOUND" FOR SOMETHING THAT IS NOT NOTHING. The
 *    three answers that are not an empty result — revoked, refused, and could
 *    not search — each render as themselves. §28.11 exists because a failure
 *    served as an empty page is indistinguishable from the truth, and on a
 *    person's own history that is the worst possible lie to tell.
 *
 * 2. IT SHOWS WHY A RESULT RANKED WHERE IT DID. The server sends §15's seven
 *    ranking dimensions per hit; the top contributor is rendered on the row.
 *    A list with no derivation is a list, not a ranking.
 *
 * 3. IT DOES NOT IMPLY AN UNDERSTANDING THE ENGINE DOES NOT HAVE. The server
 *    reports `semanticIndex: 'none'` — the scorer is deterministic token
 *    overlap and no model is called (census H111) — and the screen says so
 *    rather than presenting a box that looks like it understands sentences.
 */
import React, { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { MemoryDetailAccess } from '../../services/memoryOwnerRequest.ts';
import {
  View, Text, Pressable, TextInput, ScrollView, StyleSheet,
} from 'react-native';
import { ChevronRight, Search, CloudOff, SearchX, ShieldOff } from 'lucide-react-native';
import { brand, corner, voice } from '../../theme/brand.ts';
import { TiltHeading } from '../../components/ui/TiltHeading.tsx';
import { BOOK_COLUMN, BOOK_PAD, BookWaiting, useInsets } from '../passport/book.tsx';
import { AlbumEmpty } from './album.tsx';
import { album } from './albumLook.ts';
import {
  searchMemories as searchMemoriesApi,
  hitTitle, hitPlace, topDimension,
  type MemorySearchResult, type MemorySearchIntent, type MemorySearchPage,
} from './memorySearchApi.ts'; import { spokenValue } from '../../lib/spokenValue.ts';

interface Props {
  access: MemoryDetailAccess;
  /**
   * Whose memories. `mine` is the viewer's own; `public` is somebody else's
   * public derivative. The SERVER decides what each means — this is an intent,
   * not a namespace.
   */
  intent?: MemorySearchIntent;
  /** Injectable for tests; defaults to the real client. */
  search?: typeof searchMemoriesApi;
  onOpenMemory?: (memoryId: string) => void;
  /** Under the field as long as nothing has been searched for. */
  before?: React.ReactNode;
}

const DIMENSION_LABELS: Record<string, string> = {
  semantic_relevance: 'matches your words',
  temporal_relevance: 'close in time',
  spatial_relevance: 'near that place',
  person_relevance: 'the people in it',
  explicit_significance: 'you marked it',
  confidence: 'well recorded',
  privacy_eligibility: 'shareable',
};

export function MemorySearchScreen(props: Props) {
  return <Query key={JSON.stringify(props.intent ?? { kind: 'mine' })} {...props} />;
}

function Query({ access, intent = { kind: 'mine' }, search = searchMemoriesApi, onOpenMemory, before }: Props) {
  const insets = useInsets();
  const [text, setText] = useState('');
  const [result, setResult] = useState<MemorySearchResult | null>(null);
  const [busy, setBusy] = useState(false);

  const active = useRef<AbortController | null>(null);
  const cancel = useCallback(() => {
    active.current?.abort();
    active.current = null;
  }, []);
  useLayoutEffect(() => {
    access.signal.addEventListener('abort', cancel);
    return () => {
      access.signal.removeEventListener('abort', cancel);
      cancel();
    };
  }, [access, cancel]);
  const change = (next: string) => {
    if (next === text) return;
    cancel();
    setText(next);
    setBusy(false);
    setResult(null);
  };
  const run = useCallback(async () => {
    if (!access.isCurrent() || active.current) return;
    const controller = new AbortController();
    active.current = controller;
    const current = () => active.current === controller && !controller.signal.aborted && access.isCurrent();
    setResult(null);
    setBusy(true);
    try {
      const answer = await search({ intent, query: text.trim() || null, limit: 50 },
        { viewerId: access.viewerId, signal: controller.signal, isCurrent: current });
      if (current()) setResult(answer);
    } catch {
      if (current()) setResult({ state: 'unavailable', detail: 'Could not search right now. Please try again.' });
    } finally {
      if (current()) setBusy(false);
      if (active.current === controller) active.current = null;
    }
  }, [access, search, intent, text]);

  const page: MemorySearchPage | null = result?.state === 'ok' ? result.page : null;
  const partial = page && (page.peopleComplete === false || (page.audienceWithheldCount ?? 0) > 0
    || ('unionComplete' in page && page.unionComplete === false));

  const asked = busy || result !== null;
  return (
    <View style={s.wrap} testID="memory-search-screen">
      {/* The headline makes room for the answers. The field stays where it is reached, above the list and the keyboard. */}
      <View style={s.head}>
        <View style={s.column}>
          {asked ? null : <TiltHeading lead="Find that" accent="day" size={54} color={brand.paper} style={s.heading} />}
          <View style={s.searchRow}>
            <Search size={21} color={brand.ink} strokeWidth={2.4} />
            <TextInput
              value={text}
              onChangeText={change}
              onSubmitEditing={() => void run()}
              placeholder="Search your memories"
              placeholderTextColor={brand.secondary}
              style={s.input}
              testID="memory-search-input"
              accessibilityLabel="Search your memories"
              returnKeyType="search"
            />
            <Pressable disabled={busy} onPress={() => void run()} style={({ pressed }) => [album.button, album.small, album.main, busy && album.off, pressed && album.pressed]} testID="memory-search-submit" accessibilityRole="button">
              <Text style={album.buttonText}>Search</Text>
            </Pressable>
          </View>
        </View>
      </View>

      {busy && <View style={s.column}><BookWaiting label="Searching your memories" rows={4} tall={0} testID="memory-search-loading" /></View>}

      {!asked && before ? (
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={[s.column, s.before, { paddingBottom: insets.bottom + 32 }]} showsVerticalScrollIndicator={false}>{before}</ScrollView>
      ) : null}

      {/* §18 / H114. Not "no results": these were removed from search by a
          privacy decision or a deletion, and they are not coming back. A retry
          button here would be a lie. */}
      {!busy && result?.state === 'revoked' && <View style={s.column}><AlbumEmpty icon={ShieldOff} title={result.detail} failed testID="memory-search-revoked" /></View>}

      {!busy && result?.state === 'refused' && <View style={s.column}><AlbumEmpty icon={ShieldOff} title={result.detail} failed testID="memory-search-refused" /></View>}

      {!busy && result?.state === 'unavailable' && (
        <View style={s.column}><AlbumEmpty icon={CloudOff} title="We couldn’t search right now." body={result.detail} failed testID="memory-search-unavailable"
          action={{ label: 'Try again', onPress: () => void run(), testID: 'memory-search-retry' }} /></View>
      )}

      {!busy && page && (
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={[s.column, s.list, { paddingBottom: insets.bottom + 32 }]} testID="memory-search-results">
          <View style={s.about}>
            <Text style={album.title} testID="memory-search-meta">
              {partial ? `${page.hits.length} shown` : `${page.deterministicMatchCount} matched`}
              {page.semanticRerankApplied ? ' · reordered by your words' : ''}
            </Text>
            {page.capabilities?.semanticIndex === 'none' && (
              // H111, said out loud rather than implied away.
              <Text style={album.quiet} testID="memory-search-engine-note">
                Matching is by exact words and filters. There’s no AI reading your memories.
              </Text>
            )}
            {partial && (
              <Text style={album.text} testID="memory-search-partial">Some results or people could not be shown.</Text>
            )}
          </View>
          {page.hits.length === 0 ? (
            !partial && <AlbumEmpty icon={SearchX} title="Nothing matched that search." testID="memory-search-empty" />
          ) : (
            page.hits.map((h) => {
              const top = topDimension(h, page.capabilities?.rankingWeights);
              const place = hitPlace(h);
              return (
                <Pressable accessibilityLabel={[hitTitle(h), place].filter(Boolean).join(", ") || "Open memory"} accessibilityValue={spokenValue(top && (DIMENSION_LABELS[top.name] ?? top.name))} disabled={!onOpenMemory}
                  key={h.memoryId}
                  onPress={() => access.isCurrent() && onOpenMemory?.(h.memoryId)}
                  style={({ pressed }) => [s.row, pressed && album.pressed]}
                  testID={`memory-search-hit-${h.memoryId}`}
                  accessibilityRole="button"
                >
                  <View style={s.rowWords}>
                    <Text style={s.rowTitle}>{hitTitle(h)}</Text>
                    {place && <Text style={s.rowSub}>{place}</Text>}
                    {top && (
                      <Text style={album.quiet} testID={`memory-search-why-${h.memoryId}`}>
                        {DIMENSION_LABELS[top.name] ?? top.name}
                      </Text>
                    )}
                  </View>
                  <ChevronRight size={22} color={brand.secondary} strokeWidth={2.2} />
                </Pressable>
              );
            })
          )}
        </ScrollView>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { flex: 1, backgroundColor: brand.paper },
  column: { width: '100%', maxWidth: BOOK_COLUMN, alignSelf: 'center' },
  head: { backgroundColor: brand.ink, paddingHorizontal: 16, paddingBottom: 18, borderBottomLeftRadius: corner.card, borderBottomRightRadius: corner.card },
  heading: { paddingHorizontal: 8, paddingTop: 10, paddingBottom: 22 },
  searchRow: {
    flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 60, borderRadius: 30, backgroundColor: brand.paper, paddingLeft: 20, paddingRight: 8, marginTop: 4,
  },
  input: { flex: 1, minWidth: 0, minHeight: 44, fontSize: 17, fontWeight: '600', letterSpacing: -0.3, color: brand.ink, paddingVertical: 6, outlineWidth: 0 },
  before: { paddingHorizontal: BOOK_PAD, paddingTop: 20 },
  list: { paddingTop: 24 },
  about: { paddingHorizontal: BOOK_PAD, gap: 6, marginBottom: 10 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: BOOK_PAD, paddingVertical: 13, minHeight: 76 },
  rowWords: { flex: 1, gap: 2 },
  rowTitle: { ...voice.card, color: brand.ink },
  rowSub: { fontSize: 16, lineHeight: 21, fontWeight: '600', letterSpacing: -0.25, color: brand.ink },
});
