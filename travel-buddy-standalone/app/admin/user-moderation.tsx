/**
 * Admin — User moderation.
 *
 * Look up a user by email or handle, inspect their account state and
 * restriction/report history, and apply or lift moderation actions
 * (warn / restrict / suspend / ban / restore / restrict-bio /
 * restrict-messaging / restrict-visibility / hide-posts).
 *
 * Every mutating action requires an explicit reason (except warn and
 * restore, which the backend treats as optional) and — since none of these
 * actions has an "undo" of its own besides /restore — every one of them is
 * gated behind the ReasonPromptModal's destructive styling, with an extra
 * native confirm step for suspend/ban. The API computes enforcement from
 * user_account_states, separately from the profile lifecycle.
 */
import React, { useCallback, useRef, useState } from 'react';
import { Alert, Text, View } from 'react-native';
import { Ban, EyeOff, Lock, LockOpen, MessageSquareOff, PauseCircle, RotateCcw, Search, ShieldOff, TriangleAlert, UserRoundCheck, UserRoundSearch, UserRoundX, type LucideIcon } from 'lucide-react-native';
import {
  AdminActions, AdminButton, AdminChecking, AdminEmpty, AdminError, AdminFacts, AdminFigures, AdminLoading, AdminNoAccess, AdminNotice, AdminPage, AdminPanel, AdminRow, AdminScroll, AdminSearch, AdminSection, StatusWord, adminLook, inWords, useAdminWide,
} from '../../src/components/admin/AdminKit';
import { brand, voice } from '../../src/theme/brand';
import { router, useLocalSearchParams } from 'expo-router'; import { returnToPreviousScreen } from '../../src/components/ui/RouteBackButton.tsx';
import { useSession } from '../../src/context/SessionContext';
import { usePrivateSurfaceKey } from '../../src/hooks/usePrivateSurfaceKey.ts';
import { captureMessagingOwnerRequest, type MessagingOwnerRequest } from '../../src/services/messagingOwnerRequest.ts';
import { useRequireAdmin } from '../../src/hooks/useRequireAdmin'; import { primaryIdentityText } from '../../src/lib/displayIdentity';
import { ReasonPromptModal } from '../../src/components/ReasonPromptModal'; import { staffErrorCopy } from '../../src/lib/errorCopy.ts';
import {
  lookupUser,
  fetchUserSummary,
  warnUser,
  restrictUser,
  suspendUser,
  banUser,
  restoreUser,
  reactivateUserProfile,
  restrictBio,
  restrictMessaging,
  restrictVisibility,
  hidePosts,
  liftProfileRestrictions,
  readModerationReportHandoff,
  type ModerationReportHandoff,
  type UserSummary,
} from '../../src/services/adminUsers'; import { BAN_OFFENCES } from '../../src/services/adminReturningAccounts'; import { dayOnly, dayTime } from '../../src/lib/dateTime/dayTime.ts';

type ActionSlug =
  | 'warn' | 'restrict' | 'suspend' | 'ban' | 'restore' | 'reactivate-profile' | 'lift-profile-restrictions'
  | 'restrict-bio' | 'restrict-messaging' | 'restrict-visibility' | 'hide-posts';

interface ActionDef {
  slug: ActionSlug;
  label: string;
  destructive: boolean;
  requireReason: boolean;
  promptMessage: string;
  /** Extra native confirm before the reason prompt even opens. */
  confirmFirst?: string;
}

