import { returnToPreviousScreen } from '../../src/components/ui/RouteBackButton.tsx';
import { useMenuFocusReturn } from '../../src/hooks/useMenuFocusReturn.ts';
import { actionPreview, replyQuoteText } from '../../src/features/telegraph/inbox/typedPreviewLabels.ts';
import { useConversationViewport } from '../../src/features/telegraph/lifecycle/useConversationViewport.ts'; import { useMessageJump } from '../../src/features/telegraph/lifecycle/useMessageJump.ts'; import type { MessageSeek } from '../../src/hooks/useMessaging.ts';
import { gifProviderKey } from '../../src/features/telegraph/gifs/giphyApi.ts';
import { GifPickerSheet } from '../../src/features/telegraph/gifs/GifPickerSheet.tsx';
import React, { useRef, useEffect, useState, useCallback, useMemo } from 'react';
import {
  View,
  Text,
  Image,
  FlatList,
  Pressable,
  StyleSheet,
  ActivityIndicator,
  Alert,
  Animated,
  Share,
  Switch,
  TextInput, Platform, type NativeScrollEvent, type ViewToken,
} from 'react-native';
import { Modal } from '../../src/components/ui/Modal.tsx';
import { closeThenNavigate, closeThenRun } from '../../src/lib/deferredNavigate.ts';
import { Avatar } from '../../src/components/ui/Avatar';
import { localDateKey, localTodayKey } from '../../src/utils/localDate';
import { useThreadPreferences } from '../../src/features/telegraph/translation/useThreadPreferences.ts';
import { KeyboardSafeScrollView } from '../../src/components/ui/KeyboardSafeView';
import { useLocalSearchParams, router, useFocusEffect } from 'expo-router';
import { PortavaTripShareSheet, usePortavaTripComposer } from '../../src/features/telegraph/composer/PortavaTripShareSheet.tsx';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  ArrowLeft, Zap, Send, Users, Globe, Check, CalendarClock, ArrowRight,
  CheckCircle, MoreVertical, Info, VolumeX, Languages, Paperclip, Compass,
  Bot, Reply, Copy, Trash2, Flag, CheckCheck, AlertCircle, Search, BookmarkPlus,
  RefreshCw, Clock, ChevronDown, X, Phone, Video, Lock, Sparkles, Pencil, History,
} from 'lucide-react-native';
import { resolveCircleCardNav } from '../../src/lib/circleCardNavigation.ts';
import { useCallState, useCallActions } from '../../src/context/CallContext';
import { useBlockedIds } from '../../src/context/BlockedIdsContext';
import { ensureCallMediaPermissions } from '../../src/services/callPermissions';
import { CallHistoryMessage } from '../../src/components/calls/CallHistoryMessage';
import { canShowThreadCallButtons, threadCallContextType } from '../../src/components/calls/callEntryGating';
import { getBooking } from '../../src/services/rentABuddy';
import { useThreadMessages, useLanguageSettings, useOutgoingRequestStatus } from '../../src/hooks/useMessaging';
import { useConversationProjection } from '../../src/features/telegraph/conversation/useConversationProjection.ts'; import { useEncryptionCheck } from '../../src/features/telegraph/conversation/useEncryptionCheck.ts'; import { ThreadNotificationSheet } from '../../src/features/telegraph/settings/ThreadNotificationSheet.tsx'; import { offersPlanControl, treatAsE2eeForEdit, draftMayLeavePhone, showsE2eeBadge, memberCountOf } from '../../src/features/telegraph/conversation/conversationProjection.ts'; // §24 / census T295: asked of the server, not read from raw tables
import { useTrip } from '../../src/hooks/useBackend';
import { useSession } from '../../src/context/SessionContext';
import { color, space, radius, type as t, avatar, icon } from '../../src/theme/tokens';
import { TG_SPACING } from '../../src/theme/telegraphTokens'; import { useTelegraphTheme, useTelegraphStyles, type TelegraphPalette } from '../../src/features/telegraph/theme/telegraphTheme.ts';
import { TelegraphSuggestionTray, clearTelegraphSuggestionsCache } from '../../src/components/TelegraphSuggestionTray';
import { TelegraphSystemNotice } from '../../src/components/TelegraphSystemNotice'; import { sharedCardNoticeText } from '../../src/features/telegraph/sharing/sharedCardNotice.ts'; // census-telegraph T448: one line, so no cited line moves
import { MeetupCreationSheet } from '../../src/components/MeetupCreationSheet';
import { MeetupCard, parseMeetupCard } from '../../src/components/MeetupCardMessage';
import { supabase } from '../../src/lib/supabase';
import type { Message } from '../../src/services/messaging';
import { deleteMessage, muteThread, leaveThread, reportThread, saveMessage } from '../../src/services/messaging';
import { DiscoveryCardMessage } from '../../src/components/DiscoveryCardMessage';
import { PostCardMessage } from '../../src/components/PostCardMessage';
import { ThreadSafetySheet } from '../../src/components/ThreadSafetySheet';
import { SharedContextRail, shouldCollapseOnScroll } from '../../src/features/telegraph/index.ts';
import { ConversationContext, useOpenSharedObject } from '../../src/features/telegraph/sharedContext/ConversationContext.tsx';
import { PortavaObjectMessage } from '../../src/features/telegraph/sharing/PortavaObjectMessage.tsx'; import { OriginalAlongside } from '../../src/features/telegraph/translation/OriginalAlongside.tsx';
import { TypedMessageRenderer, rendersTypedKind } from '../../src/features/telegraph/kinds/TypedMessageRenderer.tsx';
import { rendersKnownMessageType, safeUnknownBody } from '../../src/features/telegraph/kinds/unsupportedPayload.ts';
import { parseKindEnvelope as parseTelegraphKindEnvelope } from '../../src/features/telegraph/kinds/kindsApi.ts';
import { useAnnouncementAcknowledgement } from '../../src/features/telegraph/kinds/useAnnouncementAcknowledgement.ts';
import { CoordinationPanel } from '../../src/features/telegraph/coordination/CoordinationPanel.tsx'; import { SafetyModeBar } from '../../src/features/telegraph/safety/SafetyModeBar.tsx'; import { SemanticLayersStrip, senderLabelFor } from '../../src/features/telegraph/layers/SemanticLayersStrip.tsx'; // §15.2, §2.3 — share a line: nothing below this import moves
import { ContentDrawerSheet } from '../../src/features/telegraph/drawer/ContentDrawerSheet.tsx';
import { RecapSheet } from '../../src/features/telegraph/memory/RecapSheet.tsx';
import { useThreadRecap } from '../../src/features/telegraph/memory/useThreadRecap.ts';
import { saveMessageAsMemoryDraft, draftSavedMessage } from '../../src/features/telegraph/memory/memoryApi.ts';
import {
  unsendMessage,
  canOfferUnsend,
  receiptLabel,
  type MessageReceipt,
} from '../../src/features/telegraph/lifecycle/lifecycleApi.ts';
import { useThreadReadState } from '../../src/features/telegraph/lifecycle/useThreadReadState.ts';
import { OwnMessageStatusRow, MessageMetadata, MessageTimeActions } from '../../src/features/telegraph/lifecycle/OwnMessageStatusRow.tsx';
import { useReaderAvatars } from '../../src/features/telegraph/lifecycle/useReaderAvatars.ts'; import { failedSendCopy, type OwnMessageStatus, type SendFailure } from '../../src/features/telegraph/lifecycle/readState.ts'; import { TelegraphConnectionBanner } from '../../src/features/telegraph/connection/TelegraphConnectionBanner.tsx';
import { headerSubtitle } from '../../src/features/telegraph/header/headerAxes.ts';
import { primaryIdentityText } from '../../src/lib/displayIdentity.ts'; import { knownIdentityText, senderLine, senderText } from '../../src/lib/identityLine.ts';
import { useConversationHeader } from '../../src/features/telegraph/header/useConversationHeader.ts';
import { ComposerPlusMenu } from '../../src/features/telegraph/composer/ComposerPlusMenu.tsx'; import { VoiceRecorderSheet } from '../../src/features/telegraph/voice/VoiceRecorderSheet.tsx'; // one line: census-telegraph cites this file at :253, :270, :844, :869, :1624, :1831, :1947, :1958, :2089, :2094, :2114, :2172, :2227, :2269 and :2376.
import { TypedComposePrompt, type TypedComposeKind } from '../../src/features/telegraph/composer/TypedComposePrompt.tsx'; import { MeetAtActionBar } from '../../src/platform/input-assistance/social/MeetAtActionBar.tsx'; import type { TelegraphLocationDraft } from '../../src/platform/input-assistance/social/telegraphMeetAt.ts'; import { confirmShareObject } from '../../src/platform/input-assistance/social/confirmShareObject.ts'; import { newShareAttempts } from '../../src/features/telegraph/sharing/shareAttempts.ts'; // §54 GII-F10; G303 share_entity; one line: this file is cited by line
import type { SendableKind } from '../../src/features/telegraph/kinds/kindsApi.ts'; import { sendTypedFromChat } from '../../src/features/telegraph/kinds/sendTypedFromChat.ts'; import { tellOtherShares, tellSentAnyway } from '../../src/features/telegraph/kinds/otherShares.ts'; import { newMeetupIntoChat } from '../../src/features/telegraph/sharing/newMeetupIntoChat.ts';
import { TelegraphRecommendationCard } from '../../src/components/TelegraphRecommendationCard';
import { loadOwnedTripChoices, type PortavaTripIntent, type OwnedTripChoice } from '../../src/features/telegraph/composer/portavaTripPickerApi.ts';
import type { TelegraphSuggestion, MeetupPrefill } from '../../src/services/telegraphChat';
import { blockUser } from '../../src/services/blocks';
import { sendFeedback } from '../../src/services/intelligence';
import { MessageReportSheet } from '../../src/features/telegraph/messageActions/MessageReportSheet.tsx'; import { ThreadActionSheets } from '../../src/features/telegraph/messageActions/ThreadActionSheets.tsx'; import { canEditMessage, canViewEditHistory, blockFailedCopy, leaveFailedCopy } from '../../src/features/telegraph/messageActions/messageActionRules.ts'; import { CancelRequestButton } from '../../src/features/telegraph/requests/CancelRequestButton.tsx'; // WP-08, one line: see ThreadActionSheets for why
import { TripWishlistPicker, type AddToTripPayload } from '../../src/components/discovery/TripWishlistPicker';
import { TranslationSettingsSheet } from '../../src/components/TranslationSettingsSheet';
import { MentionInput, type MentionInputHandle } from '../../src/components/MentionInput';
import { MentionSuggestionList } from '../../src/components/MentionSuggestionList';
import type { AnyMentionSuggestion } from '../../src/services/tagging';
import { RichText } from '../../src/components/RichText';
import { CompassTelegraphTray } from '../../src/components/CompassTelegraphTray'; import { sendSharedCard } from '../../src/features/telegraph/sharing/sendSharedCard.ts'; import { tellNotSent } from '../../src/features/telegraph/sharing/tellNotSent.ts'; import { encryptedShareText } from '../../src/features/telegraph/sharing/encryptedShareText.ts'; import { FailedCardControls } from '../../src/features/telegraph/outbox/FailedCardControls.tsx'; import { compassShareRef } from '../../src/features/telegraph/sharing/shareApi.ts';
import { checkCompassTelegraphAvailable, type CompassTelegraphCard } from '../../src/services/compass';
import { CompassCardMessage } from '../../src/components/CompassCardMessage';
import { CircleStatusCardMessage } from '../../src/components/CircleStatusCardMessage';
import { checkCircleMembership } from '../../src/services/circle';
import { sendMessage } from '../../src/services/messaging'; import { useChosenMediaSend } from '../../src/features/telegraph/media/useChosenMediaSend.ts'; import { showAlert } from '../../src/lib/showAlert.ts'; import { useFailedText } from '../../src/features/telegraph/outbox/failedText.ts';
import { useMessageMediaPicker } from '../../src/hooks/useMessageMediaPicker';
import { MessageMediaBubble } from '../../src/components/MessageMediaBubble';
// Telegraph §22 — the two traveller-facing abuse controls. Both render what
// the server decided; neither decides anything locally.
import { MessageSafetyBanner } from '../../src/features/telegraph/components/MessageSafetyBanner';
import { StrangerMediaShield } from '../../src/features/telegraph/components/StrangerMediaShield';
// Telegraph §16.2 / §17.4 — data-saver and the degradation ladder.
import { LinkedMessageMedia } from '../../src/features/telegraph/sharing/LinkedMessageMedia.tsx';
import { canonicalMediaLink } from '../../src/features/telegraph/sharing/canonicalMediaLink.ts';
import { ThreadSharePlaybackContext, SHARED_MEDIA_VIEWABILITY, useThreadSharePlayback } from '../../src/features/telegraph/sharing/threadSharePlayback.tsx';
import { useDataSaver } from '../../src/features/telegraph/hooks/useDataSaver'; import { reportThreadSend, reportMeetAtSend } from '../../src/features/telegraph/composer/composerTaskOutcome.ts'; import { useFeatureFlags } from '../../src/context/FeatureFlagsContext.tsx'; import { useLinkPreviews } from '../../src/features/telegraph/linkPreview/useLinkPreviews.ts'; import { LinkPreviewCard } from '../../src/features/telegraph/linkPreview/LinkPreviewCard.tsx'; import { LINK_PREVIEWS_FLAG, type LinkPreview } from '../../src/features/telegraph/linkPreview/linkPreviewApi.ts'; // census T404, one line: this file is cited by line
import * as Haptics from 'expo-haptics';
import { usePlainBottomInset, useKeyboardVisible } from '../../src/hooks/useBottomInset';
import * as Clipboard from 'expo-clipboard';
import { RentABuddyThreadHeader } from '../../src/components/rentabuddy/BookingThreadHeader';
import { MessageEntrance, useMessageEntranceGate } from '../../src/components/MessageEntrance';
import { BookingMilestoneMessage } from '../../src/components/rentabuddy/BookingMilestoneMessage'; import { latestBookingTransitionKey } from '../../src/features/telegraph/booking/bookingTransition.ts'; // census-telegraph T320
import { E2EE_VERIFICATION_UI_ENABLED, E2EE_CLAIM_UI_ENABLED } from '../../src/lib/e2ee/verificationGate';
import { captureMessagingOwnerRequest } from '../../src/services/messagingOwnerRequest.ts'; import { errorCopy, UNCONFIRMED_CHANGE } from '../../src/lib/errorCopy.ts'; import { spokenValue } from '../../src/lib/spokenValue.ts';

// ── Day label helpers ─────────────────────────────────────────────────────────

function formatDayLabel(isoDay: string): string {
  // LOCAL calendar day, not UTC — see src/utils/localDate. toISOString() here
  // mislabels dividers by a day for most of the world and permanently in scrollback.
  const today = localTodayKey();
  const yest = localDateKey(new Date(Date.now() - 86400000));
  if (isoDay === today) return 'Today';
  if (isoDay === yest) return 'Yesterday';
  return new Date(isoDay + 'T12:00:00').toLocaleDateString(undefined, {
    weekday: 'long', month: 'long', day: 'numeric',
  });
}

