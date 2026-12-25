/**
 * Telegraph §6.4 — the content drawer, and object-aware search.
 *
 *   MEDIA | PLACES | PORTAVA | VOICE | GIFS | LINKS | FILES
 *
 *   "The content drawer is a structured index over exchanged content, not a
 *    second storage copy. Object-aware search must respect current
 *    authorization and unsent/deleted state."
 *
 * THE ENTRY POINT USED TO BE DEAD CODE. `app/messages/[id].tsx` carried
 * `{false ? <Pressable … onPress={() => Alert.alert('Thread info', '… coming
 * soon.')}> : null}` — the affordance existed behind a literal `false`, with
 * no route and no service behind it. This sheet is what goes there.
 *
 * INDEX, NOT COPY: every row rendered here is a `messages.id` the thread
 * already has, fetched from `GET /threads/:id/drawer`, which stores nothing.
 * The server says so in its own response (`indexOnly: true`) and this sheet
 * shows the count it was given rather than keeping its own.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { space, radius, type as t } from '../../../theme/tokens.ts';
import { useTelegraphPalette, type TelegraphPalette } from '../theme/telegraphTheme.ts'; import { KeyboardSafeScrollView } from '../../../components/ui/KeyboardSafeView.tsx';
import {
  DRAWER_TABS,
  fetchDrawer,
  searchThread,
  type DrawerItem,
  type DrawerResponse,
  type DrawerTab,
  type SearchResult,
} from '../kinds/kindsApi.ts'; import { codeText, tr } from '../../../i18n/index.ts'; import { commaList } from '../../../lib/inLine.ts';

export interface ContentDrawerSheetProps {
  visible: boolean;
  threadId: string;
  onClose: () => void;
  onOpenMessage?: (messageId: string) => void;
  /** Test seam: skip the fetch and render this. */
  initialDrawer?: DrawerResponse | null; /** §21 "Ask this conversation" (WP-08 / TEL-F16): a row under the search box hands off to the caller, which closes this sheet and opens the ask sheet — stacked Modals are unreliable on iOS. */ onAsk?: () => void;
}

