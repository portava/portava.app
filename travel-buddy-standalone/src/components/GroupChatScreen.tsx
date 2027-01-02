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
  FlatList,
  Platform,
  ScrollView,
  Pressable,
  StyleSheet,
  ActivityIndicator,
  Alert,
  Switch,
  Animated,
  useWindowDimensions,
} from 'react-native';
import { Modal, DraftDismiss, DraftInput, DraftEscapeView } from './ui/Modal.tsx';
import { notDone } from '../lib/notDone.ts';
import { useThreadReadState } from '../features/telegraph/lifecycle/useThreadReadState.ts'; // §7.2/§7.3: seen + receipts (replaced a direct message_thread_members read)
import { brand } from '../theme/brand.ts'; import { AvatarImage } from './ui/DisplayMediaImage.tsx';
import { MentionInput, type MentionInputHandle } from './MentionInput.tsx';
import { MentionSuggestionList } from './MentionSuggestionList.tsx';
import type { AnyMentionSuggestion } from '../services/tagging.ts';
import { useThreadPreferences } from '../features/telegraph/translation/useThreadPreferences.ts';
import { KeyboardSafeScrollView, KeyboardSafeView } from './ui/KeyboardSafeView.tsx'; import { useReducedMotionSetting } from '../features/wall/hooks/useReducedMotionSetting.ts';
import { returnToPreviousScreen } from './ui/RouteBackButton.tsx';
import { router, useFocusEffect } from 'expo-router';
import {
  ArrowLeft, ArrowDown, ArrowUp, Users, Globe, VolumeX, Languages, Plus, Mail, Lock, MessageCircle,
  Copy, Trash2, Flag, Reply, BookmarkPlus, X, Check, Camera, Film, Images, Image as ImageIcon,
  AlertCircle, RefreshCw, Clock, Pencil, History, type LucideIcon,
} from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useGroupChat } from '../hooks/useGroupChat.ts';
import { useSession } from '../context/SessionContext.tsx';
import { avatar, icon } from '../theme/tokens.ts';
import { TelegraphClock } from '../features/telegraph/ui/PageParts.tsx'; import { bubble, fieldRing, makeSheetLook, ownRing, pressedLook, say } from '../features/telegraph/ui/look.ts'; import { RoundButton } from '../features/telegraph/ui/RoundButton.tsx'; import { StripChip } from '../features/telegraph/ui/StripChip.tsx'; import { StripPlace } from '../features/telegraph/ui/StripPlace.tsx';
import { SheetHead, SheetRow } from '../features/telegraph/ui/SheetParts.tsx'; import { useGrowingField } from '../features/telegraph/composer/useGrowingField.ts'; import { Avatar } from './ui/Avatar.tsx';
import { TG_SPACING } from '../theme/telegraphTokens.ts'; import { useTelegraphTheme, useTelegraphStyles, type TelegraphPalette } from '../features/telegraph/theme/telegraphTheme.ts'; import { useDataSaver } from '../features/telegraph/hooks/useDataSaver.ts'; import { useFeatureFlags } from '../context/FeatureFlagsContext.tsx'; import { useLinkPreviews } from '../features/telegraph/linkPreview/useLinkPreviews.ts'; import { LinkPreviewCard } from '../features/telegraph/linkPreview/LinkPreviewCard.tsx'; import { LINK_PREVIEWS_FLAG, type LinkPreview } from '../features/telegraph/linkPreview/linkPreviewApi.ts';
import { TelegraphSystemNotice } from './TelegraphSystemNotice.tsx';
import { TranslationSettingsSheet } from './TranslationSettingsSheet.tsx';
import { TripMembersSheet } from './TripMembersSheet.tsx';
import type { Message } from '../services/messaging.ts';
import { deleteMessage, saveMessage, muteThread, reportMessage, type MessageReportReasonCode } from '../services/messaging.ts'; import { useThreadMute } from '../features/telegraph/settings/useThreadMute.ts'; import { ThreadActionSheets } from '../features/telegraph/messageActions/ThreadActionSheets.tsx'; import { canEditMessage, canViewEditHistory, pictureWord, isOnItsWay, quotedPicture } from '../features/telegraph/messageActions/messageActionRules.ts'; // WP-08, one line: census cites this file by line
import { useMessageMediaPicker } from '../hooks/useMessageMediaPicker.ts'; import { useChosenMediaSend } from '../features/telegraph/media/useChosenMediaSend.ts'; import { showAlert } from '../lib/showAlert.ts'; import { tellNotSent } from '../features/telegraph/sharing/tellNotSent.ts'; import { useFailedText } from '../features/telegraph/outbox/failedText.ts';
import { MessageMediaBubble } from './MessageMediaBubble.tsx'; import { MeetupCard, parseMeetupCard } from './MeetupCardMessage.tsx'; import { DiscoveryCardMessage } from './DiscoveryCardMessage.tsx'; import { PostCardMessage } from './PostCardMessage.tsx'; import { CompassCardMessage } from './CompassCardMessage.tsx';
import { type ReasonCode } from '../services/reports.ts'; // the reason list below; the report itself goes to the Telegraph route (WP-08 TM-TEL-D4)
import { getTripMembers, getCircleMembers, type FriendUser } from '../services/friends.ts';
import * as Haptics from 'expo-haptics';
import * as Clipboard from 'expo-clipboard';
import { MessageEntrance, useMessageEntranceGate } from './MessageEntrance.tsx';
import { shouldCollapseOnScroll } from '../features/telegraph/sharedContext/railBehavior.ts'; import { GroupSharedContext } from '../features/telegraph/sharedContext/ConversationContext.tsx'; import { OriginalAlongside } from '../features/telegraph/translation/OriginalAlongside.tsx';
import { PortavaObjectMessage } from '../features/telegraph/sharing/PortavaObjectMessage.tsx';
import { TelegraphConnectionBanner } from '../features/telegraph/connection/TelegraphConnectionBanner.tsx'; import { OwnMessageStatusRow, MessageActions, ReceivedActions, MessageMetadata, MessageTime } from '../features/telegraph/lifecycle/OwnMessageStatusRow.tsx'; import { useReaderAvatars } from '../features/telegraph/lifecycle/useReaderAvatars.ts'; import { failedSendCopy, type OwnMessageStatus, type SendFailure } from '../features/telegraph/lifecycle/readState.ts'; import { SafetyModeBar, SafetyWithoutMessages } from '../features/telegraph/safety/SafetyModeBar.tsx'; import { senderLabelFor } from '../features/telegraph/layers/SemanticLayersStrip.tsx'; // §15.2 on the group surface too
import { UserIdentityLink } from './interaction/UserIdentityLink.tsx';
import { localDateKey, localTodayKey } from '../utils/localDate.ts'; import { errorCopy, UNCONFIRMED_CHANGE } from '../lib/errorCopy.ts'; import { senderText } from '../lib/identityLine.ts';


