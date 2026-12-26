/**
 * Admin — Appeals: what people say against a decision, what it is about, the evidence they gave, and the answer to them.
 *
 *   - An appeal is taken under review and then approved or denied. The row changes only to what the server confirmed.
 *   - An approval is not a restoration. What the server could not give back is said on the row and stays under
 *     "Restoration owed", with another attempt where the server has one. An event that nothing can restore is closed with
 *     a record of what the administrator found, which stays with the staff.
 *   - The note goes to the person who appealed. The page says so beside the field. Nobody is denied without one.
 *   - Nobody takes a step of an appeal of their own, or of one about a booking or a hosting restriction of their own
 *     (owner, 2026-12-25). The server refuses it; the page says beforehand who has to do it.
 */
import React from 'react';
import { ActivityIndicator, FlatList, Pressable, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ReportQueueGate, useReportQueue, type ReportQueueProps } from '../../src/screens/admin/reportQueue.tsx';
import { AdminButton, AdminEmpty, AdminError, AdminHeader, AdminLoading, adminStyles as a } from '../../src/components/admin/AdminConsoleParts';
import { AppealEvidence } from '../../src/components/admin/AppealEvidence';
import { AppealOutcomeNote } from '../../src/components/admin/AppealOutcomeNote';
import { AppealSubject } from '../../src/components/admin/AppealSubject';
import { ReasonPromptModal } from '../../src/components/ReasonPromptModal';
import {
  APPEAL_NOTE_MAX, APPEAL_STATES, closeRestoration, decideAppeal, fetchAppealQueue, retryRestoration, type AppealDecision, type AppealFilter, type QueuedAppeal,
} from '../../src/services/appealsAdmin';
import { color, radius, space, type as t } from '../../src/theme/tokens';

const FILTERS: readonly AppealFilter[] = [...APPEAL_STATES, 'restoration_owed', 'all'];
/** The state machine of PATCH /api/appeals/:id. An approved or denied appeal moves nowhere. */
const NEXT: Readonly<Record<QueuedAppeal['status'], readonly AppealDecision[]>> = {
  submitted: ['under_review'], under_review: ['approved', 'denied'], approved: [], denied: [],
};
const LABEL: Readonly<Record<AppealDecision, string>> = { under_review: 'Take under review', approved: 'Approve', denied: 'Deny' };
/** What an approval does (services/appeals/resolveAppeal.ts on the server). */
const GIVES_BACK: Readonly<Record<string, string>> = {
  post: 'The post is visible again.',
  memory: 'The memory is visible again.',
  highlight: 'The highlight is visible again.',
  event: 'The event goes back to how it was before it was moderated. What a moderator decided after the appeal stays.',
  trip: 'The trip goes back to planning.',
  event_membership: 'They are on the event again, if their answer is still there. If not, the place stays owed.',
  trip_membership: 'They get their place on the trip back. If the crew is full, the place stays owed.',
  review: 'The review is published again.',
  trust_score_event: 'The entry no longer counts against their trust.',
  no_show: 'The no-show is taken back.',
  trust_restriction: 'The restriction ends now.',
  account_warning: 'Nothing is taken back by itself. A warning has to be removed by hand.',
};
const FINAL = 'This cannot be changed afterwards.';
const NOTE_IS_SENT = { approved: 'A note is optional. It is sent to the person who appealed, word for word.', denied: 'Say why. Your note is sent to the person who appealed, word for word.' } as const;
const OWED = 'Approved appeals about an event, a place on a trip or a place at an event that has not been restored. An event also leaves this list when an administrator has recorded that nothing can be restored. Other kinds are not listed here.';
/** What an administrator found, where nothing can be restored. It is no note to the person. */
const CLOSING = {
  button: 'Close without restoring', title: 'Close without restoring', confirm: 'Record and close', field: 'What you found',
  message: 'Write down what you found. It is kept in the moderation log with your account and the time, and stays with the staff. The person who appealed is told that a moderator looked and that nothing more can be restored. The event is not changed.',
} as const;
const emptyWords = (filter: AppealFilter) => (filter === 'all' ? 'No appeals.' : filter === 'restoration_owed' ? 'No event, place on a trip or place at an event is owed.'
  : `No appeals are ${inWords(filter).toLowerCase()}.`);
