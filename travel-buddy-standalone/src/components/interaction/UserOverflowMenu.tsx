import React, { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { currentDiscoveryScope, onDiscoveryScopeChange } from '../../services/discoveryViewerScope.ts';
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
import { ROW_HANDOFF_MS, useMenuFocusScope } from './MenuFocusScope.tsx';
import { announceResult, holdAnnouncements, holdForWindowReturn, SPEAK_AFTER_FOCUS_MS } from './menuAnnouncements.ts';
import type { ReportReason } from '../../services/reports.ts';
import { color, space, radius, type as t } from '../../theme/tokens.ts'; import { tr } from '../../i18n/index.ts';

const focusReturn = { onSchedule: holdForWindowReturn };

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

/** Longer than any sheet takes to close. */
const CLOSING_LIMIT_MS = 1000;

const currentViewer = () => currentDiscoveryScope().viewer;

export function UserOverflowMenu(props: UserOverflowMenuProps) {
  // A recycled row or another viewer must never inherit a confirmation or report.
  // Key by viewer, not epoch: a confirmed block or mute moves the epoch, which would
  // discard this menu before it could return focus or announce the result.
  const viewer = useSyncExternalStore(onDiscoveryScopeChange, currentViewer, currentViewer);
  return <UserMenuForTarget key={JSON.stringify([viewer ?? null, props.userId])} {...props} />;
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
  const viewer = useRef(currentViewer()).current;
  const announce = (message: string) => announceResult(message, viewer);

  const afterDismiss = useRef<(() => void) | null>(null);
  function selectAction(open: () => void) {
    if (afterDismiss.current) return;
    setConfirmationFailed(false);
    if (Platform.OS === 'ios') { afterDismiss.current = open; closingSince.current = Date.now(); }
    setMenuOpen(false);
    if (Platform.OS !== 'ios') open();
  }

  function finishDismiss() {
    const show = afterDismiss.current;
    afterDismiss.current = null;
    // A chosen action owns focus. Otherwise return it to the opener.
    if (show) show();
    else settled();
  }

  const [menuOpen, setMenuOpen] = useState(false);
  const [confirmationFailed, setConfirmationFailed] = useState(false);
  const [blockOpen, setBlockOpen] = useState(false);
  const [muteOpen, setMuteOpen] = useState(false);
  const [restrictOpen, setRestrictOpen] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  const anyOpen = menuOpen || blockOpen || muteOpen || restrictOpen || reportOpen;
  const focus = useMenuFocusReturn(anyOpen, focusReturn);
  const name = displayName.trim() || tr('ui.thisTraveler');
  const result = useRef<string | null>(null);
  const isOpen = useRef(false);
  const closing = useRef(false);
  const closingSince = useRef(0);
  const reopen = useRef(false);
  const removing = useRef(false);
  const inFlight = useRef(false);

  /** iOS drops a Modal shown while the last one is closing. Wait for it, but not forever. */
  function openMenu() {
    if ((closing.current || afterDismiss.current) && Date.now() - closingSince.current < CLOSING_LIMIT_MS) {
      reopen.current = closing.current;
      return;
    }
    afterDismiss.current = null;
    reopen.current = false;
    scope?.using(userId);
    setMenuOpen(true);
  }
  function cancel(close: (open: boolean) => void) {
    focus.request();
    closing.current = Platform.OS === 'ios';
    closingSince.current = Date.now();
    close(false);
  }
  /** The sheet is off screen: return focus first, since moving it interrupts speech. */
  function settled() {
    closing.current = false;
    holdAnnouncements();
    if (reopen.current) openMenu();
    else if (Platform.OS !== 'android') focus.onDismiss();
    flushResult();
  }
  function flushResult() {
    if (result.current) announce(result.current);
    result.current = null;
  }
  /** A confirmed change. Focus stays put if the traveler closed the sheet while waiting. */
  function finish(message: string, close: (open: boolean) => void) {
    if (!isOpen.current && !closing.current) { announce(message); return; }
    result.current = message;
    if (isOpen.current) cancel(close);
  }
  useLayoutEffect(() => {
    const wasOpen = isOpen.current;
    isOpen.current = anyOpen;
    if (anyOpen) { closing.current = false; holdAnnouncements(); }
    // iOS settles on the native dismissal event instead.
    else if (wasOpen && Platform.OS !== 'ios') settled();
  }, [anyOpen]);

  // The button can disappear while focus is in its menu, usually because a block hides the row.
  const scope = useMenuFocusScope();
  useLayoutEffect(() => {
    if (isAlreadyBlocked) return;
    removing.current = false;
    const unregister = scope?.register(userId, { opener: focus.opener, isOpen: () => isOpen.current, cancelReturn: focus.cancelReturn });
    return () => {
      unregister?.();
      if (isOpen.current || closing.current || afterDismiss.current || inFlight.current || removing.current) scope?.leave(userId);
    };
  }, [scope, userId, isAlreadyBlocked, focus.opener, focus.cancelReturn]);

  // After the row effect, whose cleanup reads these. A screen that goes away takes its sheet
  // with it, so no dismissal will arrive: a result still in flight is announced directly.
  const lastFlush = useRef(flushResult);
  useLayoutEffect(() => { lastFlush.current = flushResult; });
  useLayoutEffect(() => () => {
    if (isOpen.current || closing.current) holdAnnouncements();
    isOpen.current = false;
    closing.current = false;
    lastFlush.current();
  }, []);

  const { doBlock, loading: blocking } = useBlockUser();
  const { doMute, doUnmute, loading: muting } = useMuteUser();
  const { doRestrict, doUnrestrict, loading: restricting } = useRestrictUser();
  const { doReport, loading: reporting } = useReportUser();

  const busy = blocking || muting || restricting || reporting;
  async function confirm(couldNot: string, request: () => Promise<boolean>, close: () => void, success: () => void) {
    if (inFlight.current) return;
    inFlight.current = true;
    setConfirmationFailed(false);
    try {
      const confirmed = await request();
      if (currentViewer() !== viewer) return;
      if (confirmed) { close(); success(); }
      else {
        setConfirmationFailed(true);
        // iOS has no live regions, so the sheet's alert text is not read there.
        if (!isOpen.current) announce(couldNot);
        else if (Platform.OS === 'ios') announce(tr('ui.couldNotConfirmChangeTryAgain'));
      }
    } finally {
      inFlight.current = false;
    }
  }

  function handleBlock() {
    void confirm(tr('ui.couldNotBlockName', { name }), () => doBlock(userId), () => {
      removing.current = true;
      setBlockOpen(false);
      // This component is about to go. Speak after focus has reached another element.
      if (Platform.OS === 'android') holdForWindowReturn();
      else holdAnnouncements(ROW_HANDOFF_MS + SPEAK_AFTER_FOCUS_MS);
      announce(tr('ui.blocked', { name }));
    }, () => onBlockSuccess?.(userId));
  }

  function handleMuteToggle() {
    void confirm(isMuted ? tr('ui.couldNotUnmuteName', { name }) : tr('ui.couldNotMuteName', { name }), () => isMuted ? doUnmute(userId) : doMute(userId),
      () => finish(isMuted ? tr('ui.nameUnmuted', { name }) : tr('ui.nameMuted', { name }), setMuteOpen), () => onMuteSuccess?.(userId, !isMuted));
  }

  function handleRestrictToggle() {
    void confirm(isRestricted ? tr('ui.couldNotUnrestrictName', { name }) : tr('ui.couldNotRestrictName', { name }), () => isRestricted ? doUnrestrict(userId) : doRestrict(userId),
      () => finish(isRestricted ? tr('ui.nameUnrestricted', { name }) : tr('ui.nameRestricted', { name }), setRestrictOpen), () => onRestrictSuccess?.(userId, !isRestricted));
  }

  function handleReport(reason: ReportReason, details?: string) {
    void confirm(tr('ui.couldNotReportName', { name }), () => doReport({ targetUserId: userId, reason, details }),
      () => finish(tr('ui.reportSent'), setReportOpen), () => onReportSuccess?.(userId));
  }

  if (isAlreadyBlocked) return null;

  return (
    <>
      <Pressable
        ref={focus.opener}
        accessibilityRole="button"
        accessibilityLabel={tr('ui.moreOptionsFor', { displayName: displayName.trim() || tr('ui.thisTraveler2') })}
        disabled={busy}
        accessibilityState={{ expanded: menuOpen, busy, disabled: busy }}
        onPress={openMenu}
        hitSlop={8}
        style={styles.trigger}
      >
        <MoreVertical size={iconSize} color={iconColor ?? color.mute} />
      </Pressable>

      <Modal onDismiss={finishDismiss} onShow={() => holdAnnouncements()} visible={menuOpen} transparent animationType="fade" onRequestClose={() => cancel(setMenuOpen)}>
        <Pressable accessible={false} style={styles.backdrop} onPress={() => cancel(setMenuOpen)}>
          <Pressable accessible={false} accessibilityViewIsModal onAccessibilityEscape={() => cancel(setMenuOpen)} style={styles.menu} onPress={(e) => e.stopPropagation()}>
            <Text accessibilityRole="header" style={styles.menuTitle} numberOfLines={1}>{displayName}</Text>

            <Pressable accessibilityRole="button" accessibilityLabel={isMuted ? tr('common.unmute') : tr('common.mute')} style={styles.menuItem} onPress={() => selectAction(() => setMuteOpen(true))}>
              <Text style={styles.menuItemText}>{isMuted ? tr('ui.unmute') : tr('ui.mute')}</Text>
            </Pressable>

            <Pressable accessibilityRole="button" accessibilityLabel={isRestricted ? tr('ui.unrestrict') : tr('ui.restrict')} style={styles.menuItem} onPress={() => selectAction(() => setRestrictOpen(true))}>
              <Text style={styles.menuItemText}>{isRestricted ? tr('ui.unrestrict2') : tr('ui.restrict2')}</Text>
            </Pressable>

            <Pressable accessibilityRole="button" accessibilityLabel={tr('common.report')} style={styles.menuItem} onPress={() => selectAction(() => setReportOpen(true))}>
              <Text style={styles.menuItemText}>{tr('ui.report')}</Text>
            </Pressable>

            <View style={styles.separator} />

            <Pressable accessibilityRole="button" accessibilityLabel={tr('common.block')} style={styles.menuItem} onPress={() => selectAction(() => setBlockOpen(true))}>
              <Text style={[styles.menuItemText, styles.destructive]}>{tr('ui.block2')}</Text>
            </Pressable>

            <Pressable accessibilityRole="button" style={[styles.menuItem, styles.cancelItem]} onPress={() => cancel(setMenuOpen)}>
              <Text style={styles.menuItemText}>{tr('common.cancel')}</Text>
            </Pressable>
          </Pressable>
        </Pressable>
      </Modal>

      <BlockUserConfirmSheet
        visible={blockOpen}
        displayName={displayName}
        onConfirm={handleBlock}
        onCancel={() => cancel(setBlockOpen)}
        onDismiss={settled}
        loading={blocking}
        failed={confirmationFailed}
      />
      <MuteUserSheet
        visible={muteOpen}
        displayName={displayName}
        isMuted={isMuted}
        onConfirm={handleMuteToggle}
        onCancel={() => cancel(setMuteOpen)}
        onDismiss={settled}
        loading={muting}
        failed={confirmationFailed}
      />
      <RestrictUserSheet
        visible={restrictOpen}
        displayName={displayName}
        isRestricted={isRestricted}
        onConfirm={handleRestrictToggle}
        onCancel={() => cancel(setRestrictOpen)}
        onDismiss={settled}
        loading={restricting}
        failed={confirmationFailed}
      />
      <ReportUserSheet
        visible={reportOpen}
        displayName={displayName}
        onSubmit={handleReport}
        onCancel={() => cancel(setReportOpen)}
        onDismiss={settled}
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
