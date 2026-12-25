/**
 * ThreadSafetySheet — safety and privacy controls accessible from the "…" overflow
 * in any Telegraph thread header.
 *
 * Controls:
 *  - Hide AI suggestions toggle (AsyncStorage per-thread)
 *  - Mute notifications toggle (API call)
 *  - Verify safety number (E2EE 1:1 DM only) — opens SafetyNumberScreen inline
 *  - Block user (DM only) — destructive
 *  - Report conversation — uses unified ReportSheet
 *  - Leave group (trip/circle only) — destructive
 *  - Delete for me (archive) — destructive
 */
import React, { useState } from 'react';
import {
  View,
  Text,
  Pressable,
  Modal,
  StyleSheet,
  Switch,
  Alert,
  ActivityIndicator,
} from 'react-native';
import {
  Bot,
  VolumeX,
  Volume2,
  UserX,
  Flag,
  Trash2,
  X,
  ShieldCheck,
} from 'lucide-react-native';
import { LogOut } from './icons/directional.tsx';
import { color, space, radius, type as t } from '../theme/tokens.ts'; import { forThisAccount } from '../services/forThisAccount.ts';
import { SafetyNumberScreen } from '../screens/SafetyNumberScreen.tsx';
import { ReportSheet } from './ReportSheet.tsx';
import { E2EE_VERIFICATION_UI_ENABLED } from '../lib/e2ee/verificationGate.ts'; import { tr } from '../i18n/index.ts';

interface Props {
  visible: boolean;
  onClose: () => void;
  threadType: undefined | 'event' | 'direct' | 'trip' | 'circle' | 'group' | 'rent_buddy_booking';
  otherUserId?: string | null;
  otherUserName?: string | null;
  isMuted: boolean;
  onToggleMute: () => Promise<void>;
  hideAiSuggestions: boolean;
  onToggleHideAi: () => void;
  onBlock?: () => void;
  onLeave?: () => void;
  onAddPeople?: () => void;
  onManageGroup?: () => void;
  onDeleteForMe?: () => void;
  /** Legacy fallback — used for group thread reporting when no user subject is available. */
  onReport?: (reason: string) => Promise<void>;
  /** E-2: set true for 1:1 E2EE DM threads to reveal "Verify safety number" row. */
  isE2ee?: boolean;
  /** E-2: display name of the other user — shown inside SafetyNumberScreen. */
  peerName?: string;
  /**
   * E-2: thread whose live MLS group the safety number is derived from.
   * Was the peer's identity public key, which the MLS session never used.
   */
  threadId?: string;
}