function DayDivider({ label }: { label: string }) { const dd = useTelegraphStyles(makeDayStyles);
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

// ── Long-press action sheet ───────────────────────────────────────────────────

function LongPressActionSheet({
  message,
  mine,
  threadId,
  onClose, onCancel, onDismiss,
  onDeleteForMe,
  onReply,
  onSave,
  onUnsent, onEdit, onHistory, onForward, onForwardPermission, canEdit = false, blockLabel, onBlockSender,
  receipt,
}: {
  message: Message | null;
  mine: boolean;
  threadId?: string;
  /**
   * §7.3's receipt for this message, or null when it is not the caller's own.
   * The Unsend row is offered from this and nothing else.
   */
  receipt: MessageReceipt | null;
  onClose: () => void;
  onCancel: () => void;
  onDismiss: () => void;
  onDeleteForMe: (id: string) => Promise<void>;
  onReply: (msg: Message) => void;
  onSave: (msg: Message) => void;
  onForward?: (msg: Message) => void; onForwardPermission?: (msg: Message) => void;
  onUnsent: (id: string) => void; onEdit?: (msg: Message) => void; onHistory?: (msg: Message) => void; canEdit?: boolean; blockLabel?: string; onBlockSender?: () => void;
}) { const { palette, styles: las } = useTelegraphTheme(makeSheetStyles);
  const plainInsetForSheets = usePlainBottomInset();
  const [showReport, setShowReport] = useState(false);
  const [busy, setBusy] = useState<null | 'unsend' | 'memory'>(null);

  const preview = message && actionPreview(message);
  const text = preview ?? message?.displayBody ?? message?.body ?? '';
  return (
    <>
      <Modal visible={!!message} animationType="slide" transparent onRequestClose={onCancel} onDismiss={onDismiss}>
        <Pressable style={las.overlay} onPress={onCancel} accessibilityRole="button" accessibilityLabel="Close message actions" />
        {message && <View style={[las.sheet, { paddingBottom: plainInsetForSheets }]} onAccessibilityEscape={onCancel}>
          <View style={las.handle} />
          {text.length > 0 && (
            <Text style={las.preview} numberOfLines={2}>{text}</Text>
          )}
          {([
            // 'translate' removed — translations are automatic per language
            // settings; a menu item that only explained that was a dead end.
            ['reply',     'Reply',         Reply        ],
            ...(!preview && text ? [['copy', 'Copy text', Copy]] : []),
            ['save',      'Save message',  BookmarkPlus ], ...(canEdit ? [['edit', 'Edit', Pencil]] : []), ...(threadId && canViewEditHistory(message) ? [['history', 'Edit history', History]] : []),
            ...(onForward ? [['forward', 'Forward', ArrowRight]] : []),
            ...(mine && onForwardPermission ? [['permission', 'Forwarding permission', Lock]] : []),
            ...(!mine ? [['report', 'Report', Flag]] : []),
          ] as [string, string, React.ComponentType<{ size: number; color: string }>][]).map(([key, label, Icon]) => (
            <Pressable
              key={key} accessibilityRole="button" accessibilityLabel={label}
              style={las.row} disabled={key === 'report' && busy !== null} // this menu closes with the answer; on iOS a form just coming up under it would leave the app without touches
              onPress={async () => {
                if (key === 'copy') {
                  onClose();
                  await Clipboard.setStringAsync(text);
                  Alert.alert('Copied', 'Message copied to clipboard.');
                } else if (key === 'report') {
                  setShowReport(true);
                } else if (key === 'forward') {
                  onForward?.(message);
                } else if (key === 'permission') {
                  onForwardPermission?.(message);
                } else if (key === 'reply') {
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
            </Pressable>
          ))}
          {/* Telegraph §10.2 — promote THIS ONE message into a private Memory
              draft. Singular by construction: there is no "save this
              conversation" anywhere, on either side of the wire. */}
          <Pressable
            style={las.row} accessibilityRole="button" accessibilityLabel="Save to Memory" accessibilityState={{ busy: busy === 'memory' }}
            testID="telegraph-save-to-memory"
            disabled={busy !== null}
            onPress={async () => {
              setBusy('memory');
              const r = await saveMessageAsMemoryDraft(message.id);
              setBusy(null);
              onClose();
              if (r.ok) {
                // Read back from the server, not asserted here.
                Alert.alert('Saved to Memory', draftSavedMessage(r.data.draft));
              } else {
                Alert.alert('Not saved', errorCopy(r.message, 'We could not save that. Nothing was created.', UNCONFIRMED_CHANGE));
              }
            }}
          >
            <Sparkles size={18} color={palette.recvText} />
            <Text style={las.rowLabel}>Save to Memory</Text>
          </Pressable>

          {/* Telegraph §7.4 — unsend, offered ONLY while nobody has seen it.
              `canOfferUnsend` is the affordance rule, not the authorization
              one: the server checks again and is the only thing that decides.
              Withdrawing the row once a recipient has seen the message is how a
              sender learns the rule instead of meeting it as a refusal. This is
              not the Delete below — a delete works after it has been seen and
              leaves a redacted slot. */}
          {mine && threadId && !canOfferUnsend(receipt) && receipt ? (
            <View style={las.row}>
              <RefreshCw size={18} color={palette.mute} />
              <Text style={[las.rowLabel, { color: palette.mute }]}>
                {receiptLabel(receipt)} — too late to unsend
              </Text>
            </View>
          ) : null}

          {mine && threadId && canOfferUnsend(receipt) && (
            <Pressable
              style={las.row} accessibilityRole="button" accessibilityLabel="Unsend" accessibilityState={{ busy: busy === 'unsend' }}
              testID="telegraph-unsend-message"
              disabled={busy !== null}
              onPress={async () => {
                setBusy('unsend');
                const r = await unsendMessage(threadId, message.id);
                setBusy(null);
                onClose();
                if (r.ok) onUnsent(message.id);
                else {
                  Alert.alert(
                    'Not unsent',
                    errorCopy(r.message, 'That message could no longer be unsent.', UNCONFIRMED_CHANGE),
                  );
                }
              }}
            >
              <RefreshCw size={18} color={palette.recvText} />
              <Text style={las.rowLabel}>Unsend</Text>
            </Pressable>
          )}

          {mine && threadId && ( /* The traveller was offered "Delete for me — others will still see it", but DELETE /messages/:id (groupChat.ts) redacts the shared row for EVERYONE and there is no per-user hide on the server. The row now says what it does, under Unsend's sender-only guard. */
            <Pressable
              style={las.row} accessibilityRole="button" testID="telegraph-delete-for-everyone"
              onPress={() => {
                onClose();
                Alert.alert('Delete for everyone', 'Delete this message for everyone in this conversation? It disappears from their screens too, and they will see that a message was deleted.', [
                  { text: 'Cancel', style: 'cancel' },
                  { text: 'Delete for everyone', style: 'destructive', onPress: () => onDeleteForMe(message.id) },
                ]);
              }}
            >
              <Trash2 size={18} color="#EF4444" />
              <Text style={[las.rowLabel, { color: '#EF4444' }]}>Delete for everyone</Text>
            </Pressable>
          )}
        </View>}
        {/* Unified report sheet for non-mine messages. Inside the menu: iOS shows no sheet beside an open one. */}
        {message && !mine && showReport && (
          <MessageReportSheet
            visible
            onClose={() => { setShowReport(false); onClose(); }}
            // §22: the Telegraph route snapshots the message before answering (WP-08 TM-TEL-D4).
            messageId={message.id}
            blockLabel={blockLabel}
            onBlock={onBlockSender}
            // The report sheet owns its own sent / failed states.
          />
        )}
      </Modal>
    </>
  );
}
const makeSheetStyles = (p: TelegraphPalette) => StyleSheet.create({ // census T123/T124: a report is a safety flow — its chosen reason is the attention colour
  overlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.35)' },
  sheet: { backgroundColor: p.surfaceRaised, borderTopLeftRadius: 20, borderTopRightRadius: 20, paddingHorizontal: space.lg, paddingBottom: 34, paddingTop: space.sm },
  handle: { width: 36, height: 4, borderRadius: 2, backgroundColor: p.haze, alignSelf: 'center', marginBottom: space.md },
  preview: { ...t.small, color: p.mute, fontSize: 12, marginBottom: space.sm, fontStyle: 'italic' },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingVertical: 14, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: p.haze },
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

// ── Message bubble ────────────────────────────────────────────────────────────

/** Puts a message into the saved ones and says so, with the way to them. */
function keepMessage(threadId: string, messageId: string) {
  void saveMessage(threadId, messageId).then((r) => {
    if (r.ok) Alert.alert('Saved', 'Message saved to your collection.', [{ text: 'OK' }, { text: 'View saved', onPress: () => router.push('/messages/saved' as never) }]);
    else Alert.alert('Error', errorCopy(r.message, 'Could not save message.'));
  });
}

function MessageBubble({
  item,
  mine,
  groupStart = true,
  groupEnd = true,
  autoTranslate,
  defaultShowOriginal,
  isGroupThread,
  onLongPress: openActions,
  receiptState,
  // (receiptSeenBy is folded into receiptState: an OwnMessageStatus carries its own count)
  readerAvatars,
  dismissedAiMsgIds,
  onDismissAiCard,
  deliveryStatus, sendFailure, linkPreview = null,
  onRetry, onCancelPending,
  onRetryTranslation, translationRetry,
  currentUserId,
  isCircleMember,
  onCircleCardPress,
  threadId, plainThread,
}: {
  plainThread?: boolean;
  item: Message;
  mine: boolean;
  groupStart?: boolean;
  groupEnd?: boolean;
  autoTranslate: boolean;
  defaultShowOriginal: boolean;
  isGroupThread: boolean;
  onLongPress?: (opener: React.RefObject<View | null>) => void;
  /** §7.3 / §30A.15 — Sent, Delivered (observed live), Seen / Seen by N, "they were offline" or
   *  "read status unavailable"; see useThreadReadState. The count travels inside the status. */
  receiptState?: OwnMessageStatus | null;
  /** Up to 3 avatar URIs of group members who've read past this message. */
  readerAvatars?: string[];
  dismissedAiMsgIds?: Set<string>;
  onDismissAiCard?: (msgId: string) => void;
  deliveryStatus?: 'sending' | 'sent' | 'failed' | null; /** Why the server refused it, when it said — a burst-limit pause is not a dropped connection. */ sendFailure?: SendFailure | null;
  onRetry?: () => void;
  onCancelPending?: () => void;
  onRetryTranslation?: () => void;
  translationRetry?: 'pending' | 'failed';
  currentUserId?: string;
  isCircleMember?: boolean | null;
  onCircleCardPress?: () => void;
  /** Telegraph §5.3: the thread a shared card is being rendered in. */
  threadId?: string | null; /** census T404: the stored preview for this message, or null (flag off ⇒ always null). */ linkPreview?: LinkPreview | null;
}) { const { palette, styles } = useTelegraphTheme(makeStyles);
  const [pickerPayload, setPickerPayload] = useState<AddToTripPayload | null>(null);
  const actionsRef = useRef<View>(null);
  const onLongPress = () => openActions?.(actionsRef);
  const [showOriginal, setShowOriginal] = useState(defaultShowOriginal || !autoTranslate);
  useEffect(() => { setShowOriginal(defaultShowOriginal || !autoTranslate); }, [item.id, defaultShowOriginal, autoTranslate]);

  // Telegraph §19 — an ANNOUNCEMENT that asks to be acknowledged. Computed
  // before the early returns because the hook below cannot be conditional; it
  // makes no request when `enabled` is false.
  const announcementEnvelope =
    item.msgType === 'announcement' ? parseTelegraphKindEnvelope(item.msgType, item.body ?? null) : null;
  const announcementNeedsAck =
    announcementEnvelope?.kind === 'ANNOUNCEMENT' &&
    announcementEnvelope.payload?.requiresAcknowledgement === true;
  const announcementAck = useAnnouncementAcknowledgement({
    threadId,
    messageId: item.id,
    viewerId: currentUserId,
    enabled: announcementNeedsAck,
  });

  // Brief highlight when a pending translation resolves to 'translated'
  const flashAnim = useRef(new Animated.Value(0)).current;
  const prevStatusRef = useRef<string | undefined>(item.translationStatus);
  useEffect(() => {
    const prev = prevStatusRef.current;
    prevStatusRef.current = item.translationStatus;
    if (prev === 'pending' && item.translationStatus === 'translated') {
      flashAnim.setValue(1);
      Animated.timing(flashAnim, {
        toValue: 0,
        duration: 1400,
        useNativeDriver: true,
      }).start();
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    }
  }, [item.translationStatus, flashAnim]);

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

  const timestamp = <MessageMetadata createdAt={item.createdAt} editedAt={item.editedAt} status={mine ? receiptState : null} isGroup={isGroupThread} />;

  const metadata = (
    <View style={{ alignSelf: mine ? 'flex-end' : 'flex-start' }}>{mine && deliveryStatus === 'failed' && <FailedCardControls sendFailure={sendFailure} onRetry={onRetry} onCancelPending={onCancelPending} textStyle={styles.deliveryFailed} />}<View style={{ flexDirection: 'row', alignItems: 'center', alignSelf: mine ? 'flex-end' : 'flex-start' }}>
      {timestamp}{mine && deliveryStatus === 'sending' && <Text style={styles.deliverySending}>Sending…</Text>}
      {openActions && <Pressable ref={actionsRef} accessibilityRole="button" accessibilityLabel="Message actions"
        style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }} onPress={onLongPress}>
        <MoreVertical size={16} color={palette.mute} />
      </Pressable>}
    </View></View>
  );

  // A canonical link pasted into plaintext chat uses the same revocable source as a typed share.
  // Never send a decrypted URL or an optimistic encrypted send to a projection endpoint.
  const linked = !item.e2eeFailed && item.msgType === 'text'
    ? canonicalMediaLink(item.body) : null;
  if (linked) return <Pressable accessible={false} onLongPress={onLongPress} delayLongPress={300}>
    <LinkedMessageMedia key={`${threadId}:${item.id}:${linked.objectId}`} refInfo={linked} encrypted={!plainThread || Boolean(item.ciphertext || item.pendingIsE2ee)} mine={mine} threadId={threadId ?? null} messageId={item.id} />
  {metadata}</Pressable>;

  // Meetup card — special rendering (long-press wrapper added)
  const meetupPayload = parseMeetupCard(item.body ?? '', item);
  if (meetupPayload) {
    return (
      <Pressable accessible={false} onLongPress={onLongPress} delayLongPress={300}>
        <MeetupCard payload={meetupPayload} mine={mine} />
      {metadata}</Pressable>
    );
  }

  // Telegraph §6.2 typed kinds — LOCATION, ACTION, ANNOUNCEMENT, SAFETY, GIF, MEDIA_ALBUM,
  // MEMORY_NOTE and VOICE. Each carries a validated envelope in the body; VOICE renders here although it is sent through its own route, because a bubble follows the STORED envelope.
  if (rendersTypedKind(item.msgType)) {
    return (
      <Pressable accessible={false} onLongPress={onLongPress} delayLongPress={300}>
        <TypedMessageRenderer
          msgType={item.msgType ?? null}
          body={item.body ?? null}
          mine={mine}
          acknowledged={announcementAck.acknowledged}
          // §19 — undefined when this thread cannot be written to, so the
          // renderer says acknowledgement is unavailable instead of drawing a
          // button that does nothing. That inert button is exactly what was
          // here before: no mount passed this prop at all.
          onAcknowledge={
            announcementNeedsAck && threadId ? () => void announcementAck.acknowledge() : undefined
          }
        />
      {metadata}</Pressable>
    );
  }

  // Telegraph §6.2 PORTAVA_OBJECT — a typed REFERENCE, resolved for this
  // viewer at render (§5.2 layer three) and degraded when revoked (§5.3).
  if (item.msgType === 'portava_object') {
    return (
      <Pressable accessible={false} onLongPress={onLongPress} delayLongPress={300}>
        <PortavaObjectMessage
          body={item.body ?? null}
          mine={mine}
          threadId={threadId ?? null}
          messageId={item.id}
        />
      {metadata}</Pressable>
    );
  }

  // Discovery card — §5.3: threadId makes the snapshot revocable.
  if (item.msgType === 'system' && item.subtype === 'discovery_card') {
    return (
      <Pressable accessible={false} onLongPress={onLongPress} delayLongPress={300}>
        <DiscoveryCardMessage body={item.body ?? ''} mine={mine} threadId={threadId ?? null} messageId={item.id} serverCard={item.card ?? null} />
      {metadata}</Pressable>
    );
  }

  // Shared post card — sent from a post's ShareSheet. §5.3 as above.
  if (item.msgType === 'system' && item.subtype === 'post_card') {
    return (
      <Pressable accessible={false} onLongPress={onLongPress} delayLongPress={300}>
        <PostCardMessage body={item.body ?? ''} mine={mine} threadId={threadId ?? null} messageId={item.id} serverCard={item.card ?? null} />
      {metadata}</Pressable>
    );
  }

  // Compass card — shared from the Ask Compass tray
  if (item.msgType === 'system' && item.subtype === 'compass_card') {
    return (
      <Pressable accessible={false} onLongPress={onLongPress} delayLongPress={300}>
        <CompassCardMessage body={item.body ?? ''} mine={mine} threadId={threadId ?? null} messageId={item.id} serverCard={item.card ?? null} />
      {metadata}</Pressable>
    );
  }

  // Circle status card — check-in or meeting-point update from the Circle feature
  if (item.msgType === 'circle_status_card') {
    const payload = (() => { try { return JSON.parse(item.body ?? ''); } catch { return null; } })();
    return (
      <Pressable accessibilityRole={onCircleCardPress ? 'button' : undefined} onLongPress={onLongPress} delayLongPress={300} onPress={onCircleCardPress} disabled={isCircleMember === null}>
        <CircleStatusCardMessage
          subtype={payload?.subtype ?? item.subtype ?? null}
          venueLabel={payload?.venueLabel ?? null}
          approxArea={payload?.approxArea ?? null}
          senderName={senderText(item)}
          mine={mine}
          isCircleMember={isCircleMember}
          onPress={onCircleCardPress}
        />
      {timestamp}</Pressable>
    );
  }

  // AI recommendation card — body is JSON with TelegraphActivityRecommendation shape
  if (item.msgType === 'ai_recommendation') {
    if (dismissedAiMsgIds?.has(item.id)) return null;
    const recPayload = (() => { try { return JSON.parse(item.body ?? ''); } catch { return null; } })();
    if (recPayload?.title) {
      return (
        <>
          <Pressable accessible={false} onLongPress={onLongPress} delayLongPress={300}>
            <TelegraphRecommendationCard
              rec={recPayload}
              onAddToTrip={() => setPickerPayload({
                  id:       recPayload.id ?? recPayload.title,
                  name:     recPayload.title,
                  category: recPayload.category ?? 'place',
                  type:     recPayload.category ?? null,
                  lat:      null,
                  lng:      null,
                })}
              onSave={() => {
              sendFeedback(recPayload.id ?? '', recPayload.category ?? '', 'save').catch(() => {});
              if (threadId) keepMessage(threadId, item.id);
            }}
            onShare={() => {
              sendFeedback(recPayload.id ?? '', recPayload.category ?? '', 'share').catch(() => {});
              Share.share({ message: [recPayload.title, recPayload.reason].filter(Boolean).join(' — ') }).catch(() => {});
            }}
            onNotInterested={() => {
              sendFeedback(recPayload.id ?? '', recPayload.category ?? '', 'not_for_me').catch(() => {});
              onDismissAiCard?.(item.id);
            }}
          />
          {metadata}</Pressable>
          <TripWishlistPicker
            place={pickerPayload}
            visible={pickerPayload !== null}
            onClose={() => setPickerPayload(null)}
          />
        </>
      );
    }
  }

  let bodyToShow: string;
  if (mine || !autoTranslate || showOriginal) {
    bodyToShow = item.originalBody ?? item.body ?? '';
  } else {
    bodyToShow = item.displayBody ?? item.body ?? '';
  }
  // §30A.13 / census T430 — the second of the two unknown-type fallbacks; see
  // the header of unsupportedPayload.ts for why the rule is this narrow.
  if (!rendersKnownMessageType(item.msgType)) bodyToShow = safeUnknownBody(bodyToShow);

  const isTranslated = item.translated && autoTranslate && !showOriginal;
  const isPending = item.translationStatus === 'pending';
  const showLabel = !mine && (
    isPending ||
    (isTranslated && !!item.translationLabel) ||
    !!item.canShowOriginal
  );

  return (
    <View>
      {/* The handle alone for somebody who does not show a name, which is most people; nothing when the server names nobody. */}
      {isGroupThread && !mine && senderLine(item) && groupStart && (
        <Text style={styles.senderLabel}>
          {senderLine(item)}
        </Text>
      )}
      <Pressable
        accessible={false}
        onLongPress={onLongPress}
        delayLongPress={300}
        style={[
          styles.bubble,
          mine ? styles.bubbleMine : styles.bubbleOther,
          !groupEnd && (mine ? styles.bubbleMineMid : styles.bubbleOtherMid),
        ]}
      >
        <Animated.View
          style={[styles.translationFlash, StyleSheet.absoluteFillObject, { opacity: flashAnim }]}
          pointerEvents="none"
        />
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
        <RichText
          content={bodyToShow}
          // Span positions are computed from the original body server-side.
          // When showing a translation (isTranslated), the translated text has
          // different character offsets, so we suppress spans to avoid
          // misaligned or missing interactive links.
          tags={isTranslated ? undefined : item.tags}
          hashtagUsages={isTranslated ? undefined : item.hashtagUsages}
          currentUserId={currentUserId}
          style={[styles.bubbleText, mine && styles.bubbleTextMine]}
          mentionColor={mine ? 'rgba(255,255,255,0.90)' : palette.operational}
          hashtagColor={mine ? 'rgba(255,255,255,0.80)' : palette.operational}
        /><OriginalAlongside item={item} view={{ mine, autoTranslate, showingOriginal: showOriginal }} />{linkPreview ? <LinkPreviewCard preview={linkPreview} mine={mine} /> : null}

        <MessageTimeActions opener={actionsRef} onPress={onLongPress} createdAt={item.createdAt}
          editedAt={item.editedAt} showTime={groupEnd} textStyle={[styles.bubbleTime, mine && styles.bubbleTimeMine]} />

        {showLabel && (
          <View style={styles.translationRow}>
            {isPending ? (
              <Text style={[styles.transLabel, mine && styles.transLabelMine]}>
                Translating…
              </Text>
            ) : isTranslated ? (
              <View style={[styles.transPill, mine && styles.transPillMine]}>
                <Languages size={9} color={mine ? palette.sentText : palette.mute} />
                <Text style={[styles.transLabel, mine && styles.transLabelMine]}>
                  {item.translationLabel ?? 'Translated'}
                </Text>
              </View>
            ) : null}

            {item.canShowOriginal && autoTranslate && (
              <Pressable accessibilityRole="button" onPress={() => setShowOriginal((v) => !v)} hitSlop={8}>
                <Text style={[styles.transToggle, mine && styles.transToggleMine]}>
                  {showOriginal ? 'Show translation' : 'Show original'}
                </Text>
              </Pressable>
            )}
          </View>
        )}

        {/* Translation unavailable — shown when translation was attempted but failed */}
        {!mine && item.translationStatus === 'failed' && autoTranslate && (
          <View style={styles.transRetryRow}>
            <Text style={styles.transUnavailable} accessibilityLiveRegion="polite">
              {translationRetry === 'pending' ? 'Requesting translation…' : translationRetry === 'failed' ? 'Couldn’t confirm the retry.' : 'Translation unavailable.'}
            </Text>
            {onRetryTranslation && translationRetry !== 'pending' && (
              <Pressable accessibilityRole="button" accessibilityLabel="Retry translation" onPress={onRetryTranslation} hitSlop={8}>
                <Text style={styles.transRetry}>Retry</Text>
              </Pressable>
            )}
          </View>
        )}
      </Pressable>

      {/* Delivery status — sending / sent / failed (tap-to-retry) */}
      {mine && deliveryStatus === 'sending' && (
        <View style={styles.deliveryRow}>
          <Clock size={11} color={palette.mute} />
          <Text style={styles.deliverySending}>Sending…</Text>
        </View>
      )}
      {/* The plain "Sent" row that stood here is one of OwnMessageStatusRow's states now (below):
          a message the server accepted says "Sent" there, and only until more is known —
          "Delivered" when the server saw a recipient's connection take it, "Seen" when a read
          lands. Drawing it here as well would put two status lines under one message. A
          message still on its way, or refused, keeps the two rows on either side of this note.
          (TELEGRAPH lane, 2026-10-03.) */}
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

      {/* §7.3 / §30A.15 — what is known about this message, and nothing more:
          • Sent — the server accepted it;
          • Delivered — the server saw a recipient's open connection take it. Observed live on
            this device and not stored, so it is shown only for messages sent while watching;
          • Seen / Seen by N — a recipient's read marker has passed it;
          • "they were offline" — when it was sent, the one recipient had no open connection.
            Said in the past tense: the server will not send the receipt again when they return;
          • "read status unavailable" — the receipts could not be read. This used to render as
            "Sent", a claim that nobody had read the message which nobody had measured.
          Receipts come from GET /threads/:id/receipts and are re-read the moment the server
          says a read landed (useThreadReadState), instead of from a copy read once on open
          that never refreshed. The two states that report something NOT known are drawn
          muted, so neither can be mistaken for a confident tick. Nothing here is shown for a
          message whose receipt has not been read yet: a blank is not a claim, and "Sent" on
          an already-read message would be one. */}
      {mine && receiptState && deliveryStatus !== 'sending' && deliveryStatus !== 'failed' && (
        <OwnMessageStatusRow status={receiptState} isGroup={isGroupThread} />
      )}


      {/* Group reader avatar chips — up to 3 members who've read past this message */}
      {mine && readerAvatars && readerAvatars.length > 0 && deliveryStatus !== 'sending' && deliveryStatus !== 'failed' && (
        <View style={styles.readerAvatarRow}>
          {readerAvatars.map((uri, i) => (
            <Avatar key={i} uri={uri} size={14} />
          ))}
        </View>
      )}
    </View>
  );
}

// ── Add-to-Plan sheet ─────────────────────────────────────────────────────────

interface SuggestionChoice {
  suggestion: TelegraphSuggestion;
  intent: PortavaTripIntent;
  finish: (tripId: string | null) => void;
}

function AddToPlanSheet({
  intent,
  suggestion,
  onClose,
  onConfirm,
}: {
  intent: PortavaTripIntent;
  suggestion: TelegraphSuggestion;
  onClose: () => void;
  onConfirm: (tripId: string) => void;
}) { 'use no memo'; const { palette, styles: sheetStyles } = useTelegraphTheme(makeAddToPlanStyles);
  const plainInsetForSheets = usePlainBottomInset();
  const [selectedTripId, setSelectedTripId] = useState<string | null>(null);

  const [choices, setChoices] = useState<OwnedTripChoice[] | null>(null);
  const [failure, setFailure] = useState('');
  useEffect(() => {
    let mounted = true;
    void loadOwnedTripChoices(intent).then(result => {
      if (!mounted || !intent.isCurrent()) return;
      if (result.ok) setChoices(result.trips);
      else setFailure(result.message);
    });
    return () => { mounted = false; };
  }, [intent]);

  function handleConfirm() {
    if (!intent.isCurrent()) return;
    if (!selectedTripId || !choices?.some(trip => trip.id === selectedTripId)) {
      Alert.alert('Select a trip', 'Please choose a trip to add this to.');
      return;
    }
    onConfirm(selectedTripId);
    setSelectedTripId(null);
  }

  return (
    <Modal visible={intent.isCurrent()} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable accessible={false} style={sheetStyles.overlay} onPress={onClose} />
      <View style={[sheetStyles.sheet, { paddingBottom: plainInsetForSheets }]}>
        <View style={sheetStyles.handle} />
        <Text style={sheetStyles.title}>Add to Trip Plan</Text>
        <Text style={sheetStyles.subtitle} numberOfLines={2}>
          {suggestion.title}
        </Text>

        <Text style={sheetStyles.sectionLabel}>Choose your trip</Text>
        {failure ? <Text accessibilityRole="alert" style={sheetStyles.hint}>{failure}</Text>
          : !choices ? <ActivityIndicator accessible accessibilityLabel="Loading your trips" />
          : !choices.length ? <Text style={sheetStyles.hint}>No trips you own are available.</Text>
          : <FlatList data={choices} style={{maxHeight:240}} keyExtractor={item => item.id}
              renderItem={({item}) => (
                <Pressable accessibilityRole="radio" accessibilityState={{selected:item.id === selectedTripId}}
                  style={sheetStyles.tripOption} onPress={() => setSelectedTripId(item.id)}>
                  <Text style={sheetStyles.tripName}>{item.title}</Text>
                  <View style={[sheetStyles.radioBtn, item.id === selectedTripId && sheetStyles.radioBtnSelected]}>
                    {item.id === selectedTripId && <Check size={12} color={palette.operationalOn} />}
                  </View>
                </Pressable>
              )} />}
        <Pressable style={sheetStyles.confirmBtn} accessibilityRole="button" onPress={handleConfirm} disabled={!selectedTripId}>
          <Text style={sheetStyles.confirmLabel}>Add to Plan</Text>
        </Pressable>
        <Pressable style={sheetStyles.cancelBtn} accessibilityRole="button" onPress={onClose}>
          <Text style={sheetStyles.cancelLabel}>Cancel</Text>
        </Pressable>
      </View>
    </Modal>
  );
}


// ── Main screen ───────────────────────────────────────────────────────────────

interface MeetupSheetCtx {
  tripId?: string;
  circleOwnerId?: string;
  initialTitle?: string;
  initialLocation?: string;
}

export default function TelegraphThread() {
  const params = useLocalSearchParams<{ id: string; title?: string; threadType?: string; contextId?: string; muted?: string; messageId?: string }>();
  const { userId, sessionRevision } = useSession();
  // Do not retain drafts, open sheets or pending prompts across navigations or logins.
  return <ThreadContent key={JSON.stringify([params.id, userId, sessionRevision])}
    params={params} userId={userId} sessionRevision={sessionRevision} />;
}

function ThreadContent({ params, userId, sessionRevision }: {
  params: { id: string; title?: string; threadType?: string; contextId?: string; muted?: string; messageId?: string };
  userId: string | null;
  sessionRevision: number;
}) {
  const { palette, styles } = useTelegraphTheme(makeStyles);
  const { id, muted } = params;
  const keyboardOpen = useKeyboardVisible(); const [composing, setComposing] = useState(false); // the message field has the focus
  const insets = useSafeAreaInsets();
  const telegraphHeader = useConversationHeader(id);
  const activeRoute = useRef(false); const [eventShares] = useState(newShareAttempts); // CB122: a repeated share of an event or a trip keeps its id while this chat is open
  useFocusEffect(useCallback(() => {
    activeRoute.current = true;
    return () => { activeRoute.current = false; };
  }, []));
  const threadType = telegraphHeader.response?.threadType;
  const otherUserId = telegraphHeader.other?.userId;
  const isDirect = threadType === 'direct' || threadType === 'rent_buddy_booking';
  const { blockedIds, blockerIds, isLoading: checkingBlocks, loadFailed } = useBlockedIds();
  const isDmBlocked = !!otherUserId && (blockedIds.has(otherUserId) || blockerIds.has(otherUserId));
  const dmProfile = isDmBlocked ? null : telegraphHeader.other?.identity ?? null;
  // Never fall back to a stale URL name when a direct identity is withheld, nor to the link where the server names the chat.
  const sameContext = !!threadType && threadType === params.threadType; const named = telegraphHeader.response?.title !== undefined, belongsTo = telegraphHeader.response?.context;
  const contextId = named ? (belongsTo?.kind === threadType ? belongsTo?.id ?? undefined : undefined) : sameContext ? params.contextId : undefined;
  const title = isDirect ? (dmProfile ? primaryIdentityText(dmProfile) : undefined)
    : named && (threadType !== 'group' || telegraphHeader.response?.title) ? telegraphHeader.response?.title ?? undefined : sameContext ? params.title : undefined; // null hides a closed trip, circle or event; a group without a name hides nothing
  const { messages, loading, error, sending, send, reload: readThread, seekMessage, checkOlder, fetched, typingUserIds, notifyTyping, retrySend, cancelSend, retry, translationRetryState } = useThreadMessages(id ?? null);
  const { data: langSettings } = useLanguageSettings(); const readAgain = useRef<(gone?: string) => void>(() => {}), reload = useCallback(() => readAgain.current(), []); // keeps the reader's place
  const [input, setInput] = useState('');
  const [lastSentMessage, setLastSentMessage] = useState<string | undefined>(undefined);
  const { sendFailed, setSendFailed, setLastSent, storedId } = useFailedText(messages, id);
  const mentionRef = useRef<MentionInputHandle>(null);
  const [mentionSuggestions, setMentionSuggestions] = useState<AnyMentionSuggestion[]>([]);
  const [mentionLoading, setMentionLoading] = useState(false);
  const [mentionVisible, setMentionVisible] = useState(false);
  const [addToPlanSuggestion, setAddToPlanSuggestion] = useState<SuggestionChoice | null>(null);
  const [suggestionMessageId, setSuggestionMessageId] = useState<string>();
  const [meetupSheetCtx, setMeetupSheetCtx] = useState<MeetupSheetCtx | null>(null);
  // §24 / census T295: the plan control, the E2EE badge/edit affordance and the member count come
  // from GET /threads/:id/capabilities (server-built), not from message_thread_members / message_threads.
  const conversationProjection = useConversationProjection(id ?? null);
  const trips = usePortavaTripComposer(id ?? null, userId ?? null, conversationProjection, () => { void reload(); }); const tripComposer = { ...trips, sent: (done: Parameters<typeof trips.sent>[0]) => { if (done.isCurrent()) sheetSent(); trips.sent(done); } };
  useFocusEffect(useCallback(() => tripComposer.close, [tripComposer.close])); useFocusEffect(checkOlder);
  const isAcceptedMember = offersPlanControl(conversationProjection);
  const chatEncrypted = conversationProjection.status === 'ready' ? conversationProjection.isE2ee : null; const isE2ee = showsE2eeBadge(conversationProjection); // the lock badge: only an affirmative server answer draws it (still behind E2EE_CLAIM_UI_ENABLED)
  const [isCircleMember, setIsCircleMember] = useState<boolean | null>(null);
  const [plannedByName, setPlannedByName] = useState<string | undefined>(undefined);
  const [blockingUser, setBlockingUser] = useState(false);
  const [showSafetySheet, setShowSafetySheet] = useState(false); const [layeredIds, setLayeredIds] = useState<ReadonlySet<string>>(() => new Set()); const [panelDrawnIds, setPanelDrawnIds] = useState<ReadonlySet<string>>(() => new Set()); // §2.3: ids drawn in the PLAN/NOW strip leave the stream; the panel says which decisions it draws
  const preferences = useThreadPreferences(id);
  const { hideAiSuggestions } = preferences;
  const [safetyQuiet, setSafetyQuiet] = useState(false); // §15.2: held for the whole of a raised safety mode
  const [threadIsMuted, setThreadIsMuted] = useState(muted === '1'); const [showNotificationSheet, setShowNotificationSheet] = useState(false); // §30A.6: long-press the mute icon for ALL / MENTIONS / IMPORTANT / temporary mute // the inbox passes the server's mutedAt; it used to start "unmuted" always
  const [showCompassTray, setShowCompassTray] = useState(false);
  const [compassTelegraphEnabled, setCompassTelegraphEnabled] = useState<null | boolean>(null);
  const [dismissedAiMsgIds, setDismissedAiMsgIds] = useState<Set<string>>(new Set());
  // Long-press action sheet state
  const [actionMsg, setActionMsg] = useState<Message | null>(null);
  const [actionMsgMine, setActionMsgMine] = useState(false);
  const actionFocus = useMenuFocusReturn(!!actionMsg);
  const actionTrigger = useRef<React.RefObject<View | null> | null>(null);
  /** §7.3's receipt for the long-pressed message, built from measured reads. */
  const [replyingTo, setReplyingTo] = useState<Message | null>(null);
  // Fetch trip end date so TelegraphSuggestionTray can expire cached suggestions
  const { data: tripData } = useTrip(threadType === 'trip' ? contextId : undefined);
  const [showTranslationSheet, setShowTranslationSheet] = useState(false);
  // DM receipts come from useThreadReadState (server receipts, re-read when a read lands); this
  // used to hold the other party's last_read_at, read once when the thread opened and never again.
  // Member count for trip/circle threads — measured by the server, or null (never a guess).
  const memberCount = memberCountOf(conversationProjection);
  const listRef = useRef<FlatList>(null);
  const viewport = useConversationViewport(id ?? null, userId, messages, listRef);
  useFocusEffect(useCallback(() => () => notifyTyping(false), [notifyTyping]));
  const shouldAnimateMessage = useMessageEntranceGate();
  const mediaPicker = useMessageMediaPicker(); const mediaSend = useChosenMediaSend(mediaPicker);
  // Telegraph §16.2 / §17.4 — the degradation ladder. Consulted here for
  // media; the AI tray consults it for `ai`.
  const dataSaver = useDataSaver(); const { isEnabled: flagEnabled } = useFeatureFlags(); const linkPreviews = useLinkPreviews(id ?? null, messages, flagEnabled(LINK_PREVIEWS_FLAG) && !safetyQuiet && dataSaver.mayLoad('mediaPreview')); // census T404: off (the seed), a raised safety mode or data saver ⇒ no request and no preview (Q-LP6)
  const canSuggest = isAcceptedMember && !treatAsE2eeForEdit(conversationProjection)
    && !hideAiSuggestions && !safetyQuiet && dataSaver.mayLoad('ai')
    && !isDmBlocked && !checkingBlocks && !loadFailed;
  useEffect(() => { if (!canSuggest) setSuggestionMessageId(undefined); }, [canSuggest]);
  const sharedPlayback = useThreadSharePlayback(dataSaver.mayLoad('mediaPreview') && !safetyQuiet && !actionMsg && !showSafetySheet);
  const [showMediaPickerSheet, setShowMediaPickerSheet] = useState(false);

  function handleBlockPress() {
    if (!otherUserId || blockingUser) return;
    Alert.alert(
      'Block user?',
      'They won\'t be able to message you or see your profile. You can manage blocks in Settings → Blocked accounts.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Block',
          style: 'destructive',
          onPress: async () => {
            if (!telegraphHeader.isCurrent()) return;
            setBlockingUser(true);
            const blocked = await blockUser(otherUserId); if (!activeRoute.current) return; // a block that failed must not look like one
            setBlockingUser(false);
            if (blocked.ok) router.replace('/messages'); else Alert.alert('Could not block', blockFailedCopy(blocked.error));
          },
        },
      ],
    );
  }

  // Feature-flag gate: check if COMPASS_TELEGRAPH is enabled for this thread.
  // Chip is hidden until the check resolves (null → false → true).
  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    checkCompassTelegraphAvailable(id)
      .then((enabled) => { if (!cancelled) setCompassTelegraphEnabled(enabled); })
      .catch(() => { if (!cancelled) setCompassTelegraphEnabled(false); });
    return () => { cancelled = true; };
  }, [id]);

  // Circle membership — determines whether circle_status_card messages show
  // their full content or a privacy-safe placeholder.  Relevant for trip and
  // event threads; direct threads never contain circle cards.
  // Fail-closed: isCircleMember stays null (→ placeholder) until confirmed true.
  useEffect(() => {
    const ctxType = threadType === 'trip' ? 'trip' : threadType === 'event' ? 'event' : null;
    if (!ctxType || !contextId) return;
    // Reset immediately so stale membership from a prior context never bleeds through.
    setIsCircleMember(null);
    let cancelled = false;
    checkCircleMembership(ctxType, contextId)
      .then((member) => { if (!cancelled) setIsCircleMember(member); })
      .catch(() => { if (!cancelled) setIsCircleMember(false); });
    return () => { cancelled = true; };
  }, [threadType, contextId]);

  // Navigate to the Circle presence screen when a circle_status_card is tapped.
  // Circle threads → opens /circle (matching the "View Circle" quick action).
  // Trip/event threads where the viewer is a member → opens /circle-presence.
  // Trip/event threads where membership is unknown/false → informational Alert (fail-closed).
  // No-op when the thread has no Circle context (direct threads, etc.).
  const onCircleCardPress = useCallback(() => {
    const nav = resolveCircleCardNav(
      threadType,
      contextId,
      isCircleMember,
      (tripData as any)?.destinationCity ?? title ?? null,
    );
    if (nav.action === 'push-circle') {
      router.push('/circle' as any);
    } else if (nav.action === 'push-presence') {
      router.push({
        pathname: '/circle-presence',
        params: {
          contextType: nav.contextType,
          contextId: nav.contextId,
          contextLabel: nav.contextLabel,
        },
      } as any);
    } else if (nav.action === 'alert') {
      Alert.alert(nav.title, nav.message);
    }
    // 'loading' and 'noop': do nothing
  }, [threadType, contextId, isCircleMember, tripData, title]);

  function toggleHideAiSuggestions() {
    preferences.save('hideAiSuggestions', !hideAiSuggestions);
  }

  // Resolve display name once (for the planned-by label in meetup cards)
  useEffect(() => {
    supabase.auth.getUser().then(({ data }) => {
      const meta = data?.user?.user_metadata as Record<string, unknown> | undefined;
      const name = (meta?.full_name ?? meta?.name ?? data?.user?.email) as string | undefined;
      if (name) setPlannedByName(name);
    });
  }, []);

  // The DM partner's identity for the rich Direct header comes from the SERVER's projection
  // (GET /threads/:id/conversation-header → participant.identity), set below once that hook is
  // read. census-telegraph T295 §45c: this used to read `profiles` directly and draw `name`
  // whatever the person's show_real_name choice was — the rule every server projection applies.

  // §7.2 / §7.3 / §30A.15 — SEEN is marked with the newest message actually on screen, only while
  // this screen is focused and the app is in the foreground (POST /threads/:id/seen), and receipts
  // for the caller's own messages are read from the server and re-read the moment a read lands.
  // This replaced a direct `message_thread_members` read of the other party's last_read_at taken
  // once on open (never refreshed, and "Sent" whenever it failed) and a mount-time markThreadRead
  // (so a message that arrived while you watched stayed unread, and its sender saw "Sent").
  const readState = useThreadReadState({ threadId: id ?? null, messages, viewerId: userId, sessionRevision, visibleMessageIds: viewport.visibleMessageIds });
  // Faces for the reader chips. Decorative: a failed profile read draws no chips and never
  // changes what the receipt says.
  const readerAvatarUrl = useReaderAvatars(readState.readerFaces);



  // Seen is no longer stamped here on mount. A mount is not a read: the first page may not
  // have rendered, the app may be in the background, and nothing newer was ever marked after
  // it. useThreadReadState (above) marks the newest RENDERED message while the screen is
  // focused and the app is in the foreground, and again whenever a newer one appears.
  // (TELEGRAPH lane, 2026-10-03.)

  // Merge: per-thread override takes precedence over global langSettings
  const autoTranslate = preferences.autoTranslate ?? langSettings?.auto_translate_messages ?? true;
  const defaultShowOriginal = preferences.showOriginal ?? langSettings?.show_original_messages ?? false;
  const isGroupThread = threadType === 'trip' || threadType === 'circle' || threadType === 'group' || threadType === 'event';

  // Sender-side rate-limit: "Waiting for reply" = the current user has a
  // PENDING outgoing message request to this person. We check the server so
  // that normal friends/followers who simply haven't replied yet are never
  // blocked. The status clears automatically once the recipient accepts.
  const { pending: hasOutgoingRequest, requestId: outgoingRequestId, loading: refreshingRequest, reload: reloadOutgoingRequest, error: requestError, isCurrent: currentRequest } = useOutgoingRequestStatus(
    isDirect ? (otherUserId ?? null) : null,
  );
  const checkingRequest = isDirect && !!otherUserId && hasOutgoingRequest == null;
  const isWaitingForReply = isDirect && (checkingRequest || hasOutgoingRequest === true);

  const headerTitle = title && title.trim() ? title : threadType === 'group' ? 'Group chat' : 'Chat';

  // ── Calling (Phases 2–3) — Telegraph DM + Rent a Buddy entry points ────────
  // Buttons appear on eligible DMs and call-eligible RAB booking threads;
  // hiding them is UX — the server remains the authorization for every call.
  const callState = useCallState();
  const callActions = useCallActions();
  // RAB booking status drives entry-point gating (and Call back eligibility).
  const [rabBookingStatus, setRabBookingStatus] = useState<string | null>(null); const bookingTransitionKey = latestBookingTransitionKey(messages); // T320: the booking's own transition card (a cancellation included) arriving re-reads it
  const [rabStayConnected, setRabStayConnected] = useState<{ traveler: boolean; buddy: boolean }>({ traveler: false, buddy: false });
  useEffect(() => {
    if (threadType !== 'rent_buddy_booking' || !contextId) return;
    let alive = true;
    getBooking(contextId).then((res) => {
      if (alive && res.ok && res.data?.booking) {
        setRabBookingStatus(res.data.booking.status);
        setRabStayConnected({
          traveler: !!res.data.booking.stayConnectedTraveler,
          buddy: !!res.data.booking.stayConnectedBuddy,
        });
      }
    }).catch(() => {});
    return () => { alive = false; };
  }, [threadType, contextId, bookingTransitionKey]);
  const callContextType = threadCallContextType(threadType);
  const canShowCallButtons = !isDmBlocked && !checkingBlocks && !loadFailed && canShowThreadCallButtons({
    threadType, otherUserId, isWaitingForReply, rabBookingStatus,
    rabStayConnectedTraveler: rabStayConnected.traveler,
    rabStayConnectedBuddy: rabStayConnected.buddy,
  });

  // Permission sheets and leave confirmations can outlive this conversation.
  const callPrompt = useRef(0);
  useFocusEffect(useCallback(() => () => { callPrompt.current++; },
    [id, userId, otherUserId, callContextType, canShowCallButtons]));

  const startThreadCall = useCallback(async (requested: 'voice' | 'video') => {
    const owner = captureMessagingOwnerRequest();
    if (!id || !otherUserId || !owner || owner.ownerId !== userId || !canShowCallButtons || !telegraphHeader.isCurrent()) return;
    const prompt = ++callPrompt.current;
    const current = () => callPrompt.current === prompt && owner.isCurrent() && telegraphHeader.isCurrent();
    const start = async () => {
      if (!current()) return;
      const allowed = await ensureCallMediaPermissions(requested, current);
      if (!allowed || !current()) return;
      await callActions.startDirectCall({
        threadId: id, calleeId: otherUserId, contextType: callContextType, callType: allowed,
        peer: { id: otherUserId, name: dmProfile?.name ?? headerTitle, handle: dmProfile?.handle ?? null, avatarUrl: dmProfile?.avatarUrl ?? null },
      });
    };
    if (callState.phase === 'idle') return start();

    Alert.alert("You're already in a call.", 'What would you like to do?', [
      { text: 'Return to current call', onPress: () => { if (current()) callActions.setMinimized(false); } },
      {
        text: 'Leave and join new call', style: 'destructive',
        onPress: async () => {
          if (!current()) return;
          await callActions.hangUp();
          await start();
        },
      },
      { text: 'Cancel', style: 'cancel' },
    ]);
  }, [id, userId, otherUserId, callState.phase, callActions, callContextType, canShowCallButtons,
    dmProfile?.name, dmProfile?.handle, dmProfile?.avatarUrl, headerTitle, telegraphHeader.isCurrent]);

  // Build list items with day separators interspersed. Consecutive messages
  // from the same sender (within the same day) are visually grouped:
  // groupStart shows the sender label, groupEnd shows the timestamp/tail.
  type ListItem =
    | { _t: 'msg'; data: Message; groupStart: boolean; groupEnd: boolean }
    | { _t: 'day'; label: string; key: string };

  const listItems = useMemo<ListItem[]>(() => {
    const items: ListItem[] = []; const stream = layeredIds.size > 0 ? messages.filter((x) => !layeredIds.has(x.id)) : messages; // §2.3: what the layers draw leaves the stream
    let lastDay = '';
    for (let i = 0; i < stream.length; i++) {
      const m = stream[i];
      const day = localDateKey(m.createdAt);
      const dayBreak = day !== lastDay;
      if (dayBreak) {
        lastDay = day;
        items.push({ _t: 'day', label: formatDayLabel(day), key: `day-${day}` });
      }
      const prev = stream[i - 1];
      const next = stream[i + 1];
      const sameSenderPrev = !dayBreak && prev && prev.senderId === m.senderId && prev.msgType === m.msgType && m.msgType === 'text';
      const sameSenderNext = next && next.senderId === m.senderId && next.createdAt.slice(0, 10) === day && next.msgType === m.msgType && m.msgType === 'text';
      items.push({ _t: 'msg', data: m, groupStart: !sameSenderPrev, groupEnd: !sameSenderNext });
    }
    return items;
  }, [messages, layeredIds]);

  // Scroll-to-bottom FAB — shown when the user has scrolled away from newest
  // Search indexes messages, while this list also includes day separators
  // and omits rows owned by a different layer. Re-find the ID on a retry.
  const currentRows = useRef(listItems);
  currentRows.current = listItems;
  const unavailable = () => Alert.alert('Message unavailable', 'This message is not in the loaded conversation.');
  const layeredNow = useRef(layeredIds); layeredNow.current = layeredIds; const inTheStrip = (messageId: string) => layeredNow.current.has(messageId); // drawn above the list, not in it
  const jump = useMessageJump(listRef, (messageId) => currentRows.current.findIndex(row => row._t === 'msg' &&
    row.data.threadId === id && row.data.id === messageId && !row.data.deleted), viewport, (messageId) => { way.current = null; if (inTheStrip(messageId)) viewport.jumpToLatest(); else unavailable(); }, inTheStrip); useFocusEffect(useCallback(() => jump.stop, [jump.stop]));
  // The one way the screen may take the reader: to a message they opened, or back to where they were. It belongs to the screen and outlives
  // any list. Only what the reader does on their own ends it (`goesOn`, `writes`), and at once; that the list goes to its end by itself does not.
  // `link`: what becomes of it is told, else it is silent. `anew`: the list was built anew since.
  const way = useRef<{ id: string; link: boolean; anew: boolean } | null>(null), stood = useRef(NOT_DRAWN); // `stood`: where the list stands as long as the reader leaves it alone
  const drawn = useRef(false); // false from when the list goes away until the next one has been taken to the message of the way or, without a way, to its end
  const onScreen = useRef<string[]>([]); // the messages in front of the reader, from the top; one taller than the screen counts too
  const [watched] = useState(() => [ // a list keeps the first ones it is given; both callbacks in it stay the same ones too
    { viewabilityConfig: SHARED_MEDIA_VIEWABILITY, onViewableItemsChanged: (info: Seen) => { sharedPlayback.onViewableItemsChanged(info); viewport.onViewableItemsChanged(info); } },
    { viewabilityConfig: { viewAreaCoveragePercentThreshold: 30 }, onViewableItemsChanged: ({ viewableItems }: Seen) => { onScreen.current = viewableItems.flatMap(({ item }) => item._t === 'msg' ? [item.data.id as string] : []); } },
  ]);
  const turn = useRef(0); // goes up each time the reader chooses where to be: a message they open, or by moving the list
  const opened = useRef<string | null>(null); // the last `target` that was made the way: each is looked for once
  useEffect(() => () => { way.current = null; opened.current = null; turn.current++; }, [id]);
  const [looking, setLooking] = useState(false);
  const [lookAgain, setLookAgain] = useState(0);
  const linked = typeof params.messageId === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(params.messageId) ? params.messageId : null;
  // Chosen in this conversation (the drawer, Ask): it counts until another link or conversation is opened.
  const [chosen, setChosen] = useState<{ messageId: string; thread: string | undefined; linked: string | null } | null>(null);
  const target = chosen && chosen.thread === id && chosen.linked === linked ? chosen.messageId : linked;
  const goTo = (messageId: string, link: boolean) => { if (link) turn.current++; way.current = { id: messageId, link, anew: !drawn.current }; };
  /** Once the sheet it was chosen in is away: iOS drops a notice shown while one is closing. */
  const openDrawerMessage = (messageId: string) => {
    const shown = currentRows.current.some(row => row._t === 'msg' && row.data.id === messageId);
    opened.current = messageId; goTo(messageId, true);
    if (shown && fetched) way.current = null; // there already, for good
    setChosen({ messageId, thread: id, linked });
    setLookAgain(n => n + 1); // ends a search that is still running
    if (shown) jump.open(messageId);
  };
  const over = () => { way.current = null; setLooking(false); jump.stop(); };
  /** The reader moves the list, or asks for the newest message. */
  const goesOn = () => { turn.current++; over(); viewport.release(); };
  /** Asked for when Send is pressed. What it gives shows the end of the conversation, when called at once and again when the message is sent, however late: who has chosen another place in between stays there. */
  const writes = () => { const pressed = turn.current; return () => { if (turn.current === pressed) { over(); viewport.jumpToLatest(); } }; };
  const sheetSent = writes(); // for the sheets that send: while one is open nobody moves the list under it, and it calls what it was given when Send was pressed
  /** A scroll bar, a key or a screen reader moves the list, and nothing but the scroll tells of it. `followed`: the list kept its end by itself until now. */
  const scrolled = (e: NativeScrollEvent, followed: boolean) => {
    const now = standOf(e), itself = jump.moving() || (followed && viewport.follows()); // to a message, or to its end
    const at = itself ? now : followed ? null : leftAlone(stood.current, now);
    stood.current = at ?? now;
    if (!at) goesOn();
  };
  /** The list goes away. A way that is still open stays; else a list that keeps its end by itself goes there again, and any other is to come back to where the reader is. */
  const keepPlace = (gone?: string) => {
    const was = way.current, going = jump.stop() ?? was?.id, rows = onScreen.current.filter(rowId => rowId !== gone);
    if (was && was.id !== gone) return;
    const places = going || !viewport.follows() ? [going, rows[rows.length >> 1], rowBefore(currentRows.current, gone)] : [];
    const back = places.find(rowId => rowId && rowId !== gone);
    way.current = null; if (back) goTo(back, false);
  };
  readAgain.current = (gone?: string) => { keepPlace(gone); void readThread(); };
  useEffect(() => { // no list on screen, whoever had the conversation read again, and also while another screen lies over this one
    if (!id || !(loading || error)) return;
    if (currentRows.current.length) keepPlace();
    else { jump.stop(); viewport.jumpToLatest(); if (!way.current?.link) way.current = null; } // refused, or not read yet: it opens at its end, or at the link
    drawn.current = false; stood.current = NOT_DRAWN;
    if (way.current) way.current.anew = true;
  }, [id, loading, error]);
  useFocusEffect(useCallback(() => {
    if (target && opened.current !== target) { opened.current = target; goTo(target, true); } // a new link goes before the way back
    else if (way.current?.link && way.current.id !== target) way.current = null; // nobody asks for it any more, as after a change of account
    if (!id || loading || error) return;
    const to = way.current, built = !drawn.current; drawn.current = true;
    if (!to) { if (built) viewport.startAtTheEnd(); return; }
    if (currentRows.current.some(row => row._t === 'msg' && row.data.id === to.id && !row.data.deleted)) {
      if (fetched) way.current = null; // the stored copy holds it only until the server has answered, which can take away rows above it
      if (fetched || jump.going() !== to.id) jump.open(to.id, true);
      return;
    }
    if (!fetched) return; // the stored copy is only the end of the conversation: wait for the server
    const again = (title: string, text: string, stay: string, go: string) => Alert.alert(title, text, [
      { text: stay, style: 'cancel' },
      { text: go, onPress: () => {
        if (!activeRoute.current || opened.current !== to.id) return;
        goTo(to.id, true);
        setLookAgain(n => n + 1);
      } },
    ]);
    let here = true; if (to.link) setLooking(true);
    jump.stop(); // one begun in the copy would call the message missing
    const wanted = () => way.current === to;
    const arrive = (result: MessageSeek) => {
      if (!here) return; // still wanted on returning to this screen
      const still = wanted(), left = result === 'left'; setLooking(false);
      if (still && left && to.link) { setLookAgain(n => n + 1); return; } // what this person may read has changed: looked for in that, after a refusal once they are let in
      if (still) { way.current = null; if (result === 'found') jump.open(to.id, true); else if (to.anew) viewport.jumpToLatest(); }
      if (!to.link || left || result === 'found') return;
      if (result === 'further') again('Not found yet', 'This message may be further back in the conversation.', 'Stop', 'Keep looking');
      else if (result === 'failed') again('Message not opened', 'We could not look for this message. Check your connection and try again.', 'Not now', 'Try again');
      else unavailable();
    };
    // Who has gone on from a link is still told when it is not to be had; a silent way back just ends.
    void seekMessage(to.id, () => here && activeRoute.current && (to.link || wanted()), wanted).then(arrive, () => arrive('failed'));
    return () => { here = false; setLooking(false); };
  }, [target, id, loading, error, fetched, lookAgain, seekMessage, jump.open, jump.stop, jump.going, viewport.jumpToLatest, viewport.startAtTheEnd]));
  const showJumpFab = viewport.away || viewport.newMessageCount > 0;
  // Telegraph §11.2 row 4: "User scrolls down → Rail collapses/sticks
  // minimally; messages get priority."
  const [railCollapsed, setRailCollapsed] = useState(false);
  // Telegraph §6.4: the content drawer. Its entry point used to be dead code.
  const [showContentDrawer, setShowContentDrawer] = useState(false); const [editingMsg, setEditingMsg] = useState<Message | null>(null); const [historyMsg, setHistoryMsg] = useState<Message | null>(null); const [showAsk, setShowAsk] = useState(false); // WP-08
  /**
   * Telegraph §10.3 — the end-of-night recap. `useThreadRecap` performs the
   * READ; the affordance below appears only when the server found a COMPLETED
   * plan, so a thread with no confirmed session never gets offered a recap of
   * a night that did not happen.
   */
  const [showRecap, setShowRecap] = useState(false);
  const threadRecap = useThreadRecap(id ?? null);
  // Telegraph §6.1: the composer's + menu, and the two typed-compose sheets.
  const [showPlusMenu, setShowPlusMenu] = useState(false);
  const [showGifPicker,setShowGifPicker]=useState(false);
  const [typedCompose, setTypedCompose] = useState<TypedComposeKind | null>(null); const [locationDraft, setLocationDraft] = useState<TelegraphLocationDraft | null>(null); const [showVoiceRecorder, setShowVoiceRecorder] = useState(false); // §6.2 VOICE — the sheet the + menu's Voice entry opens. Shares a line because census-telegraph cites every line below it.

  // Send button springs in/out with input content
  const hasInput = input.trim().length > 0 || mediaPicker.media !== null; const encryptionCheck = useEncryptionCheck(conversationProjection.recheck, [id, input, mediaPicker.media, replyingTo], () => activeRoute.current); const sendBusy = sending || mediaSend.sending || encryptionCheck.checking;
  const sendAnim = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    Animated.spring(sendAnim, {
      toValue: hasInput ? 1 : 0,
      useNativeDriver: true,
      friction: 6,
      tension: 120,
    }).start();
  }, [hasInput, sendAnim]);


  // ── §7.3 / §30A.15: the helpers the list and the long-press sheet consume ──────────────────
  //
  // Each is a thin view of `readState` (useThreadReadState, declared with the other thread
  // reads above). Until 2026-10-03 they derived receipts here from two copies of
  // `last_read_at` that this screen read itself — the other party's for a direct chat, every
  // member's for a group — each read ONCE, when the thread opened. Three things followed, and
  // all three were visible to anyone testing two phones side by side:
  //
  //   • a message read while its sender watched said "Sent" until the sender left the thread
  //     and came back, although the server publishes `read.updated` the moment a read lands;
  //   • a read that FAILED left the copy empty, and every message said "Sent" — a claim that
  //     nobody had read it, which nobody had measured;
  //   • the copy bypassed the server's own receipts route, which applies the §14.3 window and
  //     reports only who read the CALLER's messages.
  //
  // What is shown now comes from `GET /threads/:id/receipts`, re-read when the server says a
  // read happened, with a failed read kept DISTINCT ("read status unavailable"). A SEEN
  // receipt survives a later failed read, because the read marker only ever moves forward;
  // a SENT one does not, because it may already be out of date.
  //
  // DELIVERED — the history, kept because it is why the word is rationed. This screen once
  // FABRICATED it. The group branch was `ageSecs > 3 ? 'delivered' : 'sent'` — a double tick
  // shown because three seconds had elapsed — and the direct branch returned 'delivered'
  // whenever the other party's last_read_at was older than the message. Nothing on this
  // deployment stores a delivery signal: there is no per-device acknowledgement and no
  // `lastDeliveredSequence` column, which is why `services/telegraph/unsend.ts` returns
  // `delivered: null` with a reason instead of a boolean. A tick that says "Delivered" on a
  // timer is a claim about the recipient's device that nobody measured, so it was removed.
  // It returns ONLY as an observation: the realtime bus sends the SENDER `message.delivered`
  // when a recipient's open connection took the event (census §28, T178). It is shown for
  // messages whose receipt this device saw arrive, and for nothing else — it is not stored,
  // so a message sent before this screen opened carries Sent or Seen and never Delivered.
  //
  // DIRECT vs GROUP. A direct chat says "Seen"; a group says "Seen by N" when more than one
  // person could read it — §7.3's two shapes, decided in `ownMessageStatusLabel`. A message
  // whose receipt has not been read yet shows NOTHING rather than "Sent", because "Sent"
  // under a message somebody has already read is exactly the claim this replaced.

  /** The status line under one of the caller's own messages; null for anyone else's. */
  const receiptForMsg = useCallback(
    (msg: Message): OwnMessageStatus | null => readState.statusFor(msg),
    [readState],
  );

  /**
   * The receipt for the long-press sheet, which offers Unsend only while nobody has seen the
   * message (canOfferUnsend). Null when it is not known — never a guessed SENT: a guessed SENT
   * would offer Unsend on a message that may already have been read. The server would refuse
   * it, but the sheet would have promised something it could not do.
   */
  const receiptForLongPress = useCallback(
    (msg: Message): MessageReceipt | null => readState.receiptFor(msg),
    [readState],
  );

  /**
   * Reader chips: up to three faces of members who have read past this message — groups
   * only, because a direct chat's "Seen" already names its one reader. Faces resolve through
   * useReaderAvatars; a member with no face is simply not drawn, and the count in the status
   * line still says how many read it.
   */
  const readerAvatarsForMsg = useCallback((msg: Message): string[] => {
    if (isDirect) return [];
    return readState
      .readersFor(msg)
      .slice(0, 3)
      .map((uid) => readerAvatarUrl(uid))
      .filter((u): u is string => !!u);
  }, [isDirect, readState, readerAvatarUrl]);

  // What this block deliberately no longer does:
  //   • read `message_thread_members` from the client. Three of the six §24 client bypass
  //     reads the observability ratchet counted (TELEGRAPH_OBSERVABILITY_BASELINE.json) were
  //     these receipt copies — this screen's two and the trip chat's one — and they are gone;
  //   • invent a receipt for a message the receipts route did not answer for. The route
  //     answers for the newest 100 of the caller's messages; older ones carry no status line;
  //   • count the caller's own read as a reader. The server's receipts never include the
  //     sender, and `read.updated` is published to everyone EXCEPT the person who read;
  //   • stamp "seen" on mount. See the note where markThreadRead used to be called.
  //
  // How the pieces are verified: src/features/telegraph/__tests__/useThreadReadState
  // .component.test.ts drives the hook through focus, background, a read event, a delivery
  // receipt and a failed receipts read, and readState.component.test.ts pins the statuses and
  // their words. This screen cannot be mounted under jest-expo (see
  // unsupportedPayload.component.test.tsx), so its wiring is held by those tests and by the
  // telegraph-slos ratchet, which goes red if a raw `message_thread_members` read returns.
  // The two routes the hook calls are pinned server-side by
  // artifacts/api-server/src/test/telegraphLifecycle.test.ts.
  //
  // The seen marker, for completeness: POST /threads/:id/seen names a MESSAGE, the server
  // refuses one outside the caller's §14.3 window or already deleted, and the marker never
  // moves backwards — so a stale screen cannot un-read anything, and a fresh one cannot read
  // ahead of what it was shown. A successful mark asks every mounted unread badge to re-read
  // its counts (broadcastUnreadCounts) instead of waiting for its next 15-second tick.
  //
  // (TELEGRAPH lane, 2026-10-03. This block keeps its line count so the lines
  // census-telegraph.md and census-input-intelligence.md cite below it stay where they are.)

  // Handle delete for me from the action sheet
  const handleDeleteForMe = useCallback(async (msgId: string) => {
    const deleted = await deleteMessage(msgId); if (!deleted.ok) Alert.alert('Not deleted', errorCopy(deleted.message, 'That message could not be deleted. Everyone in this conversation can still see it.', UNCONFIRMED_CHANGE)); // a refused delete used to close the sheet in silence, as if it had worked
    readAgain.current(deleted.ok ? msgId : undefined);
  }, []);

  async function handleSend() {
    const text = input.trim(), wrote = writes(); if (!text && mediaPicker.media === null) return;
    const encrypted = chatEncrypted ?? await encryptionCheck.check(); // while it is not known, the server is asked once more
    if (encrypted === null) {
      return; // said by the check; the words stay in the field
    }
    if (mediaPicker.media !== null && encrypted) {
      Alert.alert('Media unavailable in encrypted chats', 'This message was not uploaded. You can send encrypted text in this conversation.');
      return;
    }

    // ── Media send path ───────────────────────────────────────────────────
    if (mediaPicker.media !== null && id) {
      wrote(); notifyTyping(false);
      setSendFailed(false);
      // One chosen file is one message, however often Send is pressed: every try
      // carries the same id, and the server answers a repetition with the first
      // message (useChosenMediaSend). A lost answer, a time-out or a broken server
      // says nothing about whether the file arrived. That is what the person is
      // told, and the chat is read again so that they can look.
      //
      // The "Failed to send" banner names the last TEXT, so it is not for a file:
      // it stayed over the field and spoke about words that had long arrived.
      //
      const res = await mediaSend.send(id, text, { name: title?.trim(), open: () => activeRoute.current });
      if (!res) {
        // Cancelled or on its way already, or the upload failed: mediaPicker
        // shows that itself, and the file stays in the field.
        return;
      }
      reportThreadSend(id, res.ok); if (res.ok) { // §45 G320: a held New Telegraph pick, reported on its send (no-op without consent)
        if (res.removed) showAlert(res.removed.title, res.removed.message); else mediaPicker.clearMedia(); // only the file that was sent; another one stays, with its words
        if (text && !res.removed) setInput((now) => (now.trim() === text ? '' : now));
        wrote();
        reload();
      } else {
        tellNotSent(res.why, id); void reload();
      }
      return;
    }

    // ── Text send path ────────────────────────────────────────────────────
    if (!text || sending) return; wrote();
    notifyTyping(false);
    setInput('');
    setLastSentMessage(text);
    setSendFailed(false);
    const currentReply = replyingTo;
    setReplyingTo(null);
    const res = await send(text, { isE2ee: encrypted, ...(currentReply ? {
      replyToId: currentReply.id,
      replyToBody: actionPreview(currentReply) ?? currentReply.displayBody ?? currentReply.body ?? null,
      replyToSenderName: senderText(currentReply),
    } : {}) });
    if (res?.ok && res.data?.threadId === id && res.data.senderId === userId && !res.data.deleted
      && activeRoute.current && canSuggest && telegraphHeader.isCurrent()) {
      setSuggestionMessageId(res.data.id);
    }
    setLastSent(res); if (!res?.ok) setSendFailed(true); reportThreadSend(id, !!res?.ok); // §45 G320: a held New Telegraph pick, reported on its send (no-op without consent)
    wrote();
  }

  const handleAddToPlan = useCallback(
    (suggestion: TelegraphSuggestion, intent: PortavaTripIntent) => new Promise<string | null>(resolve => {
      if (!intent.isCurrent()) { resolve(null); return; }
      let closed = false;
      const cancel = () => finish(null);
      const finish = (tripId: string | null) => {
        if (closed) return;
        closed = true;
        clearTimeout(expiry);
        intent.signal.removeEventListener('abort', cancel);
        setAddToPlanSuggestion(previous => previous?.intent === intent ? null : previous);
        resolve(intent.isCurrent() ? tripId : null);
      };
      const expiry = setTimeout(cancel, Math.max(0, Date.parse(suggestion.expires_at) - Date.now()));
      intent.signal.addEventListener('abort', cancel, {once:true});
      setAddToPlanSuggestion({suggestion, intent, finish});
    }),
    [],
  );

  const handleCreateMeetup = useCallback((prefill: MeetupPrefill) => {
    setMeetupSheetCtx({
      tripId: prefill.tripId ?? undefined,
      initialTitle: prefill.title,
      initialLocation: prefill.location,
    });
  }, []);

  const [showConversationContext, setShowConversationContext] = useState(false);
  const openSharedContextItem = useOpenSharedObject(id);
  const handlePlanMeetupButton = useCallback(() => {
    setMeetupSheetCtx({
      tripId: threadType === 'trip' ? contextId : undefined,
      circleOwnerId: threadType === 'circle' ? contextId : undefined,
    });
  }, [threadType, contextId]);

  const handleViewPlace = useCallback((suggestion: TelegraphSuggestion) => {
    // Suggestions carry no place id, so show the detail and offer a real
    // next step into Discovery instead of a dead-end OK.
    Alert.alert(
      suggestion.title,
      suggestion.reason + (suggestion.location_context ? `\n\n📍 ${suggestion.location_context}` : ''),
      [
        { text: 'Explore in Discovery', onPress: () => router.push('/(tabs)/discovery' as any) },
        { text: 'OK', style: 'cancel' },
      ],
    );
  }, []);

  // Shared back + title header (used in loading/error states too). Called, not used
  // as an element: a component made in here is a new one on every update of the
  // page, and a touch on one of its buttons at that moment is lost.
  function threadHeader(compact = false) {
    const displayName = isDirect
      ? (dmProfile?.name ?? headerTitle)
      : headerTitle;
    // Telegraph §2.2 — "user/crew name · availability · safe presence".
    //
    // This line used to read `dmProfile?.city ? `${city} · Active recently` :
    // 'Active recently'`. "Active recently" was a constant: it appeared for a
    // person last seen a year ago exactly as for one typing at that moment, and
    // nothing anywhere measured it. §4's hard rule is that AVAILABLE, ONLINE,
    // NEARBY and SHARING LOCATION are separate states that must never be
    // collapsed — asserting one of them for free is the cheapest way to break
    // it. The presence claim is now the server's two consent-gated axes, and says
    // nothing when they say nothing. The city went with the raw profiles read
    // (census-telegraph T295 §45c): no server identity projection carries it.
    const directSubtitle = isDmBlocked ? null : headerSubtitle(telegraphHeader.other, []);
    const subtitle = threadType === 'trip'
      ? (memberCount !== null ? `${memberCount} members` : 'Trip Chat')
      : threadType === 'circle'
        ? (memberCount !== null ? `${memberCount} members` : 'Trusted Circle')
        : directSubtitle;

    return (
      <View style={[styles.header, { paddingTop: insets.top + 8 }]}>
        <Pressable style={styles.backBtn} onPress={() => returnToPreviousScreen('/(tabs)/messages')} accessibilityRole="button" accessibilityLabel="Back" hitSlop={8}>
          <ArrowLeft size={20} color={palette.recvText} />
        </Pressable>

        {/* Direct: small avatar — tappable to open the other person's profile */}
        {isDirect && (
          <Pressable accessibilityRole="button"
            style={styles.dmAvatarWrap}
            onPress={() => {
              if (!dmProfile?.handle || isDmBlocked) return;
              router.push(`/u/${dmProfile.handle}` as any);
            }}
            disabled={!dmProfile?.handle || isDmBlocked}
            hitSlop={4}
          >
            <Avatar uri={dmProfile?.avatarUrl} name={displayName} size={36} />
          </Pressable>
        )}

        {/* Trip / Circle: coloured badge */}
        {threadType === 'trip' && (
          <View style={styles.headerIconBadge}>
            <Globe size={14} color={palette.operationalOn} />
          </View>
        )}
        {threadType === 'circle' && (
          <View style={[styles.headerIconBadge, { backgroundColor: palette.recvText }]}>
            <Users size={14} color={palette.surface} />
          </View>
        )}

        <Pressable accessibilityRole={isDirect && dmProfile?.handle && !isDmBlocked ? "button" : "header"} accessibilityLabel={displayName || "Conversation"} accessibilityValue={spokenValue(!compact && subtitle)}
          style={styles.headerMeta}
          onPress={isDirect && dmProfile?.handle && !isDmBlocked ? () => router.push(`/u/${dmProfile!.handle}` as any) : undefined}
          disabled={!isDirect || !dmProfile?.handle || isDmBlocked}
        >
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
            <Text style={styles.headerName} numberOfLines={1}>{displayName}</Text>
            {isDirect && dmProfile?.name && (
              <CheckCircle size={13} color={palette.operational} />
            )}
            {/* E-2: lock badge.
                Suppressed entirely while E2EE_CLAIM_UI_ENABLED is false — the
                padlock and its "End-to-end encrypted" label ARE the claim, and
                the app must not assert verified E2EE until FFI bar 2 is proven
                AND the client attachment-control gap is closed. See
                lib/e2ee/verificationGate.ts for both conditions.

                This is not about finding 14: that server-side plaintext-media
                bypass is fixed (9b1f49bdc) and its status stands.

                When the claim gate is reopened, the badge is still
                non-interactive until E2EE_VERIFICATION_UI_ENABLED — tapping
                through to a safety number the FFI has never produced would
                invite exactly the trust the previous (theatre) implementation
                invited. */}
            {E2EE_CLAIM_UI_ENABLED && isE2ee && (
              E2EE_VERIFICATION_UI_ENABLED ? (
                <Pressable accessibilityRole="button"
                  hitSlop={8}
                  accessibilityLabel="End-to-end encrypted. Tap to verify safety number."
                  onPress={() => {
                    router.push({
                      pathname: '/safety-number',
                      params: { peerName: displayName, threadId: String(id ?? '') },
                    });
                  }}
                >
                  <Lock size={13} color={palette.operational} />
                </Pressable>
              ) : (
                <Lock size={13} color={palette.operational} accessibilityLabel="End-to-end encrypted" />
              )
            )}
          </View>
          <View style={styles.headerTagRow}>
            {compact ? (
              <>
                <Zap size={9} color={palette.operational} fill={palette.operational} />
                <Text style={styles.headerTag}>Telegraph</Text>
              </>
            ) : (
              subtitle ? (
                <Text style={styles.headerTag} numberOfLines={1} testID="telegraph-header-subtitle">
                  {subtitle}
                </Text>
              ) : null
            )}
          </View>
        </Pressable>

        {/* Right-side action icons */}
        {!compact && (
          <View style={styles.headerActions}>
            {/* Telegraph §6.4 content drawer + object-aware search. This
                entry point was dead code — a Pressable behind a literal
                `false` whose onPress was an Alert saying "coming soon" —
                until the drawer route and this sheet existed. */}
            {/* Telegraph §10.3 — only when a plan in this thread actually
                finished. `threadRecap.available` is the server's answer, not a
                guess from the clock. */}
            {threadRecap.available ? (
              <Pressable
                hitSlop={8}
                style={styles.headerIconBtn}
                accessibilityRole="button"
                accessibilityLabel="Look back on this night"
                testID="telegraph-open-recap"
                onPress={() => setShowRecap(true)}
              >
                <Sparkles size={18} color={palette.mute} />
              </Pressable>
            ) : null}
            <Pressable
              hitSlop={8}
              style={styles.headerIconBtn}
              accessibilityRole="button"
              accessibilityLabel="Shared content and search"
              testID="telegraph-open-content-drawer"
              onPress={() => setShowContentDrawer(true)}
            >
              <Info size={18} color={palette.mute} />
            </Pressable>
            {canShowCallButtons && (
              <>
                <Pressable
                  hitSlop={8}
                  style={styles.headerIconBtn}
                  accessibilityRole="button"
                  accessibilityLabel="Start voice call"
                  onPress={() => { void startThreadCall('voice'); }}
                >
                  <Phone size={18} color={palette.operational} />
                </Pressable>
                <Pressable
                  hitSlop={8}
                  style={styles.headerIconBtn}
                  accessibilityRole="button"
                  accessibilityLabel="Start video call"
                  onPress={() => { void startThreadCall('video'); }}
                >
                  <Video size={18} color={palette.operational} />
                </Pressable>
              </>
            )}
            <Pressable hitSlop={8} style={styles.headerIconBtn} onPress={() => setShowTranslationSheet(true)} accessibilityRole="button" accessibilityLabel="Translation settings">
              <Languages size={18} color={autoTranslate ? palette.operational : palette.mute} />
            </Pressable>
            <Pressable
              hitSlop={8}
              style={styles.headerIconBtn}
              accessibilityRole="button" accessibilityLabel={threadIsMuted ? 'Unmute thread' : 'Mute thread'}
              accessibilityHint="Long press for notification options"
              onLongPress={() => setShowNotificationSheet(true)}
              onPress={async () => {
                const next = !threadIsMuted;
                const r = await muteThread(id ?? '', next); // the icon shows what the server holds, not what was asked
                if (r.ok) setThreadIsMuted(next); else Alert.alert(next ? 'Could not mute' : 'Could not unmute', errorCopy(r.message, 'Nothing was changed. Please try again.', UNCONFIRMED_CHANGE));
              }}
            >
              <VolumeX size={18} color={threadIsMuted ? palette.operational : palette.mute} />
            </Pressable>
            <Pressable accessibilityRole="button" accessibilityLabel="Conversation safety and settings" style={styles.headerIconBtn} onPress={() => setShowSafetySheet(true)} hitSlop={8}>
              <MoreVertical size={18} color={palette.mute} />
            </Pressable>
          </View>
        )}
      </View>
    );
  }

  // Quick-action bar shown below the header for trip / circle / event threads
  function quickActionBar() {
    if (threadType === 'trip' && contextId) {
      return (
        <View style={styles.quickBar}>
          <Pressable accessibilityRole="button" style={styles.quickBtn} onPress={() => router.push(`/trip/${contextId}` as any)}>
            <Globe size={12} color={palette.operational} />
            <Text style={styles.quickBtnText}>View Trip</Text>
          </Pressable>
          <Pressable accessibilityRole="button" style={styles.quickBtn} onPress={handlePlanMeetupButton}>
            <CalendarClock size={12} color={palette.operational} />
            <Text style={styles.quickBtnText}>Add Plan</Text>
          </Pressable>
        </View>
      );
    }
    if (threadType === 'circle' && contextId) {
      return (
        <View style={styles.quickBar}>
          {/* /circle/<id> is not a route — the circle screen is /circle (beta-audit fix) */}
          <Pressable accessibilityRole="button" style={styles.quickBtn} onPress={() => router.push('/circle' as any)}>
            <Users size={12} color={palette.operational} />
            <Text style={styles.quickBtnText}>View Circle</Text>
          </Pressable>
          {/* Share Discovery hidden until the picker flow is built (beta-audit) */}
        </View>
      );
    } if (threadType === 'event' && contextId) return <View style={styles.quickBar}><Pressable accessibilityRole="button" style={styles.quickBtn} onPress={() => router.push(`/event/${contextId}` as any)}><CalendarClock size={12} color={palette.operational} /><Text style={styles.quickBtnText}>View Event</Text></Pressable></View>;
    return null;
  }

  if (loading) {
    return (
      <View style={{ flex: 1, backgroundColor: palette.surface }}>
        {threadHeader(true)}
        <View style={styles.center}><ActivityIndicator color={palette.operational} /></View>
      </View>
    );
  }

  if (error) {
    return (
      <View style={{ flex: 1, backgroundColor: palette.surface }}>
        {threadHeader(true)}
        <View style={styles.center}>
          <Text style={styles.errText}>{error}</Text>
          <Pressable
            style={{
              marginTop: space.md, paddingHorizontal: space.xl, paddingVertical: space.sm,
              borderRadius: radius.pill, borderWidth: 1, borderColor: palette.operational,
            }}
            onPress={reload}
            accessibilityRole="button"
            accessibilityLabel="Retry loading messages"
          >
            <Text style={{ ...t.bodyStrong, color: palette.operational }}>Try again</Text>
          </Pressable>
        </View>
      </View>
    );
  }

  return (
    <KeyboardSafeScrollView style={styles.screen}>
      {threadHeader()}
      {!telegraphHeader.loading && !threadType && (
        <Pressable accessibilityRole="button" accessibilityLabel="Retry conversation details"
          onPress={telegraphHeader.retry} style={styles.waitingBanner}>
          <Text style={styles.waitingBannerText}>Conversation details unavailable. Tap to retry.</Text>
        </Pressable>
      )}
      {threadType === 'rent_buddy_booking' && contextId && (
        <RentABuddyThreadHeader key={bookingTransitionKey ?? 'booking'}
          bookingId={contextId}
          autoTranslate={autoTranslate}
          onTranslateToggle={v => preferences.save('autoTranslate', v)}
        />
      )}
      {!keyboardOpen && quickActionBar()}

      {/* Telegraph §2.2 / §3: the Shared Context Rail sits between the header
          and the message stream. It renders nothing when there is no mutual
          canonical state, and nothing when the read failed. */}
      {id ? <SafetyModeBar threadId={id} refreshKey={messages[messages.length - 1]?.id ?? null} onCall={canShowCallButtons ? () => { void startThreadCall('voice'); } : undefined} onBlockOrReport={() => setShowSafetySheet(true)} onLocationScope={() => setTypedCompose('LOCATION_SCOPE')} onModeChange={(s) => setSafetyQuiet(s.deprioritizeEntertainment)} senderLabel={(uid) => senderLabelFor(messages, uid, userId ?? null)} onUnconfirmed={() => void reload()} /> : null}{id ? <SharedContextRail threadId={id} hidden={keyboardOpen} key={bookingTransitionKey ?? 'rail'} scrolled={railCollapsed} onOpenObject={item => void openSharedContextItem(item)} onSeeAll={() => setShowConversationContext(true)} /> : null}<TelegraphConnectionBanner />{/* §30A.15: says when messages cannot arrive; nothing while fine */}
      {id ? <ConversationContext threadId={id} expanded={showConversationContext} onExpanded={setShowConversationContext} onOpenObject={item => void openSharedContextItem(item)} actions={{
        CREATE_PLAN: { label: 'Plan a meetup', run: handlePlanMeetupButton },
        ADD_TO_TRIP: { label: 'Plan a trip meetup', run: handlePlanMeetupButton },
        MEET_HERE: { label: 'Choose a meeting point', run: () => setTypedCompose('LOCATION') },
        SHARE_LOCATION: { label: 'Share a timed location', run: () => setTypedCompose('LOCATION_SCOPE') },
        SHARE_AVAILABILITY: { label: 'Manage availability', run: () => router.push('/messages/nearby' as never) },
        SHARE_PLACE: { label: 'Find a place to share', run: () => router.push('/(tabs)/discovery' as never) },
      }} /> : null}

      {/* Telegraph §2.2's optional coordination panel / §9's coordination
          mode. Renders only while the thread is actually coordinating, or
          while a decision or commitment is unresolved. */}
      {id ? <CoordinationPanel writing={keyboardOpen && composing} threadId={id} viewerId={userId ?? null} onOpenRecap={threadRecap.available ? () => setShowRecap(true) : undefined} onShareLocation={() => setTypedCompose('LOCATION_SCOPE')} refreshKey={messages[messages.length - 1]?.id ?? null} onDrawnIdsChange={setPanelDrawnIds} mayPostNotice={draftMayLeavePhone(conversationProjection)} onUnconfirmed={() => void reload()} /> : null}{id ? <SemanticLayersStrip threadId={id} viewerId={userId ?? null} messages={messages} refreshKey={messages[messages.length - 1]?.id ?? null} dataSaver={!dataSaver.mayLoad('mediaPreview')} onLayeredIdsChange={setLayeredIds} onChanged={() => void reload()} panelDrawnIds={panelDrawnIds} /> : null}

      <ThreadSharePlaybackContext.Provider value={sharedPlayback.playback}>
      <FlatList
        viewabilityConfigCallbackPairs={watched}
        windowSize={9}
        initialNumToRender={18}
        maxToRenderPerBatch={12}
        ref={listRef}
        onScrollToIndexFailed={jump.onScrollToIndexFailed} onScrollBeginDrag={goesOn} onScrollToTop={goesOn} {...(Platform.OS === 'web' ? { onWheel: goesOn, onTouchMove: goesOn } : null)} /* a browser tells of no drag */
        data={listItems}
        keyExtractor={(item) => item._t === 'day' ? item.key : item.data.id}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.list}
        ListEmptyComponent={
          <View style={styles.center}>
            <Text style={styles.emptyText}>No messages yet. Say hello!</Text>
          </View>
        }
        onScroll={(e) => {
          const { contentOffset } = e.nativeEvent;
          const followed = viewport.follows(); viewport.onScroll(e); scrolled(e.nativeEvent, followed);
          setRailCollapsed(shouldCollapseOnScroll(contentOffset.y));
        }}
        scrollEventThrottle={120}
        renderItem={({ item }) => {
          if (item._t === 'day') {
            return <DayDivider label={item.label} />;
          }
          const m = item.data;
          const mine = m.senderId === userId;
          // Call history lines (missed / declined / canceled / duration)
          if (m.msgType === 'system' && m.subtype?.startsWith('call_')) {
            return (
              <MessageEntrance animate={shouldAnimateMessage(m.clientId ?? m.id, m.createdAt)}>
                <CallHistoryMessage
                  subtype={m.subtype}
                  body={m.body ?? null}
                  mine={mine}
                  onCallBack={
                    m.subtype === 'call_missed' && !mine && canShowCallButtons
                      ? (kind) => { void startThreadCall(kind); }
                      : undefined
                  }
                />
              </MessageEntrance>
            );
          }
          // Rent a Buddy milestone banners
          if (m.msgType === 'system' && m.subtype?.startsWith('rent_buddy_')) {
            return (
              <MessageEntrance animate={shouldAnimateMessage(m.clientId ?? m.id, m.createdAt)}>
                <BookingMilestoneMessage subtype={m.subtype} body={m.body ?? undefined} />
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
                {/*
                  Telegraph §22: media from someone the viewer has not
                  connected with is COVERED, not blurred — the shield does not
                  mount its children, so the bytes are never fetched. The
                  server decides (`senderConnected`); an explicit `false` is
                  the only thing that shields, so an older server that does not
                  send the field behaves exactly as before.
                */}
                <View style={{ flexShrink: 1 }}>
                <StrangerMediaShield
                  messageId={m.id}
                  mediaKind={(m.mediaType as 'image' | 'video') ?? 'image'}
                  senderConnected={mine || m.senderConnected !== false}
                  degraded={m.senderConnectednessDegraded === true}
                  // §16.2 / §17.4: the same cover, a different reason. A
                  // message the viewer is uploading is never withheld from
                  // them — they chose to send it.
                  dataSaverOn={!mine && !m.uploadState && !dataSaver.mayLoad('mediaPreview')}
                >
                  <MessageMediaBubble
                    mediaType={(m.mediaType as 'image' | 'video') ?? 'image'}
                    mediaUrl={m.mediaUrl}
                    thumbnailUrl={m.mediaThumbnailUrl}
                    durationSeconds={m.mediaDurationSeconds}
                    mine={mine}
                    senderName={!mine && isGroupThread ? senderText(m) : null}
                    createdAt={m.createdAt}
                    uploadState={m.uploadState ?? null}
                    uploadProgress={m.uploadProgress ?? 0}
                    onCancel={m.uploadState === 'uploading' ? () => mediaPicker.cancel() : undefined}
                    onRetry={m.uploadState === 'failed' ? () => mediaPicker.retry() : undefined}
                  />
                </StrangerMediaShield>
                <MessageMetadata createdAt={m.createdAt} editedAt={m.editedAt} status={mine ? readState.statusFor(m) : null} isGroup={isGroupThread} />
                </View>
              </MessageEntrance>
            );
          }
          // System event messages (non-meetup, non-rich-card) render as centred pill labels
          if (m.msgType === 'system' && m.subtype !== 'discovery_card' && m.subtype !== 'compass_card' && m.subtype !== 'post_card' && !parseMeetupCard(m.body ?? '', m)) {
            return (
              <MessageEntrance animate={shouldAnimateMessage(m.clientId ?? m.id, m.createdAt)}>
                <TelegraphSystemNotice text={sharedCardNoticeText(m.card) ?? m.body ?? ''} />
              </MessageEntrance>
            );
          }
          return (
            <MessageEntrance
              animate={shouldAnimateMessage(m.clientId ?? m.id, m.createdAt)}
              style={[
                styles.bubbleRow,
                mine && styles.bubbleRowMine,
                { marginTop: item.groupStart ? TG_SPACING.groupGap : TG_SPACING.intraGap },
              ]}
            >
              <MessageBubble
                item={m}
                mine={mine}
                threadId={id ?? null}
                plainThread={conversationProjection.status === 'ready' && conversationProjection.isE2ee === false}
                groupStart={item.groupStart}
                groupEnd={item.groupEnd}
                autoTranslate={autoTranslate}
                defaultShowOriginal={defaultShowOriginal}
                isGroupThread={isGroupThread}
                onLongPress={(opener) => {
                  Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
                  actionTrigger.current = opener;
                  setActionMsg(m);
                  setActionMsgMine(mine);
                }}
                receiptState={mine ? receiptForMsg(m) : null}
                /* receiptSeenBy: the count travels inside receiptState (an OwnMessageStatus) now */
                readerAvatars={mine ? readerAvatarsForMsg(m) : undefined}
                dismissedAiMsgIds={dismissedAiMsgIds}
                onDismissAiCard={(msgId) => setDismissedAiMsgIds((prev) => new Set([...prev, msgId]))}
                deliveryStatus={mine ? (m.deliveryStatus ?? null) : null} sendFailure={mine ? (m.sendFailure ?? null) : null}
                onRetry={mine && m.clientId ? () => retrySend(m.clientId!) : undefined}
                onCancelPending={mine && m.clientId ? () => { void cancelSend(m.clientId!).catch(() => Alert.alert('Could not stop retrying', 'Try again when secure storage is available.')); } : undefined}
                translationRetry={translationRetryState(m)}
                onRetryTranslation={!mine && m.id ? () => { void retry(m.id); } : undefined}
                currentUserId={userId ?? undefined}
                isCircleMember={isCircleMember}
                onCircleCardPress={m.msgType === 'circle_status_card' ? onCircleCardPress : undefined} linkPreview={linkPreviews.previewFor(m.id)}
              />
              {/*
                Telegraph §22: the traveller-facing half of the travel-scam
                signals. The field is present only on messages the viewer did
                NOT send and only when something fired, so the common case is
                one null check and no render.
              */}
              <MessageSafetyBanner
                messageId={m.id}
                signals={m.safetySignals ?? null}
                onReport={() => { actionTrigger.current = null; setActionMsg(m); setActionMsgMine(false); }}
              />
            </MessageEntrance>
          );
        }}
        onContentSizeChange={() => { viewport.onContentSizeChange(); jump.onContentSizeChange(); }}
        onLayout={viewport.onLayout}
      />
      </ThreadSharePlaybackContext.Provider>

      {looking ? <Text accessibilityLiveRegion="polite" style={[styles.typingRow, styles.typingText]} testID="chat-looking">Looking for the message…</Text> : null}
      {/* Scroll-to-bottom FAB */}
      {showJumpFab && (
        <Pressable
          style={styles.jumpFab}
          onPress={() => { goesOn(); viewport.jumpToLatest(); }}
          accessibilityRole="button"
          accessibilityLabel={viewport.newMessageCount ? `${viewport.newMessageCount} new messages. Jump to latest` : 'Jump to latest message'}
          testID="chat-new-messages"
          hitSlop={8}
        >
          <ChevronDown size={18} color={palette.recvText} />
          {viewport.newMessageCount > 0 ? <Text style={{ color: palette.recvText }}>{viewport.newMessageCount} new</Text> : null}
        </Pressable>
      )}

      {/* Typing indicator */}
      {typingUserIds.length > 0 && dataSaver.mayLoad('typing') && (
        <View style={styles.typingRow} testID="chat-typing" accessibilityLiveRegion="polite">
          <Text style={styles.typingText}>
            {typingUserIds.length === 1 && knownIdentityText(dmProfile)
              ? `${knownIdentityText(dmProfile)} is typing…`
              : 'Someone is typing…'}
          </Text>
        </View>
      )}

      {/* Waiting-for-reply banner — shown when the user's first message is pending acceptance */}
      {isWaitingForReply && (
        <View style={styles.waitingBanner}>
          <Clock size={14} color={palette.scheme === 'dark' ? '#F2C66D' : '#92400E'} />
          <Text style={styles.waitingBannerText}>
            {checkingRequest ? requestError ?? 'Checking request status…' : 'Waiting for reply — your message is in their requests.'}
          </Text>
          {requestError ? <Pressable accessibilityRole="button" onPress={reloadOutgoingRequest}><Text style={styles.waitingBannerText}>Retry</Text></Pressable> : null}
          {outgoingRequestId ? <CancelRequestButton requestId={outgoingRequestId} refreshing={refreshingRequest} isCurrent={currentRequest}
            onCancelled={reloadOutgoingRequest} onRecheck={reloadOutgoingRequest} /> : null}
        </View>
      )}

      {/* Failed-send banner — sits above the composer, offers retry */}
      {sendFailed && lastSentMessage && (
        <View style={styles.failedBanner}>
          <AlertCircle size={14} color="#EF4444" />
          <Text style={styles.failedBannerText} numberOfLines={1}>
            Failed to send: "{lastSentMessage}"
          </Text>
          <Pressable accessibilityRole="button"
            style={styles.failedRetryBtn}
            onPress={() => {
              const text = lastSentMessage; if (storedId) { void retrySend(storedId); return; }
              setSendFailed(false);
              setInput(text);
            }}
          >
            <RefreshCw size={12} color="#EF4444" />
            <Text style={styles.failedRetryText}>Retry</Text>
          </Pressable>
        </View>
      )}

      {/*
        Telegraph suggestion tray — above the composer.
        §17.4 puts AI FIRST on the degradation ladder ("deprioritize typing,
        reactions, media preview and AI before text or safety coordination"), so
        the tray is the first thing data-saver withholds. It is not disabled —
        the person's own hide-AI preference is still the other condition — it is
        simply not fetched, which is where the bytes are.
      */}
      {addToPlanSuggestion && canSuggest && (
        <AddToPlanSheet key={addToPlanSuggestion.suggestion.id}
          intent={addToPlanSuggestion.intent} suggestion={addToPlanSuggestion.suggestion}
          onClose={() => addToPlanSuggestion.finish(null)} onConfirm={addToPlanSuggestion.finish} />
      )}
      {id && canSuggest && (
        <TelegraphSuggestionTray
          threadId={id}
          messageId={suggestionMessageId}
          tripEndDate={tripData?.endDate}
          onAddToPlan={handleAddToPlan}
          onCreateMeetup={handleCreateMeetup}
          onViewPlace={handleViewPlace}
        />
      )}

      {/* Mention suggestions — above compose bar */}
      <MentionSuggestionList
        suggestions={mentionSuggestions}
        loading={mentionLoading}
        visible={mentionVisible}
        onSelect={(s) => mentionRef.current?.insertTag(s)}
      />

      {/* Media attachment preview chip — shown above compose when media is pending */}
      {mediaPicker.media && (
        <View style={styles.attachPreviewBar}>
          <View style={styles.attachPreviewChip}>
            {mediaPicker.media.mediaType === 'video' ? (
              <Text style={styles.attachPreviewIcon}>🎬</Text>
            ) : (
              <Text style={styles.attachPreviewIcon}>🖼️</Text>
            )}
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
              {actionPreview(replyingTo) ?? replyingTo.displayBody ?? replyingTo.body ?? ''}
            </Text>
          </View>
          <Pressable accessibilityRole="button" accessibilityLabel="Cancel reply" onPress={() => setReplyingTo(null)} hitSlop={{ top: 14, right: 12, bottom: 14, left: 16 }}>
            <X size={16} color={palette.mute} />
          </Pressable>
        </View>
      )}

      {/* Telegraph §6.1: the composer's + menu. Eight entries, each with its
          own availability and its own reason — an entry that cannot complete
          in this tree is shown DISABLED rather than hidden. */}
      <ComposerPlusMenu
        gifsAvailable={gifProviderKey()!==null} encrypted={isE2ee}
        visible={showPlusMenu} deprioritizeEntertainment={safetyQuiet} // §15.2: GIF is put away while safety mode is raised
        portavaTrips={{ available: tripComposer.available, onSelect: () => {
          setShowPlusMenu(false);
          if (!tripComposer.open()) Alert.alert('Trip sharing unavailable', 'Reopen this conversation after signing in to share a trip.');
        } }}
        onClose={() => setShowPlusMenu(false)}
        onSelect={async (entryId) => {
          setShowPlusMenu(false);
          if (entryId === 'CAMERA') { await mediaPicker.pickFromCamera(); return; }
          if (entryId === 'PHOTOS') { await mediaPicker.pickFromLibrary(); return; }
          if (entryId === 'VIDEO') { await mediaPicker.pickVideo(); return; }
          if (entryId === 'LOCATION') { setTypedCompose('LOCATION'); return; }
          if (entryId === 'MEMORY_NOTE') { setTypedCompose('MEMORY_NOTE'); return; }
          if (entryId === 'GIF') { setShowGifPicker(true); return; }
          if (entryId === 'VOICE') { setShowVoiceRecorder(true); return; } // §6.1's Voice entry; the recorder owns permission, the ceiling and the upload.
        }}
      />

      {tripComposer.intent ? <PortavaTripShareSheet key={tripComposer.intent.generation}
        intent={tripComposer.intent} onClose={tripComposer.close} onSent={tripComposer.sent} attempts={eventShares} /> : null}

      {/* §6.2 VOICE. Mounted beside the + menu because it IS a composer
          affordance; it writes through its own route (see voiceApi.ts). */}
      <VoiceRecorderSheet
        visible={showVoiceRecorder}
        threadId={id ?? ''}
        replyToId={replyingTo?.id ?? null} encrypted={chatEncrypted}
        onClose={() => setShowVoiceRecorder(false)}
        onSent={(repliedTo) => { setReplyingTo((now) => (now?.id === repliedTo ? null : now)); sheetSent(); void reload(); }} onUnconfirmed={() => void reload()}
      />

      <GifPickerSheet visible={showGifPicker&&!safetyQuiet} threadId={id??''} encrypted={chatEncrypted} onClose={()=>setShowGifPicker(false)} onSent={()=>{sheetSent();void reload();}} onUnconfirmed={()=>void reload()}/>

      <TypedComposePrompt
        kind={typedCompose} initialLocation={locationDraft}
        authorId={userId ?? null}
        onCancel={() => { setTypedCompose(null); setLocationDraft(null); }}
        onSubmit={async (kind: SendableKind, payload: unknown, cancelled) => {
          const servedByMeetAt = locationDraft !== null; const wrote = writes(); // §45 G320: only the "meet at" bar pre-fills this sheet
          if (!id) return true;
          const res = await sendTypedFromChat(id, kind, payload, chatEncrypted, cancelled); const ok = res.state === 'sent'; if (servedByMeetAt) reportMeetAtSend(ok); reportThreadSend(id, ok); // §45 G320 (no-op without consent)
          // One without a confirmation may be in the chat already.
          if (res.state === 'sent' && !res.earlier) wrote(); if (res.state === 'sent' || res.state === 'unconfirmed') void reload();
          if (res.state === 'sent') { if (res.earlier) { showAlert('Already in the chat', res.earlier, [{ text: 'OK', onPress: () => tellOtherShares(res.otherShares, () => void reload(), false) }]); return false; } if (res.anyway) tellSentAnyway({ ...res, anyway: res.anyway }, kind, payload, () => void reload()); else tellOtherShares(res.otherShares, () => void reload()); return true; }
          tellNotSent(res, id);
          return res.state === 'ended'; // false: the sheet stays open and keeps the words
        }}
      />

      <ThreadActionSheets threadId={id ?? ''} editing={editingMsg} onCloseEdit={() => setEditingMsg(null)} onEdited={reload} history={historyMsg} onCloseHistory={() => setHistoryMsg(null)} askVisible={showAsk} onCloseAsk={() => setShowAsk(false)}
        onOpenAskHit={openDrawerMessage} /><ContentDrawerSheet
        key={showContentDrawer ? 'open' : 'closed'}
        onOpenMessage={(messageId) => closeThenRun(() => setShowContentDrawer(false), () => openDrawerMessage(messageId))}
        visible={showContentDrawer}
        threadId={id ?? ''}
        onClose={() => setShowContentDrawer(false)} onAsk={() => closeThenRun(() => setShowContentDrawer(false), () => setShowAsk(true))}
      />

      {/* Startup checks availability only. Opening Recap reads its current content. */}
      <RecapSheet
        visible={showRecap}
        threadId={id ?? ''}
        planId={threadRecap.planId}
        onClose={() => setShowRecap(false)}
        onCurate={(action) => {
          if (action === 'DONE') return;
          if (!id || !threadRecap.planId) return;
          closeThenNavigate(() => setShowRecap(false), {
            pathname: '/messages/recap-curation',
            params: { threadId: id, planId: threadRecap.planId ?? '',
              mode: action === 'CREATE_MEMORY' ? 'memory' : action === 'SHARE_PHOTOS' ? 'photos' : 'people' },
          } as never);
        }}
      />

      <MeetAtActionBar draft={input} allowed={draftMayLeavePhone(conversationProjection)} onPick={(d) => { setLocationDraft(d); setTypedCompose('LOCATION'); }} onShareObject={id ? (o, label) => confirmShareObject(id, o, label, eventShares) : undefined} /><View style={[styles.compose, { paddingBottom: Math.max(insets.bottom, 8) }]}>
        {/* Media attachment button */}
        <Pressable
          style={styles.composeIconBtn}
          onPress={() => setShowPlusMenu(true)}
          hitSlop={6}
          accessibilityRole="button"
          accessibilityLabel="Add to this message"
          testID="telegraph-composer-plus"
        >
          <Paperclip size={18} color={mediaPicker.media ? palette.operational : palette.mute} />
        </Pressable>

        {/* Plan meetup button */}
        {isAcceptedMember && (
          <Pressable style={styles.composeIconBtn} onPress={handlePlanMeetupButton} accessibilityRole="button" accessibilityLabel="Plan a meetup" hitSlop={6}>
            <CalendarClock size={18} color={palette.operational} />
          </Pressable>
        )}

        {/* Discovery card stub */}
        {false ? <Pressable style={styles.composeIconBtn} hitSlop={6}>
          <Compass size={18} color={palette.mute} />
          </Pressable> : null}

        {/* Ask Compass chip — gated by COMPASS_TELEGRAPH feature flag */}
        {compassTelegraphEnabled === true && !safetyQuiet && ( // §15.2: Ask Compass is entertainment, held away for the whole of a raised safety mode
          <Pressable accessibilityRole="button"
            style={styles.composeIconBtn}
            onPress={() => setShowCompassTray(true)}
            hitSlop={6}
            accessibilityLabel="Ask Compass for recommendations"
          >
            <Bot size={18} color={palette.operational} />
          </Pressable>
        )}

        <MentionInput
          ref={mentionRef}
          style={[styles.inputField, isWaitingForReply && { opacity: 0.45 }]}
          placeholder={checkingRequest ? 'Request status unavailable' : isWaitingForReply ? 'Waiting for reply…' : 'Write a Telegraph…'}
          placeholderTextColor={palette.mute}
          value={input}
          onChangeText={(text) => { setInput(text); notifyTyping(text.trim().length > 0 && dataSaver.mayLoad('typing')); }}
          onFocus={() => setComposing(true)} onBlur={() => { setComposing(false); notifyTyping(false); }}
          onSubmitEditing={handleSend}
          returnKeyType="send"
          editable={!sendBusy && !isWaitingForReply}
          multiline
          surface="message" mayAskServer={draftMayLeavePhone(conversationProjection)}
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
            style={[styles.sendBtn, (hasInput && !sendBusy && !isWaitingForReply) ? styles.sendBtnActive : styles.sendBtnDisabled]}
            onPress={handleSend}
            accessibilityRole="button" accessibilityLabel="Send message" hitSlop={2}
            accessibilityState={{ busy: sendBusy }}
            disabled={!hasInput || sendBusy || isWaitingForReply}
          >
            {sendBusy ? (
              <ActivityIndicator size="small" color={palette.sentText} />
            ) : (
              <Send size={16} color={hasInput ? palette.sentText : palette.faint} />
            )}
          </Pressable>
        </Animated.View>
      </View>

      {/* Meetup creation sheet — triggered by button or Telegraph suggestion */}
      {meetupSheetCtx && (
        <MeetupCreationSheet
          tripId={meetupSheetCtx.tripId}
          circleOwnerId={meetupSheetCtx.circleOwnerId}
          initialTitle={meetupSheetCtx.initialTitle}
          initialLocation={meetupSheetCtx.initialLocation}
          onDismiss={() => setMeetupSheetCtx(null)}
          onCreated={(meetup, closed) => {
            if (!id) return;
            const isScoped = Boolean(meetupSheetCtx?.tripId || meetupSheetCtx?.circleOwnerId);
            if (isScoped || closed) { // closed while it was being created: the person was told, and no card follows
              reload();
            } else {
              const card = JSON.stringify({
                type: 'meetup_card',
                meetupId: meetup.id,
                title: meetup.title,
                locationName: meetup.locationName ?? undefined,
                approximateDate: meetup.approximateDate ?? undefined,
                timeBlock: meetup.timeBlock ?? undefined,
                plannedByName,
              }); const wrote = writes(); wrote(); if (draftMayLeavePhone(conversationProjection)) void send(card, { msgType: 'system', subtype: 'meetup' }); else void newMeetupIntoChat(id, card, meetup, { encrypted: chatEncrypted, chatOpen: () => activeRoute.current }).then(() => { wrote(); reload(); });
            }
          }}
        />
      )}

      <ThreadNotificationSheet visible={showNotificationSheet} threadId={id ?? null} onClose={() => setShowNotificationSheet(false)} onChanged={(p) => setThreadIsMuted(p.level === 'MUTED')} />
      {/* Thread safety / overflow controls */}
      <ThreadSafetySheet
        visible={showSafetySheet}
        onClose={() => setShowSafetySheet(false)}
        threadType={threadType}
        onAddPeople={threadType === 'direct' && !isE2ee && flagEnabled('telegraph_dm_group_formation_enabled') ? () => closeThenNavigate(() => setShowSafetySheet(false), { pathname: '/messages/conversation-tools', params: { threadId: id, mode: 'add' } } as never) : undefined}
        onManageGroup={isGroupThread && threadType !== 'event' && flagEnabled('telegraph_group_controls_enabled') ? () => closeThenNavigate(() => setShowSafetySheet(false), { pathname: '/messages/conversation-tools', params: { threadId: id, mode: 'manage' } } as never) : undefined}
        otherUserId={otherUserId}
        isMuted={threadIsMuted}
        onToggleMute={async () => {
          const next = !threadIsMuted;
          const r = await muteThread(id ?? '', next); // the toggle shows what the server holds, not what was asked
          if (r.ok) setThreadIsMuted(next); else Alert.alert(next ? 'Could not mute' : 'Could not unmute', errorCopy(r.message, 'Nothing was changed. Please try again.', UNCONFIRMED_CHANGE));
        }}
        hideAiSuggestions={hideAiSuggestions}
        onToggleHideAi={toggleHideAiSuggestions}
        onBlock={isDirect && otherUserId ? async () => {
          if (!telegraphHeader.isCurrent()) return;
          setShowSafetySheet(false);
          setBlockingUser(true);
          const blocked = await blockUser(otherUserId); if (!activeRoute.current) return; // a block that failed must not look like one
          setBlockingUser(false);
          if (blocked.ok) router.replace('/messages'); else Alert.alert('Could not block', blockFailedCopy(blocked.error));
        } : undefined}
        onLeave={isGroupThread ? async () => {
          if (!telegraphHeader.isCurrent()) return;
          await clearTelegraphSuggestionsCache(id ?? '');
          if (!telegraphHeader.isCurrent()) return;
          const left = await leaveThread(id ?? '');
          if (!telegraphHeader.isCurrent()) return; // leave the screen only once the server has let you go
          if (left.ok) router.replace('/messages'); else Alert.alert(...leaveFailedCopy(left, 'Could not leave', 'You are still in this conversation.'));
        } : undefined}
        onDeleteForMe={isDirect ? async () => {
          // Direct threads only: leaving a DM removes it from your inbox
          // without affecting the other person. Group threads already have
          // "Leave group" — a second identical destructive item was misleading.
          if (!telegraphHeader.isCurrent()) return;
          await clearTelegraphSuggestionsCache(id ?? '');
          if (!telegraphHeader.isCurrent()) return;
          const left = await leaveThread(id ?? '');
          if (!telegraphHeader.isCurrent()) return; // remove it only once the server has
          if (left.ok) router.replace('/messages'); else Alert.alert(...leaveFailedCopy(left, 'Could not delete', 'The conversation is still in your inbox.'));
        } : undefined}
        onReport={async (reason: string) => {
          const r = await reportThread(id ?? '', reason); Alert.alert(r.ok ? 'Report submitted' : 'Report not sent', r.ok ? 'Thank you — our team will review this conversation.' : errorCopy(r.message, 'Nothing was filed. Please try again.', UNCONFIRMED_CHANGE));
        }}
      />

      {/* Long-press action sheet */}
      <LongPressActionSheet
        message={actionMsg}
        mine={actionMsgMine}
        threadId={id ?? undefined}
        onClose={() => setActionMsg(null)}
        onCancel={() => {
          if (actionTrigger.current) actionFocus.request(actionTrigger.current);
          setActionMsg(null);
        }}
        onDismiss={actionFocus.onDismiss}
        onDeleteForMe={handleDeleteForMe}
        onReply={(msg) => { setReplyingTo(msg); setActionMsg(null); }}
        onSave={(msg) => {
          if (!id) return;
          keepMessage(id, msg.id);
        }}
        onUnsent={(unsent) => readAgain.current(unsent)} onEdit={(m) => setEditingMsg(m)} onHistory={(m) => setHistoryMsg(m)} canEdit={canEditMessage(actionMsg, actionMsgMine, treatAsE2eeForEdit(conversationProjection))} blockLabel={isDirect && otherUserId ? 'Block this person' : undefined} onBlockSender={isDirect && otherUserId ? () => { void (async () => { if (!telegraphHeader.isCurrent()) return; setBlockingUser(true); const blocked = await blockUser(otherUserId); if (!activeRoute.current) return; setBlockingUser(false); if (blocked.ok) router.replace('/messages'); else Alert.alert('Could not block', blockFailedCopy(blocked.error)); })(); } : undefined}
        onForward={flagEnabled('telegraph_forwarding_enabled') && actionMsg && !actionMsg.deleted && actionMsg.deliveryStatus !== 'sending' && actionMsg.deliveryStatus !== 'failed' && !isE2ee ? (msg) => closeThenNavigate(() => setActionMsg(null), { pathname: '/messages/conversation-tools', params: { threadId: id, messageId: msg.id, mode: 'forward' } } as never) : undefined}
        onForwardPermission={flagEnabled('telegraph_forwarding_enabled') && actionMsg && !actionMsg.deleted && actionMsg.deliveryStatus !== 'sending' && actionMsg.deliveryStatus !== 'failed' && !isE2ee ? (msg) => closeThenNavigate(() => setActionMsg(null), { pathname: '/messages/conversation-tools', params: { threadId: id, messageId: msg.id, mode: 'permission' } } as never) : undefined}
        receipt={actionMsgMine && actionMsg ? receiptForLongPress(actionMsg) : null}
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

      {/* Ask Compass recommendation tray */}
      {id && (
        <CompassTelegraphTray
          visible={showCompassTray && !safetyQuiet}
          threadId={id}
          onDismiss={() => setShowCompassTray(false)}
          onShareCard={async (card: CompassTelegraphCard) => {
            setShowCompassTray(false); const wrote = writes();
            if (!id || !compassShareRef(card)) return;
            const payload = JSON.stringify({
              type:        'compass_card',
              id:          card.id,
              cardType:    card.type,
              title:       card.title,
              city:        card.city,
              category:    card.category,
              description: card.description,
              imageUrl:    card.imageUrl,
            });
            const sent = await sendSharedCard(id, payload, { msgType: 'system', subtype: 'compass_card' }, { chatOpen: () => activeRoute.current, encrypted: chatEncrypted, encryptedText: () => encryptedShareText(compassShareRef(card), card.title ?? '') }); if (sent.state !== 'sent') tellNotSent(sent, id); else wrote();
            reload();
          }}
        />
      )}
    </KeyboardSafeScrollView>
  );
}

