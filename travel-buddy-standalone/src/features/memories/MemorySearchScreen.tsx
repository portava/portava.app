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
  View, Text, Pressable, TextInput, ScrollView,
  StyleSheet, ActivityIndicator,
} from 'react-native';
import { Search, AlertTriangle } from 'lucide-react-native';
import { color, space, radius, type as t } from '../../theme/tokens.ts';
import {
  searchMemories as searchMemoriesApi,
  hitTitle, hitPlace, topDimension,
  type MemorySearchResult, type MemorySearchIntent, type MemorySearchPage,
} from './memorySearchApi.ts'; import { codeText, tr } from '../../i18n/index.ts';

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
}

const DIMENSION_LABELS: Record<string, string> = {
  semantic_relevance: tr('memories.matchesYourWords'),
  temporal_relevance: tr('memories.closeInTime'),
  spatial_relevance: tr('memories.nearThatPlace'),
  person_relevance: tr('memories.thePeopleInIt'),
  explicit_significance: tr('memories.youMarkedIt'),
  confidence: tr('memories.wellRecorded'),
  privacy_eligibility: tr('memories.shareable'),
};

export function MemorySearchScreen(props: Props) {
  return <Query key={JSON.stringify(props.intent ?? { kind: 'mine' })} {...props} />;
}

