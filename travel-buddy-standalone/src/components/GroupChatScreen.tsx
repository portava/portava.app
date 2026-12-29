import { useConversationViewport, CONVERSATION_VIEWABILITY } from '../features/telegraph/lifecycle/useConversationViewport.ts';
/**
 * GroupChatScreen — reusable group chat UI for trip and circle contexts.
 *
 * Handles all 5 states:
 *   loading, empty, no-access (removed), pending-invite, error
 *
 * Features: day dividers, system-event pills, long-press action sheet,
 * read receipts, rich header with type badge + action icons,
 * updated composer with Discovery / AI stub icons.
 */
import { useMenuFocusReturn } from '../hooks/useMenuFocusReturn.ts';
import { actionPreview, replyQuoteText } from '../features/telegraph/inbox/typedPreviewLabels.ts';
import React, { useRef, useEffect, useState, useMemo, useCallback } from 'react';
import {
  View,
  Text,
  Image,
  FlatList,
  Pressable,
  StyleSheet,
  ActivityIndicator,
  Alert,
  Share,
  Switch,
  Animated, Platform,
} from 'react-native';
import { Modal, DraftDismiss, DraftInput, DraftEscapeView } from './ui/Modal.tsx';
import { notDone } from '../lib/notDone.ts';
import { useThreadReadState } from '../features/telegraph/lifecycle/useThreadReadState.ts'; // §7.2/§7.3: seen + receipts (replaced a direct message_thread_members read)
import { AvatarImage } from './ui/DisplayMediaImage.tsx';
import { MentionInput, type MentionInputHandle } from './MentionInput.tsx';
import { MentionSuggestionList } from './MentionSuggestionList.tsx';
import type { AnyMentionSuggestion } from '../services/tagging.ts';
import { useThreadPreferences } from '../features/telegraph/translation/useThreadPreferences.ts';
import { KeyboardSafeScrollView, KeyboardSafeView } from './ui/KeyboardSafeView.tsx';
import { returnToPreviousScreen } from './ui/RouteBackButton.tsx';
import { router, useFocusEffect } from 'expo-router';
import {
  ArrowLeft, Send, Users, Globe, Info, VolumeX, Languages, Paperclip,
  Compass, Bot, Copy, Trash2, Flag, Reply, Search, BookmarkPlus, X,
  AlertCircle, RefreshCw, CalendarClock, Clock, Pencil, History,
} from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useGroupChat } from '../hooks/useGroupChat.ts';
import { useSession } from '../context/SessionContext.tsx';
import { color, space, radius, type as t, avatar, icon } from '../theme/tokens.ts';
import { TG_SPACING } from '../theme/telegraphTokens.ts'; import { useTelegraphTheme, useTelegraphStyles, type TelegraphPalette } from '../features/telegraph/theme/telegraphTheme.ts'; import { useDataSaver } from '../features/telegraph/hooks/useDataSaver.ts'; import { useFeatureFlags } from '../context/FeatureFlagsContext.tsx'; import { useLinkPreviews } from '../features/telegraph/linkPreview/useLinkPreviews.ts'; import { LinkPreviewCard } from '../features/telegraph/linkPreview/LinkPreviewCard.tsx'; import { LINK_PREVIEWS_FLAG, type LinkPreview } from '../features/telegraph/linkPreview/linkPreviewApi.ts';
import { TelegraphSystemNotice } from './TelegraphSystemNotice.tsx';
import { TranslationSettingsSheet } from './TranslationSettingsSheet.tsx';
import { TripMembersSheet } from './TripMembersSheet.tsx';
import type { Message } from '../services/messaging.ts';
import { deleteMessage, saveMessage, muteThread, reportMessage, type MessageReportReasonCode } from '../services/messaging.ts'; import { ThreadActionSheets } from '../features/telegraph/messageActions/ThreadActionSheets.tsx'; import { canEditMessage, canViewEditHistory } from '../features/telegraph/messageActions/messageActionRules.ts'; // WP-08, one line: census cites this file by line
import { useMessageMediaPicker } from '../hooks/useMessageMediaPicker.ts'; import { useChosenMediaSend } from '../features/telegraph/media/useChosenMediaSend.ts'; import { showAlert } from '../lib/showAlert.ts'; import { tellNotSent } from '../features/telegraph/sharing/tellNotSent.ts'; import { useFailedText } from '../features/telegraph/outbox/failedText.ts';
import { MessageMediaBubble } from './MessageMediaBubble.tsx'; import { MeetupCard, parseMeetupCard } from './MeetupCardMessage.tsx'; import { DiscoveryCardMessage } from './DiscoveryCardMessage.tsx'; import { PostCardMessage } from './PostCardMessage.tsx'; import { CompassCardMessage } from './CompassCardMessage.tsx';
import { type ReasonCode } from '../services/reports.ts'; // the reason list below; the report itself goes to the Telegraph route (WP-08 TM-TEL-D4)
import { getTripMembers, getCircleMembers, type FriendUser } from '../services/friends.ts';
import * as Haptics from 'expo-haptics';
import * as Clipboard from 'expo-clipboard';
import { MessageEntrance, useMessageEntranceGate } from './MessageEntrance.tsx';
import { GroupSharedContext } from '../features/telegraph/sharedContext/ConversationContext.tsx'; import { OriginalAlongside } from '../features/telegraph/translation/OriginalAlongside.tsx';
import { PortavaObjectMessage } from '../features/telegraph/sharing/PortavaObjectMessage.tsx';
import { TelegraphConnectionBanner } from '../features/telegraph/connection/TelegraphConnectionBanner.tsx'; import { OwnMessageStatusRow, MessageMetadata, MessageTimeActions } from '../features/telegraph/lifecycle/OwnMessageStatusRow.tsx'; import { useReaderAvatars } from '../features/telegraph/lifecycle/useReaderAvatars.ts'; import { failedSendCopy, type OwnMessageStatus, type SendFailure } from '../features/telegraph/lifecycle/readState.ts'; import { SafetyModeBar } from '../features/telegraph/safety/SafetyModeBar.tsx'; import { senderLabelFor } from '../features/telegraph/layers/SemanticLayersStrip.tsx'; // §15.2 on the group surface too
import { UserIdentityLink } from './interaction/UserIdentityLink.tsx';
import { localDateKey, localTodayKey } from '../utils/localDate.ts'; import { errorCopy, UNCONFIRMED_CHANGE } from '../lib/errorCopy.ts'; import { senderText } from '../lib/identityLine.ts';


function formatDayLabel(isoDay: string): string {
  // LOCAL calendar day, not UTC. With toISOString() a message shown as "07:30 PM"
  // could sit under "Yesterday", and one local day straddling two UTC days
  // mislabels scrollback permanently.
  const today = localTodayKey();
  const yest = localDateKey(new Date(Date.now() - 86400000));
  if (isoDay === today) return 'Today';
  if (isoDay === yest) return 'Yesterday';
  return new Date(isoDay + 'T12:00:00').toLocaleDateString(undefined, {
    weekday: 'long', month: 'long', day: 'numeric',
  });
}
function DayDivider({ label }: { label: string }) {
  const dd = useTelegraphStyles(makeDayStyles);
  return (
    <View style={dd.wrap}>
      <View style={dd.line} />
      <Text style={dd.label}>{label}</Text>
      <View style={dd.line} />
    </View>
  );
}
const makeDayStyles = (p: TelegraphPalette) => StyleSheet.create({
  wrap: { flexDirection: 'row', alignItems: 'center', marginVertical: 12, paddingHorizontal: 4 },
  line: { flex: 1, height: StyleSheet.hairlineWidth, backgroundColor: p.haze },
  label: { ...t.stamp, fontFamily: 'Courier', fontSize: 10, color: p.mute, paddingHorizontal: 10, letterSpacing: 0.5 },
});

