import { InboxFollowingHighlights } from '../features/telegraph/inbox/InboxFollowingHighlights.tsx'; import { ALREADY_ACCEPTED_TITLE, wasAlreadyAccepted } from '../features/telegraph/requests/alreadyAccepted.ts'; import { showAlert } from '../lib/showAlert.ts';
import React, { useCallback, useEffect, useState } from 'react';
import {
  View, Text, FlatList, Image, Pressable, StyleSheet,
  ScrollView, TextInput, ActivityIndicator, Alert,
} from 'react-native'; import { Modal, DraftInput, DraftDismiss } from './ui/Modal.tsx'; import { ClockRoom } from './ui/ClockRoom.tsx';
import { Avatar } from './ui/Avatar.tsx';
import { router, useFocusEffect } from 'expo-router';
import { Zap, Users, Globe, BellOff, Search, MessageCirclePlus, Compass, Bot, ShieldOff, Flag, UserCheck, UserMinus } from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useMyThreads, useIncomingMessageRequests } from '../hooks/useMessaging.ts';
import { useSession } from '../context/SessionContext.tsx';
import { blockUser, getBlockList } from '../services/blocks.ts';
import { reportContent, type ReportReason } from '../services/reports.ts';
import { useBlockedIds } from '../context/BlockedIdsContext.tsx';
import { HighlightRing } from './HighlightRing.tsx';
import { HighlightViewer } from './HighlightViewer.tsx';
import { useHighlightRingState } from '../hooks/useHighlightRingState.ts';
import { color, space, radius, type as t, typography, avatar, maxTextScale } from '../theme/tokens.ts';
import { TG_AVATAR } from '../theme/telegraphTokens.ts'; import { useTelegraphTheme, useTelegraphStyles, type TelegraphPalette } from '../features/telegraph/theme/telegraphTheme.ts';
import { TelegraphAvatar, TelegraphRow } from './telegraph/TelegraphPrimitives.tsx';
import { KeyboardSafeScrollView, KeyboardSafeView } from './ui/KeyboardSafeView.tsx';
import { useBottomInset } from '../hooks/useBottomInset.ts';
import { useScreenTiming } from '../hooks/useScreenTiming.ts';
import type { ThreadSummary, MessageRequest } from '../services/messaging.ts'; import { splitArchived } from '../features/telegraph/inbox/archivedThreads.ts'; import { UnarchiveAction } from '../features/telegraph/inbox/UnarchiveAction.tsx'; // owner ruling 2026-10-17 (unarchive) — on this line so no cited line moves
import { circleCardInboxPreview } from './CircleStatusCardMessage.logic';
import { primaryIdentityText, secondaryIdentityText } from '../lib/displayIdentity.ts';
import { originLabel } from '../features/telegraph/lib/requestOriginLabel.ts'; import { blockFailedCopy } from '../features/telegraph/messageActions/messageActionRules.ts'; import { TelegraphConnectionBanner } from '../features/telegraph/connection/TelegraphConnectionBanner.tsx';
import { UserIdentityLink } from './interaction/UserIdentityLink.tsx';
import { errorCopy } from '../lib/errorCopy.ts'; import { structuredMessageLabel } from '../features/telegraph/inbox/typedPreviewLabels.ts';
// Telegraph §21 — object-aware, authorization-scoped message search. A
// different question from this screen's own thread filter; see the row that
// opens it.
import { TelegraphSearchScreen } from '../features/telegraph/components/TelegraphSearchScreen.tsx'; import { InboxHeaderActions } from '../features/telegraph/components/InboxHeaderActions.tsx'; import { InboxContextBands } from '../features/telegraph/inbox/InboxContextBands.tsx'; import { translatedPreviewLines } from '../features/telegraph/inbox/translatedPreview.ts'; // §2.1 bands, §18.2 preview — share a line so no cited line moves

type FilterKey = 'all' | 'direct' | 'trips' | 'circles' | 'unread' | 'requests';

const FILTERS: { key: FilterKey; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'direct', label: 'Direct' },
  { key: 'trips', label: 'Trips' },
  { key: 'circles', label: 'Circles' },
  { key: 'unread', label: 'Unread' },
  { key: 'requests', label: 'Requests' },
];

/**
 * Resolves the inbox row preview text for a thread's last message. Shared cards
 * (post_card, discovery_card, compass_card, meetup, meetup_confirmed,
 * ai_recommendation, circle_status_card) AND Telegraph §6.2's typed kinds carry a
 * structured JSON `body` — showing it raw leaks `{"postId":"..."}` into the
 * conversation list, so each gets a short human-readable label instead.
 */
export function systemMessageInboxPreview(
  lmp: NonNullable<ThreadSummary['lastMessagePreview']>,
  isMine: boolean,
): string {
  return systemMessageInboxPreviewLines(lmp, isMine).join(' · ');
}

function systemMessageInboxPreviewLines(
  lmp: NonNullable<ThreadSummary['lastMessagePreview']>,
  isMine: boolean,
): string[] {
  // §6.2's typed kinds FIRST, keyed on msgType: their `subtype` is a discriminator WITHIN the kind and
  // COLLIDES with this table's keys — an ACTION proposing a meetup would otherwise read "Created a
  // meetup". Argument in features/telegraph/inbox/typedPreviewLabels.ts. Shared cards below store msgType 'system' with the card kind in `subtype`; a few older ones key off msgType instead.
  const label = structuredMessageLabel(lmp.msgType, lmp.subtype);
  if (!label && (lmp.subtype ?? lmp.msgType) === 'circle_status_card') return [circleCardInboxPreview(lmp.body)];
  if (label) {
    return [isMine ? `You: ${label}` : label];
  }
  return isMine ? [lmp.body] : translatedPreviewLines(lmp);
}