// census T123/T124: the scheme's colours. Ordinary emphasis — the trip badge,
// quick actions, translation toggles, attachments, receipts — is the operational
// teal; §11.1 keeps vermilion for safety and urgent change only.
const makeStyles = (p: TelegraphPalette) => StyleSheet.create({
  screen: { flex: 1, backgroundColor: p.surface },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  errText: { ...t.body, color: p.mute },
  emptyText: { ...t.small, color: p.mute },

  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingHorizontal: space.lg,
    paddingBottom: space.md,
    borderBottomWidth: 1,
    borderBottomColor: p.haze,
    backgroundColor: p.surfaceRaised,
  },
  backBtn: { padding: 4 },
  headerIconBadge: {
    width: 26,
    height: 26,
    borderRadius: 8,
    backgroundColor: p.operational,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  headerMeta: { flex: 1 },
  headerName: { ...t.bodyStrong, color: p.recvText, fontWeight: '700' },
  headerTagRow: { flexDirection: 'row', alignItems: 'center', marginTop: 2, gap: 3 },
  headerTag: { ...t.stamp, fontFamily: 'Courier', color: p.mute, fontSize: 10, letterSpacing: 0.4 },

  senderLabel: {
    ...t.small,
    color: p.mute,
    fontSize: 11,
    fontFamily: 'Courier',
    marginBottom: 2,
    marginLeft: 2,
  },

  list: { paddingHorizontal: space.lg, paddingVertical: space.md },

  bubbleRow: { alignSelf: 'flex-start', maxWidth: '82%' },
  bubbleRowMine: { alignSelf: 'flex-end' },

  bubble: { borderRadius: TG_SPACING.bubbleRadius, paddingHorizontal: 13, paddingTop: 8, paddingBottom: 6 },
  bubbleOther: {
    backgroundColor: p.recvBubble,
    borderWidth: 1,
    borderColor: p.recvBorder,
    borderBottomLeftRadius: TG_SPACING.bubbleTail,
  },
  bubbleMine: { backgroundColor: p.sentBubble, borderBottomRightRadius: TG_SPACING.bubbleTail },
  // Middle-of-group bubbles keep fully rounded corners (no tail)
  bubbleOtherMid: { borderBottomLeftRadius: TG_SPACING.bubbleRadius },
  bubbleMineMid: { borderBottomRightRadius: TG_SPACING.bubbleRadius },

  bubbleText: { ...t.body, color: p.recvText, lineHeight: 21, flexShrink: 1, flexWrap: 'wrap' },
  bubbleTextMine: { color: p.sentText },

  bubbleTime: {
    ...t.stamp,
    fontFamily: 'Courier',
    color: p.mute,
    fontSize: 10,
    marginTop: 2,
    textAlign: 'right',
  },
  bubbleTimeMine: { color: p.sentTextMute },

  transPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    alignSelf: 'flex-start',
    backgroundColor: p.chipFill,
    borderRadius: radius.pill,
    paddingHorizontal: 7,
    paddingVertical: 2,
  },
  transPillMine: { backgroundColor: 'rgba(255,255,255,0.14)' },

  jumpFab: {
    position: 'absolute',
    right: space.lg,
    bottom: 130,
    minWidth: avatar.s40, height: avatar.s40, paddingHorizontal: space.sm, flexDirection: 'row', gap: 4,
    borderRadius: avatar.s40 / 2,
    backgroundColor: p.surfaceRaised,
    borderWidth: 1,
    borderColor: p.hairline,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#11110F',
    shadowOpacity: 0.14,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 },
    elevation: 4,
  },

  translationRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: 4,
  },

  translationFlash: {
    borderRadius: radius.lg,
    backgroundColor: p.operational + '28',
  },

  transLabel: {
    fontSize: 10,
    color: p.mute,
    fontFamily: 'Courier',
    letterSpacing: 0.2,
    flexShrink: 1,
  },
  transLabelMine: { color: 'rgba(255,255,255,0.75)' },

  transToggle: {
    fontSize: 10,
    color: p.operational,
    fontFamily: 'Courier',
    textDecorationLine: 'underline',
  },
  transToggleMine: { color: p.sentText + 'CC' },
  transRetryRow: { flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
  transRetry: { fontSize: 11, color: p.operational, textDecorationLine: 'underline' },

  transUnavailable: {
    fontSize: 10,
    color: p.mute,
    fontFamily: 'Courier',
    fontStyle: 'italic',
    letterSpacing: 0.2,
    marginTop: 4,
  },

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
  // DM avatar in header
  dmAvatarWrap: { flexShrink: 0 },

  // Header right-side action row
  headerActions: { flexDirection: 'row', alignItems: 'center', gap: 2, flexShrink: 0 },
  headerIconBtn: { padding: 5 },

  // Quick-action bar (trip/circle)
  quickBar: { flexDirection: 'row', gap: space.sm, paddingHorizontal: space.lg, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: p.haze, backgroundColor: p.surfaceRaised },
  quickBtn: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 10, paddingVertical: 5, borderRadius: radius.pill, borderWidth: 1, borderColor: p.operational + '55', backgroundColor: p.operational + '0A' },
  quickBtnText: { ...t.small, color: p.operational, fontSize: 11, fontWeight: '600' },

  // Read receipt
  receiptRow: { flexDirection: 'row', alignItems: 'center', gap: 3, alignSelf: 'flex-end', marginTop: 2, paddingRight: 2 },
  readerAvatarRow: { flexDirection: 'row', alignItems: 'center', gap: 2, alignSelf: 'flex-end', marginTop: 2, paddingRight: 2 },
  receiptSent: { fontSize: 10, color: p.operational, fontFamily: 'Courier' },
  receiptFailRow: { flexDirection: 'row', alignItems: 'center', gap: 3 },
  receiptFail: { fontSize: 10, color: '#EF4444', fontFamily: 'Courier' },

  deliveryRow: { flexDirection: 'row', alignItems: 'center', gap: 3, alignSelf: 'flex-end', marginTop: 2, paddingRight: 2 },
  deliverySending: { fontSize: 10, color: p.mute, fontFamily: 'Courier' },
  deliverySent: { fontSize: 10, color: p.operational, fontFamily: 'Courier' },
  deliveryFailed: { fontSize: 10, color: '#EF4444', fontFamily: 'Courier', fontWeight: '600' },

  typingRow: {
    paddingHorizontal: space.lg,
    paddingVertical: 5,
    backgroundColor: p.surface,
  },
  typingText: { ...t.small, color: p.mute, fontSize: 11, fontStyle: 'italic' },

  // Composer icon buttons (attach, meetup, discovery, ai)
  composeIconBtn: { width: 32, height: 38, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },

  // Waiting-for-reply banner above the composer
  waitingBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: space.lg,
    paddingVertical: 7,
    backgroundColor: p.scheme === 'dark' ? '#3A3016' : '#FFFBEB',
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: p.scheme === 'dark' ? '#6B5A1E' : '#FDE68A',
  },
  waitingBannerText: { ...t.small, color: p.scheme === 'dark' ? '#F2C66D' : '#92400E', flex: 1, fontSize: 11 },

  // Failed-send banner above the composer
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
  failedRetryBtn: { flexDirection: 'row', alignItems: 'center', gap: 3, paddingHorizontal: 8, paddingVertical: 4, borderRadius: radius.pill, borderWidth: 1, borderColor: p.scheme === 'dark' ? '#6B2B2B' : '#FECACA' },
  failedRetryText: { ...t.stamp, color: '#EF4444', fontSize: 10, fontWeight: '600' },

  sendBtn: { width: avatar.s40, height: avatar.s40, borderRadius: avatar.s40 / 2, alignItems: 'center', justifyContent: 'center' },
  sendBtnActive: { backgroundColor: p.sentBubble },
  sendBtnDisabled: { backgroundColor: p.haze },
});