/** What an administrator can press on a row. One who is a person of the case can press nothing. */
function stepsOf({ status, closed, outcome }: QueuedAppeal) {
  if (closed || outcome?.is === 'own') return { next: [], retry: false, close: false };
  return { next: NEXT[status], retry: outcome?.is === 'not_restored' || (outcome?.is === 'owed' && outcome.retry), close: outcome?.is === 'owed' && outcome.close };
}
/** `closed` of the server (lib/appealSubject.ts there), where somebody still has to do something. */
const CLOSED: Readonly<Record<string, string>> = {
  own_appeal: 'This is an appeal of your own.', own_booking: 'This is about a booking of your own.', own_buddy_profile: 'This is about your own Buddy profile.',
};
function leftToAColleague({ status, closed, outcome }: QueuedAppeal): string | null {
  if (!closed || outcome?.is === 'own' || (NEXT[status].length === 0 && outcome?.is !== 'owed')) return null;
  return [CLOSED[closed], `Another administrator has to ${outcome?.is === 'owed' ? 'see to it' : 'decide it'}.`].filter(Boolean).join(' ');
}
const inWords = (code: string) => { const words = code.replace(/_/g, ' '); return words.charAt(0).toUpperCase() + words.slice(1); };
const who = ({ appellant: { displayName, handle } }: QueuedAppeal) => [displayName, handle && `@${handle}`].filter(Boolean).join(' · ') || 'Account without a profile';

export default function AdminAppealsScreen() {
  return <ReportQueueGate queue={AppealQueue} />;
}

function AppealQueue({ operator }: ReportQueueProps) {
  const insets = useSafeAreaInsets();
  const { reports: appeals, total, loading, refreshing, error, statusFilter, setStatusFilter, load, onRefresh, onLoadMore, actioningId, prompt, ask, cancelPrompt, decide } =
    useReportQueue<QueuedAppeal, AppealFilter, 'approved' | 'denied' | 'closed'>(operator, fetchAppealQueue, 'submitted');
  const press = (appeal: QueuedAppeal, decision: AppealDecision) => {
    if (decision === 'under_review') void decide(appeal, (context) => decideAppeal(appeal, decision, '', context));
    else ask(appeal, decision);
  };

  return (
    <View style={[a.screen, { paddingTop: insets.top }]}>
      <AdminHeader title="Appeals" subtitle={loading || error ? undefined : `${total} ${total === 1 ? 'appeal' : 'appeals'}`} />
      <View style={s.filters}>
        {FILTERS.map((f) => (
          <Pressable key={f} style={[s.chip, statusFilter === f && s.chipOn]} onPress={() => setStatusFilter(f)} accessibilityRole="button"
            accessibilityState={{ selected: statusFilter === f }} testID={`appeals-filter-${f}`}>
            <Text style={[s.chipText, statusFilter === f && s.chipTextOn]}>{inWords(f)}</Text>
          </Pressable>
        ))}
      </View>
      {statusFilter === 'restoration_owed' ? <Text style={[a.meta, s.about]}>{OWED}</Text> : null}
      {loading && !refreshing ? <AdminLoading testID="appeals-loading" />
        : error ? <View style={a.body}><AdminError message={error} onRetry={() => { void load(); }} testID="appeals-error" /></View>
        : (
          <FlatList
            data={appeals}
            keyExtractor={(appeal) => appeal.id}
            refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
            onEndReached={onLoadMore}
            onEndReachedThreshold={0.3}
            contentContainerStyle={a.body}
            ListEmptyComponent={<AdminEmpty message={emptyWords(statusFilter)} testID="appeals-empty" />}
            ListFooterComponent={<ServiceReviews />}
            renderItem={({ item: appeal }) => { const steps = stepsOf(appeal), colleague = leftToAColleague(appeal); return (
              <View style={a.card} testID={`appeal-${appeal.id}`}>
                <Text style={a.cardTitle}>{inWords(appeal.targetType)}</Text>
                <Text style={a.meta}>{who(appeal)} · {new Date(appeal.createdAt).toLocaleDateString()} · {inWords(appeal.status)}</Text>
                <Text style={s.reason}>{appeal.reason}</Text>
                {appeal.resolutionNote ? <Text style={a.meta}>Moderator note: {appeal.resolutionNote}</Text> : null}
                <Text style={a.label}>What it is about</Text>
                <AppealSubject id={appeal.id} targetType={appeal.targetType} about={appeal.about} />
                <Text style={a.label}>Evidence</Text>
                <AppealEvidence appeal={appeal} />
                <AppealOutcomeNote appeal={appeal} />
                {colleague ? <Text style={a.formError}>{colleague}</Text> : null}
                {appeal.status === 'under_review' && !colleague && appeal.moderatorId && appeal.moderatorId !== operator.ownerId ? <Text style={a.meta}>Another administrator has taken it.</Text> : null}
                {actioningId === appeal.id ? <ActivityIndicator style={s.busy} accessibilityLabel="Waiting for the server" testID={`appeal-busy-${appeal.id}`} /> : (
                  <View style={a.row}>
                    {steps.next.map((decision) => (
                      <AdminButton key={decision} label={LABEL[decision]} tone={decision === 'denied' ? 'danger' : 'primary'} disabled={actioningId !== null}
                        onPress={() => press(appeal, decision)} testID={`appeal-${decision}-${appeal.id}`} />
                    ))}
                    {steps.retry ? <AdminButton label={appeal.targetType === 'event' ? 'Restore the event' : 'Try the restoration again'} disabled={actioningId !== null}
                      testID={`appeal-retry-${appeal.id}`} onPress={() => { void decide(appeal, (context) => retryRestoration(appeal, context)); }} /> : null}
                    {steps.close ? <AdminButton label={CLOSING.button} disabled={actioningId !== null} testID={`appeal-close-${appeal.id}`}
                      onPress={() => ask(appeal, 'closed')} /> : null}
                  </View>
                )}
              </View>
            ); }}
          />
        )}
      {prompt ? <Prompt decision={prompt.decision} targetType={prompt.report.targetType} onCancel={cancelPrompt} onSubmit={(words) => {
        const { report, decision } = prompt;
        void decide(report, (context) => (decision === 'closed' ? closeRestoration(report, words, context) : decideAppeal(report, decision, words, context)), prompt);
      }} /> : null}
    </View>
  );
}