function timeAgo(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const m = Math.floor(diff / 60000);
  if (m < 1) return 'now';
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h`;
  const d = Math.floor(h / 24);
  if (d < 7) return `${d}d`;
  return `${Math.floor(d / 7)}w`;
}

function navigateToThread(item: ThreadSummary, messageId?: string) {
  const isRentBuddy = item.threadType === 'rent_buddy_booking';
  const otherForTitle = item.otherMembers[0];
  const title = item.threadType === 'direct' || isRentBuddy
    ? (otherForTitle
        ? primaryIdentityText({ name: otherForTitle.name, handle: otherForTitle.handle })
        : (isRentBuddy ? 'Buddy Booking' : ''))
    : (item.title ?? '');
  const params = new URLSearchParams({ title, threadType: item.threadType }); if (item.mutedAt) params.set('muted', '1'); // the thread opens showing the mute the server holds
  if (messageId) params.set('messageId', messageId);
  if (item.tripId) params.set('contextId', item.tripId);
  else if (item.circleOwnerId) params.set('contextId', item.circleOwnerId);
  else if (isRentBuddy && (item as any).bookingId) params.set('contextId', (item as any).bookingId);
  if ((item.threadType === 'direct' || isRentBuddy) && item.otherMembers[0]?.id) {
    params.set('otherUserId', item.otherMembers[0].id);
  }
  router.push(`/messages/${item.id}?${params.toString()}`);
}

const TYPE_BADGE: Record<string, { bg: string; text: string; darkBg: string; darkText: string; label: string }> = { // census T123: each scheme has its own tint
  direct:              { bg: '#E6EEF8', text: '#2B5EA7', darkBg: '#1E2C3E', darkText: '#8FB5EA', label: 'Direct' },
  trip:                { bg: '#E0EFEC', text: '#0A3D4A', darkBg: '#173A3C', darkText: '#7FCAD8', label: 'Trip' },
  circle:              { bg: '#F2EBE0', text: '#7A4C20', darkBg: '#3A2E20', darkText: '#E3B98A', label: 'Circle' },
  rent_buddy_booking:  { bg: '#F0EBF9', text: '#6B21A8', darkBg: '#2E2340', darkText: '#C9A6F2', label: 'Buddy' },
};
function TypeBadge({ threadType }: { threadType: string }) {
  const { palette, styles: s } = useTelegraphTheme(makeStyles);
  const cfg = TYPE_BADGE[threadType];
  if (!cfg) return null;
  return (
    <View style={[s.typeBadge, { backgroundColor: palette.scheme === 'dark' ? cfg.darkBg : cfg.bg }]}>
      <Text style={[s.typeBadgeText, { color: palette.scheme === 'dark' ? cfg.darkText : cfg.text }]}>{cfg.label}</Text>
    </View>
  );
}
function SkeletonRow() {
  const s = useTelegraphStyles(makeStyles);
  return (
    <View style={s.row}>
      <View style={s.avatarSkeleton} />
      <View style={{ flex: 1, gap: 7 }}>
        <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
          <View style={[s.skeletonBar, { height: 13, width: '50%' }]} />
          <View style={[s.skeletonBar, { height: 13, width: 44 }]} />
        </View>
        <View style={[s.skeletonBar, { height: 11, width: '78%' }]} />
      </View>
    </View>
  );
}
type ThreadRing = { ringState: ReturnType<typeof useHighlightRingState>; viewerOpen: boolean; setViewerOpen: (open: boolean) => void }; // held by the row, which opens the highlights too
function DmThreadAvatar({ item, currentUserId, ring }: { item: ThreadSummary; currentUserId: string | null; ring: ThreadRing }) {
  const s = useTelegraphStyles(makeStyles);
  const other = item.otherMembers[0];
  const { ringState, viewerOpen, setViewerOpen } = ring;

  const inner = (
    <Avatar
      uri={other?.avatarUrl}
      name={primaryIdentityText({ name: other?.name, handle: other?.handle }).replace(/^@/, '')}
      size={48}
      style={s.avatarBox}
    />
  );

  if (!ringState?.hasActive) return inner;

  return (
    <>
      <HighlightRing size={48} hasActive allViewed={ringState.allViewed} onPress={() => setViewerOpen(true)} accessibilityLabel={`Open highlights for ${primaryIdentityText({ name: other?.name, handle: other?.handle })}`}>
        {inner}
      </HighlightRing>
      <HighlightViewer
        visible={viewerOpen}
        highlights={ringState.highlights}
        currentUserId={currentUserId ?? undefined}
        onClose={() => setViewerOpen(false)}
      />
    </>
  );
}

function ThreadAvatarIcon({ item, currentUserId, ring }: { item: ThreadSummary; currentUserId: string | null; ring: ThreadRing }) {
  if (item.threadType === 'trip') return <TelegraphAvatar kind="trip" size={TG_AVATAR.row} />;
  if (item.threadType === 'circle') return <TelegraphAvatar kind="circle" size={TG_AVATAR.row} />;
  return <DmThreadAvatar item={item} currentUserId={currentUserId} ring={ring} />;
}
function ThreadRow({ item, userId }: { item: ThreadSummary; userId: string | null }) {
  'use no memo'; const { palette, styles: s } = useTelegraphTheme(makeStyles);
  const isGroup = item.threadType !== 'direct' && item.threadType !== 'rent_buddy_booking';
  const otherMember = item.otherMembers[0]; const [viewerOpen, setViewerOpen] = useState(false); const ringState = useHighlightRingState(item.threadType === 'trip' || item.threadType === 'circle' ? null : otherMember?.id ?? null);
  const displayName = isGroup
    ? (item.title ?? untitledChat(item.threadType))
    : (otherMember ? primaryIdentityText({ name: otherMember.name, handle: otherMember.handle }) : 'Unknown');

  const lmp = item.lastMessagePreview;
  const isMine = lmp?.senderId === userId;
  const previewLines = lmp ? systemMessageInboxPreviewLines(lmp, isMine) : [];
  const lastAt = lmp?.createdAt;
  const isMuted = !!item.mutedAt;
  const unread = item.unreadCount ?? 0;
  // The server OMITS this field when its inputs were unreadable, and sends a
  // real 0 when it measured nothing outstanding. Both render NOTHING here — the
  // badge appears only above zero, so the inbox never prints a reassurance
  // ("0 needs action") that nobody verified.
  const needsAction = typeof item.needsActionCount === 'number' ? item.needsActionCount : 0;
  const isAi = item.isAiLastMessage ?? (lmp?.msgType === 'ai_recommendation');

  return (
    <TelegraphRow
      avatar={<ThreadAvatarIcon item={item} currentUserId={userId} ring={{ ringState, viewerOpen, setViewerOpen }} />} highlights={ringState?.hasActive ? { label: ringState.allViewed ? 'Open highlights' : 'Open new highlights', open: () => setViewerOpen(true) } : undefined}
      onPress={() => navigateToThread(item)}
    >
      <View style={{ flex: 1, gap: 3 }}>
        <View style={s.nameRow}>
          <View style={s.nameLeft}>
            <Text style={[s.name, unread > 0 && s.nameBold]} numberOfLines={1}>{displayName}</Text>
            {isMuted && (
              // Muting decides whether a conversation can reach you at all, and
              // the whole of that was a 12px glyph.
              <View
                accessible
                accessibilityLabel="Muted"
                style={{ marginLeft: 4 }}
                testID="telegraph-row-muted"
              >
                <BellOff size={12} color={palette.mute} />
              </View>
            )}
            <TypeBadge threadType={item.threadType} />
          </View>
          <View style={s.nameMeta}>
            {unread > 0 && (
              // The row read "mira, 3, 2h ago". The 3 is the most important
              // thing on it and was the one thing that did not say what it was.
              // The LABEL is not capped at 99+ — the bubble caps because the
              // digits do not fit, which is not a reason to throw away a number
              // we are holding.
              <View
                style={s.unreadBubble}
                accessible
                accessibilityLabel={`${unread} unread ${unread === 1 ? 'message' : 'messages'}`}
                testID="telegraph-row-unread"
              >
                <Text
                  style={s.unreadText}
                  accessibilityElementsHidden
                  importantForAccessibility="no-hide-descendants"
                >
                  {unread > 99 ? '99+' : unread}
                </Text>
              </View>
            )}
            {lastAt ? <Text style={s.time}>{timeAgo(lastAt)}</Text> : null}
          </View>
        </View>

        {needsAction > 0 ? (
          <View style={s.needsActionTag}>
            <Text style={s.needsActionText}>
              {needsAction === 1 ? '1 needs action' : `${needsAction} need action`}
            </Text>
          </View>
        ) : null}

        {previewLines.some(Boolean) ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
            {isAi && (
              <View style={s.aiBadge}>
                <Bot size={9} color={palette.operationalOn} />
                <Text style={s.aiBadgeText}>AI</Text>
              </View>
            )}
            <View style={{ flex: 1 }}>
              {previewLines.map((previewLine, index) => (
                <Text key={index} style={[s.preview, { flex: 0 }, unread > 0 && s.previewBold]} numberOfLines={1}>
                  {previewLine}
                </Text>
              ))}
            </View>
          </View>
        ) : null}

        {item.tripCity ? (
          <View style={s.cityTag}>
            <Text style={s.cityTagText}>{item.tripCity}</Text>
          </View>
        ) : null}
      </View>
    </TelegraphRow>
  );
}
/** Slim uppercase divider label between inbox sections (DMs / group threads). */
function SectionDivider({ label }: { label: string }) {
  const s = useTelegraphStyles(makeStyles);
  return (
    <View style={s.sectionDivider}>
      <Text style={s.sectionDividerText}>{label}</Text>
      <View style={s.sectionDividerLine} />
    </View>
  );
}

// ── Inbox list assembly (visual sectioning only) ─────────────────────────────

type InboxItem =
  | { _t: 'thread'; thread: ThreadSummary }
  | { _t: 'divider'; key: string; label: string }
  | { _t: 'requests'; key: string; count: number } | { _t: 'archived'; key: string; thread: ThreadSummary }; // owner ruling 2026-10-17: a row of the Archived section

/**
 * Splits threads into DMs first, then group threads (trips/circles), with a
 * divider between the sections, and appends a pending-requests row at the
 * bottom. Only applies sectioning in the 'all' filter; other filters keep the
 * original flat ordering.
 */
function buildInboxItems(
  threads: ThreadSummary[],
  filter: FilterKey,
  requestCount: number,
): InboxItem[] {
  if (filter !== 'all') {
    return threads.map((thread) => ({ _t: 'thread', thread }));
  }
  const dms = threads.filter((th) => th.threadType === 'direct' || th.threadType === 'rent_buddy_booking');
  const groups = threads.filter((th) => th.threadType !== 'direct' && th.threadType !== 'rent_buddy_booking');
  const items: InboxItem[] = dms.map((thread) => ({ _t: 'thread', thread }));
  if (groups.length > 0) {
    if (dms.length > 0) items.push({ _t: 'divider', key: 'div-groups', label: 'Trips & Circles' });
    items.push(...groups.map((thread) => ({ _t: 'thread', thread } as InboxItem)));
  }
  if (requestCount > 0) {
    items.push({ _t: 'divider', key: 'div-requests', label: 'Requests' });
    items.push({ _t: 'requests', key: 'requests-row', count: requestCount });
  }
  return items;
}

const FILTER_EMPTY: Record<FilterKey, string> = {
  all:      'Your Telegraph is quiet.',
  direct:   'No direct conversations yet.',
  trips:    'No trip chats yet.',
  circles:  'No circle chats yet.',
  unread:   "You're all caught up.",
  requests: 'No pending requests.',
};
function EmptyState({ filter, search }: { filter: FilterKey; search: string }) {
  const { palette, styles: s } = useTelegraphTheme(makeStyles);
  // Nothing matches the words in the search field: that is not an inbox without conversations.
  if (search && filter !== 'requests') return (
    <View style={s.emptyWrap}>
      <Text style={s.emptyTitle}>{`No conversation matches “${search}”.`}</Text>
      <Text style={s.emptyBody}>This looks at names and the last message of each conversation.{search.length >= 2 ? ' Tap Search messages above to look through all messages.' : ''}</Text>
    </View>
  );
  return (
    <View style={s.emptyWrap}>
      <View style={s.emptyIcon}>
        <Zap size={28} color={palette.operational} />
      </View>
      <Text style={s.emptyTitle}>{FILTER_EMPTY[filter]}</Text>
      <Text style={s.emptyBody}>
        Start a conversation, join a trip, or share a Discovery card.
      </Text>
      <View style={s.emptyActions}>
        <Pressable accessibilityRole="button" style={s.emptyBtn} onPress={() => router.push('/discover' as any)}>
          <Compass size={15} color={palette.operational} />
          <Text style={s.emptyBtnText}>Find people</Text>
        </Pressable>
        <Pressable accessibilityRole="button" style={s.emptyBtn} onPress={() => router.push('/(tabs)/discovery' as any)}>
          <Globe size={15} color={palette.operational} />
          <Text style={s.emptyBtnText}>Explore Discovery</Text>
        </Pressable>
        <Pressable accessibilityRole="button" style={s.emptyBtn} onPress={() => router.push('/telegraph/new' as any)}>
          <MessageCirclePlus size={15} color={palette.operational} />
          <Text style={s.emptyBtnText}>Start Telegraph</Text>
        </Pressable>
      </View>
    </View>
  );
}

interface Props {
  /** Room above the list. 0 below a header, which has kept clear of the status bar itself; left out, the list does. */
  topInset?: number;
}
export function TelegraphInboxScreen({ topInset }: Props) {
  const { palette, styles: s } = useTelegraphTheme(makeStyles);
  const insets = useSafeAreaInsets();
  const bottomInset = useBottomInset();
  const { isAuthed, userId } = useSession();
  const { data: threads, incomplete, loading, refreshing, error, reload, refresh } = useMyThreads();
  const { markFirstContent, epoch } = useScreenTiming('Telegraph');
  const {
    data: requests,
    loading: reqLoading,
    error: requestError,
    isCurrent: requestCurrent,
    reload: reloadRequests,
    accept: acceptRequest,
    decline: declineRequest,
  } = useIncomingMessageRequests(false); // one initial read through the focus handler

  const [search, setSearch] = useState('');
  /** Telegraph §21 — the server-backed message search, opened from the row below. */
  const [messageSearchOpen, setMessageSearchOpen] = useState(false);
  const [filter, setFilter] = useState<FilterKey>('all'); const [unarchived, setUnarchived] = useState<ReadonlyMap<string, string>>(() => new Map()); // owner ruling 2026-10-17: unarchives the server confirmed (features/telegraph/inbox/archivedThreads.ts)
  const [blockedIds, setBlockedIds] = useState<Set<string>>(new Set());
  const { blockerIds } = useBlockedIds();
  const highlightExclusions = React.useMemo(() => new Set([...blockedIds, ...blockerIds]), [blockedIds, blockerIds]);

  const loadBlockList = useCallback(async () => {
    const res = await getBlockList();
    if (res.ok && res.data) {
      setBlockedIds(new Set(res.data.map((u) => u.id)));
    }
  }, []);

  useEffect(() => { void loadBlockList(); }, [loadBlockList]);

  const filteredRequests = requests.filter((r) => {
    const sid = r.sender?.id;
    if (!sid) return true;
    return !blockedIds.has(sid) && !blockerIds.has(sid);
  });
  const requestCount = filteredRequests.filter((r) => !r.acceptedElsewhere).length;

  useFocusEffect(useCallback(() => {
    reload();
    reloadRequests();
    void loadBlockList();
  }, [reload, reloadRequests, loadBlockList]));

  // Perf timing: fire on every focus cycle when threads are loaded, also when there are none.
  // epoch increments on each focus so warm opens fire even without data changes.
  const listed = threads.length > 0 || (!loading && !error); useEffect(() => {
    if (listed) markFirstContent();
  }, [epoch, listed]); // eslint-disable-line react-hooks/exhaustive-deps

  const filtered = threads.filter((th) => {
    // Hide direct threads where the other member is blocked (either direction).
    if (th.threadType === 'direct' || th.threadType === 'rent_buddy_booking') {
      const otherId = th.otherMembers[0]?.id;
      if (otherId && (blockedIds.has(otherId) || blockerIds.has(otherId))) return false;
    }
    if (filter === 'direct' && th.threadType !== 'direct' && th.threadType !== 'rent_buddy_booking') return false;
    if (filter === 'trips' && th.threadType !== 'trip') return false;
    if (filter === 'circles' && th.threadType !== 'circle') return false;
    if (filter === 'unread' && !(th.unreadCount && th.unreadCount > 0)) return false;
    if (filter === 'requests') return false;
    const q = search.trim().toLowerCase();
    if (q) {
      const name = th.threadType !== 'direct' && th.threadType !== 'rent_buddy_booking'
        ? (th.title ?? '').toLowerCase()
        : (th.otherMembers[0]
            ? primaryIdentityText({ name: th.otherMembers[0].name, handle: th.otherMembers[0].handle }).toLowerCase()
            : '');
      const body = (th.lastMessagePreview?.body ?? '').toLowerCase();
      const displayBody = (th.lastMessagePreview?.displayBody ?? '').toLowerCase();
      if (!name.includes(q) && !body.includes(q) && !displayBody.includes(q)) return false;
    }
    return true;
  });

  const pt = topInset ?? insets.top;

  // Header, search bar, and filter chips — used as ListHeaderComponent so they
  // scroll with the list content rather than staying fixed above it.
  const listHeader = (
    <View style={{ paddingTop: pt }}><TelegraphConnectionBanner />{/* §30A.15: says when the inbox cannot update */}
      <View style={s.header}>
        <View style={s.headerBar}>
          <View style={s.brandRow}>
            <View style={s.brandIcon}>
              <Zap size={14} color={palette.operationalOn} fill={palette.operationalOn} />
            </View>
            <Text style={s.brandName} numberOfLines={1} maxFontSizeMultiplier={maxTextScale.title}>Telegraph</Text>
          </View>
          {isAuthed && (
            // WP-08: Saved messages and Message settings beside New Telegraph
            // (TEL-F08, TEL-F23). The compose button itself is unchanged.
            <InboxHeaderActions
              composeStyle={s.composeBtn}
              onCompose={() => router.push('/telegraph/new' as any)}
              onSaved={() => router.push('/messages/saved' as any)}
              onSettings={() => router.push('/settings/messages' as any)}
              composeIcon={<MessageCirclePlus size={20} color={palette.operational} />}
            />
          )}
        </View>
      </View>

      {isAuthed && (
        <>{userId ? <InboxFollowingHighlights viewerId={userId} excluded={highlightExclusions} /> : null}
          <InboxContextBands onOpenThread={(threadId) => router.push(`/messages/${threadId}`)} />
          <Pressable accessibilityRole="button" accessibilityLabel="Nearby and availability" onPress={() => router.push('/messages/nearby' as any)} style={{ marginHorizontal: 20, marginBottom: 12, minHeight: 44, justifyContent: 'center' }}>
            <Text style={{ color: palette.operational, fontSize: 16, fontWeight: '600' }}>Nearby & availability</Text>
          </Pressable>
          <View style={s.searchWrap}>
            <Search size={16} color={palette.mute} style={s.searchIcon} />
            <TextInput
              style={s.searchInput}
              placeholder="Search Telegraph…" accessibilityLabel="Search Telegraph"
              placeholderTextColor={palette.mute}
              value={search}
              onChangeText={setSearch}
              clearButtonMode="while-editing"
              returnKeyType="search"
            />
          </View>

          {/*
            Telegraph §21. The box above filters the conversations already
            loaded on this device — that is what census T272 measured, and it
            is still the right behaviour for "find that thread". Searching the
            MESSAGES inside them is a different question with a different
            authorization story, so it is a different surface, and the handoff
            carries what the person already typed.
          */}
          {search.trim().length >= 2 && (
            <Pressable
              testID="telegraph-open-message-search"
              accessibilityRole="button"
              accessibilityLabel={`Search messages for ${search.trim()}`}
              style={s.messageSearchRow}
              onPress={() => setMessageSearchOpen(true)}
            >
              <Search size={14} color={palette.operational} />
              <Text style={s.messageSearchText} numberOfLines={1}>
                {`Search messages for “${search.trim()}”`}
              </Text>
            </Pressable>
          )}

          <Modal keepsText
            visible={messageSearchOpen}
            animationType="slide"
            onRequestClose={() => setMessageSearchOpen(false)}
          >
            <ClockRoom ground={palette.surface} /><View style={s.messageSearchModal}>
              <TelegraphSearchScreen
                initialQuery={search.trim()}
                onClose={() => setMessageSearchOpen(false)}
                conversationName={(id) => { const thread = threads.find((th) => th.id === id); return thread ? conversationName(thread) : null; }}
                senderName={(hit) => {
                  if (hit.senderId === userId) return 'You';
                  if (highlightExclusions.has(hit.senderId)) return null;
                  const member = threads.find(t => t.id === hit.conversationId)?.otherMembers.find(m => m.id === hit.senderId);
                  return member ? primaryIdentityText({ name: member.name, handle: member.handle }) : null;
                }}
                onOpenMessage={(hit) => {
                  setMessageSearchOpen(false); const thread = threads.find((th) => th.id === hit.conversationId);
                  if (thread) navigateToThread(thread, hit.messageId);
                  else router.push(`/messages/${encodeURIComponent(hit.conversationId)}?messageId=${encodeURIComponent(hit.messageId)}`);
                }}
              />
            </View>
          </Modal>

          <ScrollView keyboardShouldPersistTaps="handled"
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={s.chipsRow}
            style={s.chipsScroll}
          >
            {FILTERS.map((f) => {
              const active = filter === f.key;
              const badge = f.key === 'requests' && requestCount > 0 ? requestCount : 0;
              return (
                <Pressable
                  key={f.key}
                  style={[s.chip, active && s.chipActive]}
                  onPress={() => setFilter(f.key)}
                  accessibilityRole="button"
                  // ACTIVE was a background fill and nothing else, so the screen
                  // could name the six filters and could not say which one you
                  // were on — the one fact you need to read every row below.
                  accessibilityState={{ selected: active }}
                  // The badge is a separate node reading as a naked number
                  // beside a word; "Requests" then "3" is as likely to be heard
                  // as an ordinal as a count.
                  accessibilityLabel={
                    badge > 0
                      ? `${f.label}, ${badge} pending ${badge === 1 ? 'request' : 'requests'}`
                      : f.label
                  }
                  testID={`telegraph-filter-${f.key}`}
                >
                  <Text style={[s.chipText, active && s.chipTextActive]}>{f.label}</Text>
                  {badge > 0 && (
                    <View
                      style={s.chipBadge}
                      accessibilityElementsHidden
                      importantForAccessibility="no-hide-descendants"
                    >
                      <Text style={s.chipBadgeText}>{badge > 99 ? '99+' : badge}</Text>
                    </View>
                  )}
                </Pressable>
              );
            })}
          </ScrollView>{incomplete && !error && filter !== 'requests' ? <Text accessibilityRole="alert" testID="telegraph-inbox-incomplete" style={[s.emptyBody, s.failedText]}>Some conversations could not be loaded.</Text> : null}
        </>
      )}
    </View>
  );

  // Owner ruling 2026-10-17: an archived conversation is not in the main list. It is in the Archived
  // section at the list's foot, with Unarchive; once the server says ok it is drawn back in the main
  // list (features/telegraph/inbox/archivedThreads.ts says how long that holds).
  const { active, archived } = splitArchived(filtered, unarchived);
  const markUnarchived = (threadId: string) => {
    const archivedAt = threads.find((th) => th.id === threadId)?.archivedAt;
    if (archivedAt) setUnarchived((prev) => new Map(prev).set(threadId, archivedAt));
  };

  // Not signed in — single FlatList with header + sign-in message
  if (!isAuthed) {
    return (
      <KeyboardSafeScrollView style={{ backgroundColor: palette.surface }}>
        <FlatList keyboardShouldPersistTaps="handled"
          data={[]}
          keyExtractor={() => ''}
          ListHeaderComponent={listHeader}
          ListEmptyComponent={
            <View style={s.center}>
              <Text style={s.emptyBody}>Sign in to view your messages.</Text>
            </View>
          }
          contentContainerStyle={{ paddingBottom: bottomInset }}
          renderItem={() => null}
        />
      </KeyboardSafeScrollView>
    );
  }

  // Requests pane — its own FlatList with the shared header
  if (filter === 'requests') {
    return (
      <KeyboardSafeScrollView style={{ backgroundColor: palette.surface }}>
        <RequestsPane
          requests={filteredRequests}
          loading={reqLoading}
          error={requestError}
          retry={reloadRequests}
          isCurrent={requestCurrent}
          onAccept={acceptRequest}
          onDecline={declineRequest}
          listHeader={listHeader}
          bottomInset={bottomInset}
        />
      </KeyboardSafeScrollView>
    );
  }

  // Loading / error / empty / thread list — single FlatList
  return (
    <KeyboardSafeScrollView style={{ backgroundColor: palette.surface }}>
      <FlatList keyboardShouldPersistTaps="handled"
        data={
          error || (loading && !refreshing) || (active.length === 0 && archived.length === 0)
            ? []
            : [...buildInboxItems(active, filter, requestCount), ...archivedSectionItems(archived)]
        }
        keyExtractor={(item) => item._t === 'thread' ? item.thread.id : item.key}
        ListHeaderComponent={listHeader}
        onRefresh={refresh}
        refreshing={refreshing}
        ListEmptyComponent={
          error ? (
            <View style={s.center}>
              <Text style={[s.emptyBody, s.failedText]}>{error}</Text>
            </View>
          ) : loading ? (
            <View style={{ paddingTop: space.sm }}>
              {[0, 1, 2, 3, 4, 5].map((i) => <SkeletonRow key={i} />)}
            </View>
          ) : incomplete ? null : (
            <EmptyState filter={filter} search={search.trim()} />
          )
        }
        contentContainerStyle={{ paddingBottom: bottomInset }}
        renderItem={({ item }) => {
          if (item._t === 'divider') return <SectionDivider label={item.label} />;
          if (item._t === 'requests') {
            return (
              <TelegraphRow
                avatar={
                  <View style={s.requestsRowIcon}>
                    <UserCheck size={20} color={palette.operational} />
                  </View>
                }
                onPress={() => setFilter('requests')}
              >
                <View style={s.nameRow}>
                  <Text style={[s.name, s.nameBold]}>Message requests</Text>
                  <View style={s.unreadBubble}>
                    <Text style={s.unreadText}>{item.count > 99 ? '99+' : item.count}</Text>
                  </View>
                </View>
                <Text style={s.preview} numberOfLines={1}>
                  People you haven't chatted with yet
                </Text>
              </TelegraphRow>
            );
          }
          if (item._t === 'archived') return <ArchivedThreadRow item={item.thread} userId={userId} onUnarchived={markUnarchived} />;
          return <ThreadRow item={item.thread} userId={userId} />;
        }}
      />
    </KeyboardSafeScrollView>
  );
}

// ── Archived section (owner ruling 2026-10-17) ────────────────────────────────

/** The Archived section at the foot of the list: a divider, then each archived conversation. */
function archivedSectionItems(threads: ThreadSummary[]): InboxItem[] {
  if (threads.length === 0) return [];
  return [
    { _t: 'divider', key: 'div-archived', label: 'Archived' },
    ...threads.map((thread): InboxItem => ({ _t: 'archived', key: `archived-${thread.id}`, thread })),
  ];
}

/** The name ThreadRow draws for a conversation, for the Unarchive action's accessibility label. */
function conversationName(item: ThreadSummary): string {
  const other = item.otherMembers[0];
  if (item.threadType !== 'direct' && item.threadType !== 'rent_buddy_booking') return item.title ?? untitledChat(item.threadType);
  return other ? primaryIdentityText({ name: other.name, handle: other.handle }) : 'Unknown';
}

/** An archived conversation: its ordinary row (it still opens), with Unarchive under it. */
function ArchivedThreadRow({ item, userId, onUnarchived }: { item: ThreadSummary; userId: string | null; onUnarchived: (threadId: string) => void }) {
  return (
    <View testID={`telegraph-archived-${item.id}`}>
      <ThreadRow item={item} userId={userId} />
      <UnarchiveAction threadId={item.id} conversationName={conversationName(item)} onUnarchived={onUnarchived} />
    </View>
  );
}

// ── Request card ──────────────────────────────────────────────────────────────

function RequestCard({
  request,
  current,
  onAccept,
  onDecline,
}: {
  request: MessageRequest;
  current: () => boolean;
  onAccept: () => Promise<void>;
  onDecline: (afterBlock?: boolean) => Promise<void>;
}) {
  const { palette, styles: rc } = useTelegraphTheme(makeRequestStyles);
  const [accepting, setAccepting] = useState(false);
  const [declining, setDeclining] = useState(false);
  const [blocking, setBlocking] = useState(false);
  const [showReportNote, setShowReportNote] = useState(false);
  const [reportNote, setReportNote] = useState('');
  const [reportSending, setReportSending] = useState(false);
  const busy = accepting || declining || blocking;
  const guard = React.useMemo(() => ({active:false}), [request.requestId, request.sender?.id, current]);
  React.useLayoutEffect(() => {
    guard.active = true;
    return () => { guard.active = false; };
  }, [guard]);

  async function handleAccept() {
    setAccepting(true);
    await onAccept();
    setAccepting(false);
  }

  async function handleDecline() {
    setDeclining(true);
    await onDecline();
    setDeclining(false);
  }

  async function handleBlock() {
    if (!request.sender?.id) return;
    Alert.alert(
      'Block this person?',
      `${request.sender.name ? primaryIdentityText({ name: request.sender.name, handle: request.sender.handle }) : 'This person'} won't be able to message you or see your profile.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Block',
          style: 'destructive',
          onPress: async () => {
            if (!guard.active || !current()) return;
            setBlocking(true);
            const blocked = await blockUser(request.sender!.id); // a block that failed must not look like one
            if (!guard.active || !current()) return;
            if (blocked.ok) await onDecline(true); else showAlert('Could not block', blockFailedCopy(blocked.error)); // decline only once blocked
            setBlocking(false);
          },
        },
      ],
    );
  }

  async function submitReport(reason: ReportReason, detail?: string) {
    if (!guard.active || !current() || !request.sender?.id) return;
    const trimmed = detail?.trim() ?? '';
    setReportSending(true);
    const res = await reportContent({
      target_type: 'user',
      target_id: request.sender.id,
      reason_code: reason,
      ...(trimmed ? { reason_detail: trimmed } : {}),
    }).catch(() => ({ ok: false as const, error: undefined as string | undefined }));
    if (!guard.active || !current()) return;
    setReportSending(false);
    if (res.ok) {
      setShowReportNote(false);
      setReportNote('');
      showAlert('Report submitted', 'Thank you — our team will review this request.');
    } else {
      showAlert('Error', errorCopy(res.error, 'Could not submit report'));
    }
  }

  function handleReport() {
    if (!request.sender?.id) return;
    Alert.alert('Report this person', 'Why are you reporting this request?', [
      { text: 'Spam', onPress: () => void submitReport('spam') },
      { text: 'Harassment', onPress: () => void submitReport('harassment') },
      { text: 'Something else', onPress: () => { if (!guard.active || !current()) return; setReportNote(''); setShowReportNote(true); } },
      { text: 'Cancel', style: 'cancel' },
    ]);
  }

  const { sender, previewText, createdAt } = request;
  // §22: why this person is reaching out. `originLabel` decides whether the
  // product states it or attributes it — a stranger who wants to be trusted
  // asserts "Trip", so an unverified claim must read as a claim.
  const origin = originLabel(request.origin);
  const senderName = primaryIdentityText({ name: sender?.name, handle: sender?.handle });
  const senderHandleSub = secondaryIdentityText({ name: sender?.name, handle: sender?.handle });
  const initial = (senderName.replace(/^@/, '')[0] ?? '?').toUpperCase();

  return (
    <View style={rc.card}>
      {/* Header: avatar + name + time — sender identity is tappable */}
      <View style={rc.headerRow}>
        <UserIdentityLink accessibilityLabel={senderName}
          userId={sender?.id ?? ''}
          handle={sender?.handle ?? null}
          testID={`request-sender-identity-${sender?.id ?? 'unknown'}`}
        >
          <Avatar
            uri={sender?.avatarUrl}
            name={primaryIdentityText({ name: sender?.name, handle: sender?.handle }).replace(/^@/, '')}
            size={52}
            style={rc.avatarBox}
          />
        </UserIdentityLink>
        <UserIdentityLink groupIdentityText
          userId={sender?.id ?? ''}
          handle={sender?.handle ?? null}
        >
          <View style={{ flex: 1 }}>
            <Text style={rc.name} numberOfLines={1}>{senderName}</Text>
            {senderHandleSub ? (
              <Text style={rc.handle}>{senderHandleSub}</Text>
            ) : null}
          </View>
        </UserIdentityLink>
        <Text style={rc.time}>{timeAgo(createdAt)}</Text>
      </View>

      {/* §22 contextual origin — stated when verified, attributed when not */}
      {origin ? (
        <View style={origin.verified ? rc.originVerified : rc.originClaimed}>
          <Text style={origin.verified ? rc.originVerifiedText : rc.originClaimedText}>
            {origin.text}
          </Text>
        </View>
      ) : null}

      {/* City / language metadata */}
      {(sender?.city || sender?.language) ? (
        <View style={rc.metaRow}>
          {sender.city ? <Text style={rc.metaChip}>{sender.city}</Text> : null}
          {sender.language ? <Text style={rc.metaChip}>{sender.language.toUpperCase()}</Text> : null}
        </View>
      ) : null}

      {/* Message preview */}
      {previewText ? (
        <Text style={rc.preview} numberOfLines={3}>{previewText}</Text>
      ) : (
        <Text style={rc.previewEmpty}>No preview available.</Text>
      )}

      {/* Primary actions: Accept + Decline */}
      {request.acceptedElsewhere ? <Text style={rc.btnDeclineText}>{ALREADY_ACCEPTED_TITLE}</Text> : <View style={rc.primaryRow}>
        <Pressable accessibilityRole="button" accessibilityLabel="Accept" accessibilityState={{ busy: accepting }}
          style={[rc.btn, rc.btnAccept, busy && { opacity: 0.55 }]}
          onPress={handleAccept}
          disabled={busy}
        >
          {accepting
            ? <ActivityIndicator size="small" color={palette.operationalOn} style={{ marginRight: 4 }} />
            : <UserCheck size={14} color={palette.operationalOn} />
          }
          <Text style={rc.btnAcceptText}>Accept</Text>
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel="Decline" accessibilityState={{ busy: declining }}
          style={[rc.btn, rc.btnDecline, busy && { opacity: 0.55 }]}
          onPress={handleDecline}
          disabled={busy}
        >
          {declining
            ? <ActivityIndicator size="small" color={palette.mute} style={{ marginRight: 4 }} />
            : <UserMinus size={14} color={palette.mute} />
          }
          <Text style={rc.btnDeclineText}>Decline</Text>
        </Pressable>
      </View>}

      {/* Secondary actions: Block + Report */}
      <View style={rc.secondaryRow}>
        <Pressable accessibilityRole="button" style={rc.secondaryBtn} onPress={handleBlock} disabled={busy}>
          <ShieldOff size={13} color={palette.mute} />
          <Text style={rc.secondaryBtnText}>Block</Text>
        </Pressable>
        <Text style={rc.secondarySep}>·</Text>
        <Pressable accessibilityRole="button" style={rc.secondaryBtn} onPress={handleReport} disabled={busy}>
          <Flag size={13} color={palette.mute} />
          <Text style={rc.secondaryBtnText}>Report</Text>
        </Pressable>
      </View>

      {/* Optional note sheet for "Something else" reports */}
      {showReportNote && (
        <Modal visible animationType="slide" transparent onRequestClose={() => setShowReportNote(false)}><KeyboardSafeView contentContainerStyle={{ flexGrow: 1 }} scrollViewProps={{ bounces: false }}>
          <DraftDismiss accessible={false} style={rc.reportOverlay} onPress={() => setShowReportNote(false)} />
          <View style={rc.reportSheet}>
            <View style={rc.reportHandle} />
            <Text style={rc.reportTitle}>Report this person</Text>
            <Text style={rc.reportSub}>Add a note so our team has more context.</Text>
            <DraftInput
              style={rc.reportDetailInput}
              value={reportNote}
              onChangeText={setReportNote}
              placeholder="Tell us more (optional)" accessibilityLabel="Tell us more (optional)"
              placeholderTextColor={palette.mute}
              multiline
              maxLength={500}
            />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Submit Report"
              accessibilityState={{ busy: Boolean(reportSending) }}
              style={[rc.reportBtn, reportSending && rc.reportBtnDisabled]}
              onPress={() => void submitReport('other', reportNote)}
              disabled={reportSending}
            >
              {reportSending
                ? <ActivityIndicator size="small" color={color.onInk} />
                : <Text style={rc.reportBtnLabel}>Submit Report</Text>}
            </Pressable>
            <DraftDismiss accessibilityRole="button" style={rc.reportBackBtn} onPress={() => setShowReportNote(false)}>
              <Text style={rc.reportBackLabel}>Cancel</Text>
            </DraftDismiss>
          </View>
        </KeyboardSafeView></Modal>
      )}
    </View>
  );
}

