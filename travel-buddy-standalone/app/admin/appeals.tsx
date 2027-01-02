/**
 * Admin — Appeals: what people say against a decision, what it is about, the evidence they gave, and the answer to them.
 *
 *   - An appeal is taken under review and then approved or denied. The row changes only to what the server confirmed.
 *   - An approval is not a restoration. What the server could not give back is said on the row and stays under
 *     "Restoration owed", with another attempt where the server has one. An event that nothing can restore is closed with
 *     a record of what the administrator found, which stays with the staff.
 *   - The note goes to the person who appealed. The page says so beside the field. A denial needs one.
 *   - Nobody decides an appeal of their own, or one about a booking or a hosting restriction of their own (the server refuses it).
 */
import React from 'react';
import { ActivityIndicator, FlatList, RefreshControl, Text, View } from 'react-native';
import { router } from 'expo-router';
import { ArrowUpRight, Check, Eye, RotateCcw, X } from 'lucide-react-native';
import { ReportQueueGate, queueErrorTitle, useReportQueue, type ReportQueueProps } from '../../src/screens/admin/reportQueue.tsx';
import { ConsolePage } from '../../src/components/admin/AdminConsoleParts';
import {
  AdminActions, AdminButton, AdminEmpty, AdminError, AdminFilters, AdminLine, AdminLoading, AdminNotice, AdminRecord, StatusWord, adminLook as a, inWords,
} from '../../src/components/admin/AdminKit';
import { AppealEvidence } from '../../src/components/admin/AppealEvidence';
import { AppealOutcomeNote } from '../../src/components/admin/AppealOutcomeNote';
import { AppealSubject } from '../../src/components/admin/AppealSubject';
import { ReasonPromptModal } from '../../src/components/ReasonPromptModal';
import {
  APPEAL_NOTE_MAX, APPEAL_STATES, closeRestoration, decideAppeal, fetchAppealQueue, retryRestoration, type AppealDecision, type AppealFilter, type QueuedAppeal,
} from '../../src/services/appealsAdmin';
import { brand } from '../../src/theme/brand'; import { dayOnly } from '../../src/lib/dateTime/dayTime.ts';

const FILTERS: readonly AppealFilter[] = [...APPEAL_STATES, 'restoration_owed', 'all'];
/** The state machine of PATCH /api/appeals/:id. An approved or denied appeal moves nowhere. */
const NEXT: Readonly<Record<QueuedAppeal['status'], readonly AppealDecision[]>> = {
  submitted: ['under_review'], under_review: ['approved', 'denied'], approved: [], denied: [],
};
const ICON = { under_review: Eye, approved: Check, denied: X } as const;
const LABEL: Readonly<Record<AppealDecision, string>> = { under_review: 'Take under review', approved: 'Approve', denied: 'Deny' };
/** What an approval does (services/appeals/resolveAppeal.ts on the server). */
const GIVES_BACK: Readonly<Record<string, string>> = {
  post: 'The post is visible again.',
  memory: 'The memory is visible again.',
  highlight: 'The highlight is visible again.',
  event: 'The event goes back to how it was before the decision. A decision that a moderator made after the appeal stands.',
  trip: 'The trip goes back to planning. If a moderator hid it, its organizer can choose again who sees it.',
  event_membership: 'An RSVP that is still there stays as it is. One that is gone has to be restored by hand.',
  trip_membership: 'They get their place on the trip back. If the crew is full, the place stays owed.',
  review: 'The review is published again.',
  trust_score_event: 'The entry no longer counts against their trust.',
  no_show: 'The no-show is taken back.',
  trust_restriction: 'The restriction ends now.',
  account_warning: 'Nothing else happens by itself. A warning has to be taken back by hand.',
};
const effectOf = (decision: 'approved' | 'denied', targetType: string) => (decision === 'denied' ? 'The decision stays as it was.' : GIVES_BACK[targetType] ?? 'What was taken away is given back, where the app can do that.');
const NOTE_IS_SENT = { approved: 'A note is optional.', denied: 'Say why.' } as const;
/** Why this administrator does not decide it (lib/appealSubject.ts on the server). */
const CLOSED: Readonly<Record<string, string>> = {
  own_appeal: 'This is an appeal of your own.', own_booking: 'This is about a booking of your own.', own_buddy_profile: 'This is about your own Buddy profile.',
};
const OWED = 'Approved appeals about an event, a place on a trip or a place at an event that has not been restored. An event also leaves this list when an administrator has recorded that nothing can be restored. Other kinds are not listed here.';
/** What an administrator found, where nothing can be restored. It is no note to the person. */
const CLOSING = {
  button: 'Close without restoring', title: 'Close without restoring', confirm: 'Record and close', field: 'What you found',
  message: 'Write down what you found. It is kept in the moderation log with your account and the time, and stays with the staff. The person who appealed is told that a moderator looked and that nothing more can be restored. The event is not changed.',
} as const;
const emptyWords = (filter: AppealFilter) => (filter === 'all' ? 'No appeals.' : filter === 'restoration_owed' ? 'No event, place on a trip or place at an event is owed.'
  : `No appeals are ${inWords(filter).toLowerCase()}.`);
