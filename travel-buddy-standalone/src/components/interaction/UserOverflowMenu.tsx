import React, { useRef, useState } from 'react';
import { useInputAccountEpoch } from '../../platform/input-assistance/hooks/useInputAccountEpoch.ts';
import { View, Text, Pressable, Modal, StyleSheet, Platform } from 'react-native';
import { MoreVertical } from 'lucide-react-native';
import { useBlockUser } from '../../hooks/useBlockUser.ts';
import { useMuteUser } from '../../hooks/useMuteUser.ts';
import { useRestrictUser } from '../../hooks/useRestrictUser.ts';
import { useReportUser } from '../../hooks/useReportUser.ts';
import { useMenuFocusReturn } from '../../hooks/useMenuFocusReturn.ts';
import { useBlockedIds } from '../../context/BlockedIdsContext.tsx';
import { BlockUserConfirmSheet } from './BlockUserConfirmSheet.tsx';
import { MuteUserSheet } from './MuteUserSheet.tsx';
import { RestrictUserSheet } from './RestrictUserSheet.tsx';
import { ReportUserSheet } from './ReportUserSheet.tsx';
import type { ReportReason } from '../../services/reports.ts';
import { color, space, radius, type as t } from '../../theme/tokens.ts';

export interface UserOverflowMenuProps {
  userId: string;
  displayName: string;
  isMuted?: boolean;
  isRestricted?: boolean;
  onBlockSuccess?: (userId: string) => void;
  onMuteSuccess?: (userId: string, muted: boolean) => void;
  onRestrictSuccess?: (userId: string, restricted: boolean) => void;
  onReportSuccess?: (userId: string) => void;
  iconColor?: string;
  iconSize?: number;
}

export function UserOverflowMenu(props: UserOverflowMenuProps) {
  // A recycled row or another viewer must never inherit a confirmation or report.
  const epoch = useInputAccountEpoch();
  return <UserMenuForTarget key={JSON.stringify([epoch, props.userId])} {...props} />;
}