export function ContentDrawerSheet({
  visible,
  threadId,
  onClose,
  onOpenMessage,
  initialDrawer = null, onAsk,
}: ContentDrawerSheetProps) {
  const palette = useTelegraphPalette();
  const styles = useMemo(() => makeStyles(palette), [palette]);

  const [tab, setTab] = useState<DrawerTab | null>(null);
  const [drawer, setDrawer] = useState<DrawerResponse | null>(initialDrawer);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SearchResult[] | null>(null);
  const [searching, setSearching] = useState(false);

  const latestLoad = useRef(0);
  const latestSearch = useRef(0);
  const [searchFailed, setSearchFailed] = useState(false);
  const resetSearch = () => {
    latestSearch.current++;
    setSearchFailed(false);
    setSearching(false);
    setResults(null);
  };

  const load = useCallback(
    async (nextTab: DrawerTab | null) => {
      const request = ++latestLoad.current;
      setLoading(true);
      setDrawer(null);
      const r = await fetchDrawer(threadId, nextTab);
      if (request !== latestLoad.current) return;
      if (r.ok && r.data?.threadId === threadId && r.data.tab === nextTab) {
        setDrawer(r.data);
        setFailed(false);
      } else {
        // "We could not read it" is not "there is nothing here".
        setFailed(true);
      }
      setLoading(false);
    },
    [threadId],
  );

  useEffect(() => {
    resetSearch();
    if (visible && initialDrawer === null) void load(tab);
    return () => {
      latestLoad.current++;
      latestSearch.current++;
    };
  }, [visible, tab, load, initialDrawer]);

  const runSearch = useCallback(async () => {
    const q = query.trim();
    if (q.length < 2) {
      setResults(null);
      return;
    }
    resetSearch();
    const request = latestSearch.current;
    setSearching(true);
    const r = await searchThread(threadId, q, tab);
    if (request !== latestSearch.current) return;
    if (r.ok && r.data?.threadId === threadId && r.data.query === q && r.data.tab === tab && Array.isArray(r.data.results)) {
      setResults(r.data.results);
    } else {
      setSearchFailed(true);
    }
    setSearching(false);
  }, [query, tab, threadId]);

  const counts = drawer?.counts ?? null;

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose} transparent>
      <KeyboardSafeScrollView style={styles.backdrop}>
        <View style={styles.sheet} testID="telegraph-content-drawer">
          <View style={styles.headerRow}>
            <Text style={styles.heading}>{tr('telegraph.sharedInThisConversation')}</Text>
            <Pressable accessibilityRole="button" accessibilityLabel={tr('common.close')} onPress={onClose} hitSlop={8}>
              <Text style={styles.close}>{tr('common.done')}</Text>
            </Pressable>
          </View>

          <TextInput
            value={query}
            onChangeText={value => { resetSearch(); setQuery(value); }}
            onSubmitEditing={runSearch}
            placeholder={tr('telegraph.searchThisConversation')}
            placeholderTextColor={palette.mute}
            style={styles.search}
            accessibilityLabel={tr('telegraph.searchThisConversation')}
            testID="telegraph-drawer-search-input"
            returnKeyType="search"
          />
          {onAsk ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={tr('telegraph.askConversationQuestion')}
              onPress={onAsk}
              testID="telegraph-drawer-ask"
              hitSlop={4}
            >
              <Text style={styles.close}>{tr('telegraph.askConversationQuestion2')}</Text>
            </Pressable>
          ) : null}

          <View style={styles.tabRow}>
            <TabChip
              id="ALL" label={tr('telegraph.all')}
              active={tab === null}
              count={null}
              onPress={() => { setTab(null); resetSearch(); }}
              styles={styles}
            />
            {DRAWER_TABS.map((name) => (
              <TabChip
                key={name}
                id={name} label={TAB_WORDS[name]}
                active={tab === name}
                count={counts ? counts[name] : null}
                onPress={() => { setTab(name); resetSearch(); }}
                styles={styles}
              />
            ))}
          </View>

          {loading || searching ? (
            <View style={styles.center} accessibilityLabel={tr('telegraph.loadingSharedContent')}>
              <ActivityIndicator size="small" color={palette.operational} />
            </View>
          ) : null}

          {searchFailed || (failed && !loading && !searching && results === null) ? (
            <View><Text style={styles.empty} testID="telegraph-drawer-failed">
              {tr('telegraph.weCouldNotReadConversationsContentTry')}
            </Text><Pressable accessibilityRole="button" onPress={() => { if (searchFailed) void runSearch(); if (failed) void load(tab); }} hitSlop={8}><Text style={[styles.close, { textAlign: 'center' }]}>{tr('common.tryAgain')}</Text></Pressable></View>
          ) : null}

          {!searchFailed && !searching && results !== null ? (
            <FlatList keyboardShouldPersistTaps="handled"
              testID="telegraph-drawer-results"
              data={results}
              keyExtractor={(r) => r.id}
              ListEmptyComponent={<Text style={styles.empty}>{tr('telegraph.noMatches')}</Text>}
              renderItem={({ item }) => (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={tr('telegraph.openMessage', { snippet: item.snippet })}
                  onPress={() => onOpenMessage?.(item.id)}
                  style={styles.row}
                >
                  <Text style={styles.rowTab}>{item.tab ? TAB_WORDS[item.tab] ?? item.tab : tr('telegraph.text')}</Text>
                  <Text style={styles.rowTitle} numberOfLines={2}>{item.snippet}</Text>
                </Pressable>
              )}
            />
          ) : null}

          {!failed && !searchFailed && !searching && results === null ? (
            <FlatList keyboardShouldPersistTaps="handled"
              testID="telegraph-drawer-items"
              data={drawer?.items ?? []}
              keyExtractor={(i: DrawerItem) => i.id}
              ListEmptyComponent={
                <Text style={styles.empty}>
                  {drawer ? tr('telegraph.nothingSharedHereYet') : ''}
                </Text>
              }
              renderItem={({ item }) => (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={tr('telegraph.objectNamed', { type: TAB_WORDS[item.tab] ?? item.tab, title: item.title ?? tr('telegraph.item') })}
                  onPress={() => onOpenMessage?.(item.id)}
                  style={styles.row}
                >
                  <Text style={styles.rowTab}>{TAB_WORDS[item.tab] ?? item.tab}</Text>
                  <Text style={styles.rowTitle} numberOfLines={2}>
                    {item.links.length > 0 ? item.links[0] : (item.title ?? codeText(item.msgType))}
                  </Text>
                </Pressable>
              )}
            />
          ) : null}

          {drawer?.truncated ? (
            <Text style={styles.empty} testID="telegraph-drawer-truncated">
              {tr('telegraph.showingMostRecentMessages', { count: drawer.scanned })}
            </Text>
          ) : null}
        </View>
      </KeyboardSafeScrollView>
    </Modal>
  );
}