const ACTIONS: ActionDef[] = [
  { slug: 'warn',    label: 'Warn',    destructive: false, requireReason: false, promptMessage: 'Optional note for the warning (visible in the audit trail).' },
  { slug: 'restrict', label: 'Restrict interactions', destructive: true, requireReason: true, promptMessage: 'Why is this user being restricted?' },
  {
    slug: 'suspend', label: 'Suspend', destructive: true, requireReason: true,
    promptMessage: 'Why is this account being suspended?',
    confirmFirst: 'This suspends access until an admin lifts the restriction. Continue?',
  },
  {
    slug: 'ban', label: 'Ban', destructive: true, requireReason: true,
    promptMessage: 'Why is this account being permanently banned?',
    confirmFirst: 'This permanently bans the account. It can only be reversed with “Lift ban or suspension”. Continue?',
  },
  { slug: 'restore', label: 'Lift ban or suspension', destructive: false, requireReason: false, promptMessage: 'Optional note for lifting bans and suspensions. This does not reactivate a deactivated profile; deletion requests stay in place.' },
  { slug: 'reactivate-profile', label: 'Reactivate profile', destructive: false, requireReason: true, promptMessage: 'Why should this deactivated profile be recovered? Separate bans and suspensions remain in force.' },
  { slug: 'lift-profile-restrictions', label: 'Lift profile restrictions', destructive: false, requireReason: false, promptMessage: 'Optional note for lifting a forced private profile, a locked bio, restricted messaging and hidden posts together. This person can start conversations again right away, unless another restriction prevents it. The settings stay as they are until this person changes them.' },
  { slug: 'restrict-bio', label: 'Clear & lock bio', destructive: true, requireReason: true, promptMessage: 'Why is the bio being cleared? The text is deleted for good, and this person cannot write a new one until you lift the profile restrictions.' },
  { slug: 'restrict-messaging', label: 'Restrict messaging', destructive: true, requireReason: true, promptMessage: 'Why is messaging being restricted? This person can still reply, but cannot start new conversations, propose changes to a group trip, submit public content or have posts boosted. They can appeal.' },
  { slug: 'restrict-visibility', label: 'Force profile private', destructive: true, requireReason: true, promptMessage: 'Why is the profile being forced private?' },
  { slug: 'hide-posts', label: 'Hide all posts', destructive: true, requireReason: true, promptMessage: 'Why are this user\u2019s posts being hidden?' },
];

const ACTION_ICON: Record<ActionSlug, LucideIcon> = {
  warn: TriangleAlert, restrict: ShieldOff, suspend: PauseCircle, ban: Ban, restore: RotateCcw, 'reactivate-profile': UserRoundCheck,
  'restrict-bio': UserRoundX, 'restrict-messaging': MessageSquareOff, 'restrict-visibility': Lock, 'hide-posts': EyeOff, 'lift-profile-restrictions': LockOpen,
};

function runAction(slug: ActionSlug, userId: string, reason: string, current: () => boolean, reportId?: string, deactivationId: string | null = null, offence?: string) {
  const r = reason || null;
  switch (slug) {
    case 'warn':                return warnUser(userId, r, reportId, current);
    case 'restrict':             return restrictUser(userId, reason, reportId, current);
    case 'suspend':              return suspendUser(userId, reason, undefined, reportId, current);
    case 'ban':                  return banUser(userId, reason, reportId, current, offence);
    case 'restore':              return restoreUser(userId, r, current);
    case 'reactivate-profile':   return reactivateUserProfile(userId, reason, deactivationId, current);
    case 'lift-profile-restrictions': return liftProfileRestrictions(userId, r, current);
    case 'restrict-bio':         return restrictBio(userId, reason, current);
    case 'restrict-messaging':   return restrictMessaging(userId, reason, current);
    case 'restrict-visibility':  return restrictVisibility(userId, reason, current);
    case 'hide-posts':           return hidePosts(userId, reason, current);
  }
}

export default function UserModerationScreen() {
  'use no memo'; const adminLoading = useRequireAdmin();
  const { isAuthed, userId, role, loading, roleLoaded } = useSession();
  const scope = usePrivateSurfaceKey();
  const [operator] = useState(captureMessagingOwnerRequest);
  const params = useLocalSearchParams<{ userId?: string | string[]; reportId?: string | string[] }>();
  const handoff = readModerationReportHandoff(params.userId, params.reportId);
  const invalidHandoff = !handoff && (params.userId !== undefined || params.reportId !== undefined);
  if (adminLoading || loading || !roleLoaded) return <AdminChecking />;
  if (!isAuthed || role !== 'admin') return null;
  if (!operator?.isCurrent() || operator.ownerId !== userId) {
    return <AdminNoAccess title="Open this page again" message="It was opened for another sign-in, so nothing is shown.">
      <AdminButton label="Return to the admin console" tone="primary" onPress={() => router.replace('/admin/console')} />
    </AdminNoAccess>;
  }
  return <UserModerationForm operator={operator} key={JSON.stringify([scope, params.userId, params.reportId])} initialHandoff={handoff} invalidHandoff={invalidHandoff} />;
}