/** An administrator who is a person of the case decides nothing about it. */
const nextOf = ({ status, outcome, closed }: QueuedAppeal) => (closed || outcome?.is === 'own' ? [] : NEXT[status]);
const canRetry = ({ outcome, closed }: QueuedAppeal) => !closed && (outcome?.is === 'not_restored' || (outcome?.is === 'owed' && outcome.retry));
const canClose = ({ outcome, closed }: QueuedAppeal) => !closed && outcome?.is === 'owed' && outcome.close;
/** A decision is still to come, or something is still owed, and it is not for this administrator. */
function closedWords({ status, outcome, closed }: QueuedAppeal): string | null {
  if (!closed || outcome?.is === 'own' || (NEXT[status].length === 0 && outcome?.is !== 'owed')) return null;
  const why = CLOSED[closed], step = `Another administrator has to ${outcome?.is === 'owed' ? 'see to' : 'decide'}`;
  return why ? `${why} ${step} it.` : `${step} this appeal.`; // a newer server may close it for a reason this app does not know
}
/** How the thing stood was read before the decision. Once something is given back, that no longer holds. */
const aboutNow = ({ about, outcome }: QueuedAppeal) => (about.state === 'ok' && outcome?.is === 'done' ? { ...about, status: null } : about);
const who = ({ appellant: { displayName, handle } }: QueuedAppeal) => [displayName, handle && `@${handle}`].filter(Boolean).join(' · ') || 'Account without a profile';

export default function AdminAppealsScreen() {
  return <ReportQueueGate queue={AppealQueue} />;
}