// census T123/T124: the scheme's colours. Accept and a verified origin are
// ordinary emphasis (operational teal); Report keeps its fixed error red.
const makeRequestStyles = (p: TelegraphPalette) => StyleSheet.create({
  reportOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.35)' },
  reportSheet: {
    backgroundColor: p.surfaceRaised,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    paddingHorizontal: space.lg,
    paddingBottom: 34,
    paddingTop: space.sm,
  },
  reportHandle: { width: 36, height: 4, borderRadius: 2, backgroundColor: p.haze, alignSelf: 'center', marginBottom: space.md },
  reportTitle: { ...t.bodyStrong, color: p.recvText, fontWeight: '700', fontSize: 15, marginBottom: 2 },
  reportSub: { ...t.small, color: p.mute, marginBottom: space.md },
  reportDetailInput: { ...t.body, color: p.recvText, borderWidth: 1, borderColor: p.haze, borderRadius: radius.md, paddingHorizontal: space.sm, paddingVertical: 10, minHeight: 64, textAlignVertical: 'top', marginTop: 2 },
  reportBtn: { marginTop: space.md, backgroundColor: '#EF4444', borderRadius: radius.md, paddingVertical: 13, alignItems: 'center' },
  reportBtnDisabled: { opacity: 0.45 },
  reportBtnLabel: { ...t.bodyStrong, color: color.onInk, fontWeight: '700' },
  reportBackBtn: { paddingVertical: 10, alignItems: 'center' },
  reportBackLabel: { ...t.body, color: p.mute },
  card: {
    marginHorizontal: space.xl,
    marginTop: space.md,
    padding: space.lg,
    backgroundColor: p.surfaceRaised,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: p.recvBorder,
    gap: space.sm,
  },
  headerRow: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  // Sizing/shape come from <Avatar size>; this carries layout only.
  avatarBox: { flexShrink: 0 },
  safetyBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    marginHorizontal: space.xl,
    marginTop: space.sm,
    paddingHorizontal: space.md,
    paddingVertical: 8,
    backgroundColor: p.chipFill,
    borderRadius: radius.md,
  },
  safetyText: { ...t.small, color: p.mute, fontSize: 11, flex: 1, lineHeight: 15 },
  name: { ...t.bodyStrong, color: p.recvText, fontWeight: '700' },
  handle: { ...t.small, color: p.mute, fontSize: 12, marginTop: 1 },
  time: { ...t.small, color: p.mute, fontSize: 11 },
  metaRow: { flexDirection: 'row', gap: 6, flexWrap: 'wrap' },
  // §22: two different claims, two different weights. The verified one is
  // solid because it is a fact the server checked; the claimed one is outlined
  // and muted because it is somebody's word.
  originVerified: {
    alignSelf: 'flex-start',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
    backgroundColor: p.operational,
    marginTop: 8,
  },
  originVerifiedText: { fontSize: 11, fontWeight: '700', color: p.operationalOn },
  originClaimed: {
    alignSelf: 'flex-start',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: p.haze,
    marginTop: 8,
  },
  originClaimedText: { fontSize: 11, fontWeight: '600', color: p.mute },

  metaChip: {
    fontSize: 11,
    fontWeight: '600',
    color: p.operational,
    backgroundColor: p.scheme === 'dark' ? '#173A3C' : '#E0EFEC',
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: radius.sm,
    overflow: 'hidden',
  },
  preview: { ...t.body, color: p.mute, lineHeight: 19, fontSize: 13 },
  previewEmpty: { ...t.small, color: p.mute, fontStyle: 'italic', fontSize: 12 },
  primaryRow: { flexDirection: 'row', gap: space.sm, marginTop: 2 },
  btn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingVertical: 9,
    borderRadius: radius.md,
    borderWidth: 1,
  },
  btnAccept: { backgroundColor: p.operational, borderColor: p.operational },
  btnAcceptText: { ...t.bodyStrong, color: p.operationalOn, fontWeight: '700', fontSize: 13 },
  btnDecline: { backgroundColor: p.surface, borderColor: p.haze },
  btnDeclineText: { ...t.body, color: p.mute, fontWeight: '600', fontSize: 13 },
  secondaryRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
  secondarySep: { color: p.mute, fontSize: 13 },
  secondaryBtn: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingVertical: 4, paddingHorizontal: 6 },
  secondaryBtnText: { ...t.small, color: p.mute, fontSize: 12 },
});