function UserMenuForTarget({
  userId,
  displayName,
  isMuted = false,
  isRestricted = false,
  onBlockSuccess,
  onMuteSuccess,
  onRestrictSuccess,
  onReportSuccess,
  iconColor,
  iconSize = 20,
}: UserOverflowMenuProps) {
  const { blockedIds } = useBlockedIds();
  const isAlreadyBlocked = blockedIds.has(userId);

  const afterDismiss = useRef<(() => void) | null>(null);
  function selectAction(open: () => void) {
    if (afterDismiss.current) return;
    setConfirmationFailed(false);
    if (Platform.OS === 'ios') afterDismiss.current = open;
    setMenuOpen(false);
    if (Platform.OS !== 'ios') open();
  }

  function finishDismiss() {
    const show = afterDismiss.current;
    afterDismiss.current = null;
    // A chosen action owns focus. Otherwise return it to the opener.
    if (show) show();
    else focus.onDismiss();
  }

  const [menuOpen, setMenuOpen] = useState(false);
  const [confirmationFailed, setConfirmationFailed] = useState(false);
  const [blockOpen, setBlockOpen] = useState(false);
  const [muteOpen, setMuteOpen] = useState(false);
  const [restrictOpen, setRestrictOpen] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  const focus = useMenuFocusReturn(menuOpen || blockOpen || muteOpen || restrictOpen || reportOpen);
  function cancel(close: (open: boolean) => void) {
    focus.request();
    close(false);
  }

  const { doBlock, loading: blocking } = useBlockUser();
  const { doMute, doUnmute, loading: muting } = useMuteUser();
  const { doRestrict, doUnrestrict, loading: restricting } = useRestrictUser();
  const { doReport, loading: reporting } = useReportUser();

  const inFlight = useRef(false);
  const busy = blocking || muting || restricting || reporting;
  async function confirm(request: () => Promise<boolean>, close: () => void, success: () => void) {
    if (inFlight.current) return;
    inFlight.current = true;
    setConfirmationFailed(false);
    try {
      if (await request()) { close(); success(); }
      else setConfirmationFailed(true);
    } finally {
      inFlight.current = false;
    }
  }

  function handleBlock() {
    void confirm(() => doBlock(userId), () => setBlockOpen(false), () => onBlockSuccess?.(userId));
  }

  function handleMuteToggle() {
    void confirm(() => isMuted ? doUnmute(userId) : doMute(userId),
      () => setMuteOpen(false), () => onMuteSuccess?.(userId, !isMuted));
  }

  function handleRestrictToggle() {
    void confirm(() => isRestricted ? doUnrestrict(userId) : doRestrict(userId),
      () => setRestrictOpen(false), () => onRestrictSuccess?.(userId, !isRestricted));
  }

  function handleReport(reason: ReportReason, details?: string) {
    void confirm(() => doReport({ targetUserId: userId, reason, details }),
      () => setReportOpen(false), () => onReportSuccess?.(userId));
  }

  if (isAlreadyBlocked) return null;

  return (
    <>
      <Pressable
        ref={focus.opener}
        accessibilityRole="button"
        accessibilityLabel={`More options for ${displayName.trim() || 'this traveler'}`}
        disabled={busy}
        accessibilityState={{ expanded: menuOpen, busy, disabled: busy }}
        onPress={() => { afterDismiss.current = null; setMenuOpen(true); }}
        hitSlop={8}
        style={styles.trigger}
      >
        <MoreVertical size={iconSize} color={iconColor ?? color.mute} />
      </Pressable>

      <Modal onDismiss={finishDismiss} visible={menuOpen} transparent animationType="fade" onRequestClose={() => cancel(setMenuOpen)}>
        <Pressable accessible={false} style={styles.backdrop} onPress={() => cancel(setMenuOpen)}>
          <Pressable accessible={false} accessibilityViewIsModal onAccessibilityEscape={() => cancel(setMenuOpen)} style={styles.menu} onPress={(e) => e.stopPropagation()}>
            <Text accessibilityRole="header" style={styles.menuTitle} numberOfLines={1}>{displayName}</Text>

            <Pressable accessibilityRole="button" accessibilityLabel={isMuted ? 'Unmute' : 'Mute'} style={styles.menuItem} onPress={() => selectAction(() => setMuteOpen(true))}>
              <Text style={styles.menuItemText}>{isMuted ? '🔊 Unmute' : '🔇 Mute'}</Text>
            </Pressable>

            <Pressable accessibilityRole="button" accessibilityLabel={isRestricted ? 'Unrestrict' : 'Restrict'} style={styles.menuItem} onPress={() => selectAction(() => setRestrictOpen(true))}>
              <Text style={styles.menuItemText}>{isRestricted ? '✅ Unrestrict' : '⚠️ Restrict'}</Text>
            </Pressable>

            <Pressable accessibilityRole="button" accessibilityLabel="Report" style={styles.menuItem} onPress={() => selectAction(() => setReportOpen(true))}>
              <Text style={styles.menuItemText}>🚩 Report</Text>
            </Pressable>

            <View style={styles.separator} />

            <Pressable accessibilityRole="button" accessibilityLabel="Block" style={styles.menuItem} onPress={() => selectAction(() => setBlockOpen(true))}>
              <Text style={[styles.menuItemText, styles.destructive]}>🚫 Block</Text>
            </Pressable>

            <Pressable accessibilityRole="button" style={[styles.menuItem, styles.cancelItem]} onPress={() => cancel(setMenuOpen)}>
              <Text style={styles.menuItemText}>Cancel</Text>
            </Pressable>
          </Pressable>
        </Pressable>
      </Modal>

      <BlockUserConfirmSheet
        visible={blockOpen}
        displayName={displayName}
        onConfirm={handleBlock}
        onCancel={() => cancel(setBlockOpen)}
        onDismiss={focus.onDismiss}
        loading={blocking}
        failed={confirmationFailed}
      />
      <MuteUserSheet
        visible={muteOpen}
        displayName={displayName}
        isMuted={isMuted}
        onConfirm={handleMuteToggle}
        onCancel={() => cancel(setMuteOpen)}
        onDismiss={focus.onDismiss}
        loading={muting}
        failed={confirmationFailed}
      />
      <RestrictUserSheet
        visible={restrictOpen}
        displayName={displayName}
        isRestricted={isRestricted}
        onConfirm={handleRestrictToggle}
        onCancel={() => cancel(setRestrictOpen)}
        onDismiss={focus.onDismiss}
        loading={restricting}
        failed={confirmationFailed}
      />
      <ReportUserSheet
        visible={reportOpen}
        displayName={displayName}
        onSubmit={handleReport}
        onCancel={() => cancel(setReportOpen)}
        onDismiss={focus.onDismiss}
        loading={reporting}
        failed={confirmationFailed}
      />
    </>
  );
}

const styles = StyleSheet.create({
  trigger: {
    padding: 4,
    minWidth: 32, minHeight: 32, alignItems: 'center', justifyContent: 'center',
  },
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.35)',
    justifyContent: 'flex-end',
  },
  menu: {
    backgroundColor: color.paperRaised,
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: radius.lg,
    padding: space.lg,
    gap: space.xs,
  },
  menuTitle: {
    ...t.heading,
    fontSize: 15,
    color: color.mute,
    textAlign: 'center',
    paddingBottom: space.sm,
  },
  menuItem: {
    minHeight: 48, justifyContent: 'center',
    padding: space.md,
    borderRadius: radius.md,
  },
  menuItemText: {
    fontSize: 15,
    color: color.ink,
  },
  destructive: {
    color: '#DC2626',
  },
  cancelItem: {
    backgroundColor: color.haze,
    alignItems: 'center',
    marginTop: space.sm,
  },
  separator: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: color.haze,
    marginVertical: space.xs,
  },
});
