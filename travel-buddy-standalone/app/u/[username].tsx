import React, { useState, useEffect, useCallback } from 'react';
import {
  View, Text, ScrollView, Pressable, ActivityIndicator, StyleSheet,
  Alert, Platform, Animated, RefreshControl,
} from 'react-native'; import { Modal, DraftInput, DraftDismiss } from '../../src/components/ui/Modal.tsx';
import PassportDocumentScreen from '../passport/[username]';
import { Redirect, useLocalSearchParams, useFocusEffect, router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context'; import { KeyboardSafeView } from '../../src/components/ui/KeyboardSafeView';
import {
  ArrowLeft, Users, UserCheck, UserPlus, UserMinus, Clock,
  MessageCircle, X, MoreVertical, ShieldAlert,
  Image as ImageIcon, Tag, Map as MapIcon, Info,
  Bookmark, BookmarkCheck, BellOff, Bell, Flag, Trophy, LayoutGrid,
} from 'lucide-react-native';
import type { LucideIcon } from 'lucide-react-native';
import { usePublicPassport } from '../../src/hooks/usePublicPassport';
import { useFollow } from '../../src/hooks/useFollow';
import { PrivateProfileWall, type PrivateProfilePreview } from '../../src/components/privacy/PrivateProfileWall';
import { useHighlightRingState, viewedHighlightIds } from '../../src/hooks/useHighlightRingState';
import { useFriendStatus } from '../../src/hooks/useFriends';
import { useMessagePermission } from '../../src/hooks/useMessaging';
import { openDirectThread } from '../../src/services/messaging'; import { chatNotOpened } from '../../src/features/telegraph/sharing/chatNotOpened.ts';
import { useSession } from '../../src/context/SessionContext';
import { PassportHero } from '../../src/components/PassportHero';
import { HighlightViewer } from '../../src/components/HighlightViewer';
import { PostcardsTab } from '../../src/components/PostcardsTab';
import { StampsTab } from '../../src/components/StampsTab';
import { StampButton } from '../../src/components/stamps/StampButton';
import { AboutTab } from '../../src/components/AboutTab';
import { MapTab } from '../../src/components/MapTab';
import { ProfileActivityTab } from '../../src/components/profile/ProfileActivityTab';
import { getProfileByHandle } from '../../src/services/friends';
import { UuidHandleRedirect, isUuidParam } from '../../src/components/profile/UuidHandleRedirect';
import { followUser } from '../../src/services/follows';
import { blockUser, getBlockStatus, unblockUser } from '../../src/services/blocks';
import { muteUser, unmuteUser, getMuteStatus } from '../../src/services/mutes'; import { forThisAccount } from '../../src/services/forThisAccount.ts';
import { saveProfile, unsaveProfile, getSaveStatus } from '../../src/services/saves';
import { submitReport, type ReportReason } from '../../src/services/reports';
import { useMenuFocusReturn } from '../../src/hooks/useMenuFocusReturn.ts';
import { ReportSheet } from '../../src/components/ReportSheet';
import { HostReviewsSummary } from '../../src/components/profile/HostReviewsSummary';
import { getPublicShowcase, type ShowcaseStamp } from '../../src/services/stampShowcase';
import { getBuddyProfileByUserId, type BuddyProfile } from '../../src/services/rentABuddy';
import type { PublicProfile } from '../../src/types/models';
import { color, space, radius, type as t, icon } from '../../src/theme/tokens';
import { PROFILE_NOT_FOUND_TITLE, PROFILE_NOT_FOUND_SUB } from '../../src/constants/profileScreenCopy';
import { resolveDisplayName, formatHandle, truncateDisplayName } from '../../src/utils/identity';
import { useNavBarScrollHandler } from '../../src/hooks/useNavBarCollapse';
import { NavBarFiller } from '../../src/hooks/useNavBarCollapse';
import { useMilestoneCelebration } from '../../src/hooks/useMilestoneCelebration';
import { TenKStampsBadge } from '../../src/components/TenKStampsBadge';
import { closeThenRun } from '../../src/lib/deferredNavigate';
import { errorCopy } from '../../src/lib/errorCopy';
import { PassportScrollView } from '../../src/components/passport/PassportScrollView.tsx';
type Tab = 'postcards' | 'activity' | 'stamps' | 'map' | 'about';
const TABS: { key: Tab; label: string; Icon: LucideIcon }[] = [
  { key: 'postcards', label: 'Postcards', Icon: ImageIcon },
  // TM-social PLAT-F14 — posts / trips / events / circles from /users/:username/*
  { key: 'activity',  label: 'Activity',  Icon: LayoutGrid },
  { key: 'stamps',    label: 'Stamps',    Icon: Tag },
  { key: 'map',       label: 'Map',       Icon: MapIcon },
  { key: 'about',     label: 'About',     Icon: Info },
];

interface SocialProfile {
  id: string;
  handle: string | null;
  name: string | null;
  openToMeet: boolean;
  isPrivate: boolean;
  isOwnProfile: boolean;
  spokenLanguages: string[];
  travelStyles: string[];
  travelPace: string | null;
  budgetStyle: string | null;
  travelGroupStyle: string[];
  lookingFor: string[];
  availabilityTags: string[];
  planningStyle: string | null;
  comfortLevel: string | null;
  reason: string | null;
}

// ── Friend action button ─────────────────────────────────────────────────────

function FriendButton({ userId, isOwn }: { userId: string; isOwn: boolean }) {
  const { status, loading, error, reload, send, accept, decline, cancel, remove } = useFriendStatus(isOwn ? null : userId);
  const [busy, setBusy] = useState(false);

  if (isOwn || !userId) return null;

  async function run(action: () => Promise<any>) {
    if (busy) return;
    setBusy(true);
    try {
      const res = await action();
      if (!res?.ok) Alert.alert('Could not update friendship', errorCopy(res?.message, 'Please try again.'));
      else if ((res.data as any)?.autoAccepted) Alert.alert("You're now friends", 'They had already sent you a request, so you are now connected.');
    } catch { Alert.alert('Could not update friendship', 'Please try again.'); }
    finally { setBusy(false); }
  }

  if (loading) {
    return <View style={st.actionBtn}><ActivityIndicator size="small" color={color.mute} /></View>;
  }
  if (error) return <Pressable style={st.actionBtn} accessibilityRole="button" onPress={() => { void reload(); }}><Text style={st.btnText}>Retry friendship status</Text></Pressable>;

  if (status === 'friends') {
    return (
      <Pressable
        style={[st.actionBtn, st.friendsBtnStyle]}
        accessibilityRole="button"
        disabled={busy}
        onPress={() => {
          Alert.alert(
            'Remove friend',
            'Are you sure you want to unfriend this person?',
            [
              { text: 'Cancel', style: 'cancel' },
              {
                text: 'Unfriend',
                style: 'destructive',
                onPress: forThisAccount(() => run(remove)),
              },
            ],
          );
        }}
      >
        <UserCheck size={15} color={color.signal} />
        <Text style={[st.btnText, { color: color.signal }]}>Friends</Text>
      </Pressable>
    );
  }

  if (status === 'outgoing_pending') {
    return (
      <Pressable style={[st.actionBtn, st.pendingBtnStyle]} accessibilityRole="button" accessibilityLabel="Friend request sent. Cancel request" accessibilityState={{ disabled: busy, busy }} onPress={() => run(cancel)} disabled={busy}>
        <Clock size={15} color={color.mute} />
        <Text style={[st.btnText, { color: color.mute }]}>{busy ? 'Cancelling…' : 'Friend Request Sent'}</Text>
      </Pressable>
    );
  }

  if (status === 'incoming_pending') {
    return (
      <View style={st.incomingRow}>
        <Pressable style={[st.actionBtn, st.acceptBtnStyle, { flex: 1 }]} accessibilityRole="button" accessibilityLabel="Accept" accessibilityState={{ disabled: busy, busy }} onPress={() => run(accept)} disabled={busy}>
          <Text style={[st.btnText, { color: '#fff' }]}>{busy ? '…' : 'Accept'}</Text>
        </Pressable>
        <Pressable style={[st.actionBtn, st.declineBtnStyle, { flex: 1 }]} accessibilityRole="button" accessibilityLabel="Decline" accessibilityState={{ disabled: busy, busy }} onPress={() => run(decline)} disabled={busy}>
          <Text style={[st.btnText, { color: color.ink }]}>{busy ? '…' : 'Decline'}</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <View>
    <Pressable style={[st.actionBtn, st.addFriendBtnStyle]} accessibilityRole="button" accessibilityLabel={busy ? 'Sending…' : 'Send Friend Request'} accessibilityState={{ disabled: busy, busy }} onPress={() => run(send)} disabled={busy}>
      <UserPlus size={15} color="#fff" />
      <Text style={[st.btnText, { color: '#fff' }]}>{busy ? 'Sending…' : 'Send Friend Request'}</Text>
    </Pressable>
    <Text style={{ color: color.mute, textAlign: 'center', marginTop: space.xs, fontSize: 12 }}>Following gets their updates. Friendship requires acceptance.</Text>
    </View>
  );
}

// ── Message button ───────────────────────────────────────────────────────────

function MessageButton({ userId, isOwn }: { userId: string; isOwn: boolean }) {
  const { verdict, loading, send, isCurrent, error, reload } = useMessagePermission(isOwn ? null : userId);
  const [showComposer, setShowComposer] = useState(false);
  const [previewText, setPreviewText] = useState(''); const dropRequest = () => { setShowComposer(false); setPreviewText(''); };
  const [busy, setBusy] = useState(false);
  const [opening, setOpening] = useState(false);
  const [sent, setSent] = useState(false);

  if (isOwn || !userId) return null;
  if (loading) return null;
  if (error) return <Pressable accessibilityRole="button" style={st.actionBtn} onPress={reload}>
    <Text style={st.btnText}>Retry message access</Text>
  </Pressable>;

  if (verdict === 'denied') {
    return (
      <View style={[st.actionBtn, st.disabledBtnStyle]}>
        <MessageCircle size={15} color={color.mute} />
        <Text style={[st.btnText, { color: color.mute }]}>Not accepting messages</Text>
      </View>
    );
  }

  if (verdict === 'allowed') {
    return (
      <Pressable accessibilityRole="button" accessibilityLabel="Message" accessibilityState={{ busy: opening }}
        style={[st.actionBtn, st.msgBtnStyle, opening && { opacity: 0.65 }]}
        disabled={opening}
        onPress={async () => {
          if (!isCurrent()) return;
          setOpening(true);
          const res = await openDirectThread(userId);
          if (!isCurrent()) return;
          setOpening(false);
          if (res.ok && res.data?.threadId) {
            router.push(`/messages/${res.data.threadId}?threadType=direct&otherUserId=${encodeURIComponent(userId)}` as any);
          } else {
            Alert.alert("Couldn't start conversation", chatNotOpened(res));
          }
        }}
      >
        {opening
          ? <ActivityIndicator size="small" color={color.ink} style={{ marginRight: 4 }} />
          : <MessageCircle size={15} color={color.ink} />
        }
        <Text style={[st.btnText, { color: color.ink }]}>Message</Text>
      </Pressable>
    );
  }

  if (verdict === 'requires_request') {
    if (sent) {
      return (
        <View style={[st.actionBtn, st.pendingBtnStyle]}>
          <MessageCircle size={15} color={color.mute} />
          <Text style={[st.btnText, { color: color.mute }]}>Request sent</Text>
        </View>
      );
    }

    return (
      <>
        <Pressable accessibilityRole="button" style={[st.actionBtn, st.msgBtnStyle]} onPress={() => setShowComposer(true)}>
          <MessageCircle size={15} color={color.ink} />
          <Text style={[st.btnText, { color: color.ink }]}>Message</Text>
        </Pressable>

        <Modal visible={showComposer} transparent animationType="slide" onRequestClose={dropRequest}>
          <KeyboardSafeView style={st.modalOverlay} contentContainerStyle={{ flexGrow: 1, justifyContent: 'flex-end' }} scrollViewProps={{ bounces: false }}>
            <View style={st.modalCard}>
              <View style={st.modalHeader}>
                <Text style={st.modalTitle}>Send a message request</Text>
                <DraftDismiss accessibilityRole="button" accessibilityLabel="Close message request" onPress={dropRequest} hitSlop={12}>
                  <X size={20} color={color.ink} />
                </DraftDismiss>
              </View>
              <DraftInput
                style={st.composerInput}
                placeholder="Introduce yourself… (optional)" accessibilityLabel="Message request (optional)"
                placeholderTextColor={color.mute}
                value={previewText}
                onChangeText={setPreviewText}
                maxLength={280}
                multiline
                numberOfLines={3}
              />
              <Pressable accessibilityRole="button"
                style={[st.actionBtn, st.addFriendBtnStyle, { marginTop: space.sm }]}
                disabled={busy}
                onPress={async () => {
                  setBusy(true);
                  const res = await send(previewText.trim() || undefined);
                  if (!isCurrent()) return;
                  setBusy(false);
                  if (res.ok) {
                    setSent(true);
                    setShowComposer(false);
                  } else {
                    Alert.alert('Error', errorCopy(res.message, 'Could not send request'));
                  }
                }}
              >
                <Text style={[st.btnText, { color: '#fff' }]}>
                  {busy ? 'Sending…' : 'Send Request'}
                </Text>
              </Pressable>
            </View>
          </KeyboardSafeView>
        </Modal>
      </>
    );
  }

  return null;
}

// ── Kebab / action menu ───────────────────────────────────────────────────────

const REPORT_REASONS: { code: ReportReason; label: string }[] = [
  { code: 'harassment',     label: 'Harassment or bullying' },
  { code: 'spam',           label: 'Spam' },
  { code: 'hate_speech',    label: 'Hate speech' },
  { code: 'violence',       label: 'Violence or dangerous content' },
  { code: 'impersonation',  label: 'Impersonation' },
  { code: 'nudity',         label: 'Nudity or explicit content' },
  { code: 'misinformation', label: 'Misinformation' },
  { code: 'other',          label: 'Other' },
];

function KebabMenu({
  userId, name, handle, onBlocked,
}: { userId: string; name: string | null; handle: string | null; onBlocked: () => void }) {
  const [open, setOpen] = useState(false);
  const menuFocus = useMenuFocusReturn(open);
  const dismissMenu = () => { menuFocus.request(); setOpen(false); };
  const [blocking, setBlocking] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [isSaved, setIsSaved] = useState(false);
  const [statusLoading, setStatusLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  const [reportSheetVisible, setReportSheetVisible] = useState(false);

  const displayName = truncateDisplayName(resolveDisplayName({ name, handle }));

  useEffect(() => {
    if (!open) return;
    setStatusLoading(true);
    Promise.all([getMuteStatus(userId), getSaveStatus(userId)])
      .then(([muteRes, saveRes]) => {
        if (muteRes.ok && muteRes.data) setIsMuted(muteRes.data.muted);
        if (saveRes.ok && saveRes.data) setIsSaved(saveRes.data.isSaved);
      })
      .catch(() => {})
      .finally(() => setStatusLoading(false));
  }, [open, userId]);

  function handleBlock() {
    setOpen(false);
    Alert.alert(
      'Block user',
      `Block ${displayName}? They won't be able to message you, follow you, or see your profile. You can unblock them any time in Settings.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Block',
          style: 'destructive',
          onPress: forThisAccount(async () => {
            setBlocking(true);
            const res = await blockUser(userId);
            setBlocking(false);
            if (res.ok) {
              onBlocked();
            } else {
              Alert.alert('Error', errorCopy(res.error, 'Could not block user'));
            }
          }),
        },
      ],
    );
  }

  async function handleMuteToggle() {
    setOpen(false);
    setBusy('mute');
    const wasMuted = isMuted;
    setIsMuted(!wasMuted);
    const res = wasMuted ? await unmuteUser(userId) : await muteUser(userId);
    setBusy(null);
    if (!res.ok) {
      setIsMuted(wasMuted);
      Alert.alert('Error', errorCopy(res.error, `Could not ${wasMuted ? 'unmute' : 'mute'} user`));
    }
  }

  async function handleSaveToggle() {
    setOpen(false);
    setBusy('save');
    const wasSaved = isSaved;
    setIsSaved(!wasSaved);
    const res = wasSaved ? await unsaveProfile(userId) : await saveProfile(userId);
    setBusy(null);
    if (!res.ok) {
      setIsSaved(wasSaved);
      Alert.alert('Error', errorCopy(res.error, `Could not ${wasSaved ? 'unsave' : 'save'} profile`));
    }
  }

  function handleReport() {
    closeThenRun(() => setOpen(false), () => setReportSheetVisible(true));
  }

  return (
    <>
      <Pressable ref={menuFocus.opener} accessibilityRole="button" accessibilityLabel="More options"
        accessibilityState={{ expanded: open, busy: blocking }}
        hitSlop={12} onPress={() => setOpen(true)} style={{ padding: 4 }} disabled={blocking}>
        {blocking
          ? <ActivityIndicator size="small" color={color.mute} />
          : <MoreVertical size={20} color={color.mute} />}
      </Pressable>

      {/* Dropdown menu */}
      <Modal visible={open} transparent animationType="fade" onRequestClose={dismissMenu} onDismiss={menuFocus.onDismiss}>
        <View style={st.menuOverlay} accessibilityViewIsModal onAccessibilityEscape={dismissMenu}>
          <Pressable style={StyleSheet.absoluteFill} accessibilityRole="button" accessibilityLabel="Close profile menu" onPress={dismissMenu} />
          <View style={st.menuCard}>
            <Pressable
              style={st.menuItem}
              accessibilityRole="button" accessibilityLabel={isSaved ? 'Saved' : 'Save profile'} accessibilityState={{ selected: isSaved, busy: statusLoading || busy === 'save' }}
              onPress={handleSaveToggle}
              disabled={statusLoading || busy === 'save'}
            >
              {isSaved
                ? <BookmarkCheck size={16} color={color.signal} />
                : <Bookmark size={16} color={color.mute} />}
              <Text style={[st.menuItemText, isSaved && { color: color.signal }]}>
                {isSaved ? 'Saved' : 'Save profile'}
              </Text>
            </Pressable>
            <Pressable
              style={[st.menuItem, st.menuItemBorder]}
              accessibilityRole="button" accessibilityLabel={isMuted ? 'Unmute' : 'Mute'} accessibilityState={{ selected: isMuted, busy: statusLoading || busy === 'mute' }}
              onPress={handleMuteToggle}
              disabled={statusLoading || busy === 'mute'}
            >
              {isMuted
                ? <Bell size={16} color={color.mute} />
                : <BellOff size={16} color={color.mute} />}
              <Text style={st.menuItemText}>{isMuted ? 'Unmute' : 'Mute'}</Text>
            </Pressable>
            <Pressable style={[st.menuItem, st.menuItemBorder]} accessibilityRole="button" onPress={handleReport}>
              <Flag size={16} color={color.warn} />
              <Text style={[st.menuItemText, { color: color.warn }]}>Report</Text>
            </Pressable>
            <Pressable style={[st.menuItem, st.menuItemBorder]} accessibilityRole="button" onPress={handleBlock}>
              <ShieldAlert size={16} color={color.signal} />
              <Text style={[st.menuItemText, { color: color.signal }]}>Block user</Text>
            </Pressable>
          </View>
        </View>
      </Modal>

      <ReportSheet
        visible={reportSheetVisible}
        onClose={() => setReportSheetVisible(false)}
        subjectType="user"
        subjectId={userId}
        subjectUserId={userId}
        subjectName={displayName}
      />
    </>
  );
}

// ── About section rows ───────────────────────────────────────────────────────

function AboutRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <View style={st.aboutRow}>
      <Text style={st.aboutLabel}>{label}</Text>
      <View style={st.aboutChips}>{children}</View>
    </View>
  );
}

function InfoChip({ label, accent = false }: { label: string; accent?: boolean }) {
  return (
    <View style={[st.infoChip, accent && st.infoChipAccent]}>
      <Text style={[st.infoChipText, accent && st.infoChipTextAccent]}>{label}</Text>
    </View>
  );
}

// ── Host reviews summary ─────────────────────────────────────────────────────

function BuddySection({ userId, refreshKey }: { userId: string; refreshKey?: number }) {
  const [loading, setLoading] = useState(false);
  const [buddy, setBuddy] = useState<BuddyProfile | null>(null);

  useEffect(() => {
    setLoading(true);
    getBuddyProfileByUserId(userId)
      .then((res) => {
        setLoading(false);
        if (res.ok && res.data?.buddy) setBuddy(res.data.buddy);
      })
      .catch(() => setLoading(false));
  }, [userId, refreshKey]);

  if (loading) return <ActivityIndicator size="small" color={color.mute} style={{ marginVertical: space.md }} />;
  // Only show card for active/approved buddies; pending/suspended/rejected show nothing to visitors
  if (!buddy || buddy.status !== 'active') return null;

  return (
    <View style={buddyCardStyles.card}>
      <View style={buddyCardStyles.headerRow}>
        <View style={buddyCardStyles.badge}>
          <Text style={buddyCardStyles.badgeText}>Rent-a-Buddy</Text>
        </View>
        {buddy.averageRating != null && (
          <Text style={buddyCardStyles.rating}>★ {buddy.averageRating.toFixed(1)}</Text>
        )}
      </View>
      <Text style={buddyCardStyles.title} numberOfLines={2}>
        {buddy.tagline ?? 'Available as your travel buddy'}
      </Text>
      <View style={{ flexDirection: 'row', gap: space.sm, marginTop: 4 }}>
        <Pressable accessibilityRole="button"
          style={({ pressed }) => [buddyCardStyles.btn, { flex: 1 }, pressed && { opacity: 0.75 }]}
          onPress={() => router.push(`/(rent-a-buddy)/buddy/${buddy.id}` as any)}
        >
          <Text style={buddyCardStyles.btnText}>View profile</Text>
        </Pressable>
        <Pressable accessibilityRole="button"
          style={({ pressed }) => [buddyCardStyles.btn, buddyCardStyles.bookBtn, { flex: 1 }, pressed && { opacity: 0.75 }]}
          onPress={() => router.push({ pathname: '/(rent-a-buddy)/checkout' as any, params: { buddyId: buddy.id } })}
        >
          <Text style={buddyCardStyles.btnText}>Book {buddy.displayName?.split(' ')[0] ?? 'Buddy'}</Text>
        </Pressable>
      </View>
    </View>
  );
}

const buddyCardStyles = StyleSheet.create({
  card: {
    backgroundColor: color.paperRaised, borderRadius: radius.md,
    borderWidth: 1, borderColor: color.haze,
    padding: space.lg, gap: space.sm,
  },
  headerRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  badge: {
    backgroundColor: color.deep, borderRadius: radius.pill,
    paddingHorizontal: space.md, paddingVertical: 4,
  },
  badgeText: { ...t.stamp, color: color.onInk, fontWeight: '700', fontSize: 10 },
  rating: { ...t.bodyStrong, color: color.ink, fontSize: 13 },
  title: { ...t.body, color: color.ink },
  btn: {
    backgroundColor: color.ink, borderRadius: radius.pill,
    paddingVertical: 10, alignItems: 'center', marginTop: 4,
  },
  bookBtn: { backgroundColor: color.signal },
  btnText: { ...t.small, color: color.onInk, fontWeight: '700' },
});

// ── Main screen ──────────────────────────────────────────────────────────────

/**
 * On web, the public profile URL (/u/<username> — the share-link web fallback)
 * renders the passport document design so the brand matches the mobile
 * passport screen: cream paper, ink top rule, MRZ stripe, verified seal,
 * document tab bar. Native in-app profile viewing keeps the full social screen.
 */
export default function PublicPassportScreen() {
  const { username, stamp } = useLocalSearchParams<{ username: string; stamp?: string }>();
  if (typeof stamp === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(stamp)) {
    return <Redirect href={{pathname: '/stamp/[stampId]', params: {stampId: stamp}}} />;
  }
  // BETA: some producers still link /u/<uuid> (saved profile collections,
  // discovery rows for handle-less accounts, older push payloads). Resolve the
  // id to the canonical handle and replace the route before rendering either
  // variant, so every downstream fetch — including the embedded
  // PassportDocumentScreen on web — sees a handle, never a raw uuid.
  if (isUuidParam(username)) {
    return <UuidHandleRedirect userId={username} pathPrefix="/u" />;
  }
  if (Platform.OS === 'web') {
    return <PassportDocumentScreen />;
  }
  return <PublicPassportScreenNative />;
}

function PublicPassportScreenNative() {
  const { username } = useLocalSearchParams<{ username: string }>();
  const { userId: currentUserId, sessionRevision } = useSession();

  const { profile, postcards, loading, error, isPrivate, previewProfile, isFriend, friendRequestPending, privateProfileId, notFound, isBlocked, blockedTargetId, postcardSentinel, reload: reloadPassport } = usePublicPassport(username ?? '');
  const [refreshing, setRefreshing] = useState(false);
  // Use privateProfileId as fallback so the Follow button works on the private-profile header.
  const follow = useFollow(profile?.id ?? privateProfileId ?? null);
  const ringState = useHighlightRingState(profile?.id ?? null);

  const [highlightViewerOpen, setHighlightViewerOpen] = useState(false);
  const [sessionAllViewed, setSessionAllViewed] = useState(false);
  const [tab, setTab] = useState<Tab>('postcards');
  // Tracks whether the viewer just sent a request this session so the header
  // badge can flip to "Pending" without waiting for a full data reload.
  const [requestSent, setRequestSent] = useState(false);
  // Tracks in-flight follow-request (for the PassportHero badge loading state).
  const [followRequestBusy, setFollowRequestBusy] = useState(false);
  // Public stamp showcase — used to union with postcards for Countries/Cities
  // counts (BZ): most postcards never carry a tagged location, so counting
  // from postcards alone under-reports vs. the owner's own passport view.
  const [buddyRefreshKey, setBuddyRefreshKey] = useState(0);
  const [showcaseItems, setShowcaseItems] = useState<ShowcaseStamp[] | null>(null);
  const loadShowcase = useCallback(() => {
    if (!username) return Promise.resolve();
    return getPublicShowcase(username).then((items) => setShowcaseItems(items)).catch(() => {});
  }, [username]);
  useEffect(() => {
    setShowcaseItems(null);
    void loadShowcase();
  }, [loadShowcase]);

  // Social profile (friend/block/about data) loaded via the friends service
  const [social, setSocial] = useState<SocialProfile | null>(null);
  const [socialLoading, setSocialLoading] = useState(false);
  const [isBlockedRelation, setIsBlockedRelation] = useState(false);
  const [iBlockedThem, setIBlockedThem] = useState(false);
  const [isMutedByMe, setIsMutedByMe] = useState(false);

  // Handles the follow-request tap from both the PassportHero badge and the
  // PrivateProfileWall button — shared so state stays in sync between them.
  const handleSendRequest = useCallback(async () => {
    const uid = previewProfile?.id ?? privateProfileId ?? social?.id;
    if (!uid || followRequestBusy || requestSent || friendRequestPending) return;
    setFollowRequestBusy(true);
    const res = await followUser(uid);
    setFollowRequestBusy(false);
    if (res.ok) {
      setRequestSent(true);
    } else {
      Alert.alert('Could not send request', errorCopy(res.message, 'Please try again.'));
    }
  }, [previewProfile?.id, privateProfileId, social?.id, followRequestBusy, requestSent, friendRequestPending]);

  // loadSocial has no parameter — it derives userId from the getProfileByHandle response.
  // It runs on username (not profile?.id) so blocked users are detected even when
  // the passport endpoint returns a blocked sentinel (profile is null in that case).
  const loadSocial = useCallback(async () => {
    if (!username) return;
    setSocialLoading(true);

    const res = await getProfileByHandle(username).catch(() => ({ ok: false, data: null }));
    const d: any = res.ok && res.data ? res.data : null;

    // Handle blocked sentinel from the by-handle endpoint:
    // { unavailable: true, reason: "blocked", isBlocker: boolean }
    // isBlocker = true  → viewer blocked the target (I blocked them)
    // isBlocker = false → target blocked the viewer (they blocked me)
    if (res.ok && res.data && (res.data as any).unavailable === true) {
      const reason = (res.data as any).reason;
      if (reason === 'blocked') {
        const isBlocker = (res.data as any).isBlocker === true;
        setIsBlockedRelation(true);
        setIBlockedThem(isBlocker);
      }
      setSocialLoading(false);
      return;
    }

    if (d && d.id) {
      setSocial({
        id: d.id,
        handle: d.handle ?? null,
        name: d.name ?? null,
        openToMeet: d.openToMeet ?? false,
        isPrivate: d.isPrivate ?? false,
        isOwnProfile: d.isOwnProfile ?? (d.id === currentUserId),
        spokenLanguages: d.spokenLanguages ?? [],
        travelStyles: d.travelStyles ?? [],
        travelPace: d.travelPace ?? null,
        budgetStyle: d.budgetStyle ?? null,
        travelGroupStyle: d.travelGroupStyle ?? [],
        lookingFor: d.lookingFor ?? [],
        availabilityTags: d.availabilityTags ?? [],
        planningStyle: d.planningStyle ?? null,
        comfortLevel: d.comfortLevel ?? null,
        reason: d.reason ?? null,
      });
    }

    const userId = d?.id as string | undefined;
    if (userId && userId !== currentUserId) {
      const [blockRes, muteRes] = await Promise.all([
        getBlockStatus(userId).catch(() => ({ ok: false, data: null })),
        getMuteStatus(userId).catch(() => ({ ok: false, data: null })),
      ]);
      if (blockRes.ok && blockRes.data) {
        const bd = blockRes.data as any;
        setIsBlockedRelation(bd.iBlocked || bd.theyBlockedMe);
        setIBlockedThem(bd.iBlocked === true);
      }
      if (muteRes.ok && muteRes.data) {
        setIsMutedByMe((muteRes.data as any).muted ?? false);
      }
    }

    setSocialLoading(false);
  }, [username, currentUserId]);

  const handleUnblock = useCallback(async () => {
    // blockedTargetId comes from the hook (passport blocked sentinel).
    // Fall back to social?.id (loaded by loadSocial) or profile?.id (normal profile).
    const targetId = blockedTargetId ?? social?.id ?? profile?.id;
    if (!targetId) return;
    const res = await unblockUser(targetId);
    if (res.ok) {
      setIsBlockedRelation(false);
      setIBlockedThem(false);
    } else {
      Alert.alert('Error', 'Could not unblock. Please try again.');
    }
  }, [blockedTargetId, social?.id, profile?.id]);

  // Load social data whenever the username changes.
  // Triggers even when the passport endpoint returns a blocked sentinel (profile is null).
  useEffect(() => {
    if (username) {
      loadSocial();
    }
  }, [username, loadSocial]);

  // Reload social data on focus (friend/block/mute state may have changed).
  useFocusEffect(useCallback(() => {
    if (username) {
      loadSocial();
    }
  }, [username, loadSocial]));

  // Reset per-username state when navigating to a different user's profile.
  useEffect(() => {
    setSessionAllViewed(false);
    setSocial(null);
    setIsBlockedRelation(false);
    setIsMutedByMe(false);
    setIBlockedThem(false);
  }, [username]);

  // Pull-to-refresh: re-fetches passport, social (friend/block/mute), and
  // stamp showcase data. refreshing clears once the passport hook's own
  // loading flag comes back down (it never resets to true on a reload()).
  const handleRefresh = useCallback(() => {
    setRefreshing(true);
    reloadPassport();
    loadSocial();
    void loadShowcase();
    setBuddyRefreshKey((k) => k + 1);
  }, [reloadPassport, loadSocial, loadShowcase]);
  useEffect(() => {
    if (refreshing && !loading && !socialLoading) setRefreshing(false);
  }, [refreshing, loading, socialLoading]);

  function handleViewerClose() {
    setHighlightViewerOpen(false);
    const highlights = ringState?.highlights ?? [];
    if (highlights.length > 0 && highlights.every((h) => viewedHighlightIds.has(h.id))) {
      setSessionAllViewed(true);
    }
  }

  const insets = useSafeAreaInsets();
  const navBarScrollHandler = useNavBarScrollHandler();

  const isOwn = social?.isOwnProfile ?? profile?.isOwnProfile ?? (profile?.id === currentUserId);

  // Stamps Earned — public passport response; null / stampsEarnedUnavailable (server could not count) shows "—", never 0, and skips the milestone hook.
  const stampsEarned: number | null = typeof (profile as any)?.stampsEarned === 'number' && (profile as any)?.stampsEarnedUnavailable !== true ? (profile as any).stampsEarned : null;

  // Milestone celebration hook — only fires for the profile owner.
  const {
    activeMilestone,
    sparkle: milestoneSparkle,
    inkRing: milestoneInkRing,
    confetti: milestoneConfetti,
    onDismiss: onMilestoneDismiss,
  } = useMilestoneCelebration(profile !== null ? stampsEarned : null, isOwn);

  // Auto-dismiss the celebration banner after 4 s so users don't have to tap.
  useEffect(() => {
    if (activeMilestone === null) return;
    const timer = setTimeout(onMilestoneDismiss, 4000);
    return () => clearTimeout(timer);
  }, [activeMilestone, onMilestoneDismiss]);

  // About tab is only accessible once social checks have resolved and the viewer
  // is neither blocked nor viewing a private profile they don't follow.
  const canViewAbout = isOwn || (!socialLoading && !social?.isPrivate && !isBlockedRelation);
  const rawHandle = (social?.handle ?? username ?? '').replace(/^@+/, '');
  const displayHandle = rawHandle;
  const displayName = truncateDisplayName(resolveDisplayName({
    name: social?.name,
    displayName: (profile && 'displayName' in profile) ? profile.displayName : null,
    username: username ?? undefined,
  }));

  // The Followers count and "Following N" pill were plain text although
  // /followers and /following take a userId. They open those lists now —
  // except on a private profile the viewer may not see (the server answers
  // such a list empty anyway), where they stay text.
  const canOpenFollowLists = isOwn || (!socialLoading && !isBlockedRelation && (!social?.isPrivate || isFriend));
  const openFollowList = (list: 'followers' | 'following') => {
    if (!profile?.id) return;
    const title = encodeURIComponent(displayName);
    router.push(`/${list}?userId=${profile.id}&title=${title}` as any);
  };
  const exitAfterBlock = useExitAfterBlock(username);
  const navHeader = (
    <View style={styles.header}>
      <Pressable onPress={returnFromProfile} accessibilityRole="button" accessibilityLabel="Back" style={styles.backBtn} hitSlop={8}>
        <ArrowLeft size={22} color={color.ink} />
      </Pressable>
      <Text style={styles.headerTitle} numberOfLines={1}>
        {displayHandle ? `@${displayHandle}` : displayName}
      </Text>
      {!isOwn && profile?.id && social ? (
        <View style={styles.headerActions}>
          <StampButton
            entityType="profile"
            entityId={profile.id}
            initialCount={0}
            initialIsStamped={false}
            iconSize={18}
          />
          <KebabMenu
            key={profile.id}
            userId={profile.id}
            name={social.name}
            handle={social.handle}
            onBlocked={exitAfterBlock}
          />
        </View>
      ) : (
        <View style={{ width: 38 }} />
      )}
    </View>
  );

  async function handleUnmuteFromBadge() {
    if (!profile?.id) return;
    Alert.alert(
      'Unmute',
      `Unmute ${displayName}? They will be able to reach you again based on your privacy settings.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Unmute',
          onPress: forThisAccount(async () => {
            const res = await unmuteUser(profile.id);
            if (res.ok) {
              setIsMutedByMe(false);
            } else {
              Alert.alert('Error', errorCopy(res.error, 'Could not unmute user'));
            }
          }),
        },
      ],
    );
  }

  const renderContent = () => {
    if (loading) {
      return (
        <View style={{ flex: 1 }}>
          {navHeader}
          <View style={styles.center}>
            <ActivityIndicator color={color.signal} />
          </View>
        </View>
      );
    }

    if (notFound) {
      return (
        <View style={{ flex: 1 }}>
          {navHeader}
          <View style={styles.center}>
            <Text style={styles.stateIcon}>👤</Text>
            <Text style={styles.stateTitle}>{PROFILE_NOT_FOUND_TITLE}</Text>
            <Text style={styles.stateSub}>{PROFILE_NOT_FOUND_SUB}</Text>
          </View>
        </View>
      );
    }

    if (isBlocked || isBlockedRelation) {
      return (
        <View style={{ flex: 1 }}>
          {navHeader}
          <View style={styles.center}>
            <ShieldAlert size={40} color={color.haze} />
            <Text style={styles.stateTitle}>This user is unavailable</Text>
            <Text style={styles.stateSub}>You can't view this profile.</Text>
            {iBlockedThem && (
              <Pressable accessibilityRole="button"
                style={{ marginTop: space.md, paddingHorizontal: space.xl, paddingVertical: 10, borderRadius: 20, borderWidth: 1, borderColor: color.haze }}
                onPress={handleUnblock}
              >
                <Text style={{ fontSize: 13, color: color.mute, fontWeight: '600' }}>Unblock</Text>
              </Pressable>
            )}
          </View>
        </View>
      );
    }

    if (isPrivate && !isFriend) {
      const wallProfile: PrivateProfilePreview = {
        id: previewProfile?.id ?? privateProfileId ?? social?.id ?? '',
        handle: previewProfile?.handle ?? username ?? null,
        displayName: previewProfile?.displayName ?? null,
        avatarUrl: previewProfile?.avatarUrl ?? null,
      };
      // The passport header (avatar, name, @handle) is always public — users
      // cannot hide it. Build a minimal PublicProfile shape so PassportHero
      // renders the header normally; isPrivateView=true suppresses only the
      // private content (bio, location, interests, MRZ, badges).
      const previewAsProfile: PublicProfile = {
        id: wallProfile.id,
        username: wallProfile.handle,
        displayName: wallProfile.displayName,
        bio: null,
        avatarUrl: wallProfile.avatarUrl,
        homeCity: null,
        homeCountry: null,
        travelStyle: null,
        interests: [],
        verified: false,
        verificationStatus: 'unverified',
        verifiedAt: null,
        passportVisibility: 'private',
        createdAt: null,
      };
      return (
        <View style={{ flex: 1 }}>
          {navHeader}
          <ScrollView
            testID="main-scroll"
            showsVerticalScrollIndicator={false}
            refreshControl={
              <RefreshControl refreshing={refreshing} onRefresh={handleRefresh} tintColor={color.signal} />
            }
          >
            {/* Header is always visible — private only gates the content below */}
            <PassportHero
              profile={previewAsProfile}
              isOwner={false}
              isPrivateView={true}
              privatePendingRequest={friendRequestPending || requestSent}
              onFollowPress={isOwn ? undefined : handleSendRequest}
              followLoading={followRequestBusy}
            />
            {/* Lock message + CTA below the always-visible header */}
            <PrivateProfileWall
              profile={wallProfile}
              friendRequestPending={friendRequestPending || requestSent}
              isOwnProfile={isOwn}
              onRequestSent={() => setRequestSent(true)}
            />
          </ScrollView>
        </View>
      );
    }

    if (error) {
      return (
        <View style={{ flex: 1 }}>
          {navHeader}
          <View style={styles.center}>
            <Text style={styles.stateTitle}>Couldn't load Passport</Text>
            <Text style={styles.stateSub}>{error}</Text>
          </View>
        </View>
      );
    }

    if (!profile) return <View style={{ flex: 1 }}>{navHeader}</View>;

    const countries = new Set([
      ...postcards.map((c) => c.locationCountry).filter(Boolean),
      ...(showcaseItems ?? []).map((s) => s.country).filter(Boolean),
    ]).size;
    const cities = new Set([
      ...postcards.map((c) => c.locationCity).filter(Boolean),
      ...(showcaseItems ?? []).map((s) => s.city).filter(Boolean),
    ]).size;

    const followContext = !isOwn && !follow.loading
      ? (follow.isFollowing && follow.followsYou)
        ? 'Mutual'
        : follow.followsYou
        ? 'Follows you'
        : follow.isFollowing
        ? 'You follow'
        : undefined
      : undefined;

    return (
      <PassportScrollView
        style={{ flex: 1, backgroundColor: color.paper }}
        contentContainerStyle={{ paddingTop: 0, paddingBottom: space.xxxl }}
        showsVerticalScrollIndicator={false}
        onScroll={navBarScrollHandler}
        scrollEventThrottle={16}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={handleRefresh} tintColor={color.signal} />
        }
        testID="main-scroll"
      >
        {navHeader}
        <PassportHero
          profile={profile}
          isOwner={isOwn}
          isFollowing={follow.isFollowing}
          followLoading={follow.loading || follow.toggling}
          followContext={followContext}
          onFollowPress={!isOwn ? follow.toggle : undefined}
          hasHighlights={ringState?.hasActive}
          allHighlightsViewed={(ringState?.allViewed ?? false) || sessionAllViewed}
          onHighlightRingPress={ringState?.hasActive ? () => setHighlightViewerOpen(true) : undefined}
        />

        {/* Match reason badge — only shown to other users when a shared signal exists */}
        {!isOwn && social?.reason && (
          <View style={styles.reasonBadge}>
            <Text style={styles.reasonText}>✈ {social.reason}</Text>
          </View>
        )}

        {/* Muted badge — tappable, shown when the viewer has muted this profile */}
        {!isOwn && isMutedByMe && (
          <Pressable accessibilityRole="button" style={styles.mutedBadge} onPress={handleUnmuteFromBadge}>
            <BellOff size={12} color={color.mute} />
            <Text style={styles.mutedBadgeText}>Muted · tap to unmute</Text>
          </Pressable>
        )}

        {/* Stats row */}
        <View style={styles.statsRow}>
          {[
            { n: postcards.length, label: 'Postcards', singular: 'Postcard' },
            { n: countries, label: 'Countries', singular: 'Country' },
            { n: cities, label: 'Cities', singular: 'City' },
            { n: follow.loading ? '—' : follow.followersCount ?? '—', label: 'Followers', singular: 'Follower', onPress: canOpenFollowLists ? () => openFollowList('followers') : undefined },
            { n: stampsEarned ?? '—', label: 'Stamps Earned', singular: 'Stamp Earned' },
          ].map((item, i) => (
            <React.Fragment key={item.label}>
              {i > 0 && <View style={styles.statsDivider} />}
              <Pressable
                style={styles.statsCell}
                onPress={item.onPress}
                disabled={!item.onPress}
                accessibilityRole={item.onPress ? 'button' : undefined}
                testID={item.onPress ? `stats-open-${item.label}` : undefined}
              >
                <Text style={styles.statsN} testID={`stats-n-${item.label}`}>
                  {item.n}
                </Text>
                <Text style={styles.statsL} numberOfLines={1} adjustsFontSizeToFit>{item.n === 1 ? item.singular : item.label}</Text>
              </Pressable>
            </React.Fragment>
          ))}
        </View>

        {/* Milestone celebration banner — shown once per crossing, auto-dismissed */}
        {activeMilestone !== null && (() => {
          const celebAnim = activeMilestone >= 10000 ? milestoneConfetti
            : activeMilestone >= 1000 ? milestoneInkRing
            : milestoneSparkle;
          return (
            <Animated.View style={[styles.milestoneBanner, {
              opacity: celebAnim,
              transform: [{ scale: celebAnim.interpolate({ inputRange: [0, 1], outputRange: [0.88, 1] }) }],
            }]}>
              <Text style={styles.milestoneBannerEmoji}>
                {activeMilestone >= 10000 ? '🌏' : activeMilestone >= 1000 ? '🎉' : '✨'}
              </Text>
              <View style={{ flex: 1 }}>
                <Text style={styles.milestoneBannerTitle}>
                  {activeMilestone.toLocaleString()} Stamps Earned!
                </Text>
                <Text style={styles.milestoneBannerSub}>
                  {activeMilestone >= 10000
                    ? "You're a Rumazi legend!"
                    : activeMilestone >= 1000
                    ? 'An incredible milestone!'
                    : 'Keep exploring!'}
                </Text>
              </View>
              <Pressable accessibilityRole="button" accessibilityLabel="Dismiss milestone" onPress={onMilestoneDismiss} hitSlop={14}>
                <X size={16} color="#92400E" />
              </Pressable>
            </Animated.View>
          );
        })()}

        {/* Featured by Portava trophy row */}
        {(profile as any)?.featuredCount != null && (profile as any).featuredCount > 0 && (
          <View style={styles.trophyRow}>
            <Trophy size={13} color="#D97706" />
            <Text style={styles.trophyText}>
              Featured by Rumazi · {(profile as any).featuredCount} {(profile as any).featuredCount === 1 ? 'time' : 'times'}
            </Text>
            <Pressable accessibilityRole="button"
              onPress={() => router.push('/featured' as any)}
              hitSlop={6}
            >
              <Text style={styles.trophyLink}>View Featured ›</Text>
            </Pressable>
          </View>
        )}

        {/* 10K Stamps badge — permanent once threshold is reached */}
        {stampsEarned !== null && <TenKStampsBadge stampsEarned={stampsEarned} />}

        {/* Following pill */}
        {(follow.followingCount ?? 0) > 0 && (
          <Pressable
            style={styles.followingPill}
            onPress={canOpenFollowLists ? () => openFollowList('following') : undefined}
            disabled={!canOpenFollowLists}
            accessibilityRole={canOpenFollowLists ? 'button' : undefined}
            testID="following-pill"
          >
            <Users size={12} color={color.mute} />
            <Text style={styles.followingText}>
              Following {follow.followingCount} {follow.followingCount === 1 ? 'traveler' : 'travelers'}
            </Text>
          </Pressable>
        )}

        {/* Social actions: friend + message (only for other users) */}
        {!isOwn && profile.id && (
          <View style={styles.actions}>
            <FriendButton userId={profile.id} isOwn={isOwn} />
            <MessageButton key={JSON.stringify([currentUserId, sessionRevision, profile.id])} userId={profile.id} isOwn={isOwn} />
          </View>
        )}

        {/* Private profile note */}
        {social?.isPrivate && !isOwn && (
          <View style={styles.privateNote}>
            <Users size={14} color={color.mute} />
            <Text style={styles.privateText}>This profile is private. Add as a friend to see more.</Text>
          </View>
        )}

        {/* Tab bar — icon-only pill row */}
        <View style={styles.tabBarWrap}>
          {TABS.filter((tb) => {
            if (tb.key === 'about' && !canViewAbout) return false;
            return true;
          }).map((tb) => {
            const active = tab === tb.key;
            return (
              <Pressable
                key={tb.key}
                accessibilityLabel={tb.label}
                accessibilityRole="tab"
                accessibilityState={{ selected: active }}
                style={[styles.tab, active && styles.tabActive]}
                onPress={() => setTab(tb.key)}
              >
                <tb.Icon
                  size={20}
                  color={active ? color.onInk : color.mute}
                  strokeWidth={2}
                />
                <Text style={{ fontSize: 10, color: active ? color.onInk : color.mute, marginTop: 3 }}>{tb.label}</Text>
              </Pressable>
            );
          })}
        </View>

        <View style={{ marginTop: space.md }}>
          {tab === 'postcards' && <PostcardsTab postcards={postcards} isOwner={isOwn} sentinel={isOwn && postcardSentinel !== 'load_failed' ? undefined : postcardSentinel ?? undefined} />}
          {tab === 'stamps' && (
            <StampsTab
              stamps={profile?.stamps ?? []}
              viewingUsername={!isOwn ? username : undefined}
              viewingUserId={profile?.id}
              isOwner={isOwn}
            />
          )}
          {tab === 'map' && <MapTab postcards={postcards} sentinel={isOwn && postcardSentinel !== 'load_failed' ? undefined : postcardSentinel ?? undefined} />}
          {tab === 'activity' && <ProfileActivityTab username={profile?.username ?? username ?? ''} />}
          {tab === 'about' && (
            <View style={{ paddingHorizontal: space.lg, gap: space.md }}>
              {!canViewAbout ? (
                <View style={styles.privateNote}>
                  <Users size={14} color={color.mute} />
                  <Text style={styles.privateText}>This profile is private. Add as a friend to see more.</Text>
                </View>
              ) : (
                <>
                  {/* Passport about tab for standard fields */}
                  <AboutTab profile={profile} isOwner={isOwn} />

                  {/* Extra social about rows from the social profile */}
                  {social && (
                    <View style={{ gap: space.md, marginTop: space.sm }}>
                      {((social.travelStyles?.length ?? 0) > 0 || social.travelPace || social.budgetStyle) && (
                        <AboutRow label="TRAVEL STYLE">
                          {(social.travelStyles ?? []).map((ts) => <InfoChip key={ts} label={ts} />)}
                          {social.travelPace && <InfoChip label={`${social.travelPace} pace`} accent />}
                          {social.budgetStyle && <InfoChip label={social.budgetStyle} />}
                        </AboutRow>
                      )}
                      {(social.spokenLanguages?.length ?? 0) > 0 && (
                        <AboutRow label="SPEAKS">
                          {(social.spokenLanguages ?? []).map((lang) => <InfoChip key={lang} label={lang} />)}
                        </AboutRow>
                      )}
                      {(social.lookingFor?.length ?? 0) > 0 && (
                        <AboutRow label="LOOKING FOR">
                          {(social.lookingFor ?? []).map((lf) => <InfoChip key={lf} label={lf} />)}
                        </AboutRow>
                      )}
                      {((social.availabilityTags?.length ?? 0) > 0 || social.planningStyle) && (
                        <AboutRow label="AVAILABILITY">
                          {(social.availabilityTags ?? []).map((tag) => <InfoChip key={tag} label={tag} />)}
                          {social.planningStyle && (
                            <InfoChip label={social.planningStyle.replace(/_/g, ' ')} accent />
                          )}
                        </AboutRow>
                      )}
                    </View>
                  )}
                  {profile.id && (
                    <HostReviewsSummary userId={profile.id} />
                  )}
                  {profile.id && (
                    <BuddySection userId={profile.id} refreshKey={buddyRefreshKey} />
                  )}
                </>
              )}
            </View>
          )}
        </View>
        <NavBarFiller />
      </PassportScrollView>
    );
  };

  return (
    <View style={[styles.container, { paddingTop: insets.top }]}>
      {renderContent()}

      <HighlightViewer
        visible={highlightViewerOpen}
        highlights={ringState?.highlights ?? []}
        onClose={handleViewerClose}
      />
    </View>
  );
}