// ── Requests pane ─────────────────────────────────────────────────────────────

function RequestsPane({
  requests,
  isCurrent,
  error,
  retry,
  loading,
  onAccept,
  onDecline,
  listHeader,
  bottomInset,
}: {
  requests: MessageRequest[];
  isCurrent: () => boolean;
  error: string | null;
  retry: () => void;
  loading: boolean;
  onAccept: (requestId: string) => Promise<{ ok: boolean; reason?: string; data: { status: string; threadId: string; alreadyAccepted?: boolean } | null }>;
  onDecline: (requestId: string) => Promise<{ ok: boolean; reason?: string; data: { status: string } | null }>;
  listHeader?: React.ReactElement;
  bottomInset: number;
}) {
  const { palette, styles: s } = useTelegraphTheme(makeStyles); const rc = useTelegraphStyles(makeRequestStyles);
  const active = React.useRef(true);
  useFocusEffect(useCallback(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []));
  const current = useCallback(() => active.current && isCurrent(), [isCurrent]);
  // Dedup by requestId in case the API returns duplicates
  const seen = new Set<string>();
  const uniqueRequests = loading || error ? [] : requests.filter((r) => {
    if (seen.has(r.requestId)) return false;
    seen.add(r.requestId);
    return true;
  });

  return (
    <FlatList keyboardShouldPersistTaps="handled"
      data={uniqueRequests}
      keyExtractor={(item) => item.requestId}
      contentContainerStyle={{ paddingBottom: bottomInset }}
      ListHeaderComponent={
        <>
          {listHeader}
          <View style={rc.safetyBar}>
            <ShieldOff size={13} color={palette.mute} />
            <Text style={rc.safetyText}>
              These people aren't in your circles yet. They won't know you've seen their request until you accept.
            </Text>
          </View>
        </>
      }
      ListEmptyComponent={
        loading ? (
          <View style={s.center}>
            <ActivityIndicator color={palette.operational} />
          </View>
        ) : error ? (
          <View style={s.center}>
            <Text accessibilityRole="alert" style={s.emptyBody}>{error}</Text>
            <Pressable accessibilityRole="button" onPress={retry} hitSlop={8}>
              <Text style={s.emptyTitle}>Retry requests</Text>
            </Pressable>
          </View>
        ) : (
          <View style={s.center}>
            <Text style={s.emptyTitle}>No pending requests</Text>
            <Text style={s.emptyBody}>
              Message requests from people you don't know yet will appear here.
            </Text>
          </View>
        )
      }
      renderItem={({ item }) => (
        <RequestCard
          request={item}
          current={current}
          onAccept={async () => {
            const res = await onAccept(item.requestId);
            if (!active.current || !isCurrent()) return;
            if (wasAlreadyAccepted(res) || res.data?.alreadyAccepted) showAlert(ALREADY_ACCEPTED_TITLE, 'You had already accepted this request.');
            if (!res.ok || !res.data?.threadId) {
              if (!wasAlreadyAccepted(res)) showAlert('Acceptance not confirmed', 'Check the latest requests and conversations before trying again.');
              return;
            }
            if (res.data.threadId) {
              const name = item.sender ? primaryIdentityText({ name: item.sender.name, handle: item.sender.handle }) : 'Chat';
              const params = new URLSearchParams({
                title: name,
                threadType: 'direct',
              });
              if (item.sender?.id) params.set('otherUserId', item.sender.id);
              router.push(`/messages/${res.data.threadId}?${params.toString()}`);
            }
          }}
          onDecline={async (afterBlock) => {
            const res = await onDecline(item.requestId);
            if (res.ok || !active.current || !isCurrent()) return;
            if (wasAlreadyAccepted(res)) { if (!afterBlock) showAlert(ALREADY_ACCEPTED_TITLE, 'You had already accepted this request, so it can no longer be declined.'); } else showAlert('Decline not confirmed', 'Check the latest requests before trying again.');
          }}
        />
      )}
    />
  );
}