function formatDayLabel(isoDay: string): string {
  // LOCAL calendar day, not UTC. With toISOString() a message shown as "7:30 PM"
  // could sit under "Yesterday", and one local day straddling two UTC days
  // mislabels scrollback permanently.
  const today = localTodayKey();
  const yest = localDateKey(new Date(new Date(`${today}T12:00:00`).getTime() - 86400000)); // from noon: a day of 23 or 25 hours has its yesterday too
  if (isoDay === today) return 'Today';
  if (isoDay === yest) return 'Yesterday';
  return new Date(isoDay + 'T12:00:00').toLocaleDateString(undefined, {
    weekday: 'long', month: 'long', day: 'numeric', ...(isoDay.slice(0, 4) === today.slice(0, 4) ? null : { year: 'numeric' }),
  });
}
function DayDivider({ label }: { label: string }) {
  const dd = useTelegraphStyles(makeDayStyles);
  return <Text style={dd.label}>{label}</Text>;
}
const makeDayStyles = (p: TelegraphPalette) => StyleSheet.create({
  label: { ...say.small, fontWeight: '700', color: p.mute, textAlign: 'center', marginTop: 22, marginBottom: 8 },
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
      Alert.alert('There was a problem', (result as any).error ?? 'Could not submit report');
    }
  }

  if (!message) return <Modal visible={false} transparent animationType="slide" onDismiss={onDismiss} />;
  const preview = actionPreview(message) ?? pictureWord(message);
  const text = preview ?? message.displayBody ?? message.body ?? '';
  const actions: [string, string, LucideIcon][] = [
    // 'translate' removed — translations are automatic per language settings;
    // a menu item that only explained that was a dead end.
    ['reply',     'Reply',         Reply        ],
    ['copy',      'Copy text',     Copy         ],
    ['save',      'Save message',  BookmarkPlus ], ...(canEdit ? [['edit', 'Edit', Pencil] as [string, string, LucideIcon]] : []), ...(showHistory ? [['history', 'Edit history', History] as [string, string, LucideIcon]] : []),
    ...(!mine ? [['report', 'Report', Flag] as [string, string, LucideIcon]] : []), // your own message is not yours to report
  ];
  if (showReport) {
    return (
      <Modal visible dirty={!reportSending && reportDetail !== ''} draftFor={message.id} animationType="slide" transparent onRequestClose={onCancel} onDismiss={onDismiss}><KeyboardSafeView contentContainerStyle={{ flexGrow: 1 }} scrollViewProps={{ bounces: false }}>
        <DraftDismiss style={las.overlay} accessibilityRole="button" accessibilityLabel="Close message actions" onPress={onCancel} />
        <DraftEscapeView style={las.reportSheet} onAccessibilityEscape={onCancel}>
          <View style={las.handle} />
          <Text style={las.reportTitle} accessibilityRole="header">Report this message</Text>
          <Text style={las.reportSub}>What's wrong with this message?</Text>
          {REPORT_MSG_REASONS.map((r) => (
            <Pressable
              key={r.code} accessibilityRole="radio" accessibilityLabel={r.label}
              accessibilityState={{ checked: reportReason === r.code }}
              style={({ pressed }) => [las.reasonOption, reportReason === r.code && las.reasonSelected, pressed && pressedLook]}
              onPress={() => setReportReason(r.code)}
            >
              <Text style={[las.reasonText, reportReason === r.code && las.reasonTextSelected]}>{r.label}</Text>
              {reportReason === r.code && <Check size={icon.s20} strokeWidth={2.6} color={palette.attentionText} />}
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
            style={({ pressed }) => [las.reportBtn, (!reportReason || reportSending) && las.reportBtnDisabled, pressed && pressedLook]}
            accessibilityRole="button" accessibilityLabel="Submit Report" accessibilityState={{ busy: reportSending }}
            onPress={submitReport}
            disabled={!reportReason || reportSending}
          >
            {reportSending
              ? <ActivityIndicator size="small" color={las.reportBtnLabel.color} />
              : <Text style={las.reportBtnLabel}>Submit Report</Text>}
          </Pressable>
          <Pressable style={({ pressed }) => [las.backBtn, pressed && pressedLook]} accessibilityRole="button" onPress={() => setShowReport(false)}>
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
        <ScrollView showsVerticalScrollIndicator={false}><View style={las.group}>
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
            <Icon size={icon.s22} strokeWidth={2.1} color={palette.recvText} />
            <Text style={las.rowLabel}>{label}</Text>
          </Row>
        ); })}
        {mine && (
          <Pressable
            style={({ pressed }) => [las.row, pressed && las.rowPressed]} accessibilityRole="button"
            onPress={() => {
              onClose();
              Alert.alert('Delete for everyone', 'Delete this message for everyone in this conversation? It disappears from their screens too, and they will see that a message was deleted.', [
                { text: 'Cancel', style: 'cancel' },
                {
                  text: 'Delete for everyone',
                  style: 'destructive',
                  onPress: () => onDeleteForMe(message.id),
                },
              ]);
            }}
          >
            <Trash2 size={icon.s22} strokeWidth={2.1} color={palette.danger} />
            <Text style={[las.rowLabel, las.danger]}>Delete for everyone</Text>
          </Pressable>
        )}
        </View></ScrollView>
      </DraftEscapeView>
    </Modal>
  );
}
const makeSheetStyles = (p: TelegraphPalette) => { // census T123/T124: a report is a safety flow — its chosen reason is the attention colour
  const look = makeSheetLook(p);
  const { maxHeight: _notHere, ...tall } = look.sheet;
  return StyleSheet.create({
    overlay: look.overlay, handle: look.handle, group: look.group, row: look.row, rowPressed: look.rowPressed, danger: look.danger,
    sheet: { ...look.sheet, paddingBottom: 26 },
    /** As tall as its reasons, the note and both buttons: what stands around it scrolls, so nothing of it is cut off on a short screen. */
    reportSheet: { ...tall, paddingBottom: 26 },
    /** The message the menu is about. */
    preview: { ...say.body, color: p.mute, marginBottom: 14, paddingHorizontal: 2 },
    rowLabel: { ...look.rowLabel, flexShrink: 1 },
    reportTitle: { ...say.sheet, color: p.recvText, marginBottom: 6 },
    reportSub: look.intro,
    reasonOption: { minHeight: 52, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, paddingVertical: 13, paddingHorizontal: 18, borderRadius: 18, backgroundColor: p.soft, marginBottom: 6 },
    reasonSelected: { backgroundColor: p.attentionSoft },
    reasonText: { ...say.label, color: p.recvText, flexShrink: 1 },
    reasonTextSelected: { color: p.attentionText, fontWeight: '800' },
    detailInput: { ...look.field, minHeight: 84, textAlignVertical: 'top', marginTop: 4 },
    reportBtn: { ...look.main, marginTop: 14, backgroundColor: p.danger },
    reportBtnDisabled: look.mainOff,
    reportBtnLabel: { ...look.mainText, color: p.scheme === 'dark' ? p.surface : '#FFFFFF' },
    backBtn: { ...look.quiet, marginTop: 4 },
    backLabel: look.quietText,
  });
};
function GroupMessageBubble({
  item,
  mine,
  groupStart = true, groupEnd = true,
  onLongPress: openActions,
  receiptState, sameStateBelow = false,
  readerAvatars,
  autoTranslate,
  defaultShowOriginal,
  deliveryStatus, sendFailure, linkPreview = null,
  onRetry, onCancelPending, quoted = null,
}: {
  item: Message; /** What the answered message is called where it has no words: "Photo". */ quoted?: string | null;
  mine: boolean;
  /** The first and the last of what one person says in a row: the name stands over the first, the tail and the time belong to the last. */ groupStart?: boolean; groupEnd?: boolean;
  onLongPress: (opener: React.RefObject<View | null>) => void;
  /** §7.3 / §30A.15: what is known about one of the caller's own messages (useThreadReadState). */
  receiptState?: OwnMessageStatus | null; /** The next message of the same speaker says the same, so this one leaves it to that. */ sameStateBelow?: boolean;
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
        style={[styles.bubble, styles.bubbleGone]}
        onLongPress={onLongPress}
        delayLongPress={300}
      >
        <Text style={styles.goneText}>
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
      {!mine && groupStart && senderText(item) ? (
        <Text style={styles.senderName}>{senderText(item)}</Text>
      ) : null}
      <View style={[styles.said, mine && styles.saidMine]}>
      <Pressable
        style={[
          styles.bubble, mine ? styles.bubbleMine : styles.bubbleOther,
          !groupStart && (mine ? styles.bubbleMineNext : styles.bubbleOtherNext),
          !groupEnd && (mine ? styles.bubbleMineMid : styles.bubbleOtherMid),
        ]}
        onLongPress={onLongPress}
        delayLongPress={300}
        accessible={false} tabIndex={-1 /* the keyboard has the button beside it: a stop here did nothing */}
      >
        {item.replyToId && (item.replyToBody || quoted) ? (
          <View style={[styles.replyQuote, mine && styles.replyQuoteMine]}>
            <View style={{ flexShrink: 1 }}>
              {item.replyToSenderName ? (
                <Text style={[styles.replyQuoteSender, mine && styles.bubbleTextMine]}>{item.replyToSenderName}</Text>
              ) : null}
              <Text style={[styles.replyQuoteBody, mine && styles.replyQuoteBodyMine]} numberOfLines={2}>{item.replyToBody ? replyQuoteText(item.replyToBody) : quoted}</Text>
            </View>
          </View>
        ) : null}
        <Text style={[styles.bubbleText, mine && styles.bubbleTextMine]}>{bodyToShow}</Text><OriginalAlongside item={item} view={{ mine, autoTranslate, showingOriginal: showOriginal }} />{linkPreview ? <LinkPreviewCard preview={linkPreview} mine={mine} /> : null}

        {/* Translation label + original/translated toggle */}
        {showLabel && (
          <View style={styles.translationRow}>
            {isPending ? (
              <Text style={styles.transLabel}>Translating…</Text>
            ) : isTranslated && item.translationLabel ? (
              <Text style={styles.transLabel}>{item.translationLabel}</Text>
            ) : null}
            {item.canShowOriginal && autoTranslate && (
              <Pressable accessibilityRole="button" onPress={() => setShowOriginal((v) => !v)} hitSlop={{ top: 12, bottom: 12, left: 8, right: 8 }}>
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
      {/* What can be done with it stands beside the bubble, so the words, links and translation in it stay reachable. */}
      <MessageActions opener={actionsRef} onPress={onLongPress} createdAt={item.createdAt} editedAt={item.editedAt} />
      </View>
      {(groupEnd || item.editedAt) && deliveryStatus !== 'sending' && deliveryStatus !== 'failed' && !(mine && receiptState && !sameStateBelow) && (
        <MessageTime createdAt={item.createdAt} editedAt={item.editedAt} style={[styles.foot, mine && styles.footMine]} />
      )}
      {/* Delivery status — sending / sent / failed (tap-to-retry) */}
      {mine && deliveryStatus === 'sending' && (
        <View style={[styles.foot, styles.footMine]}>
          <Clock size={icon.s14} strokeWidth={2.2} color={palette.mute} />
          <Text style={styles.deliverySending}>Sending…</Text>
        </View>
      )}
      {mine && deliveryStatus === 'failed' && (
        <Pressable accessibilityRole={onRetry ? 'button' : undefined} style={[styles.foot, styles.footMine, styles.footFailed]} onPress={onRetry}>
          <AlertCircle size={icon.s16} strokeWidth={2.3} color={palette.danger} />
          <Text style={styles.deliveryFailed} testID="telegraph-send-failed-copy">{failedSendCopy(sendFailure)}</Text>
        </Pressable>
      )}
      {mine && deliveryStatus === 'failed' && onCancelPending && (
        <Pressable accessibilityRole="button" accessibilityLabel="Stop retrying this message" onPress={onCancelPending} style={[styles.foot, styles.footMine, styles.footFailed]}>
          <Text style={styles.deliveryStop}>Stop retrying</Text>
        </Pressable>
      )}

      {/* §7.3 / §30A.15 — Sent, Delivered (observed live), Seen by N, or "read status
          unavailable" when the receipts could not be read. Never a guessed "Sent". One state
          stands under the last of the messages it is true of (`sameStateBelow`). */}
      {mine && receiptState && !sameStateBelow && deliveryStatus !== 'sending' && deliveryStatus !== 'failed' && (
        <View style={[styles.foot, styles.footMine]}>
          <MessageTime createdAt={item.createdAt} editedAt={item.editedAt} />
          <OwnMessageStatusRow status={receiptState} isGroup />
          {/* Group reader avatar chips — up to 3 members who've read past this message */}
          {readerAvatars && readerAvatars.length > 0 ? (
            <View style={styles.readerAvatarRow}>
              {readerAvatars.map((uri, i) => (
                <View key={i} style={i > 0 && styles.readerNext}><Avatar uri={uri} size={icon.s18} /></View>
              ))}
            </View>
          ) : null}
        </View>
      )}
    </View>
  );
}

/** Two messages of the same speaker stand in the same place on their way, as far as is known. */
const sameState = (a: OwnMessageStatus | null | undefined, b: OwnMessageStatus | null | undefined) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

interface Props {
  type: 'trip' | 'circle';
  id: string;
  title?: string;
  memberLabel?: string; /** Drawn under the header, INSIDE the keyboard wrapper (trip chat: the daily brief). A card above this screen pushed the wrapper down, so its keyboard padding came up short by the card's height and the composer stayed under the keyboard. */ banner?: React.ReactNode;
}
export function GroupChatScreen({ type, id, title, memberLabel, banner }: Props) {
  const { palette, styles } = useTelegraphTheme(makeStyles);
  const insets = useSafeAreaInsets();
  const { userId, sessionRevision } = useSession();
  const { state, thread, messages, sending: textSending, errorMessage, reload, send, retrySend, cancelSend, notifyTyping, typingUserIds, edit } = useGroupChat(type, id); const [editingMsg, setEditingMsg] = useState<Message | null>(null); const [historyMsg, setHistoryMsg] = useState<Message | null>(null); const [safetyQuiet, setSafetyQuiet] = useState(false); const dataSaver = useDataSaver(); const { isEnabled: flagEnabled } = useFeatureFlags(); const linkPreviews = useLinkPreviews(thread?.id ?? null, messages, flagEnabled(LINK_PREVIEWS_FLAG) && !safetyQuiet && dataSaver.mayLoad('mediaPreview')); // WP-08; census T404 (Q-LP6): previews only with the flag on, outside safety mode and data saver
  const [railCollapsed, setRailCollapsed] = useState(false); const [input, setInput] = useState(''); const [writing, setWriting] = useState(false); const { width: windowWidth } = useWindowDimensions(); const narrow = windowWidth < 350; const grows = useGrowingField(input, 44, 132);
  const mediaPicker = useMessageMediaPicker(); const mediaSend = useChosenMediaSend(mediaPicker); const onScreen = useRef(true); useFocusEffect(useCallback(() => { onScreen.current = true; return () => { onScreen.current = false; }; }, [])); const sending = textSending || mediaSend.sending;
  const [showMediaPickerSheet, setShowMediaPickerSheet] = useState(false);

  // Send button springs in/out with input content
  const sendAnim = useRef(new Animated.Value(0)).current; const reduceMotion = useReducedMotionSetting();
  useEffect(() => {
    const toValue = (input.trim().length > 0 || mediaPicker.media !== null) ? 1 : 0;
    if (reduceMotion) sendAnim.setValue(toValue); else Animated.spring(sendAnim, {
      toValue,
      useNativeDriver: true,
      friction: 6,
      tension: 120,
    }).start();
  }, [input, sendAnim, mediaPicker.media, reduceMotion]);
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
  // Whether it is muted, as the server keeps it: the switch in the header starts from that.
  const [threadMuted, setThreadMuted, readMute] = useThreadMute(thread?.id);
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
    | { _t: 'msg'; data: Message; groupStart: boolean; groupEnd: boolean }
    | { _t: 'day'; label: string; key: string };

  const listItems = useMemo<ListItem[]>(() => {
    const items: ListItem[] = [];
    let lastDay = '';
    // What one person says in a row, on one day, is one group: joined bubbles, the name over the first, the face by the last. A deleted message shows no name, so a new group follows it.
    const together = (a: Message | undefined, b: Message | undefined) => !!a && !!b && a.senderId === b.senderId && !a.deleted && !isApart(a) && !isApart(b)
      && localDateKey(a.createdAt) === localDateKey(b.createdAt);
    for (const [i, m] of messages.entries()) {
      const day = localDateKey(m.createdAt);
      if (day !== lastDay) {
        lastDay = day;
        items.push({ _t: 'day', label: formatDayLabel(day), key: `day-${day}` });
      }
      items.push({ _t: 'msg', data: m, groupStart: !together(messages[i - 1], m), groupEnd: !together(m, messages[i + 1]) });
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

  const canSend = (!!input.trim() || !!mediaPicker.media) && !sending;
  const Header = (
    <View style={[styles.header, { paddingTop: insets.top + 8 }]}><TelegraphClock />
      <RoundButton onPress={() => returnToPreviousScreen('/(tabs)/messages')} accessibilityLabel="Back">
        <ArrowLeft size={21} strokeWidth={2.3} color={palette.recvText} />
      </RoundButton>
      {/* On a narrow phone its room belongs to the name; the first button under the header wears the same mark. */}
      {windowWidth >= 380 ? <View style={styles.headerIconBadge}>
        {type === 'trip'
          ? <Globe size={19} strokeWidth={2.2} color={palette.recvText} />
          : <Users size={19} strokeWidth={2.2} color={palette.recvText} />}
      </View> : null}
      <Pressable accessibilityRole="button" style={({ pressed }) => [styles.headerMeta, pressed && pressedLook]} onPress={() => setShowMembersSheet(true)} hitSlop={6}>
        <Text style={styles.headerName} numberOfLines={1}>{displayTitle}</Text>
        <View style={styles.headerTagRow}>
          {memberPreview.length > 0 && (
            <View style={styles.avatarStack}>
              {memberPreview.map((m) => (
                <AvatarImage
                  key={m.id}
                  uri={m.avatarUrl}
                  user={{ name: m.name ?? undefined, handle: m.handle ?? undefined }}
                  size={icon.s20}
                  bg={brand.secondary}
                  style={styles.stackAvatar}
                />
              ))}
            </View>
          )}
          <Text style={styles.headerMembersChip} numberOfLines={1}>
            {memberCount !== null
              ? `${memberCount} ${memberCount === 1 ? 'member' : 'members'}`
              : (memberLabel ?? 'Members')}
          </Text>
        </View>
      </Pressable>
      <View style={styles.headerActions}>
        {/* Thread info + message search hidden until built (beta-audit) */}
        <RoundButton onPress={() => setShowTranslationSheet(true)} accessibilityLabel="Translation settings">
          <Languages size={20} strokeWidth={2.2} color={autoTranslate ? palette.recvText : palette.mute} />
        </RoundButton>
        <RoundButton
          tone={threadMuted ? 'main' : 'soft'}
          accessibilityLabel={threadMuted ? 'Unmute thread' : 'Mute thread'}
          onPress={async () => {
            const next = !threadMuted; const tid = thread?.id; // the THREAD id: `id` is the trip/circle id, so this used to mute nothing
            const res = tid ? await muteThread(tid, next) : { ok: false as const, message: 'This conversation is not open yet.' };
            if (res.ok) setThreadMuted(res.data?.muted ?? next); else { readMute(); Alert.alert(next ? 'Could not mute' : 'Could not unmute', errorCopy(res.message, 'Nothing was changed. Please try again.', UNCONFIRMED_CHANGE)); }
          }}
        >
          <VolumeX size={20} strokeWidth={2.2} color={threadMuted ? palette.mainOn : palette.recvText} />
        </RoundButton>
      </View>
    </View>
  );
  // The way to the trip or the circle: the first of the small buttons above the conversation
  // Add Plan and Share Discovery hidden until the in-chat plan and picker flows are built (beta-audit)
  const shortcut = type === 'trip'
    ? <StripChip Icon={Globe} label="View Trip" onPress={() => router.push(`/trip/${id}` as any)} />
    : <StripChip Icon={Users} label="View Circle" onPress={() => router.push('/circle' as any)} />;

  if (state === 'loading') {
    return (
      <View style={styles.screen}>
        {Header}{banner}
        <View style={styles.center}>
          <ActivityIndicator color={palette.mute} />
        </View>
      </View>
    );
  }

  if (state === 'pending_invite') {
    return (
      <View style={styles.screen}>
        {Header}{banner}
        <View style={styles.center}>
          <Mail size={32} strokeWidth={2} color={palette.recvText} />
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
          <Lock size={32} strokeWidth={2} color={palette.recvText} />
          <Text style={styles.stateTitle}>No longer a member</Text>
          <Text style={styles.stateNote}>You no longer have access to this chat.</Text>
        </View>
      </View>
    );
  }

  if (state === 'error') {
    return (
      <View style={styles.screen}>
        {Header}{thread?.id ? <SafetyWithoutMessages threadId={thread.id} /> : null}{banner}
        <View style={styles.center}>
          <Text style={styles.stateNote}>{errorMessage ?? "Couldn't load chat. Try again."}</Text>
          <Pressable accessibilityRole="button" style={({ pressed }) => [styles.retryBtn, pressed && pressedLook]} onPress={reload}>
            <Text style={styles.retryText}>Try again</Text>
          </Pressable>
        </View>
      </View>
    );
  }

  return (
    <KeyboardSafeScrollView style={styles.screen}>
      {Header}
      {/* One place for what surrounds the conversation, in the order of what matters most: safety, whether messages can
          arrive, the way to the trip or circle and what the group shares, and the banner of the route. It stands under
          the header, inside the wrapper: the wrapper starts at y=0, so its keyboard padding is the whole overlap. */}
      {/* Telegraph §3: the Shared Context Rail, on the group surface too —
          "at the top of EACH conversation". Renders nothing when the pair (or
          crew) shares no canonical mutual state, and nothing when the read
          failed. */}
      <StripPlace urgent={safetyQuiet} safety={thread?.id ? <SafetyModeBar threadId={thread.id} refreshKey={messages[messages.length - 1]?.id ?? null} senderLabel={(uid) => senderLabelFor(messages, uid, userId ?? null)} onModeChange={(m) => setSafetyQuiet(m.deprioritizeEntertainment)} onUnconfirmed={() => { void reload(); }} /> : null}><TelegraphConnectionBanner />{/* §30A.15 */}{thread?.id ? <GroupSharedContext threadId={thread.id} lead={shortcut} scrolled={railCollapsed} /> : <View style={styles.shortcutRow}>{shortcut}</View>}
      {banner}
      </StripPlace>

      <View style={styles.listPlace}><FlatList keyboardShouldPersistTaps="handled"
        viewabilityConfig={CONVERSATION_VIEWABILITY}
        onViewableItemsChanged={viewport.onViewableItemsChanged}
        onScroll={(e) => { viewport.onScroll(e); setRailCollapsed(shouldCollapseOnScroll(e.nativeEvent.contentOffset.y)); }} onScrollBeginDrag={viewport.release} onScrollToTop={viewport.release} {...(Platform.OS === 'web' ? { onWheel: viewport.release, onTouchMove: viewport.release } : null)} /* a browser tells of no drag */
        scrollEventThrottle={120}
        ref={listRef}
        data={listItems}
        keyExtractor={(item) => item._t === 'day' ? item.key : item.data.id}
        contentContainerStyle={styles.list}
        ListEmptyComponent={
          <View style={styles.center}>
            <MessageCircle size={32} strokeWidth={2} color={palette.recvText} />
            <Text style={styles.stateTitle}>Start the conversation</Text>
            <Text style={styles.stateNote}>
              {type === 'trip'
                ? 'Start the trip conversation.'
                : 'Say something to your circle.'}
            </Text>
          </View>
        }
        renderItem={({ item, index }) => {
          if (item._t === 'day') {
            return <DayDivider label={item.label} />;
          }
          const m = item.data;
          const mine = m.senderId === userId;
          const row = [styles.bubbleRow, mine && styles.bubbleRowMine, { marginTop: item.groupStart ? TG_SPACING.groupGap : TG_SPACING.intraGap }];
          const face = mine ? null : (
            <View style={styles.face}>{item.groupEnd ? (
              <UserIdentityLink accessibilityLabel={senderText(m) ?? 'Message sender'}
                userId={m.senderId}
                handle={m.senderHandle}
                currentUserId={userId}
                testID={`msg-sender-identity-${m.id}`}
              >
                <Avatar uri={m.senderAvatarUrl} name={senderText(m)} size={avatar.s30} />
              </UserIdentityLink>
            ) : null}</View>
          );
          // What stands in no bubble has its menu below: a picture or a card could be neither reported nor, by its sender, taken back.
          const menu = isOnItsWay(m) ? null : <ReceivedActions createdAt={m.createdAt} onPress={(opener) => { actionTrigger.current = opener; setActionMsg(m); setActionMsgMine(mine); }} />;
          // Telegraph §6.2 PORTAVA_OBJECT — a typed REFERENCE, resolved for
          // this viewer at render (§5.2) and degraded when revoked (§5.3).
          if (m.msgType === 'portava_object' && !m.deleted) {
            return (
              <MessageEntrance
                animate={shouldAnimateMessage(m.clientId ?? m.id, m.createdAt)}
                style={row}
              >
                {face}
                <View style={styles.rowSaid}>
                {!mine && item.groupStart && senderText(m) ? <Text style={styles.senderName}>{senderText(m)}</Text> : null}
                <PortavaObjectMessage
                  body={m.body ?? null}
                  mine={mine}
                  threadId={thread?.id ?? null}
                  messageId={m.id}
                />
                <View style={[styles.foot, mine && styles.footMine]}><MessageMetadata createdAt={m.createdAt} editedAt={m.editedAt} status={mine ? readState.statusFor(m) : null} isGroup />{menu}</View>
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
                style={row}
              >
                {face}
                <View style={styles.rowSaid}>
                {!mine && item.groupStart && senderText(m) ? <Text style={styles.senderName}>{senderText(m)}</Text> : null}
                {card}
                <View style={[styles.foot, mine && styles.footMine]}><MessageMetadata createdAt={m.createdAt} editedAt={m.editedAt} status={mine ? readState.statusFor(m) : null} isGroup />{menu}</View>
                </View>
              </MessageEntrance>
            );
          }
          // System-event messages render as centred pill labels
          if (m.msgType === 'system' && !m.deleted) {
            return (
              <MessageEntrance animate={shouldAnimateMessage(m.clientId ?? m.id, m.createdAt)}>
                <TelegraphSystemNotice text={m.body ?? ''} />
              </MessageEntrance>
            );
          }
          // Media messages — image or video
          if (m.msgType === 'media' && m.mediaUrl && !m.deleted) {
            return (
              <MessageEntrance
                animate={shouldAnimateMessage(m.clientId ?? m.id, m.createdAt)}
                style={row}
              >
                {face}
                <View style={styles.rowSaid}>
                <MessageMediaBubble
                  mediaType={(m.mediaType as 'image' | 'video') ?? 'image'}
                  mediaUrl={m.mediaUrl}
                  thumbnailUrl={m.mediaThumbnailUrl}
                  durationSeconds={m.mediaDurationSeconds}
                  mine={mine}
                  senderName={!mine ? senderText(m) : null}
                  uploadState={m.uploadState ?? null}
                  uploadProgress={m.uploadProgress ?? 0}
                  onCancel={m.uploadState === 'uploading' ? () => mediaPicker.cancel() : undefined}
                  onRetry={m.uploadState === 'failed' ? () => mediaPicker.retry() : undefined}
                />
                <View style={[styles.foot, mine && styles.footMine]}><MessageMetadata createdAt={m.createdAt} editedAt={m.editedAt} status={mine ? readState.statusFor(m) : null} isGroup />{menu}</View>
                </View>
              </MessageEntrance>
            );
          }
          const below = mine && !item.groupEnd ? listItems[index + 1] : undefined;
          return (
            <MessageEntrance
              animate={shouldAnimateMessage(m.clientId ?? m.id, m.createdAt)}
              style={row}
            >
              {face}
              <View style={styles.rowSaid}>
              <GroupMessageBubble
                item={m} quoted={quotedPicture(m, messages)}
                mine={mine}
                groupStart={item.groupStart} groupEnd={item.groupEnd} sameStateBelow={below?._t === 'msg' && sameState(readState.statusFor(m), readState.statusFor(below.data))}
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
              </View>
            </MessageEntrance>
          );
        }}
        onContentSizeChange={viewport.onContentSizeChange}
        onLayout={viewport.onLayout}
      />

      {viewport.away || viewport.newMessageCount > 0 ? <Pressable testID="chat-new-messages" accessibilityRole="button" onPress={viewport.jumpToLatest} hitSlop={8}
        accessibilityLabel={viewport.newMessageCount > 0 ? `${viewport.newMessageCount} new message${viewport.newMessageCount === 1 ? '' : 's'}. Jump to latest` : 'Jump to latest'}
        style={({ pressed }) => [styles.jumpFab, viewport.newMessageCount > 0 && styles.jumpFabNew, pressed && pressedLook]}>
        {viewport.newMessageCount > 0 ? <Text style={styles.jumpText}>{viewport.newMessageCount} new</Text> : null}
        <ArrowDown size={20} strokeWidth={2.4} color={viewport.newMessageCount > 0 ? palette.mainOn : palette.recvText} />
      </Pressable> : null}</View>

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
        <View style={styles.notice}>
          <AlertCircle size={18} strokeWidth={2.3} color={palette.danger} />
          <Text style={[styles.noticeText, styles.noticeFailed]} numberOfLines={2}>
            Failed to send: "{lastSentText}"
          </Text>
          <Pressable accessibilityRole="button"
            style={({ pressed }) => [styles.noticeBtn, pressed && pressedLook]}
            onPress={() => {
              const text = lastSentText; if (storedId) { void retrySend(storedId); return; }
              setSendFailed(false);
              setInput(text);
            }}
          >
            <RefreshCw size={16} strokeWidth={2.3} color={palette.recvText} />
            <Text style={styles.noticeBtnText}>Retry</Text>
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
        <View style={styles.notice}>
          {mediaPicker.media.mediaType === 'video'
            ? <Film size={20} strokeWidth={2.2} color={palette.recvText} />
            : <ImageIcon size={20} strokeWidth={2.2} color={palette.recvText} />}
          <Text style={[styles.noticeText, styles.noticeStrong]} numberOfLines={2}>
            {mediaPicker.state === 'uploading'
              ? `Uploading… ${Math.round((mediaPicker.uploadProgress ?? 0) * 100)}%`
              : mediaPicker.state === 'failed'
              ? (mediaPicker.uploadError ?? 'Upload failed. Press Send to try again.')
              : mediaPicker.media.mediaType === 'video' ? 'Video attached' : 'Image attached'}
          </Text>
          <Pressable onPress={mediaPicker.clearMedia} accessibilityRole="button" accessibilityLabel="Remove attachment" style={({ pressed }) => [styles.noticeClose, pressed && pressedLook]}>
            <X size={20} strokeWidth={2.3} color={palette.recvText} />
          </Pressable>
        </View>
      )}

      {replyingTo && (
        <View style={styles.notice}>
          <Reply size={20} strokeWidth={2.2} color={palette.recvText} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={[styles.noticeText, styles.noticeStrong]} numberOfLines={1}>
              {senderText(replyingTo) ?? 'Someone'}
            </Text>
            <Text style={styles.replyBarBody} numberOfLines={1}>
              {actionPreview(replyingTo) ?? pictureWord(replyingTo) ?? replyingTo.body ?? ''}
            </Text>
          </View>
          <Pressable accessibilityRole="button" accessibilityLabel="Cancel reply" onPress={() => setReplyingTo(null)} style={({ pressed }) => [styles.noticeClose, pressed && pressedLook]}>
            <X size={20} strokeWidth={2.3} color={palette.recvText} />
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
          <SheetHead title="Attach media" />
          <View style={styles.pickerGroup}>
            <SheetRow Icon={Images} label="Photo Library" onPress={async () => { setShowMediaPickerSheet(false); await mediaPicker.pickFromLibrary(); }} />
            <SheetRow Icon={Camera} label="Camera" onPress={async () => { setShowMediaPickerSheet(false); await mediaPicker.pickFromCamera(); }} />
            <SheetRow Icon={Film} label="Video Library" onPress={async () => { setShowMediaPickerSheet(false); await mediaPicker.pickVideo(); }} />
          </View>
          <Pressable accessibilityRole="button" style={({ pressed }) => [styles.pickerCancelRow, pressed && pressedLook]} onPress={() => setShowMediaPickerSheet(false)}>
            <Text style={styles.pickerCancelLabel}>Cancel</Text>
          </Pressable>
        </View>
      </Modal>

      <View style={[styles.compose, { paddingBottom: Math.max(insets.bottom, 10) }]}>
        {isNoAccess ? (
          <View style={styles.noAccessBar}>
            <Text style={styles.noAccessText}>You no longer have access to this chat.</Text>
          </View>
        ) : (
          <View style={[styles.field, fieldRing(palette, writing)]}>
            <RoundButton tone="raised" onPress={() => setShowMediaPickerSheet(true)} accessibilityLabel="Attach media">
              <Plus size={22} strokeWidth={2.4} color={palette.recvText} />
            </RoundButton>
            {/* Share Discovery + AI Suggestions hidden until built (beta-audit) */}
            <MentionInput warningColor={palette.danger}
              ref={mentionRef}
              numberOfLines={grows.numberOfLines} onLayout={grows.onLayout}
              style={[styles.inputField, narrow && styles.inputTight, grows.style]}
              placeholder="Write a Telegraph…"
              placeholderTextColor={palette.mute}
              value={input}
              onChangeText={(text) => { setInput(text); notifyTyping(text.trim().length > 0 && dataSaver.mayLoad('typing')); }}
              onFocus={() => setWriting(true)} onBlur={() => { setWriting(false); notifyTyping(false); }}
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
                transform: [{ scale: sendAnim.interpolate({ inputRange: [0, 1], outputRange: [0.86, 1] }) }],
              }}
            >
              <RoundButton
                tone={canSend ? 'main' : 'plain'}
                onPress={handleSend}
                accessibilityLabel="Send message" hitSlop={2}
                accessibilityState={{ busy: sending }}
                disabled={(!input.trim() && !mediaPicker.media) || sending}
              >
                {sending ? (
                  <ActivityIndicator size="small" color={palette.recvText} />
                ) : (
                  <ArrowUp size={22} strokeWidth={2.6} color={canSend ? palette.mainOn : palette.faint} />
                )}
              </RoundButton>
            </Animated.View>
          </View>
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

// census T123/T124: the scheme's colours. Ordinary controls are ink (`main`), how far a message has got is the
// operational teal; vermilion is kept for safety and urgent change only. The same measures as app/messages/[id].tsx.
const makeStyles = (p: TelegraphPalette) => StyleSheet.create({
  screen: { flex: 1, backgroundColor: p.surface },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 28, gap: 10 },

  // The bar above the conversation: the way back, what kind of group it is, its name and its people
  header: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12, paddingBottom: 10, backgroundColor: p.surface },
  headerIconBadge: { width: avatar.s40, height: avatar.s40, borderRadius: avatar.s40 / 2, backgroundColor: p.soft, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  headerMeta: { flex: 1, minWidth: 0, minHeight: 44, justifyContent: 'center' },
  headerName: { ...say.name, fontSize: 18, lineHeight: 22, color: p.recvText },
  headerTagRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 1 },
  headerMembersChip: { ...say.small, color: p.mute, flexShrink: 1 },
  avatarStack: { flexDirection: 'row', alignItems: 'center', gap: 3 }, // side by side: laid over each other, each face cut the letters of the one before
  stackAvatar: { width: icon.s20, height: icon.s20, borderRadius: icon.s20 / 2 },
  headerActions: { flexDirection: 'row', alignItems: 'center', gap: 4, flexShrink: 0 },
  shortcutRow: { flexDirection: 'row', paddingHorizontal: 12, paddingBottom: 8 },

  stateTitle: { ...say.title, color: p.recvText, textAlign: 'center' },
  stateNote: { ...say.words, color: p.mute, textAlign: 'center' },
  retryBtn: { marginTop: 10, minHeight: 50, borderRadius: 25, paddingHorizontal: 26, justifyContent: 'center', backgroundColor: p.main },
  retryText: { ...say.button, fontSize: 16, lineHeight: 20, color: p.mainOn },

  // The conversation: one column over the whole page, and not wider than a line one can read
  list: { flexGrow: 1, width: '100%', maxWidth: 760, alignSelf: 'center', paddingHorizontal: 12, paddingTop: 4, paddingBottom: 14 },
  /** The messages and the button to the newest one: it floats over their end, whatever stands below them (an answer, a picture to send, a field of six lines). */ listPlace: { flexGrow: 1, flexShrink: 1 },
  bubbleRow: { alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'flex-end', maxWidth: '92%' },
  bubbleRowMine: { alignSelf: 'flex-end', justifyContent: 'flex-end' },
  rowSaid: { flexShrink: 1, minWidth: 0 },
  face: { width: avatar.s38, marginBottom: 20 },
  senderName: { ...say.small, fontWeight: '700', color: p.mute, marginBottom: 4, marginLeft: 14 },

  said: { flexDirection: 'row', alignItems: 'center' },
  saidMine: { flexDirection: 'row-reverse' },
  bubble: { flexShrink: 1, borderRadius: bubble.radius, paddingHorizontal: 15, paddingVertical: 10, overflow: 'hidden' },
  bubbleOther: { backgroundColor: p.recvBubble, borderBottomLeftRadius: bubble.tail },
  bubbleMine: { backgroundColor: p.sentBubble, borderBottomRightRadius: bubble.tail },
  // What one person says in a row is joined: close corners on their side, and the tail only on the last
  bubbleOtherNext: { borderTopLeftRadius: bubble.joined },
  bubbleMineNext: { borderTopRightRadius: bubble.joined },
  bubbleOtherMid: { borderBottomLeftRadius: bubble.joined },
  bubbleMineMid: { borderBottomRightRadius: bubble.joined },
  bubbleGone: { backgroundColor: p.soft },
  goneText: { ...say.body, color: p.mute },
  bubbleText: { ...say.words, color: p.recvText, flexShrink: 1, flexWrap: 'wrap' },
  bubbleTextMine: { color: p.sentText },

  // The small quiet line under what was said: when, and how far your own has got
  foot: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', columnGap: 8, marginTop: 4, paddingHorizontal: 14 },
  footMine: { alignSelf: 'flex-end', justifyContent: 'flex-end', paddingHorizontal: 6 },
  footFailed: { minHeight: 44, columnGap: 6 },
  deliverySending: { ...say.tiny, color: p.mute },
  deliveryFailed: { ...say.small, color: p.danger, fontWeight: '700' },
  deliveryStop: { ...say.small, color: p.recvText, fontWeight: '700' },
  readerAvatarRow: { flexDirection: 'row', alignItems: 'center' },
  readerNext: { marginLeft: -5 },

  translationRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', columnGap: 10, rowGap: 4, marginTop: 7 },
  transLabel: { ...say.tiny, color: p.mute, flexShrink: 1 },
  transToggle: { ...say.small, fontWeight: '700', color: p.recvText },
  transUnavailable: { ...say.tiny, color: p.mute, marginTop: 7 },

  replyQuote: { backgroundColor: p.scheme === 'dark' ? p.chipFill : p.surface, borderRadius: 14, paddingHorizontal: 12, paddingVertical: 8, marginBottom: 7, marginHorizontal: -5 },
  replyQuoteMine: { backgroundColor: 'rgba(255,255,255,0.15)' },
  replyQuoteSender: { ...say.small, color: p.recvText, fontWeight: '700', marginBottom: 1 },
  replyQuoteBody: { ...say.small, fontSize: 14, lineHeight: 18, color: p.mute },
  replyQuoteBodyMine: { color: p.sentTextMute },

  jumpFab: {
    position: 'absolute', right: 16, bottom: 12, minWidth: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2,
    paddingHorizontal: 12, flexDirection: 'row', gap: 6, alignItems: 'center', justifyContent: 'center', backgroundColor: p.surfaceRaised,
    shadowColor: '#141416', shadowOpacity: 0.16, shadowRadius: 14, shadowOffset: { width: 0, height: 5 }, elevation: 5,
  },
  jumpFabNew: { backgroundColor: p.main },
  jumpText: { ...say.button, color: p.mainOn },

  typingRow: { paddingHorizontal: 26, paddingVertical: 6, backgroundColor: p.surface },
  typingText: { ...say.small, color: p.mute },

  // What stands over the message field: a message that was not sent, a picture to send, a reply
  notice: { minHeight: 52, flexDirection: 'row', alignItems: 'center', gap: 10, marginHorizontal: 12, marginTop: 8, borderRadius: 20, paddingLeft: 16, paddingRight: 8, paddingVertical: 8, backgroundColor: p.soft },
  noticeText: { ...say.small, fontSize: 14, lineHeight: 19, color: p.recvText, flex: 1 },
  noticeStrong: { fontWeight: '700' },
  noticeFailed: { color: p.danger, fontWeight: '600' },
  noticeBtn: { minHeight: 44, borderRadius: 22, flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 14, backgroundColor: p.surfaceRaised },
  noticeBtnText: { ...say.button, fontSize: 14, lineHeight: 18, color: p.recvText },
  noticeClose: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, alignItems: 'center', justifyContent: 'center' },
  replyBarBody: { ...say.small, fontSize: 14, lineHeight: 18, color: p.mute },

  // The message field: one rounded ground with the plus, the words and the way to send them
  compose: { paddingHorizontal: 10, paddingTop: 8, backgroundColor: p.surfaceRaised, width: '100%', maxWidth: 760, alignSelf: 'center' },
  field: { minHeight: 54, flexDirection: 'row', alignItems: 'flex-end', gap: 2, padding: 5, borderRadius: 27, backgroundColor: p.soft },
  inputField: { flex: 1, minWidth: 0, minHeight: 44, maxHeight: 132 /* ~5 lines */, paddingHorizontal: 10, paddingVertical: 11, backgroundColor: 'transparent', ...say.words, ...ownRing, lineHeight: Platform.OS === 'web' ? 22 : undefined, color: p.recvText },
  inputTight: { paddingHorizontal: 5, fontSize: 16, letterSpacing: -0.4 },
  noAccessBar: { minHeight: 52, justifyContent: 'center', alignItems: 'center' },
  noAccessText: { ...say.body, color: p.mute, textAlign: 'center' },

  // Media picker sheet
  pickerOverlay: makeSheetLook(p).overlay,
  pickerSheet: makeSheetLook(p).sheet,
  pickerGroup: makeSheetLook(p).group,
  pickerCancelRow: makeSheetLook(p).quiet,
  pickerCancelLabel: makeSheetLook(p).quietText,
});

/** What stands on its own in the conversation: an event of the group, in the middle of the page, belongs to nobody's group of messages. */
const isApart = (m: Message) => m.msgType === 'system' && !m.deleted && !sharedCard(m, false, null);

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
