/**
 * Admin — Appeals: what people say against a decision, what it is about, the evidence they gave, and the decision.
 *
 * An appeal is taken under review first, and then approved or denied. An approval gives back what was taken away. Where
 * that is not possible yet, it stands under "Still to restore". The server decides who may do what (routes/appeals.ts):
 * nobody decides an appeal of their own, or one about a booking or a hosting restriction of their own.
 */
import React, { useState } from 'react';
import { Alert, FlatList, Pressable, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ReportQueueGate, useReportQueue, type ReportQueueProps } from '../../src/screens/admin/reportQueue.tsx';
import { AdminButton, AdminEmpty, AdminError, AdminHeader, AdminLoading, adminStyles as a } from '../../src/components/admin/AdminConsoleParts';
import { AppealEvidence } from '../../src/components/admin/AppealEvidence';
import { AppealSubject } from '../../src/components/admin/AppealSubject';
import { ReasonPromptModal } from '../../src/components/ReasonPromptModal';
import {
  APPEAL_STATES, decideAppeal, fetchAppealQueue, fetchOwedRestorations, retryRestoration,
  type AppealDecision, type AppealFilter, type OwedRestoration, type QueuedAppeal,
} from '../../src/services/appealsAdmin';
import { color, radius, space, type as t } from '../../src/theme/tokens';

type QueueView = AppealFilter | 'owed';
const VIEWS: readonly QueueView[] = [...APPEAL_STATES, 'all', 'owed'];
const inWords = (code: string) => { const words = code.replace(/_/g, ' '); return words.charAt(0).toUpperCase() + words.slice(1); };
const nameOf = (view: QueueView) => (view === 'owed' ? 'Still to restore' : inWords(view));
const who = ({ appellant: { displayName, handle } }: Pick<QueuedAppeal, 'appellant'>) => [displayName, handle && `@${handle}`].filter(Boolean).join(' · ') || 'Account without a profile';

/** What an approval does (services/appeals/resolveAppeal.ts on the server). */
const GIVES_BACK: Record<string, string> = {
  post: 'The post is visible again.',
  memory: 'The memory is visible again.',
  highlight: 'The highlight is visible again.',
  event: 'The event goes back to how it was before it was moderated.',
  trip: 'The trip goes back to planning.',
  event_membership: 'They are on the event again, if their answer is still there. If not, it has to be restored by hand.',
  trip_membership: 'They get their place on the trip back. If the crew is full, the place stays owed.',
  review: 'The review is published again.',
  trust_score_event: 'The entry no longer counts against their trust.',
  no_show: 'The no-show is taken back.',
  trust_restriction: 'The restriction ends now.',
  account_warning: 'Nothing else happens by itself. A warning has to be taken back by hand.',
};
const CLOSED: Record<string, string> = {
  own_appeal: 'This is an appeal of your own. Another administrator has to decide it.',
  own_booking: 'This is about a booking of your own. Another administrator has to decide it.',
  own_buddy_profile: 'This is about your own Buddy profile. Another administrator has to decide it.',
};
const closedBecause = (why: string) => CLOSED[why] ?? 'Another administrator has to decide this appeal.';

export default function AdminAppealsScreen() {
  return <ReportQueueGate queue={Appeals} />;
}

function Appeals({ operator }: ReportQueueProps) {
  const [view, setView] = useState<QueueView>('submitted');
  // Each view reads its own list, so a change begins a new one and nothing of the last one stays.
  return view === 'owed' ? <OwedQueue operator={operator} show={setView} /> : <AppealQueue key={view} view={view} operator={operator} show={setView} />;
}

interface FrameProps { view: QueueView; show: (view: QueueView) => void; busy: boolean; subtitle?: string; loading: boolean; error: string | null; retry: () => void; children: React.ReactNode }
function Frame({ view, show, busy, subtitle, loading, error, retry, children }: FrameProps) {
  const insets = useSafeAreaInsets();
  return (
    <View style={[a.screen, { paddingTop: insets.top }]}>
      <AdminHeader title="Appeals" subtitle={loading || error ? undefined : subtitle} />
      <View style={s.filters}>
        {VIEWS.map((v) => (
          <Pressable key={v} style={[s.chip, view === v && s.chipOn]} onPress={() => { if (!busy) show(v); }} accessibilityRole="button"
            accessibilityState={{ selected: view === v, disabled: busy }} testID={`appeals-filter-${v}`}>
            <Text style={[s.chipText, view === v && s.chipTextOn]}>{nameOf(v)}</Text>
          </Pressable>
        ))}
      </View>
      {loading ? <AdminLoading testID="appeals-loading" />
        : error ? <View style={a.body}><AdminError message={error} onRetry={retry} testID="appeals-error" /></View>
        : children}
    </View>
  );
}

type Shown = ReportQueueProps & { show: (view: QueueView) => void };

