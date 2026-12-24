import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, Platform } from 'react-native';
import { router } from 'expo-router';
import { showAlert } from '../../lib/showAlert.ts';
import { currentAccountKey } from '../../services/observedOwnerSnapshot.ts'; import { tr } from '../../i18n/index.ts';

/** For the sign shown while `checking`. */
export const SAFE_RETURN_CHECKING = tr('safety.checkingSafeReturn');
const SAFE_RETURN_STILL_CHECKING = tr('safety.stillChecking');

/** iOS can lose an alert that is raised while the setup form is still closing. */
const AFTER_FORM_MS = 400;

/** The sheet hands over an ID only, and an open timer can be running or missed: the list shows which. */
function tellTimer(title: string, message: string, onAnswered: () => void) {
  // Not `setup=1`: that would check for a timer again.
  showAlert(title, message, [
    { text: tr('common.close'), style: 'cancel', onPress: onAnswered },
    { text: tr('safety.viewTimer'), onPress: () => { onAnswered(); router.push('/safety-history' as any); } },
  ]);
}

/** Ends the check that is on its way, if there is one. */
let endCheck: (() => void) | null = null;

/**
 * For a place that opens another sheet: the answer of a check still on its way would open the setup form over it.
 * iOS refuses a second sheet on the same screen, and the form would be lost without a word.
 */
export function endSafeReturnCheck(): void {
  endCheck?.();
}

/**
 * Safe Return setup from a button. The sheet stays closed when a timer is already open, and closes
 * when one was started, so without a word the button that opened it looks dead. The word is a dialog,
 * because the screen may be covered by then.
 *
 * Spread `sheet` onto a SafeReturnSetupSheet that stays mounted while it is visible, and show a
 * waiting sign while `checking` (`sign` is its text). That sign is never a sheet of its own: iOS loses
 * a form that is asked for while another sheet is still coming in, and the whole app stands still once a
 * sheet that waits for another one to leave is taken away before its turn.
 * `isTelling` says whether that dialog is open or about to be: a text that must be read now can be
 * missed behind it.
 *
 * `onTimer` is for a page that shows the person's timer itself: it is called for every timer that is
 * found or started, to read it again. Such a page needs no dialog about the one that was just started.
 */
export function useSafeReturnSetup(onTimer?: () => void) {
  const [form, setForm] = useState<'closed' | 'anew' | 'open'>('closed');
  const [checking, setChecking] = useState<false | 'now' | 'slow'>(false);
  const checkingNow = useRef(false);
  const telling = useRef(false);
  const isTelling = useCallback(() => telling.current, []);
  const open = useCallback(() => {
    // On Android another dialog may have replaced the last one, without a press on any of its buttons.
    telling.current = false;
    // The button can be pressed, so a form that should be open is not on the screen: the check starts anew.
    const checkingAlready = checkingNow.current;
    setForm(now => now === 'closed' ? 'open' : checkingAlready ? now : 'anew');
  }, []);
  // The sheet has gone for one drawing by now, so this opens a new one.
  useLayoutEffect(() => { if (form === 'anew') setForm('open'); }, [form]);
  const onClose = useCallback(() => setForm('closed'), []);
  const sheet = useMemo(() => ({
    onClose,
    onCheckingChange: (value: boolean) => {
      if (value) {
        // Two places of one screen can each ask. Only the last one gets its form.
        if (endCheck !== onClose) endCheck?.();
        endCheck = onClose;
      } else if (endCheck === onClose) endCheck = null;
      if (value && !checkingNow.current && Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(SAFE_RETURN_CHECKING);
      checkingNow.current = value;
      setChecking(value && 'now');
    },
    onSlowCheck: () => setChecking(now => now && 'slow'),
    onStarted: () => {
      onTimer?.();
      if (onTimer && !checkingNow.current) return;
      const answered = () => { telling.current = false; };
      telling.current = true;
      if (checkingNow.current) {
        tellTimer(tr('safety.youAlreadyHaveSafeReturnTimer'), tr('safety.itRunningCheckMissedNoNewTimer'), answered);
        return;
      }
      // Also called for an older timer that a repeated check in the open form found, so nothing says "new".
      const account = currentAccountKey();
      setTimeout(() => {
        if (currentAccountKey() === account) tellTimer(tr('safety.youHaveSafeReturnTimer'), tr('safety.itStartedNowEarlierViewCheckCurrent'), answered);
        else answered();
      }, AFTER_FORM_MS);
    },
  }), [onClose, onTimer]);
  const sign = checking === 'slow' ? SAFE_RETURN_STILL_CHECKING : checking ? SAFE_RETURN_CHECKING : null;
  return { open, checking: checking !== false, sign, isTelling, sheet: { visible: form === 'open', ...sheet } };
}