function Query({ access, intent = { kind: 'mine' }, search = searchMemoriesApi, onOpenMemory }: Props) {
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
      if (current()) setResult({ state: 'unavailable', detail: tr('memories.couldNotSearchRightNow') });
    } finally {
      if (current()) setBusy(false);
      if (active.current === controller) active.current = null;
    }
  }, [access, search, intent, text]);

  const page: MemorySearchPage | null = result?.state === 'ok' ? result.page : null;
  const partial = page && (page.peopleComplete === false || (page.audienceWithheldCount ?? 0) > 0
    || ('unionComplete' in page && page.unionComplete === false));

  return (
    <View style={s.wrap} testID="memory-search-screen">
      <View style={s.searchRow}>
        <Search size={16} color={color.mute} />
        <TextInput
          value={text}
          onChangeText={change}
          onSubmitEditing={() => void run()}
          placeholder={tr('memories.searchYourMemories')}
          placeholderTextColor={color.faint}
          style={s.input}
          testID="memory-search-input"
          accessibilityLabel={tr('memories.searchYourMemories')}
          returnKeyType="search"
        />
        <Pressable disabled={busy} onPress={() => void run()} style={s.go} testID="memory-search-submit" accessibilityRole="button">
          <Text style={s.goText}>{tr('common.search')}</Text>
        </Pressable>
      </View>

      {busy && <View style={s.pad} testID="memory-search-loading"><ActivityIndicator size="small" color={color.signal} /></View>}

      {!busy && result?.state === 'revoked' && (
        // §18 / H114. Not "no results" — these were removed from search by a
        // privacy decision or a deletion, and they are not coming back. A retry
        // button here would be a lie.
        <View style={s.notice} testID="memory-search-revoked">
          <AlertTriangle size={14} color={color.mute} />
          <Text style={s.noticeText}>{result.detail}</Text>
        </View>
      )}

      {!busy && result?.state === 'refused' && (
        <View style={s.notice} testID="memory-search-refused">
          <AlertTriangle size={14} color={color.mute} />
          <Text style={s.noticeText}>{result.detail}</Text>
        </View>
      )}

      {!busy && result?.state === 'unavailable' && (
        <View style={s.notice} testID="memory-search-unavailable">
          <AlertTriangle size={14} color={color.mute} />
          <Text style={s.noticeText}>{tr('memories.weCouldntSearchRightNow', { detail: result.detail })}</Text>
          <Pressable onPress={() => void run()} style={s.retry} accessibilityRole="button" testID="memory-search-retry">
            <Text style={s.retryText}>{tr('common.tryAgain')}</Text>
          </Pressable>
        </View>
      )}

      {!busy && page && (
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={s.list} testID="memory-search-results">
          <Text style={s.meta} testID="memory-search-meta">
            {partial ? tr('memories.shown', { count: page.hits.length }) : tr('memories.matched', { count: page.deterministicMatchCount })}
            {page.semanticRerankApplied ? ` · ${tr('memories.reorderedByYourWords')}` : ''}
          </Text>
          {page.capabilities?.semanticIndex === 'none' && (
            // H111, said out loud rather than implied away.
            <Text style={s.metaFaint} testID="memory-search-engine-note">
              {tr('memories.matchingExactWordsFiltersTheresNoAi')}
            </Text>
          )}

          {partial && (
            <Text style={s.noticeText} testID="memory-search-partial">{tr('memories.someResultsPeopleCouldNotShown')}</Text>
          )}
          {page.hits.length === 0 ? (
            !partial && <Text style={s.empty} testID="memory-search-empty">{tr('memories.nothingMatchedThatSearch')}</Text>
          ) : (
            page.hits.map((h) => {
              const top = topDimension(h, page.capabilities?.rankingWeights);
              const place = hitPlace(h);
              return (
                <Pressable accessibilityLabel={[hitTitle(h), place].filter(Boolean).join(", ") || tr('memories.openMemory2')} disabled={!onOpenMemory}
                  key={h.memoryId}
                  onPress={() => access.isCurrent() && onOpenMemory?.(h.memoryId)}
                  style={s.row}
                  testID={`memory-search-hit-${h.memoryId}`}
                  accessibilityRole="button"
                >
                  <Text style={s.rowTitle}>{hitTitle(h)}</Text>
                  {place && <Text style={s.rowSub}>{place}</Text>}
                  {top && (
                    <Text style={s.rowWhy} testID={`memory-search-why-${h.memoryId}`}>
                      {DIMENSION_LABELS[top.name] ?? codeText(top.name)}
                    </Text>
                  )}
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
  wrap: { flex: 1, backgroundColor: color.paper },
  searchRow: {
    flexDirection: 'row', alignItems: 'center', gap: space.sm,
    paddingHorizontal: space.lg, paddingVertical: space.md,
  },
  input: { flex: 1, minWidth: 0, ...t.body, lineHeight: undefined, minHeight: 30, color: color.ink, paddingVertical: space.xs },
  go: { paddingHorizontal: space.md, paddingVertical: space.xs, borderRadius: radius.pill, backgroundColor: color.signal },
  goText: { ...t.bodyStrong, color: color.paper, fontSize: 13 },
  pad: { padding: space.xl, alignItems: 'center' },
  notice: {
    flexDirection: 'row', alignItems: 'center', gap: space.sm, flexWrap: 'wrap',
    marginHorizontal: space.lg, padding: space.md,
    borderRadius: radius.md, borderWidth: 1, borderColor: color.haze,
  },
  noticeText: { ...t.small, color: color.mute, flexShrink: 1 },
  retry: { paddingHorizontal: space.md, paddingVertical: space.xs, borderRadius: radius.pill, borderWidth: 1, borderColor: color.haze },
  retryText: { ...t.bodyStrong, color: color.ink, fontSize: 12 },
  list: { paddingHorizontal: space.lg, paddingBottom: space.xl, gap: space.sm },
  meta: { ...t.small, color: color.mute },
  metaFaint: { ...t.small, color: color.faint, fontSize: 11, marginBottom: space.xs },
  empty: { ...t.body, color: color.mute, paddingVertical: space.lg },
  row: { paddingVertical: space.sm, gap: 2 },
  rowTitle: { ...t.bodyStrong, color: color.ink, fontSize: 15 },
  rowSub: { ...t.small, color: color.mute, fontSize: 12 },
  rowWhy: { ...t.small, color: color.faint, fontSize: 11 },
});