const makeAddToPlanStyles = (p: TelegraphPalette) => StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.4)',
  },
  sheet: {
    backgroundColor: p.surfaceRaised,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    padding: space.xl,
    paddingBottom: 40,
    gap: space.sm,
  },
  handle: {
    width: 36,
    height: 4,
    borderRadius: 2,
    backgroundColor: p.haze,
    alignSelf: 'center',
    marginBottom: space.md,
  },
  title: { ...t.heading, color: p.recvText, fontWeight: '700', fontSize: 18 },
  subtitle: { ...t.body, color: p.mute, fontSize: 13 },
  sectionLabel: { ...t.stamp, fontFamily: 'Courier', fontSize: 11, color: p.mute, marginTop: space.md, letterSpacing: 0.5 },
  tripOption: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: space.sm },
  tripName: { ...t.body, color: p.recvText },
  radioBtn: {
    width: icon.s22, height: icon.s22,
    borderRadius: icon.s22 / 2,
    borderWidth: 2,
    borderColor: p.haze,
    alignItems: 'center',
    justifyContent: 'center',
  },
  radioBtnSelected: { backgroundColor: p.operational, borderColor: p.operational },
  hint: { ...t.small, color: p.mute, fontSize: 12 },
  input: {
    backgroundColor: p.surface,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: p.haze,
    paddingHorizontal: space.md,
    paddingVertical: 10,
    ...t.body,
    color: p.recvText,
  },
  confirmBtn: {
    marginTop: space.md,
    backgroundColor: p.operational,
    borderRadius: radius.md,
    paddingVertical: 14,
    alignItems: 'center',
  },
  confirmLabel: { ...t.bodyStrong, color: p.operationalOn, fontWeight: '700' },
  cancelBtn: { paddingVertical: 10, alignItems: 'center' },
  cancelLabel: { ...t.body, color: p.mute },
});