const REPORT_MSG_REASONS: { code: ReasonCode; label: string }[] = [
  { code: 'spam',           label: 'Spam or misleading' },
  { code: 'harassment',     label: 'Harassment or bullying' },
  { code: 'hate_speech',    label: 'Hate speech' },
  { code: 'violence',       label: 'Violent or dangerous content' },
  { code: 'nudity',         label: 'Nudity or sexual content' },
  { code: 'misinformation', label: 'Misinformation' },
  { code: 'other',          label: 'Something else' },
];
function LongPressActionSheet({
  message,
  mine,
  onClose, onCancel, onDismiss,
  onDeleteForMe,
  onReply,
  onSave, canEdit = false, showHistory = false, onEdit, onHistory,
}: {
  message: Message | null;
  mine: boolean;
  onClose: () => void;
  onCancel: () => void;
  onDismiss: () => void;
  onDeleteForMe: (id: string) => Promise<void>;
  onReply: (msg: Message) => void;
  onSave: (msg: Message) => void; canEdit?: boolean; showHistory?: boolean; onEdit?: (msg: Message) => void; onHistory?: (msg: Message) => void;
}) {
  const { palette, styles: las } = useTelegraphTheme(makeSheetStyles);
  const [showReport, setShowReport] = useState(false);
  const [reportReason, setReportReason] = useState<ReasonCode | null>(null);
  const [reportDetail, setReportDetail] = useState('');
  const [reportSending, setReportSending] = useState(false);
  useEffect(() => {
    if (message) return;
    setShowReport(false);
    setReportReason(null);
    setReportDetail('');
  }, [message]);

  async function submitReport() {
    if (!reportReason || !message) return;
    setReportSending(true);
    const detail = reportDetail.trim();
    // WP-08 TM-TEL-D4: file through the Telegraph route, which snapshots the
    // message as §22 evidence before it answers; the code sets its severity.
    const label = REPORT_MSG_REASONS.find((r) => r.code === reportReason)?.label ?? 'Something else';
    const reasonText = (detail ? `${label}: ${detail}` : label).slice(0, 200);
    const sent = await reportMessage(message.id, reasonText, reportReason as MessageReportReasonCode);
    const result = sent.ok ? { ok: true as const } : { ok: false as const, error: errorCopy(sent.message, 'Could not submit report') };
    setReportSending(false);
    if (result.ok) {
      setShowReport(false);
      onClose();
      Alert.alert('Report submitted', 'Thank you. Our team will review this message.');
    } else {
      Alert.alert('Error', (result as any).error ?? 'Could not submit report');
    }
  }

  if (!message) return <Modal visible={false} transparent animationType="slide" onDismiss={onDismiss} />;
  const preview = actionPreview(message);
  const text = preview ?? message.displayBody ?? message.body ?? '';
  const actions: [string, string, React.ComponentType<{ size: number; color: string }>][] = [
    // 'translate' removed — translations are automatic per language settings;
    // a menu item that only explained that was a dead end.
    ['reply',     'Reply',         Reply        ],
    ['copy',      'Copy text',     Copy         ],
    ['save',      'Save message',  BookmarkPlus ], ...(canEdit ? [['edit', 'Edit', Pencil] as [string, string, React.ComponentType<{ size: number; color: string }>]] : []), ...(showHistory ? [['history', 'Edit history', History] as [string, string, React.ComponentType<{ size: number; color: string }>]] : []),
    ...(!mine ? [['report', 'Report', Flag] as [string, string, React.ComponentType<{ size: number; color: string }>]] : []), // your own message is not yours to report
  ];
  if (showReport) {
    return (
      <Modal visible dirty={!reportSending && reportDetail !== ''} draftFor={message.id} animationType="slide" transparent onRequestClose={onCancel} onDismiss={onDismiss}><KeyboardSafeView contentContainerStyle={{ flexGrow: 1 }} scrollViewProps={{ bounces: false }}>
        <DraftDismiss style={las.overlay} accessibilityRole="button" accessibilityLabel="Close message actions" onPress={onCancel} />
        <DraftEscapeView style={las.sheet} onAccessibilityEscape={onCancel}>
          <View style={las.handle} />
          <Text style={las.reportTitle}>Report this message</Text>
          <Text style={las.reportSub}>What's wrong with this message?</Text>
          {REPORT_MSG_REASONS.map((r) => (
            <Pressable
              key={r.code} accessibilityRole="radio" accessibilityLabel={r.label}
              accessibilityState={{ checked: reportReason === r.code }}
              style={[las.reasonOption, reportReason === r.code && las.reasonSelected]}
              onPress={() => setReportReason(r.code)}
            >
              <Text style={[las.reasonText, reportReason === r.code && las.reasonTextSelected]}>{r.label}</Text>
              {reportReason === r.code && <Text style={las.reasonCheck}>✓</Text>}
            </Pressable>
          ))}
          {reportReason !== null && (
            <DraftInput
              style={las.detailInput}
              value={reportDetail}
              onChangeText={setReportDetail}
              placeholder="Tell us more (optional)" accessibilityLabel="Tell us more (optional)"
              placeholderTextColor={palette.mute}
              multiline
              maxLength={500}
            />
          )}
          <Pressable
            style={[las.reportBtn, (!reportReason || reportSending) && las.reportBtnDisabled]}
            accessibilityRole="button" accessibilityLabel="Submit Report" accessibilityState={{ busy: reportSending }}
            onPress={submitReport}
            disabled={!reportReason || reportSending}
          >
            {reportSending
              ? <ActivityIndicator size="small" color={color.onInk} />
              : <Text style={las.reportBtnLabel}>Submit Report</Text>}
          </Pressable>
          <Pressable style={las.backBtn} accessibilityRole="button" onPress={() => setShowReport(false)}>
            <Text style={las.backLabel}>Back</Text>
          </Pressable>
        </DraftEscapeView>
      </KeyboardSafeView></Modal>
    );
  }
  return (
    <Modal visible dirty={!reportSending && reportDetail !== ''} draftFor={message.id} animationType="slide" transparent onRequestClose={onCancel} onDismiss={onDismiss}>
      <DraftDismiss style={las.overlay} accessibilityRole="button" accessibilityLabel="Close message actions" onPress={onCancel} />
      <DraftEscapeView style={las.sheet} onAccessibilityEscape={onCancel}>
        <View style={las.handle} />
        {text.length > 0 && (
          <Text style={las.preview} numberOfLines={2}>{text}</Text>
        )}
        {actions.filter(([key]) => key !== 'copy' || (!preview && text)).map(([key, label, Icon]) => { const Row = key === 'report' ? Pressable : DraftDismiss; /* the others leave the sheet, and a report begun in it */ return (
          <Row
            key={key} accessibilityRole="button" accessibilityLabel={label}
            style={las.row}
            onPress={async () => {
              if (key === 'copy') {
                onClose();
                await Clipboard.setStringAsync(text);
                Alert.alert('Copied', 'Message copied to clipboard.');
              } else if (key === 'report') {
                setShowReport(true);
              } else if (key === 'reply') {
                onClose();
                onReply(message);
              } else if (key === 'save') {
                onClose();
                onSave(message);
              } else {
                onClose();
                if (key === 'edit') onEdit?.(message); else if (key === 'history') onHistory?.(message); else Alert.alert(label, 'This feature is coming soon.');
              }
            }}
          >
            <Icon size={18} color={palette.recvText} />
            <Text style={las.rowLabel}>{label}</Text>
          </Row>
        ); })}
        {mine && (
          <Pressable
            style={las.row} accessibilityRole="button"
            onPress={() => {
              onClose();
              Alert.alert('Delete message', 'Remove this message for you? Others will still see it.', [
                { text: 'Cancel', style: 'cancel' },
                {
                  text: 'Delete',
                  style: 'destructive',
                  onPress: () => onDeleteForMe(message.id),
                },
              ]);
            }}
          >
            <Trash2 size={18} color="#EF4444" />
            <Text style={[las.rowLabel, { color: '#EF4444' }]}>Delete for me</Text>
          </Pressable>
        )}
      </DraftEscapeView>
    </Modal>
  );
}
const makeSheetStyles = (p: TelegraphPalette) => StyleSheet.create({ // census T123/T124: a report is a safety flow — its chosen reason is the attention colour
  overlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.35)' },
  sheet: {
    backgroundColor: p.surfaceRaised,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    paddingHorizontal: space.lg,
    paddingBottom: 34,
    paddingTop: space.sm,
  },
  handle: { width: 36, height: 4, borderRadius: 2, backgroundColor: p.haze, alignSelf: 'center', marginBottom: space.md },
  preview: { ...t.small, color: p.mute, fontSize: 12, marginBottom: space.sm, fontStyle: 'italic' },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingVertical: 14,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: p.haze,
  },
  rowLabel: { ...t.body, color: p.recvText },
  reportTitle: { ...t.bodyStrong, color: p.recvText, fontWeight: '700', fontSize: 15, marginBottom: 2 },
  reportSub: { ...t.small, color: p.mute, marginBottom: space.md },
  reasonOption: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 11, paddingHorizontal: space.sm, borderRadius: radius.md, borderWidth: 1, borderColor: p.haze, marginBottom: 6 },
  reasonSelected: { borderColor: p.attention, backgroundColor: p.attention + '0A' },
  reasonText: { ...t.body, color: p.recvText },
  reasonTextSelected: { color: p.attention, fontWeight: '700' },
  reasonCheck: { fontSize: 14, color: p.attention, fontWeight: '700' },
  detailInput: { ...t.body, color: p.recvText, borderWidth: 1, borderColor: p.haze, borderRadius: radius.md, paddingHorizontal: space.sm, paddingVertical: 10, minHeight: 64, textAlignVertical: 'top', marginTop: 2 },
  reportBtn: { marginTop: space.md, backgroundColor: '#EF4444', borderRadius: radius.md, paddingVertical: 13, alignItems: 'center' },
  reportBtnDisabled: { opacity: 0.45 },
  reportBtnLabel: { ...t.bodyStrong, color: color.onInk, fontWeight: '700' },
  backBtn: { paddingVertical: 10, alignItems: 'center' },
  backLabel: { ...t.body, color: p.mute },
});
function GroupMessageBubble({
  item,
  mine,
  onLongPress: openActions,
  receiptState,
  readerAvatars,
  autoTranslate,
  defaultShowOriginal,
  deliveryStatus, sendFailure, linkPreview = null,
  onRetry, onCancelPending,
}: {
  item: Message;
  mine: boolean;
  onLongPress: (opener: React.RefObject<View | null>) => void;
  /** §7.3 / §30A.15: what is known about one of the caller's own messages (useThreadReadState). */
  receiptState?: OwnMessageStatus | null;
  /** Up to 3 avatar URIs of members who've read past this message. */
  readerAvatars?: string[];
  autoTranslate: boolean;
  defaultShowOriginal: boolean;
  deliveryStatus?: 'sending' | 'sent' | 'failed' | null; sendFailure?: SendFailure | null; /** census T404: the stored preview, or null (flag off ⇒ always null). */ linkPreview?: LinkPreview | null;
  onRetry?: () => void;
  onCancelPending?: () => void;
}) {
  const { palette, styles } = useTelegraphTheme(makeStyles);
  const actionsRef = useRef<View>(null);
  const onLongPress = () => openActions(actionsRef);
  const [showOriginal, setShowOriginal] = useState(defaultShowOriginal || !autoTranslate);
  useEffect(() => { setShowOriginal(defaultShowOriginal || !autoTranslate); }, [item.id, defaultShowOriginal, autoTranslate]);

  if (item.deleted) {
    return (
      <Pressable
        style={[styles.bubble, mine ? styles.bubbleMine : styles.bubbleOther]}
        onLongPress={onLongPress}
        delayLongPress={300}
      >
        <Text style={[styles.bubbleText, { fontStyle: 'italic', color: mine ? palette.sentText + 'AA' : palette.mute }]}>
          This message was deleted.
        </Text>
      </Pressable>
    );
  }

  // Choose which body to display based on translation settings
  let bodyToShow: string;
  if (mine || !autoTranslate || showOriginal) {
    bodyToShow = item.originalBody ?? item.body ?? '';
  } else {
    bodyToShow = item.displayBody ?? item.body ?? '';
  }

  bodyToShow = actionPreview(item) ?? bodyToShow;
  const isTranslated = !mine && item.translated && autoTranslate && !showOriginal;
  const isPending = !mine && item.translationStatus === 'pending';
  const isTranslationFailed = !mine && item.translationStatus === 'failed' && autoTranslate;
  const showLabel = !mine && (
    isPending ||
    (isTranslated && !!item.translationLabel) ||
    !!item.canShowOriginal
  );

  return (
    <View>
      {!mine && senderText(item) ? (
        <Text style={styles.senderName}>{senderText(item)}</Text>
      ) : null}
      <Pressable
        style={[styles.bubble, mine ? styles.bubbleMine : styles.bubbleOther]}
        onLongPress={onLongPress}
        delayLongPress={300}
        accessible={false}
      >
        {item.replyToId && item.replyToBody ? (
          <View style={[styles.replyQuote, mine && styles.replyQuoteMine]}>
            <View style={styles.replyQuoteAccent} />
            <View style={{ flex: 1 }}>
              {item.replyToSenderName ? (
                <Text style={styles.replyQuoteSender}>{item.replyToSenderName}</Text>
              ) : null}
              <Text style={styles.replyQuoteBody} numberOfLines={2}>{replyQuoteText(item.replyToBody)}</Text>
            </View>
          </View>
        ) : null}
        <Text style={[styles.bubbleText, mine && styles.bubbleTextMine]}>{bodyToShow}</Text><OriginalAlongside item={item} view={{ mine, autoTranslate, showingOriginal: showOriginal }} />{linkPreview ? <LinkPreviewCard preview={linkPreview} mine={mine} /> : null}
        <MessageTimeActions opener={actionsRef} onPress={onLongPress} createdAt={item.createdAt}
          editedAt={item.editedAt} textStyle={[styles.bubbleTime, mine && styles.bubbleTimeMine]} />

        {/* Translation label + original/translated toggle */}
        {showLabel && (
          <View style={styles.translationRow}>
            {isPending ? (
              <Text style={styles.transLabel}>Translating…</Text>
            ) : isTranslated && item.translationLabel ? (
              <Text style={styles.transLabel}>{item.translationLabel}</Text>
            ) : null}
            {item.canShowOriginal && autoTranslate && (
              <Pressable accessibilityRole="button" onPress={() => setShowOriginal((v) => !v)} hitSlop={8}>
                <Text style={styles.transToggle}>
                  {showOriginal ? 'Show translation' : 'Show original'}
                </Text>
              </Pressable>
            )}
          </View>
        )}

        {/* Translation unavailable */}
        {isTranslationFailed && (
          <Text style={styles.transUnavailable}>Translation unavailable.</Text>
        )}
      </Pressable>
      {/* Delivery status — sending / sent / failed (tap-to-retry) */}
      {mine && deliveryStatus === 'sending' && (
        <View style={styles.deliveryRow}>
          <Clock size={11} color={palette.mute} />
          <Text style={styles.deliverySending}>Sending…</Text>
        </View>
      )}
      {mine && deliveryStatus === 'failed' && (
        <Pressable accessibilityRole={onRetry ? 'button' : undefined} style={styles.deliveryRow} onPress={onRetry} hitSlop={8}>
          <AlertCircle size={11} color="#EF4444" />
          <Text style={styles.deliveryFailed} testID="telegraph-send-failed-copy">{failedSendCopy(sendFailure)}</Text>
        </Pressable>
      )}
      {mine && deliveryStatus === 'failed' && onCancelPending && (
        <Pressable accessibilityRole="button" accessibilityLabel="Stop retrying this message" onPress={onCancelPending} style={styles.deliveryRow} hitSlop={8}>
          <Text style={styles.deliveryFailed}>Stop retrying</Text>
        </Pressable>
      )}

      {/* §7.3 / §30A.15 — Sent, Delivered (observed live), Seen by N, or "read status
          unavailable" when the receipts could not be read. Never a guessed "Sent". */}
      {mine && receiptState && deliveryStatus !== 'sending' && deliveryStatus !== 'failed' && (
        <OwnMessageStatusRow status={receiptState} isGroup />
      )}

      {/* Group reader avatar chips — up to 3 members who've read past this message */}
      {mine && readerAvatars && readerAvatars.length > 0 && deliveryStatus !== 'sending' && deliveryStatus !== 'failed' && (
        <View style={styles.readerAvatarRow}>
          {readerAvatars.map((uri, i) => (
            <Image key={i} source={{ uri }} style={styles.readerAvatar} />
          ))}
        </View>
      )}
    </View>
  );
}

