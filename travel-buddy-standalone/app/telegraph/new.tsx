/**
 * New Telegraph — recipient picker for STARTING a new conversation.
 *
 * The client audit flagged that "Start Telegraph" merely routed to `/discover`
 * with no way to pick a recipient and open a fresh 1:1 thread. This screen is
 * that missing picker (§5 `telegraph_recipient`, §13/§14). It is backed by the
 * P1 gateway through `useTelegraphRecipients` (recent conversations / Trip Crew
 * / followed / eligible — block- and privacy-filtered SERVER-SIDE, §29/§47), so
 * the list here is never re-filtered around the backend.
 *
 * DEGRADE GRACEFULLY (§38): the recipient-search endpoint ships in a parallel
 * backend PR. When it is absent (404/offline → `unavailable`) this screen falls
 * back to the previous behavior — a shortcut into Discover to find people — and
 * never throws.
 *
 * Selecting a recipient funnels through `openDirectThread` (the one 1:1 funnel,
 * which also negotiates E2EE for new threads) and routes into the thread, exactly
 * like every other "Message" entry point. On failure it falls back to the
 * recipient's profile, where the permission-gated Message button lives.
 */
import React, { useCallback, useState } from 'react';
import {
  View,
  Text,
  TextInput,
  Pressable,
  StyleSheet,
  ActivityIndicator,
} from 'react-native';
import { router, useLocalSearchParams } from 'expo-router'; import { returnToPreviousScreen } from '../../src/components/ui/RouteBackButton.tsx';
import { MessageCircle, Search, SearchX, X, Users } from 'lucide-react-native';
import { KeyboardSafeScrollView } from '../../src/components/ui/KeyboardSafeView';
import { AppHeader } from '../../src/components/ui/AppHeader';
import { EmptyState } from '../../src/components/ui/EmptyState';
import { CachedImage } from '../../src/components/CachedImage'; import { avatarImageUri } from '../../src/lib/avatarImageUri.ts'; // PRIV-FIX-3 (census-telegraph §97): an avatar is Portava storage or nothing
import { PlainBottomFiller } from '../../src/hooks/useBottomInset';
import { useTelegraphRecipients } from '../../src/hooks/useTelegraphRecipients';
import type { RecipientRow } from '../../src/platform/input-assistance/social/telegraphRecipients';
import { openDirectThread } from '../../src/services/messaging';
import { holdRecipientPick, recipientServed } from '../../src/features/telegraph/composer/composerTaskOutcome.ts';
import { fallbackInitials } from '../../src/utils/identity';
import { avatar } from '../../src/theme/tokens'; import { brand } from '../../src/theme/brand.ts'; import { field } from '../../src/components/ui/formKit.tsx'; import { circle, EDGE } from '../../src/components/circle/circleLook.ts'; import { spokenValue } from '../../src/lib/spokenValue.ts';

