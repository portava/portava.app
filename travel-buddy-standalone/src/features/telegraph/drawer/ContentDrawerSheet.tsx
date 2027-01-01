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
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Modal } from '../../../components/ui/Modal.tsx';
import { ChevronRight, FileText, Images, Link2, MapPin, MessageCircle, MessageCircleQuestion, Mic, Search, Smile, Ticket, type LucideIcon } from 'lucide-react-native';
import { useTelegraphPalette, useTelegraphStyles, type TelegraphPalette } from '../theme/telegraphTheme.ts'; import { fieldRing, makeSheetLook, ownRing, pressedLook, say } from '../ui/look.ts'; import { KeyboardSafeScrollView } from '../../../components/ui/KeyboardSafeView.tsx';
import {
  DRAWER_TABS,
  fetchDrawer,
  searchThread,
  type DrawerItem,
  type DrawerResponse,
  type DrawerTab,
  type SearchResult,
} from '../kinds/kindsApi.ts'; import { spokenValue } from '../../../lib/spokenValue.ts';

export interface ContentDrawerSheetProps {
  visible: boolean;
  threadId: string;
  onClose: () => void;
  onOpenMessage?: (messageId: string) => void;
  /** Test seam: skip the fetch and render this. */
  initialDrawer?: DrawerResponse | null; /** §21 "Ask this conversation" (WP-08 / TEL-F16): a row under the search box hands off to the caller, which closes this sheet and opens the ask sheet — stacked Modals are unreliable on iOS. */ onAsk?: () => void;
}

// A successful HTTP status does not guarantee usable message links.
// Keep a damaged page retryable, without presenting it as an empty index.
function validRows<T extends DrawerItem | SearchResult>(
  rows: T[], tab: DrawerTab | null, validContent: (row: T) => boolean,
): boolean {
  if (!Array.isArray(rows)) return false;
  const ids = new Set<string>();
  for (const row of rows) {
    if (typeof row?.id !== 'string' || !row.id.trim() || ids.has(row.id)) return false;
    if (tab !== null && row.tab !== tab) return false;
    if (row.tab !== null && !DRAWER_TABS.includes(row.tab)) return false;
    if (!validContent(row)) return false;
    ids.add(row.id);
  }
  return true;
}

function validItem(row: DrawerItem) {
  return row.tab !== null && typeof row.msgType === 'string'
    && (row.title === null || typeof row.title === 'string')
    && Array.isArray(row.links) && row.links.every(link => typeof link === 'string');
}

function displayCount(count: number | undefined): number | null {
  return typeof count === 'number' && Number.isSafeInteger(count) && count >= 0 ? count : null;
}

/** One mark per section, before what was shared. */
const TAB_ICON: Readonly<Record<DrawerTab, LucideIcon>> = { MEDIA: Images, PLACES: MapPin, PORTAVA: Ticket, VOICE: Mic, GIFS: Smile, LINKS: Link2, FILES: FileText };

/** PORTAVA is the section's name in the API; people read the name of the app. */
const tabName = (name: string) => (name === 'PORTAVA' ? 'RUMAZI' : name);
/** The same name as it stands on the page: "Media", "GIFs". */
const tabWord = (name: string) => (name === 'GIFS' ? 'GIFs' : tabName(name).charAt(0) + tabName(name).slice(1).toLowerCase());