interface Props {
  type: 'trip' | 'circle';
  id: string;
  title?: string;
  memberLabel?: string; /** Drawn under the header, INSIDE the keyboard wrapper (trip chat: the daily brief). A card above this screen pushed the wrapper down, so its keyboard padding came up short by the card's height and the composer stayed under the keyboard. */ banner?: React.ReactNode;
}
export function GroupChatScreen({ type, id, title, memberLabel, banner }: Props) {
  const { palette, styles } = useTelegraphTheme(makeStyles);
  // Mute state for the header toggle — persisted via the existing
  // muteThread service (beta-audit: replaces the 'coming soon' stub).
  const [threadMuted, setThreadMuted] = useState(false);
  const insets = useSafeAreaInsets();
  const { userId, sessionRevision } = useSession();
  const { state, thread, messages, sending: textSending, errorMessage, reload, send, retrySend, cancelSend, notifyTyping, typingUserIds, edit } = useGroupChat(type, id); const [editingMsg, setEditingMsg] = useState<Message | null>(null); const [historyMsg, setHistoryMsg] = useState<Message | null>(null); const [safetyQuiet, setSafetyQuiet] = useState(false); const dataSaver = useDataSaver(); const { isEnabled: flagEnabled } = useFeatureFlags(); const linkPreviews = useLinkPreviews(thread?.id ?? null, messages, flagEnabled(LINK_PREVIEWS_FLAG) && !safetyQuiet && dataSaver.mayLoad('mediaPreview')); // WP-08; census T404 (Q-LP6): previews only with the flag on, outside safety mode and data saver
  const [input, setInput] = useState('');
  const mediaPicker = useMessageMediaPicker(); const mediaSend = useChosenMediaSend(mediaPicker); const onScreen = useRef(true); useFocusEffect(useCallback(() => { onScreen.current = true; return () => { onScreen.current = false; }; }, [])); const sending = textSending || mediaSend.sending;
  const [showMediaPickerSheet, setShowMediaPickerSheet] = useState(false);

  // Send button springs in/out with input content
  const sendAnim = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    Animated.spring(sendAnim, {
      toValue: (input.trim().length > 0 || mediaPicker.media !== null) ? 1 : 0,
      useNativeDriver: true,
      friction: 6,
      tension: 120,
    }).start();
  }, [input, sendAnim, mediaPicker.media]);
  const { sendFailed, setSendFailed, setLastSent, storedId } = useFailedText(messages, `${type}:${id}`);
  const [lastSentText, setLastSentText] = useState<string | undefined>(undefined);
  const mentionRef = useRef<MentionInputHandle>(null);
  const [mentionSuggestions, setMentionSuggestions] = useState<AnyMentionSuggestion[]>([]);
  const [mentionLoading, setMentionLoading] = useState(false);
  const [mentionVisible, setMentionVisible] = useState(false);
  const [actionMsg, setActionMsg] = useState<Message | null>(null);
  const [actionMsgMine, setActionMsgMine] = useState(false);
  const actionFocus = useMenuFocusReturn(!!actionMsg);
  const actionTrigger = useRef<React.RefObject<View | null> | null>(null);
  const [replyingTo, setReplyingTo] = useState<Message | null>(null);
  const preferences = useThreadPreferences(thread?.id);
  const autoTranslate = preferences.autoTranslate ?? true;
  const defaultShowOriginal = preferences.showOriginal ?? false;
  const [showTranslationSheet, setShowTranslationSheet] = useState(false);
  const [showMembersSheet, setShowMembersSheet] = useState(false);
  const [memberPreview, setMemberPreview] = useState<FriendUser[]>([]);
  const [memberCount, setMemberCount] = useState<number | null>(null);
  const listRef = useRef<FlatList>(null);
  const viewport = useConversationViewport(thread?.id ?? null, userId, messages, listRef);
  useFocusEffect(useCallback(() => () => notifyTyping(false), [notifyTyping]));
  const shouldAnimateMessage = useMessageEntranceGate();

  const displayTitle = thread?.title ?? title ?? (type === 'trip' ? 'Trip Chat' : 'Circle Chat');
  const isNoAccess = state === 'no_access' || thread?.memberAccess === 'removed';


  // Load a small member preview (count + avatar stack) for the header chip.
  // Re-runs after the sheet closes so a fresh invite is reflected immediately.
  useEffect(() => {
    if (state !== 'active' || showMembersSheet) return;
    let cancelled = false;
    (async () => {
      const res = type === 'trip' ? await getTripMembers(id) : await getCircleMembers(id);
      if (cancelled || !res.ok || !res.data) return;
      // Backend excludes the caller, so add 1 for the current user.
      setMemberPreview(res.data.members.slice(0, 3));
      setMemberCount(res.data.members.length + 1);
    })();
    return () => { cancelled = true; };
  }, [type, id, state, showMembersSheet]);

  // Build list items with day separators
  type ListItem =
    | { _t: 'msg'; data: Message }
    | { _t: 'day'; label: string; key: string };

  const listItems = useMemo<ListItem[]>(() => {
    const items: ListItem[] = [];
    let lastDay = '';
    for (const m of messages) {
      const day = localDateKey(m.createdAt);
      if (day !== lastDay) {
        lastDay = day;
        items.push({ _t: 'day', label: formatDayLabel(day), key: `day-${day}` });
      }
      items.push({ _t: 'msg', data: m });
    }
    return items;
  }, [messages]);


  // §7.2 / §7.3 / §30A.15 — seen while you look, receipts refreshed when a read
  // lands, and a failed receipts read kept distinct (useThreadReadState). This
  // replaced a direct `message_thread_members` read taken ONCE per thread: it
  // never refreshed, it read as "Sent" when it failed, and this screen never
  // marked the thread read at all, so a trip chat opened here stayed unread.
  const readState = useThreadReadState({ threadId: thread?.id ?? null, messages, viewerId: userId, sessionRevision, visibleMessageIds: viewport.visibleMessageIds });
  const readerAvatarUrl = useReaderAvatars(readState.readerFaces);
  const readerAvatarsForMsg = useCallback((msg: Message): string[] =>
    readState.readersFor(msg).slice(0, 3).map((id) => readerAvatarUrl(id)).filter((u): u is string => !!u),
  [readState, readerAvatarUrl]);

  const handleDeleteForMe = useCallback(async (msgId: string) => {
    const res = await deleteMessage(msgId);
    if (!res.ok) notDone('delete this message', res.message);
    reload();
  }, [reload]);

  async function handleSend() {
    const text = input.trim();
    if (isNoAccess) return;

    // ── Media send path ───────────────────────────────────────────────────
    if (mediaPicker.media !== null && thread?.id) {
      notifyTyping(false);
      setSendFailed(false);
      // One chosen file is one message, however often Send is pressed: every try
      // carries the same id, and the server answers a repetition with the first
      // message (useChosenMediaSend). A lost answer, a time-out or a broken server
      // says nothing about whether the file arrived. That is what the person is
      // told, and the chat is read again so that they can look.
      //
      // The "Failed to send" banner names the last TEXT, so it is not for a file:
      // it stayed over the field and spoke about words that had long arrived.
      const threadId = thread.id;
      const res = await mediaSend.send(threadId, text, { name: displayTitle, open: () => onScreen.current });
      // Cancelled or on its way already, or the upload failed (the field shows it).
      if (!res) return;
      if (res.ok) {
        if (res.removed) showAlert(res.removed.title, res.removed.message); else mediaPicker.clearMedia(); // only the file that was sent; another one stays, with its words
        if (text && !res.removed) setInput((now) => (now.trim() === text ? '' : now));
        listRef.current?.scrollToEnd({ animated: true });
        reload();
      } else {
        tellNotSent(res.why, threadId); void reload();
      }
      return;
    }

    // ── Text send path ────────────────────────────────────────────────────
    if (!text || sending) return;
    notifyTyping(false);
    setInput('');
    setLastSentText(text);
    setSendFailed(false);
    const currentReplyId = replyingTo?.id;
    setReplyingTo(null);
    const res = await send(text, currentReplyId);
    setLastSent(res); if (!res?.ok) setSendFailed(true);
    listRef.current?.scrollToEnd({ animated: true });
  }

  const Header = (
    <View style={[styles.header, { paddingTop: insets.top + 8 }]}>
      <Pressable style={styles.backBtn} onPress={() => returnToPreviousScreen('/(tabs)/messages')} accessibilityRole="button" accessibilityLabel="Back" hitSlop={8}>
        <ArrowLeft size={20} color={palette.recvText} />
      </Pressable>
      <View style={[styles.headerIconBadge, type === 'circle' && { backgroundColor: palette.recvText }]}>
        {type === 'trip'
          ? <Globe size={14} color={palette.operationalOn} />
          : <Users size={14} color={palette.surface} />}
      </View>
      <Pressable accessibilityRole="button" style={styles.headerMeta} onPress={() => setShowMembersSheet(true)} hitSlop={6}>
        <Text style={styles.headerName} numberOfLines={1}>{displayTitle}</Text>
        <View style={styles.headerTagRow}>
          {memberPreview.length > 0 && (
            <View style={styles.avatarStack}>
              {memberPreview.map((m, i) => (
                <AvatarImage
                  key={m.id}
                  uri={m.avatarUrl}
                  user={{ name: m.name ?? undefined, handle: m.handle ?? undefined }}
                  size={16}
                  style={[styles.stackAvatar, i > 0 && styles.stackAvatarOverlap]}
                />
              ))}
            </View>
          )}
          {memberCount === null && <Users size={9} color={palette.operational} />}
          <Text style={styles.headerMembersChip}>
            {memberCount !== null
              ? `${memberCount} ${memberCount === 1 ? 'member' : 'members'}`
              : (memberLabel ?? 'Members')}
          </Text>
        </View>
      </Pressable>
      <View style={styles.headerActions}>
        {/* Thread info + message search hidden until built (beta-audit) */}
        <Pressable
          hitSlop={8}
          style={styles.headerIconBtn}
          onPress={() => setShowTranslationSheet(true)} accessibilityRole="button" accessibilityLabel="Translation settings"
        >
          <Languages size={18} color={autoTranslate ? palette.operational : palette.mute} />
        </Pressable>
        <Pressable
          hitSlop={8}
          style={styles.headerIconBtn}
          accessibilityRole="button" accessibilityLabel={threadMuted ? 'Unmute thread' : 'Mute thread'}
          onPress={async () => {
            const next = !threadMuted; const tid = thread?.id; // the THREAD id: `id` is the trip/circle id, so this used to mute nothing
            const res = tid ? await muteThread(tid, next) : { ok: false as const, message: 'This conversation is not open yet.' };
            if (res.ok) setThreadMuted(next); else Alert.alert(next ? 'Could not mute' : 'Could not unmute', errorCopy(res.message, 'Nothing was changed. Please try again.', UNCONFIRMED_CHANGE));
          }}
        >
          <VolumeX size={18} color={threadMuted ? palette.operational : palette.mute} />
        </Pressable>
      </View>
    </View>
  );

  if (state === 'loading') {
    return (
      <View style={styles.screen}>
        {Header}{banner}
        <View style={styles.center}>
          <ActivityIndicator color={palette.operational} />
        </View>
      </View>
    );
  }

  if (state === 'pending_invite') {
    return (
      <View style={styles.screen}>
        {Header}{banner}
        <View style={styles.center}>
          <Text style={styles.stateIcon}>✉️</Text>
          <Text style={styles.stateTitle}>Invite Pending</Text>
          <Text style={styles.stateNote}>Accept the invite to join this chat.</Text>
        </View>
      </View>
    );
  }

  if (state === 'no_access') {
    return (
      <View style={styles.screen}>
        {Header}{banner}
        <View style={styles.center}>
          <Text style={styles.stateIcon}>🔒</Text>
          <Text style={styles.stateTitle}>No longer a member</Text>
          <Text style={styles.stateNote}>You no longer have access to this chat.</Text>
        </View>
      </View>
    );
  }

  if (state === 'error') {
    return (
      <View style={styles.screen}>
        {Header}{banner}
        <View style={styles.center}>
          <Text style={styles.stateNote}>{errorMessage ?? "Couldn't load chat. Try again."}</Text>
          <Pressable accessibilityRole="button" style={styles.retryBtn} onPress={reload}>
            <Text style={styles.retryText}>Try again</Text>
          </Pressable>
        </View>
      </View>
    );
  }

  return (
    <KeyboardSafeScrollView style={styles.screen}>
      {Header}{banner}{/* under the header, inside the wrapper: the wrapper starts at y=0, so its keyboard padding is the whole overlap */}

      {/* Quick-action bar — context-sensitive shortcuts */}
      <View style={styles.quickBar}>
        {type === 'trip' ? (
          <>
            <Pressable accessibilityRole="button" style={styles.quickBtn} onPress={() => router.push(`/trip/${id}` as any)}>
              <Globe size={12} color={palette.operational} />
              <Text style={styles.quickBtnText}>View Trip</Text>
            </Pressable>
            {/* Add Plan hidden until the in-chat plan flow is built (beta-audit) */}
          </>
        ) : (
          <>
            <Pressable accessibilityRole="button" style={styles.quickBtn} onPress={() => router.push('/circle' as any)}>
              <Users size={12} color={palette.operational} />
              <Text style={styles.quickBtnText}>View Circle</Text>
            </Pressable>
            {/* Share Discovery hidden until the picker flow is built (beta-audit) */}
          </>
        )}
      </View>

      {/* Telegraph §3: the Shared Context Rail, on the group surface too —
          "at the top of EACH conversation". Renders nothing when the pair (or
          crew) shares no canonical mutual state, and nothing when the read
          failed. */}
      {thread?.id ? <SafetyModeBar threadId={thread.id} refreshKey={messages[messages.length - 1]?.id ?? null} senderLabel={(uid) => senderLabelFor(messages, uid, userId ?? null)} onModeChange={(m) => setSafetyQuiet(m.deprioritizeEntertainment)} onUnconfirmed={() => { void reload(); }} /> : null}{thread?.id ? <GroupSharedContext threadId={thread.id} /> : null}<TelegraphConnectionBanner />{/* §30A.15 */}

      <FlatList keyboardShouldPersistTaps="handled"
        viewabilityConfig={CONVERSATION_VIEWABILITY}
        onViewableItemsChanged={viewport.onViewableItemsChanged}
        onScroll={viewport.onScroll} onScrollBeginDrag={viewport.release} onScrollToTop={viewport.release} {...(Platform.OS === 'web' ? { onWheel: viewport.release, onTouchMove: viewport.release } : null)} /* a browser tells of no drag */
        scrollEventThrottle={120}
        ref={listRef}
        data={listItems}
        keyExtractor={(item) => item._t === 'day' ? item.key : item.data.id}
        contentContainerStyle={styles.list}
        ListEmptyComponent={
          <View style={styles.center}>
            <Text style={styles.emptyIcon}>💬</Text>
            <Text style={styles.stateTitle}>Start the conversation</Text>
            <Text style={styles.stateNote}>
              {type === 'trip'
                ? 'Start the trip conversation.'
                : 'Say something to your circle.'}
            </Text>
          </View>
        }
        renderItem={({ item }) => {
          if (item._t === 'day') {
            return <DayDivider label={item.label} />;
          }
          const m = item.data;
          const mine = m.senderId === userId;
          // Telegraph §6.2 PORTAVA_OBJECT — a typed REFERENCE, resolved for
          // this viewer at render (§5.2) and degraded when revoked (§5.3).
          if (m.msgType === 'portava_object') {
            return (
              <MessageEntrance
                animate={shouldAnimateMessage(m.clientId ?? m.id, m.createdAt)}
                style={[styles.bubbleRow, mine && styles.bubbleRowMine]}
              >
                <View style={{ flexShrink: 1 }}>
                <PortavaObjectMessage
                  body={m.body ?? null}
                  mine={mine}
                  threadId={thread?.id ?? null}
                  messageId={m.id}
                />
                <MessageMetadata createdAt={m.createdAt} editedAt={m.editedAt} status={mine ? readState.statusFor(m) : null} isGroup />
                </View>
              </MessageEntrance>
            );
          }
          // A meetup, a shared place or post, a Compass pick: the card of the direct chat
          const card = m.deleted ? null : sharedCard(m, mine, thread?.id ?? null);
          if (card) {
            return (
              <MessageEntrance
                animate={shouldAnimateMessage(m.clientId ?? m.id, m.createdAt)}
                style={[styles.bubbleRow, mine && styles.bubbleRowMine]}
              >
                <View style={{ flexShrink: 1 }}>
                {card}
                <MessageMetadata createdAt={m.createdAt} editedAt={m.editedAt} status={mine ? readState.statusFor(m) : null} isGroup />
                </View>
              </MessageEntrance>
            );
          }
          // System-event messages render as centred pill labels
          if (m.msgType === 'system') {
            return (
              <MessageEntrance animate={shouldAnimateMessage(m.clientId ?? m.id, m.createdAt)}>
                <TelegraphSystemNotice text={m.body ?? ''} />
              </MessageEntrance>
            );
          }
          // Media messages — image or video
          if (m.msgType === 'media' && m.mediaUrl) {
            return (
              <MessageEntrance
                animate={shouldAnimateMessage(m.clientId ?? m.id, m.createdAt)}
                style={[styles.bubbleRow, mine && styles.bubbleRowMine]}
              >
                <View style={{ flexShrink: 1 }}>
                <MessageMediaBubble
                  mediaType={(m.mediaType as 'image' | 'video') ?? 'image'}
                  mediaUrl={m.mediaUrl}
                  thumbnailUrl={m.mediaThumbnailUrl}
                  durationSeconds={m.mediaDurationSeconds}
                  mine={mine}
                  senderName={!mine ? senderText(m) : null}
                  createdAt={m.createdAt}
                  uploadState={m.uploadState ?? null}
                  uploadProgress={m.uploadProgress ?? 0}
                  onCancel={m.uploadState === 'uploading' ? () => mediaPicker.cancel() : undefined}
                  onRetry={m.uploadState === 'failed' ? () => mediaPicker.retry() : undefined}
                />
                <MessageMetadata createdAt={m.createdAt} editedAt={m.editedAt} status={mine ? readState.statusFor(m) : null} isGroup />
                </View>
              </MessageEntrance>
            );
          }
          return (
            <MessageEntrance
              animate={shouldAnimateMessage(m.clientId ?? m.id, m.createdAt)}
              style={[styles.bubbleRow, mine && styles.bubbleRowMine]}
            >
              {!mine && (
                <UserIdentityLink accessibilityLabel={senderText(m) ?? 'Message sender'}
                  userId={m.senderId}
                  handle={m.senderHandle}
                  currentUserId={userId}
                  testID={`msg-sender-identity-${m.id}`}
                >
                  <AvatarImage
                    uri={m.senderAvatarUrl}
                    user={{ name: m.senderName ?? undefined, handle: m.senderHandle ?? undefined }}
                    size={28}
                    style={[styles.avatar, styles.avatarSmall]}
                  />
                </UserIdentityLink>
              )}
              <GroupMessageBubble
                item={m}
                mine={mine}
                onLongPress={(opener) => {
                  actionTrigger.current = opener;
                  Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
                  setActionMsg(m);
                  setActionMsgMine(mine);
                }}
                receiptState={mine ? readState.statusFor(m) : null}
                readerAvatars={mine ? readerAvatarsForMsg(m) : undefined}
                autoTranslate={autoTranslate}
                defaultShowOriginal={defaultShowOriginal}
                deliveryStatus={mine ? (m.deliveryStatus ?? null) : null} sendFailure={mine ? (m.sendFailure ?? null) : null}
                onRetry={mine && m.clientId ? () => retrySend(m.clientId!) : undefined}
                onCancelPending={mine && m.clientId ? () => { void cancelSend(m.clientId!).catch(() => Alert.alert('Could not stop retrying', 'Try again when secure storage is available.')); } : undefined} linkPreview={linkPreviews.previewFor(m.id)}
              />
            </MessageEntrance>
          );
        }}
        onContentSizeChange={viewport.onContentSizeChange}
        onLayout={viewport.onLayout}
        ItemSeparatorComponent={() => <View style={{ height: space.sm }} />}
      />

      {viewport.away || viewport.newMessageCount > 0 ? <Pressable testID="chat-new-messages" accessibilityRole="button" onPress={viewport.jumpToLatest} style={styles.typingRow}>
        <Text style={styles.typingText}>{viewport.newMessageCount > 0 ? `${viewport.newMessageCount} new message${viewport.newMessageCount === 1 ? '' : 's'} ↓` : 'Jump to latest ↓'}</Text>
      </Pressable> : null}

      {/* Typing indicator */}
      {typingUserIds.length > 0 && dataSaver.mayLoad('typing') && (
        <View style={styles.typingRow} testID="chat-typing" accessibilityLiveRegion="polite">
          <Text style={styles.typingText}>
            {typingUserIds.length === 1
              ? 'Someone is typing…'
              : `${typingUserIds.length} people are typing…`}
          </Text>
        </View>
      )}

      {/* Failed-send banner — sits above the composer, offers retry */}
      {sendFailed && lastSentText && (
        <View style={styles.failedBanner}>
          <AlertCircle size={14} color="#EF4444" />
          <Text style={styles.failedBannerText} numberOfLines={1}>
            Failed to send: "{lastSentText}"
          </Text>
          <Pressable accessibilityRole="button"
            style={styles.failedRetryBtn}
            onPress={() => {
              const text = lastSentText; if (storedId) { void retrySend(storedId); return; }
              setSendFailed(false);
              setInput(text);
            }}
          >
            <RefreshCw size={12} color="#EF4444" />
            <Text style={styles.failedRetryText}>Retry</Text>
          </Pressable>
        </View>
      )}

      {/* Mention suggestions — rendered above compose bar */}
      <MentionSuggestionList
        suggestions={mentionSuggestions}
        loading={mentionLoading}
        visible={mentionVisible}
        onSelect={(s) => mentionRef.current?.insertTag(s)}
      />

      {/* Media attachment preview chip */}
      {mediaPicker.media && (
        <View style={styles.attachPreviewBar}>
          <View style={styles.attachPreviewChip}>
            <Text style={styles.attachPreviewIcon}>
              {mediaPicker.media.mediaType === 'video' ? '🎬' : '🖼️'}
            </Text>
            <Text style={styles.attachPreviewLabel} numberOfLines={1}>
              {mediaPicker.state === 'uploading'
                ? `Uploading… ${Math.round((mediaPicker.uploadProgress ?? 0) * 100)}%`
                : mediaPicker.state === 'failed'
                ? (mediaPicker.uploadError ?? 'Upload failed — tap retry')
                : mediaPicker.media.mediaType === 'video' ? 'Video attached' : 'Image attached'}
            </Text>
          </View>
          <Pressable onPress={mediaPicker.clearMedia} accessibilityRole="button" accessibilityLabel="Remove attachment" hitSlop={{ top: 14, right: 12, bottom: 14, left: 16 }}>
            <X size={16} color={palette.mute} />
          </Pressable>
        </View>
      )}

      {replyingTo && (
        <View style={styles.replyBar}>
          <View style={styles.replyBarAccent} />
          <View style={{ flex: 1 }}>
            <Text style={styles.replyBarSender} numberOfLines={1}>
              {senderText(replyingTo) ?? 'Someone'}
            </Text>
            <Text style={styles.replyBarBody} numberOfLines={1}>
              {actionPreview(replyingTo) ?? replyingTo.body ?? ''}
            </Text>
          </View>
          <Pressable accessibilityRole="button" accessibilityLabel="Cancel reply" onPress={() => setReplyingTo(null)} hitSlop={{ top: 14, right: 12, bottom: 14, left: 16 }}>
            <X size={16} color={palette.mute} />
          </Pressable>
        </View>
      )}

      {/* Media picker bottom sheet */}
      <Modal
        visible={showMediaPickerSheet}
        transparent
        animationType="slide"
        onRequestClose={() => setShowMediaPickerSheet(false)}
      >
        <Pressable accessible={false} style={styles.pickerOverlay} onPress={() => setShowMediaPickerSheet(false)} />
        <View style={[styles.pickerSheet, { paddingBottom: Math.max(insets.bottom, 20) }]}>
          <View style={styles.pickerHandle} />
          <Text style={styles.pickerTitle}>Attach media</Text>
          <Pressable accessibilityRole="button" style={styles.pickerRow} onPress={async () => { setShowMediaPickerSheet(false); await mediaPicker.pickFromLibrary(); }}>
            <Text style={styles.pickerRowIcon}>🖼️</Text>
            <Text style={styles.pickerRowLabel}>Photo Library</Text>
          </Pressable>
          <Pressable accessibilityRole="button" style={styles.pickerRow} onPress={async () => { setShowMediaPickerSheet(false); await mediaPicker.pickFromCamera(); }}>
            <Text style={styles.pickerRowIcon}>📷</Text>
            <Text style={styles.pickerRowLabel}>Camera</Text>
          </Pressable>
          <Pressable accessibilityRole="button" style={styles.pickerRow} onPress={async () => { setShowMediaPickerSheet(false); await mediaPicker.pickVideo(); }}>
            <Text style={styles.pickerRowIcon}>🎬</Text>
            <Text style={styles.pickerRowLabel}>Video Library</Text>
          </Pressable>
          <Pressable accessibilityRole="button" style={styles.pickerCancelRow} onPress={() => setShowMediaPickerSheet(false)}>
            <Text style={styles.pickerCancelLabel}>Cancel</Text>
          </Pressable>
        </View>
      </Modal>

      <View style={[styles.compose, { paddingBottom: Math.max(insets.bottom, 8) }]}>
        {isNoAccess ? (
          <View style={styles.noAccessBar}>
            <Text style={styles.noAccessText}>You no longer have access to this chat.</Text>
          </View>
        ) : (
          <>
            <Pressable
              style={styles.composeIconBtn}
              onPress={() => setShowMediaPickerSheet(true)} accessibilityRole="button" accessibilityLabel="Attach media"
              hitSlop={6}
            >
              <Paperclip size={18} color={mediaPicker.media ? palette.operational : palette.mute} />
            </Pressable>
            {/* Share Discovery + AI Suggestions hidden until built (beta-audit) */}
            <MentionInput
              ref={mentionRef}
              style={styles.inputField}
              placeholder="Write a Telegraph…"
              placeholderTextColor={palette.mute}
              value={input}
              onChangeText={(text) => { setInput(text); notifyTyping(text.trim().length > 0 && dataSaver.mayLoad('typing')); }}
              onBlur={() => notifyTyping(false)}
              onSubmitEditing={handleSend}
              returnKeyType="send"
              editable={!sending}
              multiline
              surface="message"
              onSuggestionsChange={(items, isLoading, trigger) => {
                setMentionSuggestions(items);
                setMentionLoading(isLoading);
                setMentionVisible(!!trigger && (items.length > 0 || isLoading));
              }}
            />
            <Animated.View
              style={{
                transform: [{ scale: sendAnim.interpolate({ inputRange: [0, 1], outputRange: [0.6, 1] }) }],
                opacity: sendAnim.interpolate({ inputRange: [0, 1], outputRange: [0.35, 1] }),
              }}
            >
              <Pressable
                style={[
                  styles.sendBtn,
                  ((input.trim() || mediaPicker.media) && !sending) ? styles.sendBtnActive : styles.sendBtnDisabled,
                ]}
                onPress={handleSend}
                accessibilityRole="button" accessibilityLabel="Send message" hitSlop={2}
                accessibilityState={{ busy: sending }}
                disabled={(!input.trim() && !mediaPicker.media) || sending}
              >
                {sending ? (
                  <ActivityIndicator size="small" color={palette.sentText} />
                ) : (
                  <Send size={16} color={(input.trim() || mediaPicker.media) ? palette.sentText : palette.faint} />
                )}
              </Pressable>
            </Animated.View>
          </>
        )}
      </View>

      <LongPressActionSheet
        message={actionMsg}
        mine={actionMsgMine}
        onClose={() => setActionMsg(null)}
        onCancel={() => {
          if (actionTrigger.current) actionFocus.request(actionTrigger.current);
          setActionMsg(null);
        }}
        onDismiss={actionFocus.onDismiss}
        onDeleteForMe={handleDeleteForMe}
        onReply={(msg) => { setReplyingTo(msg); setActionMsg(null); }}
        onSave={(msg) => {
          const tid = thread?.id;
          setActionMsg(null);
          if (!tid) return;
          saveMessage(tid, msg.id).then((r) => {
            if (r.ok) Alert.alert('Saved', 'Message saved to your collection.', [{ text: 'OK' }, { text: 'View saved', onPress: () => router.push('/messages/saved' as never) }]);
            // A failed save used to be silent here; the person believed it was kept.
            else Alert.alert('Not saved', errorCopy(r.message, 'We could not save that message. Please try again.'));
          });
        }}
        // Trip and circle chats are never end-to-end encrypted (only direct threads can be).
        canEdit={canEditMessage(actionMsg, actionMsgMine, false)}
        showHistory={!!thread?.id && canViewEditHistory(actionMsg)}
        onEdit={(m) => setEditingMsg(m)}
        onHistory={(m) => setHistoryMsg(m)}
      />

      {/* WP-08 / TEL-F07: edit through the hook (canonical route), and the edit history. */}
      <ThreadActionSheets
        threadId={thread?.id ?? ''}
        editing={editingMsg}
        onCloseEdit={() => setEditingMsg(null)}
        onEdited={() => {}}
        submitEdit={edit}
        history={historyMsg}
        onCloseHistory={() => setHistoryMsg(null)}
        askVisible={false}
        onCloseAsk={() => {}}
      />

      {/* Per-thread translation settings */}
      <TranslationSettingsSheet
        visible={showTranslationSheet}
        autoTranslate={autoTranslate}
        showOriginalFirst={defaultShowOriginal}
        saveFailed={preferences.saveFailed}
        onChangeAutoTranslate={v => preferences.save('autoTranslate', v)}
        onChangeShowOriginalFirst={v => preferences.save('showOriginal', v)}
        onClose={() => setShowTranslationSheet(false)}
      />

      {/* Members list + invite */}
      {showMembersSheet && (
        <TripMembersSheet
          type={type}
          id={id}
          onDismiss={() => setShowMembersSheet(false)}
        />
      )}
    </KeyboardSafeScrollView>
  );
}