export default function NewTelegraphScreen() {
  const { recipientId, recipientHandle } = useLocalSearchParams<{ recipientId?: string; recipientHandle?: string }>();
  const initialHandle = typeof recipientHandle === 'string' && typeof recipientId === 'string' && recipientId
    ? recipientHandle.trim().replace(/^@/, '') : '';
  const [query, setQuery] = useState(initialHandle);
  const [typing, setTyping] = useState(false); const [openingId, setOpeningId] = useState<string | null>(null);

  const { recipients: suggestions, loading, unavailable, recordPick } = useTelegraphRecipients(query, {
    surface: 'telegraph_new',
  });

  // Keep the intended traveler selected only while the original query is intact.
  // A URL alone can never open a thread or add someone to the eligible results.
  const recipients = initialHandle && query === initialHandle
    ? suggestions.filter(row => row.userId === recipientId)
    : suggestions;

  const goToDiscover = useCallback(() => {
    // The pre-existing behavior: find people via Discover. Used as the graceful
    // fallback when recipient search is unavailable, and never throws.
    router.replace('/discover' as any);
  }, []);

  const startConversation = useCallback(
    async (r: RecipientRow) => {
      if (openingId) return;
      // §35 — the EXPLICIT selection, recorded before we navigate away. This is
      // an accepted canonical entity, not a view or a hover: the user chose
      // this person out of the list. Fire-and-forget and fail-soft by
      // construction, and deliberately NOT awaited — opening the conversation
      // must never wait on, or be blocked by, selection memory.
      recordPick(r);
      setOpeningId(r.userId);
      const res = await openDirectThread(r.userId);
      setOpeningId(null);
      if (res.ok && res.data?.threadId) {
        // §45 G320: the pick served the first message sent in this thread; the
        // thread screen reports it when that send answers (nothing without the
        // account's outcome-learning consent).
        holdRecipientPick(res.data.threadId, recipientServed(r.userId));
        router.replace(
          `/messages/${res.data.threadId}?threadType=direct&otherUserId=${encodeURIComponent(r.userId)}` as any,
        );
        return;
      }
      // Could not open directly (e.g. requires a message request) — fall back to
      // the recipient's profile, which carries the permission-gated Message flow.
      const profileKey = r.handle ?? r.userId;
      router.push(`/u/${profileKey}` as any);
    },
    [openingId, recordPick],
  );

  const trimmed = query.trim();
  const showFallback = unavailable && recipients.length === 0;
  const showEmpty = !loading && !unavailable && recipients.length === 0 && trimmed.length > 0;
  const showIdle =
    !loading && !unavailable && recipients.length === 0 && trimmed.length === 0;

  return (
    <View style={styles.root}>
      <View style={circle.column}><AppHeader variant="detail" title="New Telegraph" onBack={() => returnToPreviousScreen('/(tabs)/messages')} /></View>

      <KeyboardSafeScrollView>
        <View style={circle.column}><View style={[field.box, field.row, styles.searchRow, typing && field.on]}>
          <Search size={20} strokeWidth={2.2} color={brand.ink} />
          <TextInput
            style={[field.typed, styles.input]}
            onFocus={() => setTyping(true)} onBlur={() => setTyping(false)}
            placeholder="Search people to message" accessibilityLabel="Search people to message"
            placeholderTextColor={brand.secondary}
            value={query}
            onChangeText={setQuery}
            autoCapitalize="none"
            autoCorrect={false}
            autoFocus
            returnKeyType="search"
            testID="new-telegraph-search"
          />
          {query.length > 0 && (
            <Pressable accessibilityRole="button" accessibilityLabel="Clear recipient search" onPress={() => setQuery('')} style={field.clear} hitSlop={{ top: 11, right: 13, bottom: 11, left: 8 }}>
              <X size={16} strokeWidth={2.6} color={brand.ink} />
            </Pressable>
          )}
        </View></View>

        {loading && recipients.length === 0 && (
          <View style={styles.loadingRow}>
            <ActivityIndicator size="small" color={brand.ink} />
          </View>
        )}

        {recipients.length > 0 && (
          <View style={styles.list}>
            <Text style={styles.sectionHeader} accessibilityRole="header">
              {trimmed.length > 0 ? 'People' : 'Recent & suggested'}
            </Text>
            {recipients.map((r) => (
              <RecipientRowView
                key={r.userId}
                recipient={r}
                opening={openingId === r.userId}
                disabled={openingId != null}
                onPress={() => startConversation(r)}
              />
            ))}
          </View>
        )}

        {/* On a wide window these begin where the field above them begins. */}
        <View style={circle.column}><View style={styles.atTheEdge}>
        {/* Graceful degrade: recipient search unavailable → route into Discover. */}
        {showFallback && (
          <EmptyState
            icon={Users}
            title="Find someone to message"
            description="Search for travelers, then open their profile to start a Telegraph."
            primaryAction={{ label: 'Find people', onPress: goToDiscover }}
          />
        )}

        {showEmpty && (
          <EmptyState
            icon={SearchX}
            title="No matches"
            description="Try a different name or @username."
          />
        )}

        {showIdle && (
          <EmptyState
            icon={MessageCircle}
            title="Start a new Telegraph"
            description="Search for someone by name or @username to begin a conversation."
          />
        )}
        </View></View>

        <PlainBottomFiller />
      </KeyboardSafeScrollView>
    </View>
  );
}

function RecipientRowView({
  recipient,
  opening,
  disabled,
  onPress,
}: {
  recipient: RecipientRow;
  opening: boolean;
  disabled: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      style={({ pressed }) => [circle.person, pressed && circle.pressed, disabled && !opening && circle.off]}
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={`Message ${recipient.name}`} accessibilityValue={spokenValue(recipient.reason ?? recipient.subtitle)} accessibilityState={{ busy: opening }}
    >
      <View>
        {avatarImageUri(recipient.avatarUrl) ? (
          <CachedImage source={{ uri: avatarImageUri(recipient.avatarUrl) ?? undefined }} style={styles.avatar} />
        ) : (
          <View style={[styles.avatar, styles.avatarFallback]}>
            <Text style={styles.avatarInitials}>
              {fallbackInitials({ name: recipient.name, handle: recipient.handle ?? undefined })}
            </Text>
          </View>
        )}
      </View>
      <View style={styles.rowText}>
        <Text style={circle.name} numberOfLines={1}>{recipient.name}</Text>
        {(recipient.reason ?? recipient.subtitle) && (
          <Text style={circle.small} numberOfLines={1}>
            {recipient.reason ?? recipient.subtitle}
          </Text>
        )}
      </View>
      {opening && <ActivityIndicator size="small" color={brand.ink} />}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: brand.paper },
  searchRow: { marginHorizontal: EDGE, marginTop: 10, marginBottom: 14, paddingVertical: 4 },
  input: { flex: 1, minWidth: 0, minHeight: 42, paddingVertical: 0 },
  atTheEdge: { width: '100%', maxWidth: 480 },
  loadingRow: { paddingVertical: 40, alignItems: 'center' },
  list: { ...circle.column, paddingHorizontal: EDGE, paddingTop: 8 },
  sectionHeader: { ...circle.title, marginBottom: 4 },
  avatar: { width: avatar.s52, height: avatar.s52, borderRadius: avatar.s52 / 2, backgroundColor: '#E7E8EC' },
  avatarFallback: { alignItems: 'center', justifyContent: 'center' },
  avatarInitials: { fontSize: 18, lineHeight: 23, fontWeight: '800', letterSpacing: -0.3, color: brand.ink },
  rowText: { flex: 1, minWidth: 0 },
});