function Prompt({ decision, targetType, ...answer }: { decision: 'approved' | 'denied' | 'closed'; targetType: string; onCancel: () => void; onSubmit: (words: string) => void }) {
  if (decision === 'closed') {
    return <ReasonPromptModal visible title={CLOSING.title} message={CLOSING.message} placeholder={CLOSING.field} confirmLabel={CLOSING.confirm} maxLength={APPEAL_NOTE_MAX} {...answer} />;
  }
  const effect = decision === 'denied' ? 'The decision stays as it was.' : GIVES_BACK[targetType] ?? 'What was taken away is given back, where the app can do that.';
  return (
    <ReasonPromptModal visible title={`${LABEL[decision]} this appeal`} message={`${effect} ${FINAL} ${NOTE_IS_SENT[decision]}`}
      placeholder="Note to the person who appealed" confirmLabel={`${LABEL[decision]} the appeal`} requireValue={decision === 'denied'} maxLength={APPEAL_NOTE_MAX}
      destructive={decision === 'denied'} {...answer} />
  );
}

/** They have a table, rules and a page of their own. */
function ServiceReviews() {
  return (
    <View style={s.elsewhere}>
      <Text style={a.meta}>Appeals about reviews of a Rent a Buddy booking are decided on another page.</Text>
      <AdminButton label="Open Rent a Buddy appeals" role="link" onPress={() => router.push('/(rent-a-buddy)/admin/service-cases' as never)} testID="appeals-rent-a-buddy" />
    </View>
  );
}

const s = StyleSheet.create({
  filters: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, paddingHorizontal: space.lg, paddingBottom: space.md },
  chip: { minHeight: 44, justifyContent: 'center', paddingHorizontal: space.md, borderRadius: radius.pill, borderWidth: 1, borderColor: color.haze, backgroundColor: color.paperRaised },
  chipOn: { backgroundColor: color.deep, borderColor: color.deep },
  chipText: { ...t.small, color: color.ink },
  chipTextOn: { color: color.onInk, fontWeight: '700' },
  reason: { ...t.body, color: color.ink },
  about: { paddingHorizontal: space.lg, paddingBottom: space.md },
  elsewhere: { gap: space.sm, alignItems: 'flex-start', paddingTop: space.md },
  busy: { alignSelf: 'flex-start', marginTop: space.sm },
});