// census T123/T124: the scheme's colours. Ordinary emphasis (quick actions,
// toggles, members, retry, attachments) is the operational teal; vermilion is
// kept for safety and urgent change only.
const makeStyles = (p: TelegraphPalette) => StyleSheet.create({
  screen: { flex: 1, backgroundColor: p.surface },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: space.xl },

  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingHorizontal: space.lg,
    paddingBottom: space.md,
    borderBottomWidth: 1,
    borderBottomColor: p.haze,
    backgroundColor: p.surfaceRaised,
  },
  backBtn: { padding: 4, flexShrink: 0 },
  headerIconBadge: {
    width: 26,
    height: 26,
    borderRadius: 8,
    backgroundColor: p.operational,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  headerMeta: { flex: 1, minWidth: 0 },
  headerName: { ...t.bodyStrong, color: p.recvText, fontWeight: '700' },
  headerTagRow: { flexDirection: 'row', alignItems: 'center', marginTop: 2, gap: 3 },
  headerTag: { ...t.stamp, fontFamily: 'Courier', color: p.mute, fontSize: 10, letterSpacing: 0.4 },
  headerMembersChip: { ...t.stamp, fontFamily: 'Courier', color: p.operational, fontSize: 10, letterSpacing: 0.4 },
  avatarStack: { flexDirection: 'row', alignItems: 'center', marginRight: 2 },
  stackAvatar: { width: icon.s16, height: icon.s16, borderRadius: icon.s16 / 2, borderWidth: 1, borderColor: p.surfaceRaised },
  stackAvatarOverlap: { marginLeft: -6 },
  stackAvatarFallback: { backgroundColor: p.haze, alignItems: 'center', justifyContent: 'center' },
  stackAvatarInitial: { fontSize: 8, fontWeight: '700', color: p.recvText },
  headerActions: { flexDirection: 'row', alignItems: 'center', gap: 2, flexShrink: 0 },
  headerIconBtn: { padding: 5 },

  stateIcon: { fontSize: 36, marginBottom: space.md },
  stateTitle: { ...t.bodyStrong, color: p.recvText, textAlign: 'center', marginBottom: space.sm },
  stateNote: { ...t.body, color: p.mute, textAlign: 'center', lineHeight: 20 },

  retryBtn: {
    marginTop: space.lg,
    paddingHorizontal: space.xl,
    paddingVertical: space.md,
    backgroundColor: p.operational,
    borderRadius: radius.pill,
  },
  retryText: { ...t.bodyStrong, color: p.operationalOn },

  emptyIcon: { fontSize: 32, marginBottom: space.md },

  list: { paddingHorizontal: space.lg, paddingVertical: space.md, flexGrow: 1 },

  bubbleRow: { flexDirection: 'row', alignItems: 'flex-end', gap: space.sm, maxWidth: '86%' },
  bubbleRowMine: { alignSelf: 'flex-end', flexDirection: 'row-reverse' },

  avatar: { width: avatar.s28, height: avatar.s28, borderRadius: avatar.s28 / 2, backgroundColor: p.haze, overflow: 'hidden', flexShrink: 0 },
  avatarSmall: { width: avatar.s28, height: avatar.s28, borderRadius: avatar.s28 / 2 },
  avatarInitial: { fontSize: 12, color: p.recvText, textAlign: 'center', lineHeight: 28 },

  bubble: {
    borderRadius: TG_SPACING.bubbleRadius,
    paddingHorizontal: 13,
    paddingTop: 8,
    paddingBottom: 6,
    flexShrink: 1,
    maxWidth: '100%',
  },
  bubbleOther: {
    backgroundColor: p.recvBubble,
    borderWidth: 1,
    borderColor: p.recvBorder,
    borderBottomLeftRadius: TG_SPACING.bubbleTail,
  },
  bubbleMine: { backgroundColor: p.sentBubble, borderBottomRightRadius: TG_SPACING.bubbleTail },

  senderName: { ...t.stamp, fontFamily: 'Courier', color: p.mute, fontSize: 10, marginBottom: 2, letterSpacing: 0.2 },

  bubbleText: { ...t.body, color: p.recvText, lineHeight: 21, flexShrink: 1, flexWrap: 'wrap' },
  bubbleTextMine: { color: p.sentText },

  bubbleTime: { ...t.stamp, fontFamily: 'Courier', color: p.mute, fontSize: 10, marginTop: 2, textAlign: 'right' },
  bubbleTimeMine: { color: p.sentTextMute },

  receiptRow: { flexDirection: 'row', alignItems: 'center', gap: 3, alignSelf: 'flex-end', marginTop: 2, paddingRight: 2 },
  receiptSent: { fontSize: 10, color: p.operational, fontFamily: 'Courier' },

  deliveryRow: { flexDirection: 'row', alignItems: 'center', gap: 3, alignSelf: 'flex-end', marginTop: 2, paddingRight: 2 },
  deliverySending: { fontSize: 10, color: p.mute, fontFamily: 'Courier' },
  deliverySent: { fontSize: 10, color: p.operational, fontFamily: 'Courier' },
  deliveryFailed: { fontSize: 10, color: '#EF4444', fontFamily: 'Courier', fontWeight: '600' },

  typingRow: { paddingHorizontal: space.lg, paddingVertical: 5, backgroundColor: p.surface },
  typingText: { ...t.small, color: p.mute, fontSize: 11, fontStyle: 'italic' },

  translationRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: 4,
  },
  transLabel: {
    fontSize: 10,
    color: p.mute,
    fontFamily: 'Courier',
    letterSpacing: 0.2,
    flexShrink: 1,
  },
  transToggle: {
    fontSize: 10,
    color: p.operational,
    fontFamily: 'Courier',
    textDecorationLine: 'underline',
  },
  transUnavailable: {
    fontSize: 10,
    color: p.mute,
    fontFamily: 'Courier',
    fontStyle: 'italic',
    letterSpacing: 0.2,
    marginTop: 4,
  },

  compose: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: space.sm,
    paddingHorizontal: space.md,
    paddingTop: space.sm,
    borderTopWidth: 1,
    borderTopColor: p.haze,
    backgroundColor: p.surfaceRaised,
  },
  composeIconBtn: { width: 32, height: 38, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  inputField: {
    flex: 1,
    minHeight: 40,
    maxHeight: 120, // ~5 lines
    backgroundColor: p.surface,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: p.hairline,
    paddingHorizontal: space.lg,
    paddingVertical: 9,
    ...t.body,
    color: p.recvText,
  },
  sendBtn: { width: avatar.s40, height: avatar.s40, borderRadius: avatar.s40 / 2, alignItems: 'center', justifyContent: 'center' },
  sendBtnActive: { backgroundColor: p.sentBubble },
  sendBtnDisabled: { backgroundColor: p.haze },

  noAccessBar: { flex: 1, paddingVertical: space.md, alignItems: 'center' },
  noAccessText: { ...t.small, color: p.mute, textAlign: 'center' },

  quickBar: {
    flexDirection: 'row',
    gap: space.sm,
    paddingHorizontal: space.lg,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: p.haze,
    backgroundColor: p.surfaceRaised,
  },
  quickBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: p.operational + '40',
    backgroundColor: p.operational + '0D',
  },
  quickBtnText: { ...t.stamp, color: p.operational, fontSize: 11, fontWeight: '600' },

  failedBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: space.lg,
    paddingVertical: 7,
    backgroundColor: p.scheme === 'dark' ? '#3A1F1F' : '#FEF2F2',
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: p.scheme === 'dark' ? '#6B2B2B' : '#FECACA',
  },
  failedBannerText: { ...t.small, color: '#EF4444', flex: 1, fontSize: 11 },
  failedRetryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: p.scheme === 'dark' ? '#6B2B2B' : '#FECACA',
  },
  failedRetryText: { ...t.stamp, color: '#EF4444', fontSize: 10, fontWeight: '600' },
  readerAvatarRow: { flexDirection: 'row', alignItems: 'center', gap: 2, alignSelf: 'flex-end', marginTop: 2, paddingRight: 2 },
  readerAvatar: { width: icon.s14, height: icon.s14, borderRadius: icon.s14 / 2, backgroundColor: p.haze },

  replyBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingHorizontal: space.md,
    paddingVertical: 8,
    backgroundColor: p.surface,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: p.haze,
  },
  replyBarAccent: { width: 3, height: 32, borderRadius: 2, backgroundColor: p.operational },
  replyBarSender: { ...t.stamp, color: p.operational, fontWeight: '600', marginBottom: 1 },
  replyBarBody: { ...t.small, color: p.mute, fontSize: 12 },

  // Media attach preview bar
  attachPreviewBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingHorizontal: space.md,
    paddingVertical: 8,
    backgroundColor: p.surfaceRaised,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: p.haze,
  },
  attachPreviewChip: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: p.operational + '12',
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: p.operational + '30',
    paddingHorizontal: space.md,
    paddingVertical: 6,
  },
  attachPreviewIcon: { fontSize: 14 },
  attachPreviewLabel: { ...t.small, color: p.operational, fontSize: 12, flex: 1 },

  // Media picker sheet
  pickerOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.35)' },
  pickerSheet: {
    backgroundColor: p.surfaceRaised,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    paddingHorizontal: space.lg,
    paddingTop: space.sm,
    gap: 2,
  },
  pickerHandle: { width: 36, height: 4, borderRadius: 2, backgroundColor: p.haze, alignSelf: 'center', marginBottom: space.md },
  pickerTitle: { ...t.bodyStrong, color: p.recvText, fontWeight: '700', fontSize: 15, marginBottom: space.sm },
  pickerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingVertical: 14,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: p.haze,
  },
  pickerRowIcon: { fontSize: 20 },
  pickerRowLabel: { ...t.body, color: p.recvText },
  pickerCancelRow: { paddingVertical: 14, alignItems: 'center', borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: p.haze, marginTop: 4 },
  pickerCancelLabel: { ...t.body, color: p.mute },

  replyQuote: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 6,
    backgroundColor: p.chipFill,
    borderRadius: radius.sm,
    padding: 6,
    marginBottom: 4,
  },
  replyQuoteMine: { backgroundColor: 'rgba(255,255,255,0.18)' },
  replyQuoteAccent: { width: 3, borderRadius: 2, alignSelf: 'stretch', backgroundColor: p.operational },
  replyQuoteSender: { ...t.stamp, color: p.operational, fontWeight: '600', marginBottom: 1 },
  replyQuoteBody: { ...t.small, color: p.recvText, fontSize: 12, lineHeight: 16 },
});

/** The cards of the direct chat (app/messages/[id].tsx). Without them this screen printed that the message cannot be shown, and nothing opened. */
function sharedCard(m: Message, mine: boolean, threadId: string | null): React.ReactElement | null {
  const meetup = parseMeetupCard(m.body ?? '', m);
  if (meetup) return <MeetupCard payload={meetup} mine={mine} />;
  if (m.msgType !== 'system') return null;
  const props = { body: m.body ?? '', mine, threadId, messageId: m.id, serverCard: m.card ?? null };
  if (m.subtype === 'discovery_card') return <DiscoveryCardMessage {...props} />;
  if (m.subtype === 'post_card') return <PostCardMessage {...props} />;
  if (m.subtype === 'compass_card') return <CompassCardMessage {...props} />;
  return null;
}
