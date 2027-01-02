import React, { useState, useEffect, type PropsWithChildren } from 'react';
import { Linking, StyleSheet, Text } from 'react-native';
import { CalendarClock, Mail } from 'lucide-react-native';
import { useSession } from '../context/SessionContext.tsx';
import { RoundButton } from './auth/RoundButton.tsx';
import { GateError, GateNote, GatePage, GateSecond, GateSecondButton, GateText, GateWait } from './GatePage.tsx';
import { reactivateAccount, cancelAccountDeletion } from '../services/profile.ts'; import { errorCopy } from '../lib/errorCopy.ts'; import { ACCOUNT_REVIEW_GUIDANCE, ACCOUNT_SUPPORT_EMAIL, accountAppealContact } from '../lib/accountAppealContact.ts';

function formatDate(iso: string | null): string {
  if (!iso) return 'soon';
  try {
    return new Date(iso).toLocaleDateString(undefined, {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    });
  } catch {
    return 'soon';
  }
}

function RecoveryScreen({ kind, deadline }: { kind: 'deactivation' | 'deletion'; deadline: string | null }) {
  const { signOut, refreshAccountStatus } = useSession();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now);
  const deadlineMs = deadline ? Date.parse(deadline) : NaN;
  const available = Number.isFinite(deadlineMs) && now < deadlineMs;
  const personal = kind === 'deactivation';
  useEffect(() => {
    const remaining = deadlineMs - Date.now();
    if (!(remaining > 0)) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.min(remaining, 2_147_483_647));
    return () => clearTimeout(timer);
  }, [deadlineMs, now]);

  async function handleRecovery() {
    if (!(Date.now() < deadlineMs)) { setNow(Date.now()); return; }
    setLoading(true);
    setError(null);
    try {
      const result = personal ? await reactivateAccount() : await cancelAccountDeletion();
      if (result.ok) await refreshAccountStatus();
      else setError(errorCopy(result.message, 'Recovery could not be confirmed. Please try again.'));
    } catch {
      setError('Recovery could not be confirmed. Please try again.');
    } finally { setLoading(false); }
  }

  const title = personal ? 'Reactivate my account' : 'Recover my profile';
  return (
    <GatePage
      title={personal ? 'Your account is deactivated' : 'Your profile is deleted'}
      hangs={personal}
      foot={<>
        {error ? <GateError>{error}</GateError> : null}
        <RoundButton title={title} look={available ? 'main' : 'soft'} busy={loading} disabled={loading || !available} onPress={handleRecovery} />
        <GateSecond><GateSecondButton title="Sign out" onPress={() => signOut()} /></GateSecond>
      </>}
    >
      <GateText>
        {personal
          ? 'Your profile stays hidden until you reactivate it. You can reactivate a personally deactivated account for one year.'
          : 'Your profile is hidden. You can recover it for 90 days unless an admin permanently deletes it. Admin recovery remains available until permanent deletion.'}
      </GateText>
      <GateNote icon={CalendarClock}>
        {available
          ? <>{personal ? 'Reactivate' : 'Recover your profile'} before <Text style={styles.date}>{formatDate(deadline)}</Text>. Your privacy settings still apply.</>
          : deadline
            ? 'Your self-service recovery period has ended. Contact an admin for help. Your account is not automatically permanently deleted.'
            : 'Self-service recovery is unavailable. Contact an admin to check whether your account can be recovered.'}
      </GateNote>
    </GatePage>
  );
}

/** The profile and its content are gone. The sign-in still works, because it is removed last. */
function DeletedScreen() {
  const { signOut } = useSession();
  return (
    <GatePage title="Your account was permanently deleted" foot={<RoundButton title="Sign out" look="ink" onPress={() => signOut()} />}>
      <GateText>
        It can no longer be recovered. Your sign-in is removed last, and that
        can take a while. You do not have to do anything.
      </GateText>
    </GatePage>
  );
}

/** How to ask for a review. The gate stands in the place of the whole app, so there is no way from here to the page "Account access & appeals". */
function AccountReviewContact() {
  const contact = accountAppealContact();
  const [failed, setFailed] = useState(false);
  async function open() {
    setFailed(false);
    try { await Linking.openURL(contact ?? `mailto:${ACCOUNT_SUPPORT_EMAIL}`); } // nothing about the account goes along
    catch { setFailed(true); }
  }
  return (
    <>
      {failed ? (
        <GateError>
          {contact ? 'Could not open the appeal service. Please try again.' : `Could not open your mail app. You can write to ${ACCOUNT_SUPPORT_EMAIL} from any device.`}
        </GateError>
      ) : null}
      <RoundButton title={contact ? 'Request an account review' : `Email ${ACCOUNT_SUPPORT_EMAIL}`} onPress={() => { void open(); }} />
    </>
  );
}