function AppealQueue({ operator }: ReportQueueProps) {
  const { reports: appeals, total, loading, refreshing, error, statusFilter, setStatusFilter, load, onRefresh, onLoadMore, actioningId, prompt, ask, cancelPrompt, decide } =
    useReportQueue<QueuedAppeal, AppealFilter, 'approved' | 'denied' | 'closed'>(operator, fetchAppealQueue, 'submitted');
  const press = (appeal: QueuedAppeal, decision: AppealDecision) => {
    if (decision === 'under_review') void decide(appeal, (context) => decideAppeal(appeal, decision, '', context));
    else ask(appeal, decision);
  };

  return (
    <ConsolePage
      title="Appeals" subtitle={loading || error ? undefined : `${total} ${total === 1 ? 'appeal' : 'appeals'}`}
      top={<>
        <AdminFilters value={statusFilter} onChange={setStatusFilter} choices={FILTERS.map((f) => ({ key: f, label: inWords(f), testID: `appeals-filter-${f}` }))} />
        {statusFilter === 'restoration_owed' ? <AdminNotice>{OWED}</AdminNotice> : null}
      </>}
    >
      {loading && !refreshing ? <AdminLoading testID="appeals-loading" />
        : error ? <AdminError message={error} title={queueErrorTitle(error)} onRetry={() => { void load(); }} testID="appeals-error" />
        : (
          <FlatList
            data={appeals}
            keyExtractor={(appeal) => appeal.id}
            refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
            onEndReached={onLoadMore}
            onEndReachedThreshold={0.3}
            contentContainerStyle={a.list}
            ListEmptyComponent={<AdminEmpty inList message={emptyWords(statusFilter)} testID="appeals-empty" />}
            ListFooterComponent={<ServiceReviews />}
            renderItem={({ item: appeal }) => (
              <AdminRecord
                testID={`appeal-${appeal.id}`} title={inWords(appeal.targetType)} status={<StatusWord state={appeal.status} testID={`appeal-state-${appeal.id}`} />}
                meta={`${who(appeal)} · ${dayOnly(appeal.createdAt)}`}
                side={<View style={held}>
                  <Text style={a.label}>What it is about</Text>
                  <AppealSubject id={appeal.id} targetType={appeal.targetType} about={aboutNow(appeal)} />
                  <Text style={a.label}>Evidence</Text>
                  <AppealEvidence appeal={appeal} />
                </View>}
                actions={actioningId === appeal.id ? <ActivityIndicator accessible color={brand.ink} style={{ alignSelf: 'flex-start' }} accessibilityLabel="Waiting for the server" testID={`appeal-busy-${appeal.id}`} /> : (
                  <AdminActions>
                    {nextOf(appeal).map((decision) => (
                      <AdminButton key={decision} label={LABEL[decision]} icon={ICON[decision]} tone={decision === 'denied' ? 'danger' : 'primary'} disabled={actioningId !== null}
                        onPress={() => press(appeal, decision)} testID={`appeal-${decision}-${appeal.id}`} />
                    ))}
                    {canRetry(appeal) ? <AdminButton label={appeal.targetType === 'event' ? 'Restore the event' : 'Try the restoration again'} icon={RotateCcw} tone="primary" disabled={actioningId !== null}
                      testID={`appeal-retry-${appeal.id}`} onPress={() => { void decide(appeal, (context) => retryRestoration(appeal, context)); }} /> : null}
                    {canClose(appeal) ? <AdminButton label={CLOSING.button} disabled={actioningId !== null} testID={`appeal-close-${appeal.id}`}
                      onPress={() => ask(appeal, 'closed')} /> : null}
                  </AdminActions>
                )}
              >
                <Text style={words}>{appeal.reason}</Text>
                {appeal.resolutionNote ? <Text style={a.body}>Moderator note: {appeal.resolutionNote}</Text> : null}
                <AppealOutcomeNote appeal={appeal} />
                {closedWords(appeal) ? <AdminLine>{closedWords(appeal)}</AdminLine> : null}
                {!appeal.closed && appeal.status === 'under_review' && appeal.moderatorId && appeal.moderatorId !== operator.ownerId
                  ? <Text style={a.strong}>Another administrator has taken it.</Text> : null}
              </AdminRecord>
            )}
          />
        )}
      {prompt ? <Prompt decision={prompt.decision} targetType={prompt.report.targetType} about={`${inWords(prompt.report.targetType)}, ${who(prompt.report)}`} onCancel={cancelPrompt} onSubmit={(words) => {
        const { report, decision } = prompt;
        void decide(report, (context) => (decision === 'closed' ? closeRestoration(report, words, context) : decideAppeal(report, decision, words, context)), prompt);
      }} /> : null}
    </ConsolePage>
  );
}

function Prompt({ decision, targetType, ...answer }: { decision: 'approved' | 'denied' | 'closed'; targetType: string; about: string; onCancel: () => void; onSubmit: (words: string) => void }) {
  if (decision === 'closed') {
    return <ReasonPromptModal visible title={CLOSING.title} message={CLOSING.message} placeholder={CLOSING.field} confirmLabel={CLOSING.confirm} maxLength={APPEAL_NOTE_MAX} {...answer} />;
  }
  return (
    <ReasonPromptModal visible title={`${LABEL[decision]} this appeal`} message={`${effectOf(decision, targetType)} This cannot be changed afterwards. ${NOTE_IS_SENT[decision]} It is sent to the person who appealed, word for word.`}
      placeholder="Note to the person who appealed" confirmLabel={`${LABEL[decision]} the appeal`} requireValue={decision === 'denied'} maxLength={APPEAL_NOTE_MAX}
      destructive={decision === 'denied'} {...answer} />
  );
}

/** They have a table, rules and a page of their own. */
function ServiceReviews() {
  return (
    <AdminNotice action={<AdminButton label="Open Rent a Buddy appeals" icon={ArrowUpRight} role="link" onPress={() => router.push('/(rent-a-buddy)/admin/service-cases' as never)} testID="appeals-rent-a-buddy" />}>
      Appeals about reviews of a Rent a Buddy booking are decided on another page.
    </AdminNotice>
  );
}

const held = { gap: 8 } as const;
/** What the person says, the largest words of the record after its name. */
const words = { fontSize: 18, lineHeight: 26, fontWeight: '500', letterSpacing: -0.3, color: brand.ink } as const;
