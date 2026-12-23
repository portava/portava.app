import { useCallback, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, Platform } from 'react-native';
import { router } from 'expo-router';
import { showAlert } from '../../lib/showAlert.ts';
import { currentAccountKey } from '../../services/observedOwnerSnapshot.ts';

/** For the sign shown while `checking`. */
export const SAFE_RETURN_CHECKING = 'Checking Safe Return…';

/** iOS can lose an alert that is raised while the setup form is still closing. */
const AFTER_FORM_MS = 400;

/** The sheet hands over an ID only, and an open timer can be running or missed: the list shows which. */
function tellTimer(title: string, message: string) {
  // Not `setup=1`: that would check for a timer again.
  showAlert(title, message, [
    { text: 'Close', style: 'cancel' },
    { text: 'View timer', onPress: () => router.push('/safety-history' as any) },
  ]);
}

/**
 * Safe Return setup from a screen that does not show the person's timer itself. The sheet stays
 * closed when a timer is already open, and closes when one was started, so without a word the
 * button that opened it looks dead. The word is a dialog, because the screen may be covered by then.
 *
 * Spread `sheet` onto a SafeReturnSetupSheet that stays mounted while it is visible, and show a
 * waiting sign while `checking`.
 */
export function useSafeReturnSetup() {
  const [visible, setVisible] = useState(false);
  const [checking, setChecking] = useState(false);
  const checkingNow = useRef(false);
  const open = useCallback(() => setVisible(true), []);
  const sheet = useMemo(() => ({
    onClose: () => setVisible(false),
    onCheckingChange: (value: boolean) => {
      if (value && !checkingNow.current && Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(SAFE_RETURN_CHECKING);
      checkingNow.current = value;
      setChecking(value);
    },
    onStarted: () => {
      if (checkingNow.current) {
        tellTimer('You already have a Safe Return timer', 'It is running, or its check-in was missed. No new timer was set up.');
        return;
      }
      // Also called for an older timer that a repeated check in the open form found, so nothing says "new".
      const account = currentAccountKey();
      setTimeout(() => {
        if (currentAccountKey() === account) tellTimer('You have a Safe Return timer', 'It was started now or earlier. View it to check its current status.');
      }, AFTER_FORM_MS);
    },
  }), []);
  return { open, checking, sheet: { visible, ...sheet } };
}
