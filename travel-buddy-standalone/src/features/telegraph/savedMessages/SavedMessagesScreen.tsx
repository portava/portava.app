/**
 * Telegraph — Saved messages (WP-08 / TEL-F08).
 *
 * The READ half of "Save message". `saved_messages` had a writer on both chat
 * screens and a reader route (`GET /api/me/saved-messages`) that nothing
 * called, so a save went into a hole the person could never look into.
 *
 * WHAT IS SHOWN IS RE-AUTHORIZED, NOT REMEMBERED
 * ==============================================
 * The server applies, at read time, the same rules as reading the thread:
 * active membership, not deleted/unsent, and the §14.3 window. A save in a
 * conversation the person has since left, or of a message the sender unsent,
 * is withheld — the list is what they may see NOW, not what they once kept.
 * This screen adds no rule of its own and caches nothing.
 *
 * HONEST STATES (DV-83)
 * =====================
 *   loading — a spinner;
 *   error   — the reason and Try again. `getSavedMessages` reports every
 *             failure (including an unconfigured build) as `ok: false`, so a
 *             failed read can never render as "no saved messages";
 *   empty   — the read succeeded and returned nothing;
 *   list    — newest save first; it says so when some saves could not be checked. Remove calls DELETE /api/me/saved-messages/:id,
 *             which is idempotent (`not_saved` is success) and never
 *             re-authorized, so a save you can no longer read can still be
 *             removed. A failed remove keeps the row and says so.
 */
import React, { useCallback, useState } from 'react'; import { showAlert } from '../../../lib/showAlert.ts';
import { View, Text, FlatList, Pressable, StyleSheet, ActivityIndicator } from 'react-native';
import { router, useFocusEffect } from 'expo-router'; import { returnToPreviousScreen } from '../../../components/ui/RouteBackButton.tsx';
import { Bookmark } from 'lucide-react-native';
import { AppHeader } from '../../../components/ui/AppHeader.tsx'; import { EmptyState } from '../../../components/ui/EmptyState.tsx';
import { NavBarFiller, useNavBarScrollHandler } from '../../../hooks/useNavBarCollapse.ts';
import { brand, corner } from '../../../theme/brand.ts'; import { pressedLook, say } from '../ui/look.ts';
import { getSavedMessages, unsaveSavedMessage, type SavedMessageItem } from '../../../services/messaging.ts'; import { SIGN_IN_UNCHECKED, signInUncheckedCopy } from '../../../services/signInMissing.ts'; import { errorCopy, UNCONFIRMED_CHANGE } from '../../../lib/errorCopy.ts'; import { dayOnly } from '../../../lib/dateTime/dayTime.ts';

type Phase = 'loading' | 'error' | 'ready';

/** What the row says instead of the text, when there is no plain text to show. */
export function savedPreview(item: SavedMessageItem): string {
  if (item.body && item.body.trim()) {
    const b = item.body.trim();
    // Structured envelopes (voice, places, plans) are JSON in `body`; never
    // print the raw envelope — it can carry a private storage key.
    if (b.startsWith('{') && b.includes('"kind"')) return 'Shared item';
    return b;
  }
  if (item.mediaType?.startsWith('image')) return 'Photo';
  if (item.mediaType?.startsWith('video')) return 'Video';
  if (item.mediaType?.startsWith('audio')) return 'Voice message';
  if (item.body === null && !item.mediaUrl) return 'Encrypted message: open the conversation to read it';
  return 'Message';
}

export function savedErrorCopy(code: string | undefined): string {
  if (code === 'network_unreachable') return 'You appear to be offline. Your saved messages were not loaded.';
  if (code === 'unauthenticated') return 'Please sign in again to see your saved messages.'; if (code === SIGN_IN_UNCHECKED) return signInUncheckedCopy('loaded');
  return 'We could not load your saved messages right now.';
}