const REPORT_ACTIONS: readonly ActionSlug[] = ['warn', 'restrict', 'suspend', 'ban'];
type PendingAction = ActionDef & { userId: string; reportId?: string; revision: number; deactivationId: string | null };

function UserModerationForm({ operator, initialHandoff, invalidHandoff }: { operator: MessagingOwnerRequest; initialHandoff: ModerationReportHandoff | null; invalidHandoff: boolean }) {

  const [query, setQuery]         = useState('');
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(invalidHandoff ? 'Invalid report handoff. Return to the report queue and select a reported user.' : null);
  const [userId, setUserId]       = useState<string | null>(initialHandoff?.userId ?? null);
  const [reportId, setReportId]   = useState<string | undefined>(initialHandoff?.reportId);
  const [summary, setSummary]     = useState<UserSummary | null>(null);
  const [loadingSummary, setLoadingSummary] = useState(false);
  const [pendingAction, setPendingAction]   = useState<PendingAction | null>(null);
  const [actioning, setActioning] = useState<ActionSlug | null>(null);
  const revisionRef = useRef(0);
  const mountedRef = useRef(true);
  const actioningRef = useRef(false);
  const initialUserId = initialHandoff?.userId;
  const current = useCallback(() => mountedRef.current && operator.isCurrent(), [operator]);

  const loadSummary = useCallback(async (id: string, revision: number) => {
    if (!current() || revision !== revisionRef.current) return;
    setLoadingSummary(true);
    setSummary(null);
    setSearchError(null);
    try {
      const res = await fetchUserSummary(id);
      if (!current() || revision !== revisionRef.current) return;
      if (res.ok) {
        setSummary(res.data);
      } else {
        setSearchError(staffErrorCopy(res.error, 'The account could not be loaded.'));
      }
    } catch (error) {
      if (current() && revision === revisionRef.current) setSearchError(staffErrorCopy(error, 'Could not load user summary'));
    } finally {
      if (current() && revision === revisionRef.current) setLoadingSummary(false);
    }
  }, [current]);

  React.useLayoutEffect(() => {
    mountedRef.current = true;
    const revision = ++revisionRef.current;
    if (initialUserId) void loadSummary(initialUserId, revision);
    return () => { mountedRef.current = false; };
  }, [initialUserId, loadSummary]);

  const resetTarget = () => {
    revisionRef.current++;
    setUserId(null);
    setReportId(undefined);
    setSummary(null);
    setPendingAction(null);
    setSearchError(null);
    setLoadingSummary(false);
    setSearching(false);
    return revisionRef.current;
  };

  const onSearch = async () => {
    const trimmed = query.trim();
    if (!current() || !trimmed) return;
    const revision = resetTarget();
    setSearching(true);
    try {
      const isEmail = trimmed.includes('@');
      const res = await lookupUser(isEmail ? { email: trimmed } : { handle: trimmed });
      if (!current() || revision !== revisionRef.current) return;
      if (!res.ok) { setSearchError(staffErrorCopy(res.error, 'The account could not be looked up. Please try again.')); return; }
      const id = res.data.profile.id;
      setUserId(id);
      await loadSummary(id, revision);
    } catch (error) {
      if (current() && revision === revisionRef.current) setSearchError(staffErrorCopy(error, 'Could not look up user'));
    } finally {
      if (current() && revision === revisionRef.current) setSearching(false);
    }
  };

  const cancelPending = (revision: number) => {
    if (!current() || revision !== revisionRef.current) return;
    revisionRef.current++;
    setPendingAction(null);
  };

  const beginAction = (def: ActionDef) => {
    if (!current() || actioningRef.current || !userId || !summary || (reportId && !REPORT_ACTIONS.includes(def.slug))) return;
    const revision = ++revisionRef.current;
    const pending = { ...def, userId, reportId, revision, deactivationId: summary.accountStates.find(state => state.state === 'deactivated')?.id ?? null };
    setPendingAction(null);
    if (def.confirmFirst) {
      const who = summary.profile.handle ?? summary.profile.username;
      Alert.alert(`${def.label} ${who ? `@${who}` : 'this account'}?`, def.confirmFirst, [
        { text: 'Cancel', style: 'cancel', onPress: () => cancelPending(revision) },
        { text: 'Continue', style: 'destructive', onPress: () => {
          if (current() && revision === revisionRef.current) setPendingAction(pending);
        } },
      ]);
    } else {
      setPendingAction(pending);
    }
  };

  const onSubmitAction = async (reason: string, offence?: string) => {
    const def = pendingAction;
    if (!current() || !def || def.revision !== revisionRef.current || actioningRef.current) return;
    const revision = ++revisionRef.current;
    actioningRef.current = true;
    setPendingAction(null);
    setActioning(def.slug);
    const active = () => current() && revision === revisionRef.current;
    const checkHistory = () => {
      setSummary(null);
      setSearchError('The change could not be confirmed. Reload the account and check its history before trying again.');
    };
    try {
      const res = await runAction(def.slug, def.userId, reason, active, def.reportId, def.deactivationId, offence);
      if (!current() || revision !== revisionRef.current) return;
      if (!res.ok) {
        if (res.denied) {
          setQuery('');
          resetTarget();
          setSearchError('Admin access could not be verified. Return to the admin console.');
        } else if (def.slug === 'restore' && res.reason === 'restriction_lifted_unlock_failed') {
          Alert.alert('Restriction lifted, sign-in still locked', 'Review the account and press “Lift ban or suspension” again to unlock sign-in.');
          await loadSummary(def.userId, revision);
        } else if (res.uncertain) checkHistory();
        else Alert.alert(`${def.label} failed`, staffErrorCopy(res.error, 'The change was not made.'));
      } else {
        if ((def.slug === 'suspend' || def.slug === 'ban')
          && (!('sessionLock' in res.data) || res.data.sessionLock !== 'locked')) {
          Alert.alert('Sign-in lock not confirmed', 'The account restriction was applied. Check sign-in access separately before taking another action.');
        }
        await loadSummary(def.userId, revision);
      }
    } catch {
      if (active()) checkHistory();
    } finally {
      actioningRef.current = false;
      if (current()) setActioning(null);
    }
  };

  const profile = summary?.profile;
  const access = summary?.accessSnapshot;
  const restriction = access?.restriction?.kind;
  const currentStatus = restriction === 'banned' || restriction === 'suspended' ? restriction
    : restriction !== 'none' ? 'Access unknown'
    : access?.interactionsRestricted ? 'restricted' : profile?.account_status ?? 'unknown';

  const allowed = !summary ? [] : ACTIONS.filter(def => def.slug !== 'reactivate-profile' || (profile?.account_status === 'deactivated' && summary?.accountStates.every(state => state.state !== 'deactivated' || Boolean(state.id)))).filter((def) => !reportId || REPORT_ACTIONS.includes(def.slug)).filter((def) => !(summary.ownAccount && def.slug === 'restore'));
  const buttons = (defs: ActionDef[]) => (
    <AdminActions>
      {defs.map((def) => (
        <AdminButton key={def.slug} label={def.label} icon={ACTION_ICON[def.slug]} tone={def.destructive ? 'danger' : 'neutral'} busy={actioning === def.slug}
          onPress={() => beginAction(def)} disabled={actioning != null} testID={`action-${def.slug}`} />
      ))}
    </AdminActions>
  );

  return (
    <AdminPage
      title="User moderation" onBack={() => returnToPreviousScreen('/admin/content-reports')}
      top={<View style={look.search}>
        <AdminSearch style={look.box} value={query} onChangeText={(value) => { setQuery(value); resetTarget(); }} onClear={() => { setQuery(''); resetTarget(); }}
          label="Email or @handle" placeholder="Email or @handle" onSubmit={onSearch} testID="user-search-input" />
        <AdminButton label="Search" icon={Search} tone="primary" large busy={searching} onPress={onSearch} disabled={searching} testID="user-search-btn" />
      </View>}
    >
      <AdminScroll style={look.page}>
        {reportId ? (
          <AdminNotice tone="warn" action={<AdminButton label="Cancel report handoff" testID="cancel-report-handoff" onPress={() => { resetTarget(); setQuery(''); }} />}>
            <Text style={adminLook.bodyStrong} testID="moderation-report-link">Report {reportId} is linked to this action.</Text>
            <Text style={adminLook.body}>Choose an action and confirm it below. This does not close the report. Searching for another user cancels this handoff.</Text>
          </AdminNotice>
        ) : null}
        {searchError && (
          <AdminError title="No account to show" message={searchError} testID="user-search-error" retryLabel="Retry user summary" retryTestID="retry-user-summary"
            onRetry={userId ? () => { void loadSummary(userId, ++revisionRef.current); } : undefined} />
        )}

        {loadingSummary && <AdminLoading label="Loading the account" />}
        {!searchError && !loadingSummary && !searching && !summary && !reportId && (
          <AdminEmpty icon={UserRoundSearch} message="Look somebody up" detail="Enter a whole email address or a @handle. The account, what was done to it and the reports about it are shown here." />
        )}

        {profile && summary && !loadingSummary && (
          <>
            <AdminPanel style={look.person}>
              <View style={look.head}>
                <View style={look.names}>
                  <Text accessibilityRole="header" style={look.name}>{profile.display_name || profile.name || primaryIdentityText({ handle: profile.handle, username: profile.username }, profile.id)}</Text>
                  {profile.display_name || profile.name || !(profile.handle || profile.username) ? <Text style={adminLook.body}>{profile.handle ?? profile.username ? `@${profile.handle ?? profile.username}` : 'No handle'}</Text> : null}
                  <Text style={adminLook.meta}>Profile status: {profile.account_status ?? 'unknown'}</Text>
                </View>
                <StatusWord raw state={currentStatus} tone={currentStatus === 'Access unknown' || currentStatus === 'unknown' ? 'wait' : undefined} />
              </View>
              <AdminFacts columns facts={[
                access?.checkedAt && ['Access checked', dayTime(access.checkedAt)],
                ['Role', inWords(profile.role ?? 'user')],
                ['Verified', profile.verified ? 'Yes' : 'No'],
                ['Joined', dayOnly(profile.created_at)],
              ]} />
            </AdminPanel>
            <AdminFigures figures={[
              { label: summary.ownAccount ? 'Measures' : 'Moderation actions', value: atMost(summary.moderationActions.length) },
              { label: 'Blocks', value: summary.blockCount }, { label: 'Mutes', value: summary.muteCount }, { label: 'Restricts placed by user', value: summary.restrictCount },
            ]} />

            <AdminSection title="Moderation actions">
              {allowed.some((def) => !def.destructive) ? buttons(allowed.filter((def) => !def.destructive)) : null}
              {allowed.some((def) => def.destructive) ? <Text style={adminLook.label}>Takes something away</Text> : null}
              {allowed.some((def) => def.destructive) ? buttons(allowed.filter((def) => def.destructive)) : null}
            </AdminSection>

            <Columns>
              <History title="Account state history">
                {summary.accountStates.length === 0 ? (
                  <Text style={adminLook.meta}>No account state changes recorded.</Text>
                ) : <View>{summary.accountStates.map((st, i) => (
                  <AdminRow key={i} title={inWords(st.state)} sub={`${dayTime(st.created_at)}${st.expires_at ? ` · expires ${dayOnly(st.expires_at)}` : ''}`}>
                    {st.reason ? <Text style={adminLook.body}>{st.reason}</Text> : null}
                  </AdminRow>
                ))}</View>}
              </History>

              <History title="Moderation action log"
                note={summary.ownAccount ? 'This is your own account. Only measures are listed here. Their reasons, and how reports about you were answered, are only shown to other administrators.' : undefined}>
                {summary.moderationActions.length === 0 ? (
                  <Text style={adminLook.meta}>{summary.ownAccount ? 'No measures on this account.' : 'No moderation actions recorded.'}</Text>
                ) : <View>{summary.moderationActions.map((a) => (
                  <AdminRow key={a.id} title={inWords(a.action_type)} sub={dayTime(a.created_at)}>
                    {a.reason ? <Text style={adminLook.body}>{a.reason}</Text> : null}
                  </AdminRow>
                ))}</View>}
              </History>

              <History title={`Reports about this user${summary.ownAccount ? '' : ` (${atMost(summary.reportsReceived.length)})`}`}>
                {summary.reportsReceived.length === 0 ? (
                  <Text style={adminLook.meta}>{summary.ownAccount ? 'This is your own account. Whether there are reports about you is only shown to other administrators.' : 'None.'}</Text>
                ) : <View>{summary.reportsReceived.map((r) => (
                  <AdminRow key={r.id} title={inWords(r.reason_code)} sub={dayTime(r.created_at)} status={<StatusWord state={r.status} />} />
                ))}</View>}
              </History>

              {summary.trustRestrictions.length > 0 && (
                <History title="Active trust restrictions" count={summary.trustRestrictions.length}>
                  <View>{summary.trustRestrictions.map((tr) => (
                    <AdminRow key={tr.id} title={inWords(tr.restriction_type)} sub={tr.reason ?? undefined} status={<StatusWord state="restricted" label="In force" />} />
                  ))}</View>
                </History>
              )}
            </Columns>
          </>
        )}
      </AdminScroll>

      <ReasonPromptModal
        visible={pendingAction != null}
        title={pendingAction?.label ?? ''} about={summary ? [summary.profile.display_name || summary.profile.name, (summary.profile.handle ?? summary.profile.username) && `@${summary.profile.handle ?? summary.profile.username}`].filter(Boolean).join(' · ') || `User ${summary.profile.id.slice(0, 8)}…` : null}
        message={pendingAction?.promptMessage ?? ''}
        placeholder="Reason…"
        confirmLabel={pendingAction?.label ?? 'Confirm'}
        requireValue={pendingAction?.requireReason ?? true}
        destructive={pendingAction?.destructive ?? false}
        choices={pendingAction?.slug === 'ban' ? BAN_OFFENCES : undefined}
        choicesLabel="What is the ban for?"
        onCancel={() => { if (pendingAction) cancelPending(pendingAction.revision); }}
        onSubmit={onSubmitAction}
      />
    </AdminPage>
  );
}

/** The server sends the newest 50 of a list, so 50 may be more. */
const atMost = (count: number) => count >= 50 ? '50+' : count;

/** One of them. A width of its own only where they stand beside each other: under each other it would be a height. */
function History(props: React.ComponentProps<typeof AdminSection>) {
  return <AdminSection {...props} style={useAdminWide() ? look.half : look.whole} />;
}

/** The histories beside each other where there is room, so that one sees what led to what. */
function Columns({ children }: { children: React.ReactNode }) {
  return <View style={useAdminWide() ? look.columns : look.under}>{children}</View>;
}

const look = {
  search: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10 },
  box: { flexGrow: 1, flexShrink: 1, flexBasis: 200, minWidth: 0 }, // on a very small phone the button goes under it
  page: { gap: 24 },
  person: { gap: 18, paddingVertical: 22 },
  head: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10 },
  names: { flexShrink: 1, gap: 2 },
  name: { ...voice.section, color: brand.ink },
  under: { gap: 24 },
  columns: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 40, rowGap: 28 },
  half: { flexGrow: 1, flexShrink: 1, flexBasis: 300, marginTop: 0 },
  whole: { marginTop: 0 },
} as const;