/**
 * No status. The server refused the sign-in, and only a new one helps; or it refused the account, which is banned or
 * suspended, and only support helps; or it could not be asked, and asking again may.
 */
function StatusErrorScreen() {
  const { signOut, refreshAccountStatus, statusRefusal } = useSession();
  const signInRefused = statusRefusal === 'unauthenticated', restricted = statusRefusal === 'forbidden', other = signInRefused || restricted; // something else than trying again is offered first
  const [retrying, setRetrying] = useState(false);

  async function handleRetry() {
    setRetrying(true);
    await refreshAccountStatus();
    setRetrying(false);
  }

  return (
    <GatePage
      title={restricted ? 'Your account is restricted' : "Couldn't verify your account"}
      foot={<>
        {signInRefused ? <RoundButton title="Sign in again" onPress={() => signOut()} /> : restricted ? <AccountReviewContact /> : null}
        {other ? null : <RoundButton title="Try again" busy={retrying} disabled={retrying} onPress={handleRetry} />}
        <GateSecond>
          {other ? <GateSecondButton title="Try again" busy={retrying} disabled={retrying} onPress={handleRetry} /> : null}
          <GateSecondButton title="Sign out" onPress={() => signOut()} />
        </GateSecond>
      </>}
    >
      <GateText selectable={restricted}>
        {signInRefused
          ? 'Your sign-in is no longer valid. Please sign in again.'
          : restricted
          ? `You cannot use the app at the moment. If you have questions or think this is a mistake, ${accountAppealContact() ? 'ask for a review' : `write to ${ACCOUNT_SUPPORT_EMAIL}`}.`
          : 'We were unable to confirm your account status. Please check your connection and try again.'}
      </GateText>
      {restricted ? <GateNote icon={Mail}>{ACCOUNT_REVIEW_GUIDANCE}</GateNote> : null}
    </GatePage>
  );
}

/**
 * AccountStatusGate — wraps the entire authenticated app tree.
 *
 * Behaviour:
 *  - Unauthenticated users pass straight through (auth stack renders normally).
 *  - Authenticated users wait behind a loading screen until the status is known
 *    so we never show the home screen before knowing the account is 'active'.
 *  - null (no status) → show a blocking screen, to try again, to sign in again after a refused sign-in, or to ask for a review when the account is restricted — fail-closed: we cannot
 *    confirm the account is active so we do not let the user through.
 *  - 'deactivated'       → show reactivation interstitial.
 *  - 'pending_deletion'  → show cancellation interstitial. Without a deadline once the deletion was claimed: recovery is closed then.
 *  - 'deleted'           → say that the account is gone. The server sends this until the sign-in is removed too, and that can wait for a payment.
 *  - 'active'            → render children.
 */
export function AccountStatusGate({ children }: PropsWithChildren) {
  const { isAuthed, accountStatus, accountStatusLoaded, reactivateUntil, selfRecoverableUntil } = useSession();

  if (!isAuthed) {
    return <>{children}</>;
  }

  if (!accountStatusLoaded) {
    return <GateWait />;
  }

  // Status fetch failed — cannot confirm account is active; block and offer retry.
  if (accountStatus === null) {
    return <StatusErrorScreen />;
  }

  if (accountStatus === 'pending_deletion') {
    return <RecoveryScreen kind="deletion" deadline={selfRecoverableUntil ?? null} />;
  }

  if (accountStatus === 'deactivated') {
    return <RecoveryScreen kind="deactivation" deadline={reactivateUntil ?? null} />;
  }

  // A clear answer of the server, and trying again changes nothing. AccountStatus does not list it.
  if ((accountStatus as string) === 'deleted') {
    return <DeletedScreen />;
  }

  // Only positively confirmed 'active' renders the app.
  // Any unknown future status routes to the error/retry screen.
  if (accountStatus === 'active') {
    return <>{children}</>;
  }

  return <StatusErrorScreen />;
}

const styles = StyleSheet.create({ date: { fontWeight: '800' } });