export function SavedMessagesScreen() {
  const [phase, setPhase] = useState<Phase>('loading');
  const [items, setItems] = useState<SavedMessageItem[]>([]);
  const [error, setError] = useState<string | null>(null); const [incomplete, setIncomplete] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  const navBarScrollHandler = useNavBarScrollHandler();

  const load = useCallback(async () => {
    setPhase('loading');
    setError(null);
    const r = await getSavedMessages();
    if (r.ok && r.data) {
      setItems(r.data.saved); setIncomplete(!!r.data.incomplete);
      setPhase('ready');
    } else {
      setItems([]);
      setError(savedErrorCopy(r.code));
      setPhase('error');
    }
  }, []);

  useFocusEffect(useCallback(() => { void load(); }, [load]));

  const remove = useCallback(async (item: SavedMessageItem) => {
    setRemoving(item.messageId);
    const r = await unsaveSavedMessage(item.messageId);
    setRemoving(null);
    if (r.ok) setItems((prev) => prev.filter((m) => m.messageId !== item.messageId));
    else showAlert('Not removed', errorCopy(r.message, 'We could not remove that saved message. It is still saved.', UNCONFIRMED_CHANGE));
  }, []);

  return (
    <View style={{ flex: 1, backgroundColor: brand.paper }}>
      <View style={s.column}><AppHeader variant="detail" title="Saved messages" onBack={() => returnToPreviousScreen('/(tabs)/messages')} /></View>

      {phase === 'loading' ? (
        <View style={[s.center, s.waiting]} testID="saved-messages-loading">
          <ActivityIndicator color={brand.ink} />
        </View>
      ) : phase === 'error' ? (
        <View style={[s.center, s.problem]} testID="saved-messages-error">
          <Text style={s.message}>{error}</Text>
          <Pressable style={({ pressed }) => [s.btn, pressed && pressedLook]} onPress={() => { void load(); }} accessibilityRole="button" testID="saved-messages-retry">
            <Text style={s.btnText}>Try again</Text>
          </Pressable>
        </View>
      ) : items.length === 0 && !incomplete ? (
        <View style={s.column} testID="saved-messages-empty">
          <View style={s.atTheEdge}><EmptyState icon={Bookmark} title="No saved messages" description="Long-press a message and choose Save message. Only you can see what you save." /></View>
        </View>
      ) : (
        <FlatList
          data={items}
          keyExtractor={(m) => m.messageId}
          contentContainerStyle={s.list}
          onScroll={navBarScrollHandler}
          scrollEventThrottle={16}
          ListFooterComponent={<NavBarFiller />} ListHeaderComponent={incomplete ? <Text style={s.note} testID="saved-messages-incomplete">Some saved messages could not be loaded. They are still saved.</Text> : null}
          testID="saved-messages-list"
          renderItem={({ item }) => (
            <View style={s.row}>
              <Pressable
                style={({ pressed }) => [s.info, pressed && pressedLook]}
                onPress={() => router.push(`/messages/${encodeURIComponent(item.threadId)}?messageId=${encodeURIComponent(item.messageId)}` as never)}
                accessibilityRole="button"
                accessibilityLabel="Open saved message in conversation" accessibilityValue={{ text: `${savedPreview(item)}, Saved ${dayOnly(item.savedAt)}` }}
                testID={`saved-message-${item.messageId}`}
              >
                <Text style={s.body} numberOfLines={4}>{savedPreview(item)}</Text>
                <View style={s.foot}><Bookmark size={14} strokeWidth={2.3} color={brand.secondary} /><Text style={s.meta}>Saved {dayOnly(item.savedAt)}</Text></View>
              </Pressable>
              <Pressable
                style={({ pressed }) => [s.removeBtn, pressed && pressedLook]}
                onPress={() => { void remove(item); }}
                disabled={removing === item.messageId}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel="Remove from saved" accessibilityState={{ busy: removing === item.messageId }}
                testID={`saved-message-remove-${item.messageId}`}
              >
                {removing === item.messageId
                  ? <ActivityIndicator size="small" color={brand.ink} />
                  : <Text style={s.removeText}>Remove</Text>}
              </Pressable>
            </View>
          )}
        />
      )}
    </View>
  );
}

const s = StyleSheet.create({
  column: { width: '100%', maxWidth: 640, alignSelf: 'center' },
  atTheEdge: { width: '100%', maxWidth: 480 }, // on a wide window it begins where the title begins
  center: { flex: 1, width: '100%', maxWidth: 640, alignSelf: 'center', alignItems: 'flex-start', justifyContent: 'center', gap: 18, paddingHorizontal: 20 },
  waiting: { alignItems: 'center' },
  problem: { justifyContent: 'flex-start', paddingTop: 28 },
  message: { ...say.title, color: brand.ink },
  btn: { minHeight: 52, justifyContent: 'center', paddingHorizontal: 26, borderRadius: 26, backgroundColor: brand.ink },
  btnText: { ...say.button, fontSize: 16, lineHeight: 20, color: brand.paper },
  list: { width: '100%', maxWidth: 640, alignSelf: 'center', paddingHorizontal: 20, paddingTop: 12, gap: 12 },
  note: { ...say.body, color: brand.ink, marginBottom: 4 },
  row: { backgroundColor: brand.soft, borderRadius: corner.tile, paddingHorizontal: 18, paddingTop: 16, paddingBottom: 10 },
  info: { gap: 10 },
  body: { ...say.words, color: brand.ink },
  foot: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 34, paddingRight: 96 },
  meta: { ...say.small, color: brand.secondary },
  removeBtn: { position: 'absolute', right: 10, bottom: 8, minWidth: 84, minHeight: 38, paddingHorizontal: 14, borderRadius: 19, backgroundColor: brand.paper, alignItems: 'center', justifyContent: 'center' },
  removeText: { ...say.button, fontSize: 14, lineHeight: 18, color: brand.ink },
});

export default SavedMessagesScreen;