/** The nearest message above this one that is still there. */
function rowBefore(rows: readonly ({ _t: 'day' } | { _t: 'msg'; data: Message })[], id: string | undefined): string | null {
  for (let i = id ? rows.findIndex(row => row._t === 'msg' && row.data.id === id) - 1 : -1; i >= 0; i--) {
    const row = rows[i]!;
    if (row._t === 'msg' && !row.data.deleted) return row.data.id;
  }
  return null;
}

type Seen = { viewableItems: ViewToken[] };
/** Where a list stands: `most` is as far as it can scroll. */
type Stand = { y: number; most: number; content: number };
const NOT_DRAWN: Stand = { y: 0, most: 0, content: 0 };
function standOf({ contentOffset: { y }, contentSize, layoutMeasurement }: NativeScrollEvent): Stand {
  return { y, most: contentSize.height - layoutMeasurement.height, content: contentSize.height };
}
/**
 * Where a list that does not keep its end stands now, or null when the reader moved it there. A list nobody touches moves
 * too, as when the keyboard opens or a row gets higher: it goes up when it can no longer scroll that far, and a browser
 * moves it by what the rows above it have grown, which is some or all of what the content has. Any other scroll is the reader's.
 */
function leftAlone(from: Stand, now: Stand): Stand | null {
  const stays = Math.min(from.y, now.most), grown = from.content && now.content - from.content, carried = from.y + grown;
  if (now.y < Math.min(stays, carried) - 40 || now.y > Math.max(stays, carried) + 40) return null;
  return now.most !== from.most || grown !== 0 ? now : from; // small moves of the reader's add up
}