// ── Styles ───────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: color.paper },
  header: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: space.md, paddingVertical: 10,
    borderBottomWidth: 1, borderBottomColor: color.haze,
    backgroundColor: color.paper,
  },
  headerActions: { flexDirection: 'row', alignItems: 'center', gap: space.xs },
  backBtn: { padding: 6 },
  headerTitle: { ...t.heading, color: color.ink, flex: 1, textAlign: 'center' },

  center: {
    flex: 1, alignItems: 'center', justifyContent: 'center',
    paddingHorizontal: space.xl, gap: space.md, minHeight: 300,
  },
  stateIcon: { fontSize: 56 },
  stateTitle: { ...t.heading, color: color.ink, textAlign: 'center' },
  stateSub: { ...t.body, color: color.mute, textAlign: 'center' },

  statsRow: {
    flexDirection: 'row', alignItems: 'center',
    backgroundColor: color.paperRaised, borderRadius: radius.lg,
    borderWidth: 1, borderColor: color.haze,
    marginHorizontal: space.lg, marginTop: space.sm,
    paddingVertical: 10,
  },
  statsCell: { flex: 1, alignItems: 'center', paddingHorizontal: 2 },
  statsDivider: { width: 1, height: 28, backgroundColor: color.haze },
  statsN: { ...t.heading, color: color.ink, fontSize: 18 },
  statsL: { fontFamily: 'Courier', fontSize: 9, color: color.mute, fontWeight: '700' },

  milestoneBanner: {
    flexDirection: 'row', alignItems: 'center', gap: space.sm,
    marginHorizontal: space.lg, marginTop: space.sm,
    padding: space.md,
    backgroundColor: '#FEF3C7', borderRadius: radius.md,
    borderWidth: 1, borderColor: '#FCD34D',
  },
  milestoneBannerEmoji: { fontSize: 26 },
  milestoneBannerTitle: { ...(t.bodyStrong as object), color: '#B45309', fontSize: 14 },
  milestoneBannerSub: { ...(t.small as object), color: '#92400E', fontSize: 12 },

  reasonBadge: {
    flexDirection: 'row', alignItems: 'center',
    marginHorizontal: space.lg, marginTop: space.sm,
    paddingVertical: 7, paddingHorizontal: space.md,
    backgroundColor: color.paperRaised, borderRadius: radius.pill,
    borderWidth: 1, borderColor: color.haze, alignSelf: 'flex-start',
  },
  reasonText: { ...t.small, color: color.deep, fontWeight: '700', fontSize: 12 },

  trophyRow: {
    flexDirection: 'row', alignItems: 'center', gap: 6,
    marginHorizontal: space.lg, marginTop: space.sm,
    paddingVertical: 7, paddingHorizontal: space.md,
    backgroundColor: '#FFFBEB', borderRadius: radius.pill,
    borderWidth: 1, borderColor: '#FCD34D', alignSelf: 'flex-start',
  },
  trophyText: { ...t.small, color: '#92400E', fontWeight: '600', fontSize: 12 },
  trophyLink: { ...t.small, color: '#D97706', fontWeight: '700', fontSize: 12 },

  followingPill: {
    flexDirection: 'row', alignItems: 'center', gap: 5,
    marginHorizontal: space.lg, marginTop: space.sm,
    paddingVertical: 6, paddingHorizontal: space.md,
    backgroundColor: color.paperRaised, borderRadius: radius.pill,
    borderWidth: 1, borderColor: color.haze, alignSelf: 'flex-start',
  },
  followingText: { ...t.small, color: color.mute, fontSize: 12 },
  mutedBadge: {
    flexDirection: 'row', alignItems: 'center', gap: 5,
    marginHorizontal: space.lg, marginTop: space.sm,
    paddingVertical: 5, paddingHorizontal: space.md,
    backgroundColor: color.paperRaised, borderRadius: radius.pill,
    borderWidth: 1, borderColor: color.haze, alignSelf: 'flex-start',
  },
  mutedBadgeText: { ...t.small, color: color.mute, fontWeight: '600', fontSize: 12 },

  actions: { gap: space.sm, marginHorizontal: space.lg, marginTop: space.md },
  incomingRow: { flexDirection: 'row', gap: space.sm },

  actionBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
    gap: 6, paddingVertical: 11, paddingHorizontal: space.lg,
    borderRadius: radius.pill,
  },
  btnText: { ...t.small, fontWeight: '700', fontSize: 14 },
  addFriendBtnStyle: { backgroundColor: color.ink },
  pendingBtnStyle: { borderWidth: 1, borderColor: color.haze, backgroundColor: color.paperRaised },
  friendsBtnStyle: { borderWidth: 1, borderColor: color.signal, backgroundColor: color.paperRaised },
  acceptBtnStyle: { backgroundColor: color.signal },
  declineBtnStyle: { borderWidth: 1, borderColor: color.haze, backgroundColor: color.paperRaised },
  msgBtnStyle: { borderWidth: 1, borderColor: color.haze, backgroundColor: color.paperRaised },
  disabledBtnStyle: { borderWidth: 1, borderColor: color.haze, backgroundColor: color.paper },

  privateNote: {
    flexDirection: 'row', alignItems: 'center', gap: space.sm,
    marginHorizontal: space.lg, marginTop: space.sm,
    padding: space.md, borderRadius: 10, backgroundColor: color.paperRaised,
  },
  privateText: { ...t.small, color: color.mute, flex: 1 },

  tabBarWrap: {
    marginTop: space.md,
    flexDirection: 'row',
    paddingHorizontal: space.lg,
    gap: space.sm,
  },
  tab: {
    flex: 1,
    alignItems: 'center', justifyContent: 'center',
    paddingVertical: 10,
    borderRadius: radius.md, borderWidth: 1, borderColor: color.haze,
    backgroundColor: color.paperRaised,
  },
  tabActive: { backgroundColor: color.ink, borderColor: color.ink },

  aboutRow: { gap: 6 },
  aboutLabel: {
    fontFamily: 'Courier', fontSize: 10, fontWeight: '700',
    color: color.mute, letterSpacing: 0.8,
  },
  aboutChips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  infoChip: {
    borderRadius: radius.pill, borderWidth: 1, borderColor: color.haze,
    paddingHorizontal: 10, paddingVertical: 4, backgroundColor: color.paperRaised,
  },
  infoChipAccent: { backgroundColor: color.deep, borderColor: color.deep },
  infoChipText: { ...t.small, color: color.mute, fontWeight: '600', fontSize: 12 },
  infoChipTextAccent: { color: color.onInk },

  modalOverlay: { flex: 1, backgroundColor: 'rgba(17,17,15,0.5)', justifyContent: 'flex-end' },
  modalCard: {
    backgroundColor: color.paperRaised, borderTopLeftRadius: 20, borderTopRightRadius: 20,
    padding: space.xl, gap: space.md,
  },
  modalHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  modalTitle: { ...t.heading, color: color.ink },
  composerInput: {
    ...t.body, color: color.ink, backgroundColor: color.paper,
    borderWidth: 1, borderColor: color.haze, borderRadius: radius.md,
    padding: space.md, minHeight: 80, textAlignVertical: 'top',
  },
  menuOverlay: {
    flex: 1, backgroundColor: 'rgba(17,17,15,0.3)',
    alignItems: 'flex-end', paddingTop: 60, paddingRight: space.lg,
  },
  menuCard: {
    backgroundColor: color.paperRaised, borderRadius: radius.md,
    borderWidth: 1, borderColor: color.haze, minWidth: 160, overflow: 'hidden',
  },
  menuItem: { flexDirection: 'row', alignItems: 'center', gap: space.sm, padding: space.md },
  menuItemText: { ...t.body, fontSize: 14, fontWeight: '600' },
  menuItemBorder: { borderTopWidth: 1, borderTopColor: color.haze },
  privateWallBtn: { marginTop: space.md, minWidth: 180 },
  reportSubLabel: { ...t.small, color: color.mute, marginBottom: space.sm },
  reasonRow: {
    flexDirection: 'row', alignItems: 'center', gap: space.md,
    paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: color.haze,
  },
  reasonRadio: { width: icon.s20, height: icon.s20, borderRadius: icon.s20 / 2, borderWidth: 2, borderColor: color.haze },
  reasonRadioSelected: { borderColor: color.signal, backgroundColor: color.signal },
  reasonLabel: { ...t.body, color: color.ink, fontSize: 14, flex: 1 },
  reportDoneWrap: { alignItems: 'center', gap: space.md, paddingVertical: space.xl },
  reportDoneIcon: { fontSize: 48, color: color.success },
  reportDoneTitle: { ...t.heading, color: color.ink },
  reportDoneSub: { ...t.body, color: color.mute, textAlign: 'center' },
});

// Alias so st.* works in sub-components above
const st = styles;

// At the tail so no cited line above moves.

/** A profile opened from a shared link is the only screen in the stack. */
function returnFromProfile() {
  if (router.canGoBack()) router.back();
  else router.replace('/(tabs)/');
}

/**
 * Leaves the profile once an acknowledged block finds it in front. The answer
 * can arrive after the person went back or opened another screen; navigating
 * then would close a screen they did not ask to leave.
 */
function useExitAfterBlock(username: string | undefined) {
  const [blockedName, setBlockedName] = useState<string>();
  const due = blockedName !== undefined && blockedName === username;
  useFocusEffect(useCallback(() => { if (due) returnFromProfile(); }, [due]));
  return () => setBlockedName(username);
}
