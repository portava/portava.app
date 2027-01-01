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
  ScrollView,
  Alert,
  ActivityIndicator,
} from 'react-native';
import { Modal } from './ui/Modal.tsx'; import { SavingSwitch } from './ui/SavingSwitch.tsx';
import {
  Bot,
  VolumeX,
  Volume2,
  UserX,
  Flag,
  LogOut,
  Trash2,
  ShieldCheck,
  UserPlus,
  Users,
} from 'lucide-react-native';
import { usePlainBottomInset } from '../hooks/useBottomInset.ts';
import { useTelegraphTheme } from '../features/telegraph/theme/telegraphTheme.ts';
import { makeSheetLook } from '../features/telegraph/ui/look.ts';
import { SheetHead, SheetRow } from '../features/telegraph/ui/SheetParts.tsx';
import { InkSwitch, webKnob } from '../features/telegraph/ui/PageParts.tsx';
import type { HeaderTool } from '../features/telegraph/header/headerTools.ts';
import { forThisAccount } from '../services/forThisAccount.ts';
import { SafetyNumberScreen } from '../screens/SafetyNumberScreen.tsx';
import { ReportSheet } from './ReportSheet.tsx';
import { E2EE_VERIFICATION_UI_ENABLED } from '../lib/e2ee/verificationGate.ts';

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
  /** Buttons of the bar above the conversation that a narrow phone has no room for. They stand first here. */
  tools?: readonly HeaderTool[];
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
  tools,
}: Props) {
  const { palette, styles: sh } = useTelegraphTheme(makeSheetLook);
  const bottom = usePlainBottomInset();
  const track = { false: palette.scheme === 'dark' ? '#4A4A52' : '#D3D4DA', true: palette.main };
  const knob = isMuted ? palette.mainOn : '#FFFFFF';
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
      'Block user?',
      "They won't be able to message you or see your profile.",
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Block', style: 'destructive', onPress: forThisAccount(onBlock) },
      ],
    );
  }

  function handleLeave() {
    onClose();
    Alert.alert(
      'Leave group?',
      'You will no longer have access to this chat.',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Leave', style: 'destructive', onPress: forThisAccount(onLeave) },
      ],
    );
  }

  function handleDeleteForMe() {
    onClose();
    Alert.alert(
      'Delete for me?',
      'This conversation will be removed from your inbox. This only affects your view.',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Delete', style: 'destructive', onPress: forThisAccount(onDeleteForMe) },
      ],
    );
  }

  // SafetyNumberScreen is a full-screen modal layered on top of this sheet.
  if (E2EE_VERIFICATION_UI_ENABLED && showSafetyNumber && threadId) {
    return (
      <Modal visible={visible} animationType="slide" onRequestClose={() => setShowSafetyNumber(false)}>
        <SafetyNumberScreen
          peerName={peerName ?? 'Contact'}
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
          <SheetHead title="Chat settings" onClose={onClose} closeLabel="Close chat settings" />
          <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: bottom }}>
          {/* What the bar above the conversation has no room for */}
          {tools && tools.length > 0 && (
            <View style={sh.group}>
              {tools.map((tool) => <SheetRow key={tool.key} Icon={tool.Icon} label={tool.label} testID={tool.testID} onPress={tool.onPress} />)}
            </View>
          )}

          {(onAddPeople || onManageGroup) && (
            <View style={sh.group}>
              {onAddPeople && <SheetRow Icon={UserPlus} label="Start a group with more people" onPress={onAddPeople} />}
              {onManageGroup && <SheetRow Icon={Users} label="Group settings and members" onPress={onManageGroup} />}
            </View>
          )}

          <View style={sh.group}>
            {/* Hide AI suggestions toggle */}
            <SheetRow Icon={Bot} label="Hide AI suggestions" sub="No Compass suggestions above the message field">
              <InkSwitch
                accessibilityLabel="Hide AI suggestions"
                value={hideAiSuggestions}
                onValueChange={onToggleHideAi}
              />
            </SheetRow>

            {/* Mute notifications: the words stay, the switch and the icon say how it is. The server lets a safety alert through a muted chat. */}
            <SheetRow Icon={isMuted ? VolumeX : Volume2} label="Mute notifications"
              sub="Silences alerts from this chat, except safety alerts">
              {mutingBusy && (
                <ActivityIndicator size="small" color={palette.mute} />
              )}
              <SavingSwitch
                accessibilityLabel="Mute notifications"
                value={isMuted}
                disabled={mutingBusy} busy={mutingBusy}
                onValueChange={handleToggleMute}
                trackColor={track} ios_backgroundColor={track.false}
                thumbColor={knob} {...webKnob(knob)}
              />
            </SheetRow>
          </View>

          {/* Verify safety number — E2EE 1:1 DM only */}
          {E2EE_VERIFICATION_UI_ENABLED && isE2ee && threadType === 'direct' && threadId && (
            <View style={sh.group}>
              <SheetRow Icon={ShieldCheck} label="Verify safety number" sub="Confirm this conversation is end-to-end encrypted" onPress={() => setShowSafetyNumber(true)} chevron />
            </View>
          )}

          <View style={sh.group}>
            {/* Report */}
            <SheetRow Icon={Flag} label="Report conversation" onPress={() => {
              if (canUseReportSheet) {
                setShowReport(true);
              } else if (onReport) {
                // Group thread fallback — keep existing behavior
                onClose();
                Alert.alert('Report conversation', 'Flag this conversation for review?', [
                  { text: 'Cancel', style: 'cancel' },
                  {
                    text: 'Report', style: 'destructive',
                    onPress: forThisAccount(() => onReport('Inappropriate conversation').catch(() => {})),
                  },
                ]);
              }
            }} />

            {/* Block — DM or Buddy booking */}
            {canUseReportSheet && <SheetRow danger Icon={UserX} label="Block user" onPress={handleBlock} />}

            {/* Leave — group only */}
            {(threadType === 'trip' || threadType === 'circle' || threadType === 'group' || threadType === 'event') && onLeave && (
              <SheetRow danger Icon={LogOut} label="Leave group" onPress={handleLeave} />
            )}

            {/* Delete for me */}
            {onDeleteForMe && <SheetRow danger Icon={Trash2} label="Delete for me" onPress={handleDeleteForMe} />}
          </View>
          </ScrollView>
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