function TabChip({
  id, label,
  active,
  count,
  onPress,
  styles,
}: {
  id: DrawerTab | 'ALL'; label: string;
  active: boolean;
  count: number | null;
  onPress: () => void;
  styles: ReturnType<typeof makeStyles>;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      accessibilityLabel={count === null ? label : commaList([label, String(count)])}
      onPress={onPress}
      style={[styles.chip, active ? styles.chipActive : null]}
      testID={`telegraph-drawer-tab-${id}`}
    >
      <Text style={[styles.chipText, active ? styles.chipTextActive : null]}>
        {count === null ? label : `${label} ${count}`}
      </Text>
    </Pressable>
  );
}

function makeStyles(p: TelegraphPalette) {
  return StyleSheet.create({
    backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.35)', justifyContent: 'flex-end' },
    sheet: {
      backgroundColor: p.surface,
      borderTopLeftRadius: radius.lg,
      borderTopRightRadius: radius.lg,
      paddingHorizontal: space.lg,
      paddingTop: space.lg,
      paddingBottom: space.xl,
      maxHeight: '80%',
      gap: space.sm,
    },
    headerRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
    heading: { ...t.body, color: p.recvText, fontWeight: '800' },
    close: { ...t.small, color: p.operational, fontWeight: '700' },
    search: {
      backgroundColor: p.surfaceRaised,
      borderWidth: 1,
      borderColor: p.hairline,
      borderRadius: radius.md,
      paddingHorizontal: space.md,
      paddingVertical: 8,
      color: p.recvText,
    },
    tabRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
    chip: {
      paddingHorizontal: space.md,
      paddingVertical: 5,
      borderRadius: radius.pill,
      backgroundColor: p.chipFill,
    },
    chipActive: { backgroundColor: p.operational },
    chipText: { ...t.small, color: p.mute },
    chipTextActive: { color: p.operationalOn, fontWeight: '700' },
    center: { paddingVertical: space.lg, alignItems: 'center' },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: space.sm,
      paddingVertical: space.sm,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: p.hairline,
    },
    rowTab: { ...t.small, color: p.mute, width: 72 },
    rowTitle: { ...t.small, color: p.recvText, flexShrink: 1 },
    empty: { ...t.small, color: p.mute, paddingVertical: space.md },
  });
}

export default ContentDrawerSheet;

/** The tabs in words: the code of a tab is what the server is asked for. */
const TAB_WORDS: Record<DrawerTab, string> = {
  MEDIA: tr('telegraph.tabMedia'), PLACES: tr('telegraph.tabPlaces'), PORTAVA: tr('telegraph.tabPortava'), VOICE: tr('telegraph.tabVoice'),
  GIFS: tr('telegraph.tabGifs'), LINKS: tr('telegraph.tabLinks'), FILES: tr('telegraph.tabFiles'),
};