// census T123/T124: the scheme's colours. Telegraph's own mark, unread counts,
// filter badges and the AI chip are ordinary emphasis — operational teal, not
// the vermilion §11.1 reserves for safety and urgent change.
const makeStyles = (p: TelegraphPalette) => StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: space.xl },

  header: {
    paddingHorizontal: space.xl,
    paddingTop: space.md,
    paddingBottom: space.sm,
  },
  headerBar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  composeBtn: { padding: space.xs },
  brandRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  brandIcon: {
    width: 28,
    height: 28,
    borderRadius: 8,
    backgroundColor: p.operational,
    alignItems: 'center',
    justifyContent: 'center',
  },
  brandName: { fontSize: 22, fontWeight: '800', color: p.recvText, letterSpacing: -0.5 },

  searchWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    marginHorizontal: space.xl,
    marginVertical: space.sm,
    backgroundColor: p.surfaceRaised,
    borderWidth: 1,
    borderColor: p.hairline,
    borderRadius: radius.pill,
    paddingHorizontal: space.md,
    height: 40,
  },
  searchIcon: { marginRight: space.sm },
  messageSearchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    marginHorizontal: space.xl,
    marginBottom: space.sm,
    paddingVertical: space.sm,
  },
  messageSearchText: { ...(typography.caption as object), color: p.operational, flexShrink: 1 },
  messageSearchModal: { flex: 1, backgroundColor: p.surface },
  searchInput: {
    flex: 1,
    height: 40,
    ...t.body, lineHeight: undefined,
    color: p.recvText,
  },

  chipsScroll: { flexGrow: 0, marginBottom: space.sm },
  chipsRow: { paddingHorizontal: space.xl, gap: space.sm },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: space.md,
    paddingVertical: 6,
    borderRadius: 20,
    backgroundColor: p.haze,
  },
  // The active chip inverts the surface: ink on light, light on dark.
  chipActive: { backgroundColor: p.recvText },
  chipText: { ...t.small, color: p.mute, fontWeight: '500' },
  chipTextActive: { color: p.surface },
  chipBadge: {
    minWidth: 16,
    height: 16,
    borderRadius: 8,
    backgroundColor: p.operational,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 3,
  },
  chipBadgeText: { fontSize: 10, fontWeight: '700', color: p.operationalOn },

  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingHorizontal: space.xl,
    paddingVertical: space.md,
  },
  rowPressed: { opacity: 0.6 },

  // Sizing/shape come from <Avatar size>; this carries layout only.
  avatarBox: { flexShrink: 0 },
  // The loading skeleton has no Avatar to size it, so it keeps its own.
  avatarSkeleton: { width: avatar.s48, height: avatar.s48, borderRadius: avatar.s48 / 2, backgroundColor: p.haze, flexShrink: 0 },
  skeletonBar: { backgroundColor: p.haze, borderRadius: 6 },
  groupAvatar: { borderRadius: 14, alignItems: 'center', justifyContent: 'center' },

  nameRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.sm },
  nameLeft: { flexDirection: 'row', alignItems: 'center', flex: 1, gap: 5, flexShrink: 1 },
  nameMeta: { flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 0 },
  name: { ...t.bodyStrong, color: p.recvText, flexShrink: 1, fontWeight: '600' },
  nameBold: { fontWeight: '700' },
  time: { ...t.small, color: p.mute, fontSize: 11 },

  typeBadge: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
  },
  typeBadgeText: { fontSize: 10, fontWeight: '600', letterSpacing: 0.2 },

  unreadBubble: {
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    backgroundColor: p.operational,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 4,
  },
  unreadText: { fontSize: 10, fontWeight: '700', color: p.operationalOn },

  // §19's "needs action" is deliberately NOT the unread colour: an unread
  // message is something to read, and this is something to answer. Same row,
  // different claim — an ink outline, not the teal fill. Not vermilion either:
  // §11.1 keeps that for safety and urgent change, and an answer owed is neither.
  needsActionTag: {
    alignSelf: 'flex-start',
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: p.recvText,
  },
  needsActionText: { fontSize: 10, fontWeight: '700', color: p.recvText },

  preview: { ...t.small, color: p.mute, flex: 1 },
  previewBold: { color: p.recvText, fontWeight: '600' },

  aiBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    paddingHorizontal: 5,
    paddingVertical: 2,
    borderRadius: 5,
    backgroundColor: p.operational,
  },
  aiBadgeText: { fontSize: 9, fontWeight: '700', color: p.operationalOn, letterSpacing: 0.3 },

  cityTag: {
    alignSelf: 'flex-start',
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
    backgroundColor: p.scheme === 'dark' ? '#173A3C' : '#E0EFEC',
    marginTop: 1,
  },
  cityTagText: { fontSize: 10, color: p.operational, fontWeight: '500' },

  sep: { height: 1, backgroundColor: p.haze, marginHorizontal: space.xl, opacity: 0.5 },

  sectionDivider: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingHorizontal: space.xl,
    paddingTop: space.md,
    paddingBottom: 4,
  },
  sectionDividerText: {
    fontSize: 10,
    fontFamily: 'Courier',
    fontWeight: '700',
    letterSpacing: 1.2,
    textTransform: 'uppercase',
    color: p.mute,
  },
  sectionDividerLine: { flex: 1, height: StyleSheet.hairlineWidth, backgroundColor: p.hairline },

  requestsRowIcon: {
    width: avatar.s48, height: avatar.s48,
    borderRadius: avatar.s48 / 2,
    backgroundColor: p.operational + '14',
    alignItems: 'center',
    justifyContent: 'center',
  },

  emptyWrap: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: space.xl, gap: space.md },
  emptyIcon: {
    width: 56,
    height: 56,
    borderRadius: 16,
    backgroundColor: p.operational + '14',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: space.sm,
  },
  emptyTitle: { ...t.bodyStrong, color: p.recvText, textAlign: 'center' },
  emptyBody: { ...t.body, color: p.mute, textAlign: 'center', lineHeight: 20 }, failedText: { color: '#B33' },
  emptyActions: { gap: space.sm, marginTop: space.sm, width: '100%' },
  emptyBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: p.haze,
    backgroundColor: p.surfaceRaised,
  },
  emptyBtnText: { ...t.body, color: p.recvText },
});

/** What a chat of several people is called while it has no title of its own. */
function untitledChat(threadType: ThreadSummary['threadType']): string {
  return threadType === 'trip' ? 'Trip Chat' : threadType === 'circle' ? 'Circle chat' : 'Group chat';
}