export function ThreadSafetySheet({
  visible,
  onClose,
  threadType,
  otherUserId,
  otherUserName,
  isMuted,
  onToggleMute,
  hideAiSuggestions,
  onToggleHideAi,
  onBlock,
  onLeave,
  onAddPeople,
  onManageGroup,
  onDeleteForMe,
  onReport,
  isE2ee,
  peerName,
  threadId,
}: Props) {
  const [mutingBusy, setMutingBusy] = useState(false);
  const [showReport, setShowReport] = useState(false);
  const [showSafetyNumber, setShowSafetyNumber] = useState(false);

  async function handleToggleMute() {
    setMutingBusy(true);
    try { await onToggleMute(); } catch { /* ignore */ }
    setMutingBusy(false);
  }

  function handleBlock() {
    onClose();
    Alert.alert(
      tr('telegraph.blockUser'),
      tr('telegraph.theyWontAbleMessageSeeProfile'),
      [
        { text: tr('common.cancel'), style: 'cancel' },
        { text: tr('common.block'), style: 'destructive', onPress: forThisAccount(onBlock) },
      ],
    );
  }

  function handleLeave() {
    onClose();
    Alert.alert(
      tr('telegraph.leaveGroup'),
      tr('telegraph.youWillNoLongerHaveAccessChat'),
      [
        { text: tr('common.cancel'), style: 'cancel' },
        { text: tr('common.leave'), style: 'destructive', onPress: forThisAccount(onLeave) },
      ],
    );
  }

  function handleDeleteForMe() {
    onClose();
    Alert.alert(
      tr('telegraph.deleteForMe'),
      tr('telegraph.thisConversationWillRemovedFromInbox'),
      [
        { text: tr('common.cancel'), style: 'cancel' },
        { text: tr('common.delete'), style: 'destructive', onPress: forThisAccount(onDeleteForMe) },
      ],
    );
  }

  // SafetyNumberScreen is a full-screen modal layered on top of this sheet.
  if (E2EE_VERIFICATION_UI_ENABLED && showSafetyNumber && threadId) {
    return (
      <Modal visible={visible} animationType="slide" onRequestClose={() => setShowSafetyNumber(false)}>
        <SafetyNumberScreen
          peerName={peerName ?? tr('telegraph.aContact')}
          threadId={threadId}
          onDismiss={() => setShowSafetyNumber(false)}
        />
      </Modal>
    );
  }

  // Two people (a DM, or the chat of a Buddy booking): report or block that person
  const canUseReportSheet = (threadType === 'direct' || threadType === 'rent_buddy_booking') && !!otherUserId;

  return (
    <>
      <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
        <Pressable accessible={false} style={sh.overlay} onPress={onClose} />
        <View style={sh.sheet}>
          <View style={sh.handle} />
          <View style={sh.headerRow}>
            <Text style={sh.title}>{tr('telegraph.chatSettings')}</Text>
            <Pressable accessibilityRole="button" accessibilityLabel={tr('telegraph.closeChatSettings')} onPress={onClose} hitSlop={8}><X size={18} color={color.mute} /></Pressable>
          </View>

          {onAddPeople && <Pressable accessibilityRole="button" style={sh.row} onPress={onAddPeople}><Text style={sh.rowLabel}>{tr('telegraph.startGroupMorePeople')}</Text></Pressable>}
          {onManageGroup && <Pressable accessibilityRole="button" style={sh.row} onPress={onManageGroup}><Text style={sh.rowLabel}>{tr('telegraph.groupSettingsAndMembers')}</Text></Pressable>}
          {/* Hide AI suggestions toggle */}
          <View style={sh.toggleRow}>
            <View style={sh.toggleLeft}>
              <Bot size={18} color={color.ink} />
              <View style={{ flexShrink: 1 }}>
                <Text style={sh.rowLabel}>{tr('telegraph.hideAiSuggestions')}</Text>
                <Text style={sh.rowSub}>{tr('telegraph.dontShowCompassAiCardsAboveComposer')}</Text>
              </View>
            </View>
            <Switch
              accessibilityLabel={tr('telegraph.hideAiSuggestions')}
              value={hideAiSuggestions}
              onValueChange={onToggleHideAi}
              trackColor={{ false: color.haze, true: color.signal }}
              thumbColor={color.onInk}
            />
          </View>

          {/* Mute notifications */}
          <View style={sh.toggleRow}>
            <View style={sh.toggleLeft}>
              {isMuted
                ? <Volume2 size={18} color={color.ink} />
                : <VolumeX size={18} color={color.ink} />}
              <View style={{ flexShrink: 1 }}>
                <Text style={sh.rowLabel}>{isMuted ? tr('telegraph.unmuteNotifications') : tr('telegraph.muteNotifications')}</Text>
                <Text style={sh.rowSub}>{isMuted ? tr('telegraph.reEnablePushAlertsChat') : tr('telegraph.silencePushAlertsChat')}</Text>
              </View>
            </View>
            {mutingBusy ? (
              <ActivityIndicator size="small" color={color.signal} />
            ) : (
              <Switch
                accessibilityLabel={tr('telegraph.muteNotifications')}
                value={isMuted}
                onValueChange={handleToggleMute}
                trackColor={{ false: color.haze, true: color.signal }}
                thumbColor={color.onInk}
              />
            )}
          </View>

          {/* Verify safety number — E2EE 1:1 DM only */}
          {E2EE_VERIFICATION_UI_ENABLED && isE2ee && threadType === 'direct' && threadId && (
            <Pressable style={sh.row} onPress={() => setShowSafetyNumber(true)}>
              <ShieldCheck size={18} color="#2A7A4B" />
              <View style={sh.rowTextBlock}>
                <Text style={[sh.rowLabel, { color: '#2A7A4B' }]}>{tr('telegraph.verifySafetyNumber')}</Text>
                <Text style={sh.rowSub}>{tr('telegraph.confirmConversationEndEndEncrypted')}</Text>
              </View>
            </Pressable>
          )}

          <View style={sh.divider} />

          {/* Report */}
          <Pressable style={sh.row} onPress={() => {
            if (canUseReportSheet) {
              setShowReport(true);
            } else if (onReport) {
              // Group thread fallback — keep existing behavior
              onClose();
              Alert.alert(tr('telegraph.reportConversation'), tr('telegraph.flagConversationReview'), [
                { text: tr('common.cancel'), style: 'cancel' },
                {
                  text: tr('common.report'), style: 'destructive',
                  onPress: forThisAccount(() => onReport('Inappropriate conversation').catch(() => {})), // i18n-ignore: the reason goes to the moderators, in English whoever reports
                },
              ]);
            }
          }}>
            <Flag size={18} color={color.ink} />
            <Text style={[sh.rowLabel, { flexShrink: 1 }]}>{tr('telegraph.reportConversation')}</Text>
          </Pressable>

          {/* Block — DM or Buddy booking */}
          {canUseReportSheet && (
            <Pressable style={sh.row} onPress={handleBlock}>
              <UserX size={18} color="#EF4444" />
              <Text style={[sh.rowLabel, sh.destructive, { flexShrink: 1 }]}>{tr('telegraph.blockUser2')}</Text>
            </Pressable>
          )}

          {/* Leave — group only */}
          {(threadType === 'trip' || threadType === 'circle' || threadType === 'group') && onLeave && (
            <Pressable style={sh.row} onPress={handleLeave}>
              <LogOut size={18} color="#EF4444" />
              <Text style={[sh.rowLabel, sh.destructive, { flexShrink: 1 }]}>{tr('telegraph.leaveGroup2')}</Text>
            </Pressable>
          )}

          {/* Delete for me */}
          {onDeleteForMe && (
            <Pressable style={sh.row} onPress={handleDeleteForMe}>
              <Trash2 size={18} color="#EF4444" />
              <Text style={[sh.rowLabel, sh.destructive, { flexShrink: 1 }]}>{tr('telegraph.deleteForMe2')}</Text>
            </Pressable>
          )}
        </View>
        {/* Unified ReportSheet — DM threads: report the other user. Inside, and gone when this sheet
            closes: iOS shows no sheet beside an open one, and closing this one under it stops all touches. */}
        {canUseReportSheet && visible && showReport && (
          <ReportSheet
            visible
            onClose={() => { setShowReport(false); onClose(); }}
            subjectType="user"
            subjectId={otherUserId!}
            subjectUserId={otherUserId!}
            subjectName={otherUserName ?? peerName}
          />
        )}
      </Modal>
    </>
  );
}

const sh = StyleSheet.create({
  overlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.35)' },
  sheet: {
    backgroundColor: color.paperRaised,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    paddingHorizontal: space.lg,
    paddingBottom: 40,
    paddingTop: space.sm,
  },
  handle: { width: 36, height: 4, borderRadius: 2, backgroundColor: color.haze, alignSelf: 'center', marginBottom: space.md },
  headerRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: space.md },
  title: { ...t.bodyStrong, color: color.ink, fontWeight: '700', fontSize: 16, flexShrink: 1 },

  toggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: color.haze,
  },
  toggleLeft: { flexDirection: 'row', alignItems: 'center', gap: space.md, flex: 1, paddingEnd: space.md },

  divider: { height: 8, marginHorizontal: -space.lg, backgroundColor: color.paper, marginVertical: space.sm },

  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingVertical: 14,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: color.haze,
  },
  rowTextBlock: { flex: 1 },
  rowLabel: { ...t.body, color: color.ink },
  rowSub: { ...t.small, color: color.mute, fontSize: 11, marginTop: 1 },
  destructive: { color: '#EF4444' },
});