export function ContentDrawerSheet({
  visible,
  threadId,
  onClose,
  onOpenMessage,
  initialDrawer = null, onAsk,
}: ContentDrawerSheetProps) {
  const palette = useTelegraphPalette();
  const styles = useTelegraphStyles(makeStyles);

  const [tab, setTab] = useState<DrawerTab | null>(null);
  const [drawer, setDrawer] = useState<DrawerResponse | null>(initialDrawer);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useState('');
  const [typing, setTyping] = useState(false);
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
      if (r.ok && r.data?.threadId === threadId && r.data.tab === nextTab
          && validRows(r.data.items, nextTab, validItem)
          && (!r.data.truncated || displayCount(r.data.scanned) !== null)) {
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
    if (r.ok && r.data?.threadId === threadId && r.data.query === q && r.data.tab === tab
        && validRows(r.data.results, tab, row => typeof row.snippet === 'string')) {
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
          <View style={styles.handle} />
          <View style={styles.headerRow}>
            <Text style={styles.heading} accessibilityRole="header">Shared in this conversation</Text>
            <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={onClose} hitSlop={8} style={({ pressed }) => [styles.done, pressed && pressedLook]}>
              <Text style={styles.close}>Done</Text>
            </Pressable>
          </View>

          <View style={[styles.searchBox, fieldRing(palette, typing)]}><Search size={20} strokeWidth={2.2} color={palette.mute} /><TextInput
            value={query}
            onChangeText={value => { resetSearch(); setQuery(value); }}
            onSubmitEditing={runSearch}
            onFocus={() => setTyping(true)} onBlur={() => setTyping(false)}
            placeholder="Search this conversation"
            placeholderTextColor={palette.mute}
            style={styles.search}
            accessibilityLabel="Search this conversation"
            testID="telegraph-drawer-search-input"
            returnKeyType="search"
          /></View>
          {onAsk ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Ask this conversation a question"
              onPress={onAsk}
              testID="telegraph-drawer-ask"
              hitSlop={4}
              style={({ pressed }) => [styles.ask, pressed && pressedLook]}
            >
              <MessageCircleQuestion size={21} strokeWidth={2.1} color={palette.recvText} />
              <Text style={styles.askText}>Ask this conversation a question</Text>
              <ChevronRight size={20} strokeWidth={2.2} color={palette.mute} />
            </Pressable>
          ) : null}

          <View style={styles.tabRow}>
            <TabChip
              label="ALL"
              active={tab === null}
              count={null}
              onPress={() => { setTab(null); resetSearch(); }}
              styles={styles}
            />
            {DRAWER_TABS.map((name) => (
              <TabChip
                key={name}
                label={name}
                active={tab === name}
                count={displayCount(counts?.[name])}
                onPress={() => { setTab(name); resetSearch(); }}
                styles={styles}
              />
            ))}
          </View>

          {searching || (loading && results === null && !searchFailed) ? (
            <View style={styles.center} accessible accessibilityState={{ busy: true }} accessibilityLabel="Loading shared content">
              <ActivityIndicator size="small" color={palette.mute} />
            </View>
          ) : null}

          {searchFailed || (failed && !loading && !searching && results === null) ? (
            <View><Text style={styles.empty} testID="telegraph-drawer-failed">
              We could not read this conversation’s content. Try again.
            </Text><Pressable accessibilityRole="button" onPress={() => { if (searchFailed) void runSearch(); if (failed) void load(tab); }} hitSlop={8} style={({ pressed }) => [styles.done, { alignSelf: 'flex-start' }, pressed && pressedLook]}><Text style={styles.close}>Try again</Text></Pressable></View>
          ) : null}

          {!searchFailed && !searching && results !== null ? (
            <FlatList keyboardShouldPersistTaps="handled"
              testID="telegraph-drawer-results"
              data={results}
              keyExtractor={(r) => r.id}
              ListEmptyComponent={<Text style={styles.empty}>No matches</Text>}
              renderItem={({ item }) => (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Open message: ${item.snippet}`} accessibilityValue={{ text: item.tab ? tabWord(item.tab) : 'Text' }}
                  onPress={() => onOpenMessage?.(item.id)}
                  style={({ pressed }) => [styles.row, pressed && pressedLook]}
                >
                  <RowMark tab={item.tab} color={palette.recvText} />
                  <View style={styles.rowText}>
                    <Text style={styles.rowTitle} numberOfLines={2}>{item.snippet}</Text>
                    <Text style={styles.rowTab}>{item.tab ? tabWord(item.tab) : 'Text'}</Text>
                  </View>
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
                  {drawer ? 'Nothing shared here yet' : ''}
                </Text>
              }
              renderItem={({ item }) => (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`${item.tab ? tabWord(item.tab) : 'Shared'}: ${item.title ?? 'item'}`} accessibilityValue={spokenValue(item.links[0] ?? (!item.title && kindWords(item.msgType)))}
                  onPress={() => onOpenMessage?.(item.id)}
                  style={({ pressed }) => [styles.row, pressed && pressedLook]}
                >
                  <RowMark tab={item.tab} color={palette.recvText} />
                  <View style={styles.rowText}>
                    <Text style={styles.rowTitle} numberOfLines={2}>
                      {item.links.length > 0 ? item.links[0] : (item.title ?? kindWords(item.msgType))}
                    </Text>
                    {item.tab ? <Text style={styles.rowTab}>{tabWord(item.tab)}</Text> : null}
                  </View>
                </Pressable>
              )}
            />
          ) : null}

          {drawer?.truncated ? (
            <Text style={styles.empty} testID="telegraph-drawer-truncated">
              Showing the most recent {drawer.scanned} messages
            </Text>
          ) : null}
        </View>
      </KeyboardSafeScrollView>
    </Modal>
  );
}

/** What an item is when nobody gave it a name. The code of its kind is not for people to read. */
const KIND_WORDS: Record<string, string> = {
  image: 'Photo', video: 'Video', media: 'Photo or video', media_album: 'Album', voice: 'Voice message', gif: 'GIF', location: 'Location',
  meetup_card: 'Meetup', discovery_card: 'Discovery card', portava_object: 'Shared item', system: 'Notice', text: 'Message',
};
const kindWords = (kind: string) => KIND_WORDS[kind] ?? kind.replace(/_/g, ' ');

function RowMark({ tab, color }: { tab: DrawerTab | null; color: string }) {
  const Icon = tab ? TAB_ICON[tab] : MessageCircle;
  return <Icon size={22} strokeWidth={2} color={color} />;
}

function TabChip({
  label: name,
  active,
  count,
  onPress,
  styles,
}: {
  label: string;
  active: boolean;
  count: number | null;
  onPress: () => void;
  styles: ReturnType<typeof makeStyles>;
}) {
  const label = tabName(name), word = name === 'GIFS' ? 'GIFs' : label.slice(0, 1) + label.slice(1).toLowerCase();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      accessibilityLabel={count === null ? label : `${label}, ${count}`}
      onPress={onPress}
      style={({ pressed }) => [styles.chip, active ? styles.chipActive : null, pressed && pressedLook]}
      testID={`telegraph-drawer-tab-${name}`}
    >
      <Text style={[styles.chipText, active ? styles.chipTextActive : null]}>
        {count === null ? word : `${word} ${count}`}
      </Text>
    </Pressable>
  );
}

const makeStyles = (p: TelegraphPalette) => {
  const look = makeSheetLook(p);
  return StyleSheet.create({
    backdrop: { flex: 1, backgroundColor: look.overlay.backgroundColor, justifyContent: 'flex-end' },
    sheet: { ...look.sheet, paddingBottom: 24, gap: 12 },
    handle: { ...look.handle, marginBottom: 2 },
    headerRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
    heading: { ...say.sheet, fontSize: 23, lineHeight: 27, color: p.recvText, flex: 1 },
    done: { minHeight: 44, borderRadius: 22, paddingHorizontal: 18, justifyContent: 'center', backgroundColor: p.soft },
    close: { ...say.button, color: p.recvText },
    searchBox: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 50, borderRadius: 25, backgroundColor: p.soft, paddingHorizontal: 18 },
    search: { ...say.words, ...ownRing, lineHeight: undefined, flex: 1, minWidth: 0, minHeight: 50, color: p.recvText, paddingVertical: 0 },
    ask: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 4 },
    askText: { ...say.label, color: p.recvText, flex: 1 },
    tabRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    chip: { minHeight: 40, justifyContent: 'center', paddingHorizontal: 15, borderRadius: 20, backgroundColor: p.soft },
    chipActive: { backgroundColor: p.main },
    chipText: { ...say.button, fontSize: 14, color: p.recvText },
    chipTextActive: { color: p.mainOn },
    center: { paddingVertical: 24, alignItems: 'center' },
    row: { minHeight: 58, flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 4, paddingVertical: 9 },
    rowText: { flex: 1, minWidth: 0 },
    rowTab: { ...say.small, color: p.mute, marginTop: 2 },
    rowTitle: { ...say.label, color: p.recvText },
    empty: { ...say.body, color: p.mute, paddingVertical: 14 },
  });
};

export default ContentDrawerSheet;