function AppealQueue({ operator, view, show }: Shown & { view: AppealFilter }) {
  const { reports: appeals, total, loading, refreshing, error, actioningId, prompt, ask, cancelPrompt, decide, load, onRefresh, onLoadMore } =
    useReportQueue<QueuedAppeal, AppealFilter, 'approved' | 'denied'>(operator, fetchAppealQueue, view);

  const send = (appeal: QueuedAppeal, to: AppealDecision, note = '') => decide(appeal, async (context) => {
    const receipt = await decideAppeal(appeal.id, to, note, context);
    const left = [
      receipt.restored === false && `The appeal is approved, but what was taken away is not back yet. ${receipt.restorationRequired ?? ''}`.trim(),
      receipt.notified === false && 'The person could not be told. Write to them yourself.',
    ].filter(Boolean);
    if (left.length > 0 && context.isCurrent?.() !== false) Alert.alert('Something is left to do', left.join('\n\n'));
    return { report: { status: receipt.state }, audit: null };
  }, prompt ?? undefined);
  const approving = prompt?.decision === 'approved';

  return (
    <Frame view={view} show={show} busy={actioningId !== null} loading={loading && !refreshing} error={error} retry={() => { void load(); }}
      subtitle={`${total} ${total === 1 ? 'appeal' : 'appeals'}`}>
      <FlatList
        data={appeals}
        keyExtractor={(appeal) => appeal.id}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
        onEndReached={onLoadMore}
        onEndReachedThreshold={0.3}
        contentContainerStyle={a.body}
        ListEmptyComponent={<AdminEmpty message={view === 'all' ? 'No appeals.' : `No appeals are ${inWords(view).toLowerCase()}.`} testID="appeals-empty" />}
        ListFooterComponent={<ServiceReviews />}
        renderItem={({ item: appeal }) => (
          <View style={a.card} testID={`appeal-${appeal.id}`}>
            <Text style={a.cardTitle}>{inWords(appeal.targetType)}</Text>
            <Text style={a.meta}>{who(appeal)} · {new Date(appeal.createdAt).toLocaleDateString()} · {inWords(appeal.status)}</Text>
            <Text style={s.reason}>{appeal.reason}</Text>
            {appeal.resolutionNote ? <Text style={a.meta}>Moderator note: {appeal.resolutionNote}</Text> : null}
            <Text style={a.label}>What it is about</Text>
            <AppealSubject id={appeal.id} targetType={appeal.targetType} about={appeal.about} />
            <Text style={a.label}>Evidence</Text>
            <AppealEvidence appeal={appeal} />
            <Decision appeal={appeal} mine={operator.ownerId} busy={actioningId !== null} take={() => { void send(appeal, 'under_review'); }} ask={(to) => ask(appeal, to)} />
          </View>
        )}
      />
      <ReasonPromptModal
        visible={prompt !== null}
        title={approving ? 'Approve this appeal?' : 'Deny this appeal?'}
        message={`${approving ? GIVES_BACK[prompt!.report.targetType] ?? 'What was taken away is given back.' : 'The decision stays as it is.'} This cannot be changed afterwards. The person is told, and reads your note.`}
        placeholder={approving ? 'A note to the person (optional)' : 'Why it is denied, for the person to read'}
        confirmLabel={approving ? 'Approve' : 'Deny'}
        requireValue={!approving}
        destructive={!approving}
        onCancel={cancelPrompt}
        onSubmit={(note) => { if (prompt) void send(prompt.report, prompt.decision, note); }}
      />
    </Frame>
  );
}

function Decision({ appeal, mine, busy, take, ask }: { appeal: QueuedAppeal; mine: string; busy: boolean; take: () => void; ask: (to: 'approved' | 'denied') => void }) {
  if (appeal.status !== 'submitted' && appeal.status !== 'under_review') return null;
  if (appeal.closed) return <Text style={a.formError}>{closedBecause(appeal.closed)}</Text>;
  return (
    <View>
      {appeal.status === 'under_review' && appeal.moderatorId && appeal.moderatorId !== mine ? <Text style={a.meta}>Another administrator has taken it.</Text> : null}
      <View style={a.row}>
        {appeal.status === 'submitted'
          ? <AdminButton label="Take under review" tone="primary" disabled={busy} onPress={take} testID={`appeal-take-${appeal.id}`} />
          : <>
              <AdminButton label="Approve…" tone="primary" disabled={busy} onPress={() => ask('approved')} testID={`appeal-approve-${appeal.id}`} />
              <AdminButton label="Deny…" tone="danger" disabled={busy} onPress={() => ask('denied')} testID={`appeal-deny-${appeal.id}`} />
            </>}
      </View>
    </View>
  );
}

function OwedQueue({ operator, show }: Shown) {
  const { reports, total, loading, refreshing, error, actioningId, decide, load, onRefresh } = useReportQueue<OwedRestoration, 'all', never>(operator, fetchOwedRestorations, 'all');
  return (
    <Frame view="owed" show={show} busy={actioningId !== null} loading={loading && !refreshing} error={error} retry={() => { void load(); }}
      subtitle={`${total} still to restore`}>
      <FlatList
        data={reports}
        keyExtractor={(row) => row.id}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
        contentContainerStyle={a.body}
        ListEmptyComponent={<AdminEmpty message="Nothing is left to restore." testID="appeals-empty" />}
        renderItem={({ item: row }) => (
          <View style={a.card} testID={`owed-${row.id}`}>
            <Text style={a.cardTitle}>{inWords(row.targetType)}</Text>
            <Text style={a.meta}>{who(row)}{row.approvedAt ? ` · approved on ${new Date(row.approvedAt).toLocaleDateString()}` : ''}</Text>
            <AppealSubject id={row.id} targetType={row.targetType} about={row.about} />
            <Text style={a.meta}>{row.reason}</Text>
            {row.closed ? <Text style={a.formError}>{closedBecause(row.closed)}</Text> : row.retry
              ? <View style={a.row}><AdminButton label="Try to restore again" tone="primary" disabled={actioningId !== null} testID={`owed-retry-${row.id}`}
                  onPress={() => { void decide(row, async (context) => { await retryRestoration(row.id, context); return { removed: true }; }); }} /></View>
              : <Text style={a.meta}>Nothing here can restore it. It has to be settled with the person.</Text>}
          </View>
        )}
      />
    </Frame>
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
  elsewhere: { gap: space.sm, alignItems: 'flex-start', paddingTop: space.md },
});
