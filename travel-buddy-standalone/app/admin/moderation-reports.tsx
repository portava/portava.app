/**
 * Admin — User reports (the moderation queue).
 *
 * The in-app Report button writes `moderation_reports` (src/services/moderation.ts).
 * The older Content Reports screen reads the legacy `reports` table, so until this
 * screen no client could see — let alone close — a report a person filed in the
 * app (census-trust TV-4a; verifier finding 10, 2026-10-06).
 *
 * Reads GET /api/admin/moderation/reports and acts through
 * POST /api/admin/moderation/reports/:id/review. The rules this screen holds:
 *   - a queue that FAILED to load is an announced error with a retry, never
 *     "no reports";
 *   - a reported item whose snapshot could not be READ says so — it is not
 *     shown as deleted content — and a page with failed snapshot reads says it
 *     is incomplete;
 *   - a decision changes the row only after the server confirmed it; a refusal
 *     (someone else closed it first, or try again) leaves the row as it was and
 *     says why;
 *   - the moderator's note goes to the server's audit record only; the reporter
 *     never sees it (migration 3700).
 * Requires admin role (useRequireAdmin + server-side requireAdmin).
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, FlatList, RefreshControl, ScrollView, Text, useWindowDimensions } from 'react-native';
import { router } from 'expo-router'; import { returnToPreviousScreen } from '../../src/components/ui/RouteBackButton.tsx';
import { ArrowUpRight, Check, Eye, Gavel, RotateCcw, X } from 'lucide-react-native';
import {
  AdminActions, AdminButton, AdminEmpty, AdminError, AdminFilters, AdminLine, AdminLoading, AdminNotice, AdminPage, AdminPanel, AdminRecord, StatusWord, adminLook, excerpt, inWords,
} from '../../src/components/admin/AdminKit';
import { brand } from '../../src/theme/brand';
import {
  fetchModerationReports,
  reviewModerationReport,
  fetchReportedReviewRemovalContext,
  removeReportedReview,
  newReportedReviewOperationId,
  ReportedReviewRemovalError,
  type ReportedReviewRemovalContext,
  type ReportedReviewRemovalIntent,
  type ReportedReviewRequest,
  type ModerationReport,
  type ModerationReportStatus,
  type ModerationReviewDecision,
  type ModerationSubjectSnapshot,
  type ModerationCapturedContent,
} from '../../src/services/reportsAdmin';
import { useSession } from '../../src/context/SessionContext';
import { ReportQueueGate, queueErrorTitle, useReportQueue, type ReportQueueProps } from '../../src/screens/admin/reportQueue.tsx';
import { usePrivateFocusEffect } from '../../src/hooks/usePrivateSurfaceKey.ts';
import { ReasonPromptModal } from '../../src/components/ReasonPromptModal'; import { ReportedContentMedia, ReportedReviewPhotos, ReportPhotos } from '../../src/components/admin/ReportPhotos';
import { reportModerationHandoff } from '../../src/services/adminUsers';
import { captureMessagingOwnerRequest, type MessagingOwnerRequest } from '../../src/services/messagingOwnerRequest';
import { onDiscoveryScopeChange } from '../../src/services/discoveryViewerScope';
import { supabase } from '../../src/lib/supabase'; import { staffErrorCopy } from '../../src/lib/errorCopy.ts';

const STATUS_FILTERS = ['open', 'reviewing', 'actioned', 'dismissed', 'all'] as const;
type StatusFilter = (typeof STATUS_FILTERS)[number];

/** MODERATION_REPORT_TRANSITIONS on the server: terminal states move nowhere. */
const NEXT: Record<ModerationReportStatus, ModerationReviewDecision[]> = {
  open: ['reviewing', 'actioned', 'dismissed'],
  reviewing: ['actioned', 'dismissed'],
  actioned: [],
  dismissed: [],
};

const DECISION_LABEL: Record<ModerationReviewDecision, string> = {
  reviewing: 'Start review',
  actioned: 'Action',
  dismissed: 'Dismiss',
};
const DECISION_ICON = { reviewing: Eye, actioned: Gavel, dismissed: X } as const;

/** A string field of an `ok` snapshot, or null. */
function str(s: Record<string, unknown>, k: string): string | null {
  const v = s[k];
  return typeof v === 'string' && v.trim().length > 0 ? v.trim() : null;
}

/**
 * What the moderator is shown about the reported thing, read from the keys the
 * SERVER emits for each subject type (artifacts/api-server/src/lib/
 * moderationReportSnapshots.ts READERS): `excerpt` for a post, comment, message
 * or review (with its `photoCount`); `displayName`/`tagline` for a buddy listing;
 * `title` for an event; `caption` for media; `name`/`address` for a place;
 * `name`/`handle` for a person; a story, highlight, memory or shared moment: ownPageLine. The test renders every entry of a fixture GENERATED from those
 * readers (fixtures/moderationSubjectSnapshots.json), so this cannot drift from
 * the server again without a test going red. A failed read is never "deleted".
 */
export function snapshotLine(subjectType: string, s: ModerationSubjectSnapshot | undefined): string {
  if (!s || s.state === 'unsupported') return 'No preview for this kind of report.';
  if (s.state === 'unavailable') return 'The reported content could not be read right now. It may still exist. Reload to try again.';
  if (s.state === 'not_found') return 'The reported content no longer exists.';
  const o = s as Record<string, unknown>;
  switch (subjectType) {
    case 'post':
    case 'comment':
    case 'message': {
      if (o.deleted === true) return 'Its author deleted it before review, so its text is no longer available here.';
      return str(o, 'excerpt') ?? 'Reported content is present (no text to preview).';
    }
    case 'review': {
      const text = str(o, 'excerpt');
      const rating = typeof o.rating === 'number' ? `${o.rating} of 5 stars` : null;
      return [rating, text, photosInWords(reviewPhotoCount(s))].filter(Boolean).join(' · ') || 'Reported review is present (no text to preview).';
    }
    case 'buddy_listing':
      return [str(o, 'displayName'), str(o, 'tagline')].filter(Boolean).join(' · ') || 'Reported listing is present (no name to preview).';
    case 'event':
      return [str(o, 'title'), str(o, 'city')].filter(Boolean).join(' · ') || 'Reported event is present (no title to preview).';
    case 'media':
      return str(o, 'caption') ?? (str(o, 'mediaType') ? `A ${str(o, 'mediaType')} with no caption.` : 'Reported media is present (no caption).');
    case 'place':
      return [str(o, 'name'), str(o, 'address')].filter(Boolean).join(' · ') || 'Reported place is present (no name).';
    case 'user': {
      const name = str(o, 'name');
      const handle = str(o, 'handle');
      return [name, handle ? `@${handle}` : null].filter(Boolean).join(' ') || 'Reported person (no name to show).';
    }
    default:
      return ownPageLine(subjectType, o) ?? 'Reported content is present (no preview for this kind).';
  }
}

/**
 * The reported thing's own moderation-relevant state, read from the status key
 * the SERVER emits for its subject type (moderationReportSnapshots.ts READERS):
 * a person's `accountStatus`, media's `moderationStatus`, a review's
 * `reviewState`, an event's `eventState`, a buddy listing's `listingStatus`.
 * A moderator deciding on a report needs to see whether the media is already
 * rejected or the person already deactivated (wave-5 verifier, VL5b N3). The
 * value is shown as the server sent it; nothing is inferred. Null when the
 * snapshot is not `ok` or carries no such key.
 */
const SUBJECT_STATE_KEYS: Readonly<Record<string, { key: string; label: string }>> = {
  user: { key: 'accountStatus', label: 'Account' },
  media: { key: 'moderationStatus', label: 'Media moderation' },
  review: { key: 'reviewState', label: 'Review' },
  event: { key: 'eventState', label: 'Event' },
  buddy_listing: { key: 'listingStatus', label: 'Listing' }, story: { key: 'storyState', label: 'Story' }, memory: { key: 'memoryState', label: 'Memory' }, shared_moment: { key: 'momentStatus', label: 'Shared Moment' },
};

/**
 * Lead ruling Q-L23 / D-38a: the copy of the reported content taken WHEN IT WAS
 * REPORTED (moderators only), so a moderator can judge a report whose author
 * edited or deleted the content before review. Rendered with the same per-type
 * keys as the live snapshot. Null when there is no capture to show — none taken,
 * or the server has no capture table — and a failed read is said, never hidden.
 */
export function capturedLine(subjectType: string, c: ModerationCapturedContent | undefined): string | null {
  if (!c || c.state === 'none' || c.state === 'not_deployed') return null;
  if (c.state === 'unavailable') return 'The copy taken when this was reported could not be read right now. Reload to try again.';
  // The STORED outcome of the read made at report time is permanent: a reload
  // changes nothing, so it is never phrased as "right now" (V-L6d F5).
  if (c.capture.capture_state === 'unavailable') return 'When reported: the content could not be read at that moment, so no copy was kept.';
  if (c.capture.capture_state === 'not_found') return 'When reported: the content was already gone.';
  if (c.capture.capture_state === 'unsupported') return 'When reported: no copy is kept for this kind of report.';
  const snap = { state: c.capture.capture_state, ...c.capture.snapshot } as ModerationSubjectSnapshot;
  return `When reported: ${snapshotLine(subjectType, snap)}`;
}

export function snapshotState(subjectType: string, s: ModerationSubjectSnapshot | undefined): string | null {
  if (!s || s.state !== 'ok') return null;
  const spec = SUBJECT_STATE_KEYS[subjectType];
  if (!spec) return null;
  const v = str(s as Record<string, unknown>, spec.key);
  return v ? `${spec.label}: ${v}` : null;
}

type RemovalView = { request: ReportedReviewRequest; context: ReportedReviewRemovalContext | null; error: string | null; busy: boolean };
type PendingRemoval = { owner: MessagingOwnerRequest; intent: ReportedReviewRemovalIntent; busy: boolean };

function canInspectReviewRemoval(report: ModerationReport): boolean {
  return report.subject_type === 'review' && ['open', 'reviewing'].includes(report.status)
    && report.subject_snapshot?.state === 'ok' && ['published', 'hidden'].includes(String(report.subject_snapshot.reviewState));
}

export default function ModerationReportsScreen() {
  return <ReportQueueGate queue={ModerationQueue} />;
}

function ModerationQueue({ operator }: ReportQueueProps) {
  const { userId, isAuthed, loading: sessionLoading } = useSession();
  const [removalView, setRemovalView] = useState<RemovalView | null>(null);
  const [removalPrompt, setRemovalPrompt] = useState<{ request: ReportedReviewRequest } | null>(null);
  const removalPromptRef = useRef<typeof removalPrompt>(null);
  const [, refreshRemoval] = useState(0);
  const activeRemoval = useRef<{ request: ReportedReviewRequest; controller: AbortController } | null>(null);
  const pendingRemoval = useRef<PendingRemoval | null>(null);
  const mounted = useRef(false);
  const focused = useRef(false);
  const focusEpoch = useRef(0);
  const removalIdentity = useRef('');

  const closeRemoval = useCallback((discardPending = false) => {
    const active = activeRemoval.current;
    activeRemoval.current = null;
    active?.controller.abort();
    if (active?.request.owner !== pendingRemoval.current?.owner) active?.request.owner.invalidate();
    if (discardPending) {
      pendingRemoval.current?.owner.invalidate();
      pendingRemoval.current = null;
    }
    setRemovalView(null);
    removalPromptRef.current = null;
    setRemovalPrompt(null);
  }, []);

  const { reports, total, incomplete, loading, refreshing, error, statusFilter, actioningId, prompt,
    ask, cancelPrompt, decide, isQueueCurrent, isCurrentRow, setStatusFilter, load, onRefresh, onLoadMore } =
    useReportQueue<ModerationReport, StatusFilter, ModerationReviewDecision>(operator, fetchModerationReports, 'open', closeRemoval);
  removalIdentity.current = `${userId ?? ''}:${isAuthed}:${sessionLoading}:${statusFilter}`;

  const blurRemoval = useCallback(() => {
    focused.current = false;
    focusEpoch.current += 1;
    closeRemoval();
  }, [closeRemoval]);

  usePrivateFocusEffect(useCallback(() => {
    focused.current = true;
    focusEpoch.current += 1;
    refreshRemoval(value => value + 1);
    return blurRemoval;
  }, [blurRemoval]));

  useEffect(() => {
    mounted.current = true;
    const checkOwner = () => {
      if ((activeRemoval.current && !activeRemoval.current.request.owner.isCurrent())
        || (pendingRemoval.current && !pendingRemoval.current.owner.isCurrent())) closeRemoval(true);
    };
    const unsubscribe = onDiscoveryScopeChange(checkOwner);
    const { data } = supabase.auth.onAuthStateChange(event => {
      if (event === 'SIGNED_OUT') closeRemoval(true);
      else checkOwner();
    });
    return () => {
      mounted.current = false;
      unsubscribe();
      data.subscription.unsubscribe();
      activeRemoval.current?.controller.abort();
      activeRemoval.current?.request.owner.invalidate();
      activeRemoval.current = null;
      removalPromptRef.current = null;
      pendingRemoval.current?.owner.invalidate();
      pendingRemoval.current = null;
    };
  }, [closeRemoval]);

  useEffect(() => { closeRemoval(!isAuthed || sessionLoading); }, [userId, isAuthed, sessionLoading, statusFilter, closeRemoval]);

  const openRemoval = async (report: ModerationReport | null) => {
    if (!mounted.current || !focused.current || !isQueueCurrent()) return;
    const pending = pendingRemoval.current;
    if (report && (!isCurrentRow(report) || !canInspectReviewRemoval(report))) return;
    if (pending && !pending.owner.isCurrent()) { closeRemoval(true); return; }
    if (pending && report && pending.intent.reportId !== report.id.toLowerCase()) {
      Alert.alert('Unresolved removal', 'Recover the pending removal result before confirming another.'); return;
    }
    closeRemoval();
    const owner = pending?.owner ?? captureMessagingOwnerRequest();
    if (!owner || owner.ownerId !== userId || !isAuthed || sessionLoading) {
      Alert.alert('Removal unavailable', 'A current signed-in admin session is required.'); return;
    }
    const reviewId = pending?.intent.reviewId ?? report?.subject_id.toLowerCase();
    const reportId = pending?.intent.reportId ?? report?.id.toLowerCase();
    if (!reviewId || !reportId) return;
    const controller = new AbortController();
    const identity = removalIdentity.current;
    const epoch = focusEpoch.current;
    const request: ReportedReviewRequest = {
      owner, reviewId, reportId, signal: controller.signal,
      isCurrent: () => mounted.current && focused.current && epoch === focusEpoch.current
        && activeRemoval.current?.request === request && identity === removalIdentity.current
        && !controller.signal.aborted && owner.isCurrent(),
    };
    activeRemoval.current = { request, controller };
    setRemovalView({ request, context: null, error: pending ? 'Recover the submitted operation using its original confirmation and reason.' : null, busy: pending?.busy ?? true });
    if (pending) return;
    try {
      const context = await fetchReportedReviewRemovalContext(request);
      if (request.isCurrent()) setRemovalView({ request, context, error: null, busy: false });
    } catch (error) {
      if (request.isCurrent()) setRemovalView({ request, context: null, error: staffErrorCopy(error, 'Removal context unavailable.'), busy: false });
    }
  };

  const submitRemoval = async (request: ReportedReviewRequest, pending: PendingRemoval) => {
    if (!request.isCurrent() || pendingRemoval.current !== pending || pending.busy) return;
    pending.busy = true;
    setRemovalView(previous => previous?.request === request ? { ...previous, busy: true, error: null } : previous);
    try {
      await removeReportedReview(request, pending.intent);
      if (!request.isCurrent()) return;
      pendingRemoval.current = null;
      closeRemoval();
      void load(1);
    } catch (error) {
      if (!request.isCurrent()) return;
      const knownRefusal = error instanceof ReportedReviewRemovalError && [400, 401, 403, 404, 409].includes(error.status);
      if (knownRefusal) pendingRemoval.current = null;
      setRemovalView({ request, context: null, busy: false,
        error: staffErrorCopy(error, 'Result unknown. Retry the same operation to recover it.') });
    } finally {
      pending.busy = false;
      if (mounted.current && pending.owner.isCurrent()) {
        setRemovalView(previous => previous?.request.owner === pending.owner ? { ...previous, busy: false } : previous);
        refreshRemoval(value => value + 1);
      }
    }
  };

  const onPress = (report: ModerationReport, decision: ModerationReviewDecision) => {
    if (decision === 'reviewing') {
      void decide(report, context => reviewModerationReport(report.id, decision, null, context));
    } else ask(report, decision);
  };

  return (
    <AdminPage
      title="User reports" subtitle={(loading && !refreshing) || error ? 'Reports filed with the in-app Report button' : `${total} in this view · reports filed with the in-app Report button`}
      onBack={() => { blurRemoval(); returnToPreviousScreen('/admin/content-reports'); }}
      top={<>
        <AdminFilters value={statusFilter} onChange={setStatusFilter} choices={STATUS_FILTERS.map((f) => ({ key: f, label: inWords(f), testID: `modq-filter-${f}` }))} />

        {focused.current && isQueueCurrent() && pendingRemoval.current && !removalView && pendingRemoval.current.owner.isCurrent() ? (
          <AdminActions><AdminButton label="Recover pending review removal" icon={RotateCcw} tone="primary" testID="review-removal-recover" onPress={() => { void openRemoval(null); }} /></AdminActions>
        ) : null}
        {removalView && removalView.request.isCurrent() ? (
          <AdminPanel>
            {removalView.context ? (
              <WordsToRead testID="review-removal-words">
                <Text style={adminLook.bodyStrong} testID="review-removal-preview">Current review: {removalView.context.review.rating} of 5 stars · {removalView.context.review.body ?? 'No review text.'}</Text>
              </WordsToRead>
            ) : null}
            <Text style={adminLook.body}>This removes the review and records your reason. It does not close the report or sanction its author.</Text>
            {removalView.error ? <AdminLine tone="bad" alert testID="review-removal-error">{removalView.error}</AdminLine> : null}
            {removalView.busy ? <ActivityIndicator accessible accessibilityLabel="Waiting for the server" size="small" color={brand.ink} style={atStart} /> : null}
            <AdminActions>
              {removalView.context && !pendingRemoval.current && !removalView.busy ? (
                <AdminButton label="Remove review…" tone="destroy" testID="review-removal-confirm" onPress={() => {
                  if (removalView.request.isCurrent() && !pendingRemoval.current) {
                    const nextPrompt = { request: removalView.request };
                    removalPromptRef.current = nextPrompt;
                    setRemovalPrompt(nextPrompt);
                  }
                }} />
              ) : null}
              {pendingRemoval.current && !removalView.busy ? (
                <AdminButton label="Retry same removal" icon={RotateCcw} tone="destroy" testID="review-removal-retry" onPress={() => {
                  const pending = pendingRemoval.current;
                  if (pending && pending.owner === removalView.request.owner) void submitRemoval(removalView.request, pending);
                }} />
              ) : null}
              <AdminButton label="Close" testID="review-removal-close" onPress={() => closeRemoval()} />
            </AdminActions>
          </AdminPanel>
        ) : null}

        {incomplete.length > 0 && !error ? (
          <AdminNotice tone="warn" alert testID="modq-incomplete">
            <Text style={adminLook.body}>
              Some reported items could not be read ({incomplete.join(', ')}). Their rows say so; reload before deciding on them.
            </Text>
          </AdminNotice>
        ) : null}
      </>}
    >
      {loading && !refreshing ? <AdminLoading label="Loading the reports" />
        : error ? <AdminError message={error} title={queueErrorTitle(error, 'The reports could not be loaded')} retryLabel="Retry" onRetry={() => { void load(); }} testID="modq-error" retryTestID="modq-retry" />
        : (
        <FlatList
          testID="modq-list"
          data={reports}
          keyExtractor={(r) => r.id}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
          onEndReached={onLoadMore}
          onEndReachedThreshold={0.3}
          contentContainerStyle={adminLook.list}
          ListEmptyComponent={<AdminEmpty inList icon={Check} message="No reports" detail={statusFilter === 'all' ? undefined : `Nothing in this view is ${statusFilter}.`} testID="modq-empty" />}
          renderItem={({ item: r }) => {
            const handedOver = reportModerationHandoff(r), captured = capturedLine(r.subject_type, r.captured_content), state = snapshotState(r.subject_type, r.subject_snapshot);
            return (
              <AdminRecord
                testID={`modq-row-${r.id}`} title={inWords(r.category)} status={<StatusWord raw state={r.status} testID={`modq-status-${r.id}`} />}
                meta={<><Text style={kind} testID={`modq-kind-${r.id}`}>{kindInWords(r.subject_type)}</Text>{` · ${dayTime(r.created_at)}`}</>}
                side={inspects(r) ? (
                  <AdminActions style={stacked}>
                    {canInspectReviewRemoval(r) ? (
                      <AdminButton label="Inspect review removal…" icon={Eye} testID={`modq-review-removal-context-${r.id}`} onPress={() => { void openRemoval(r); }} />
                    ) : null}
                    {r.subject_type === 'place' && r.subject_id ? (
                      <AdminButton label="Inspect canonical place action…" icon={ArrowUpRight} onPress={() => isCurrentRow(r) && router.push({ pathname: '/admin/reported-place', params: { reportId: r.id, placeId: r.subject_id! } })} />
                    ) : null}
                    {canTakeDown(r) ? (
                      <AdminButton label={r.subject_type === 'buddy_listing' ? 'Inspect listing suspension…' : 'Inspect content removal…'} icon={ArrowUpRight} testID={`modq-content-removal-${r.id}`}
                        onPress={() => {
                          if (!isCurrentRow(r)) return;
                          blurRemoval();
                          router.push({ pathname: '/admin/reported-content', params: { reportId: r.id, subjectType: r.subject_type, subjectId: r.subject_id } });
                        }} />
                    ) : null}
                    {handedOver ? (
                      <AdminButton label="Moderate reported user…" icon={ArrowUpRight} disabled={actioningId !== null} testID={`modq-moderate-${r.id}`}
                        onPress={() => {
                          const handoff = reportModerationHandoff(r);
                          if (handoff && isCurrentRow(r)) {
                            blurRemoval();
                            router.push({ pathname: '/admin/user-moderation', params: { ...handoff } });
                          }
                        }} />
                    ) : null}
                  </AdminActions>
                ) : null}
                decision={NEXT[r.status]?.length ? (
                  <AdminActions>
                    {actioningId === r.id ? (
                      <ActivityIndicator accessible accessibilityLabel="Saving the decision" size="small" color={brand.ink} />
                    ) : (
                      NEXT[r.status].map((d) => (
                        <AdminButton key={d} label={DECISION_LABEL[d]} accessibilityLabel={`${DECISION_LABEL[d]}. ${inWords(r.category)}, ${kindInWords(r.subject_type)}`} icon={DECISION_ICON[d]} tone={d === 'reviewing' ? 'primary' : d === 'actioned' ? 'danger' : 'neutral'}
                          onPress={() => onPress(r, d)} testID={`modq-${d}-${r.id}`} />
                      ))
                    )}
                  </AdminActions>
                ) : null}
              >
                <Text style={[reported, r.subject_snapshot?.state === 'unavailable' && unread]} testID={`modq-snapshot-${r.id}`}>
                  {snapshotLine(r.subject_type, r.subject_snapshot)}
                </Text>
                {r.subject_type === 'review' ? <ReportedReviewPhotos reportId={r.id} count={reviewPhotoCount(r.subject_snapshot)} /> : null}
                {hasOwnMedia(r) ? <ReportedContentMedia reportId={r.id} noun={kindInWords(r.subject_type).toLowerCase()} /> : null}
                {captured ? (
                  <Text style={[adminLook.body, r.captured_content?.state === 'unavailable' && unread]} testID={`modq-captured-${r.id}`}>
                    {captured}
                  </Text>
                ) : null}
                {state ? <Text style={adminLook.strong} testID={`modq-subject-state-${r.id}`}>{state}</Text> : null}
                {r.details ? <Text style={adminLook.body}>Reporter: “{r.details}”</Text> : null}
                <ReportPhotos reportId={r.id} count={r.photos ?? 0} />
              </AdminRecord>
            );
          }}
        />
      )}

      {removalPrompt && removalView?.context && removalPrompt.request === removalView.request && removalPrompt.request.isCurrent() ? (
        <ReasonPromptModal visible title="Remove this reported review" about={`${removalView.context.review.rating} of 5 stars${removalView.context.review.body ? `: ${excerpt(removalView.context.review.body, 90)}` : ', no words'}`} confirmLabel="Remove review" destructive
          message="Required reason for the linked admin audit. The report status is unchanged; no sanction is applied."
          onCancel={() => { removalPromptRef.current = null; setRemovalPrompt(null); }}
          onSubmit={value => {
            if (removalPromptRef.current !== removalPrompt) return;
            removalPromptRef.current = null;
            const request = removalPrompt.request;
            const context = removalView.context;
            setRemovalPrompt(null);
            if (!request.isCurrent() || !context || pendingRemoval.current) return;
            const reason = value.trim();
            if (!reason || Array.from(reason).length > 1000) {
              setRemovalView(previous => previous?.request === request ? { ...previous, error: 'Enter a reason of 1 to 1000 characters.' } : previous); return;
            }
            const pending: PendingRemoval = { owner: request.owner, busy: false, intent: Object.freeze({
              operationId: newReportedReviewOperationId(), reviewId: context.reviewId, reportId: context.reportId,
              reviewToken: context.reviewToken, reportToken: context.reportToken, reason,
            }) };
            pendingRemoval.current = pending;
            void submitRemoval(request, pending);
          }}
        />
      ) : null}
      {prompt ? (
        <ReasonPromptModal visible
          title={`${DECISION_LABEL[prompt.decision]} this report`} about={reportWords(prompt.report)}
          message="Optional note for the audit record. The person who reported it never sees this note."
          placeholder="Note (optional)"
          confirmLabel={DECISION_LABEL[prompt.decision]}
          requireValue={false}
          destructive={prompt.decision === 'actioned'}
          onCancel={cancelPrompt}
          onSubmit={value => {
            void decide(prompt.report, context => reviewModerationReport(prompt.report.id, prompt.decision, value || null, context), prompt);
          }}
        />
      ) : null}
    </AdminPage>
  );
}

const atStart = { alignSelf: 'flex-start' } as const;

/** The panel over the list does not move, so a long review moves inside of it, and Remove and Close stay on a phone. It says when there is more to read. */
function WordsToRead({ children, testID }: { children: React.ReactNode; testID: string }) {
  const most = Math.round(useWindowDimensions().height * 0.3), [height, setHeight] = useState(0);
  return (
    <>
      <ScrollView style={{ flexGrow: 0, maxHeight: most }} persistentScrollbar onContentSizeChange={(_width, tall) => setHeight(tall)} testID={testID}>{children}</ScrollView>
      {height > most + 1 ? <Text style={adminLook.meta} testID={`${testID}-more`}>The review is longer than this box. Scroll in it to read the rest.</Text> : null}
    </>
  );
}
const stacked = { marginTop: 0 } as const, kind = { fontWeight: '700', color: brand.ink } as const;
/** What was reported stands in the largest words of the record. */
const reported = { fontSize: 18, lineHeight: 26, fontWeight: '600', letterSpacing: -0.35, color: brand.ink } as const;
/** It could not be read, so nothing is known about it. */
const unread = { color: '#8A5300', fontWeight: '700' } as const;

/** How many photos the reported review has, as the server says it: 0 when the snapshot is not `ok` or comes from an older server. The words are for a line of the row; the photos open by a button (ReportedReviewPhotos). */
function reviewPhotoCount(s: ModerationSubjectSnapshot | undefined): number {
  return s?.state === 'ok' && typeof s.photoCount === 'number' ? s.photoCount : 0;
}
const photosInWords = (count: number): string | null => (count > 0 ? `${count} ${count === 1 ? 'photo' : 'photos'}` : null);

import { MODERATION_SUBJECT_LABELS } from '../../src/services/moderation.ts';
import { isRemovable } from '../../src/services/reportedContentRemoval.ts';
import { POST_REFERENCE_MEDIA_TYPE } from '../../src/constants/postReference.ts'; import { dayTime } from '../../src/lib/dateTime/dayTime.ts';

/** What a report is about, for the form of its decision: its reason, the kind of thing and what could be read of it. */
const reportWords = (r: ModerationReport) => `${inWords(r.category)}, ${kindInWords(r.subject_type).toLowerCase()}${r.subject_snapshot?.state === 'ok' ? `: ${excerpt(snapshotLine(r.subject_type, r.subject_snapshot), 90)}` : ''}`;
const kindInWords = (kind: string): string => (MODERATION_SUBJECT_LABELS as Record<string, string | undefined>)[kind] ?? kind.replace(/_/g, ' ');

/** What has a page of its own, with words, photos and videos on it. */
const isOwnPage = (kind: string): boolean => ['story', 'highlight', 'memory', 'shared_moment'].includes(kind);

/** Its words, or what it is when it has none. `deleted` is also true for what a moderator took down; its state says which. */
function ownPageLine(kind: string, o: Record<string, unknown>): string | null {
  if (!isOwnPage(kind)) return null;
  if (o.deleted === true) return 'It was deleted or taken down, so its words are no longer available here.';
  const words = [str(o, 'title'), str(o, 'excerpt')].filter(Boolean).join(' · ');
  if (o.mediaType === POST_REFERENCE_MEDIA_TYPE) return [words, 'It leads to a post, which can be reported by itself.'].filter(Boolean).join(' · ');
  const type = str(o, 'mediaType');
  return words || (type ? `A ${/^video(\/|$)/i.test(type) ? 'video' : 'photo'} without words.` : `The reported ${kindInWords(kind).toLowerCase()} is present (no words to preview).`);
}

/** Whether another page or a panel can be opened about what was reported. */
const inspects = (report: ModerationReport): boolean =>
  canInspectReviewRemoval(report) || (report.subject_type === 'place' && !!report.subject_id) || canTakeDown(report) || !!reportModerationHandoff(report);

/** Still there to be taken down. The button of the other kinds is as it was: there the server says that it is gone. */
function canTakeDown({ subject_type, subject_snapshot: s, status }: ModerationReport): boolean {
  return isRemovable(subject_type) && ['open', 'reviewing'].includes(status) && s?.state === 'ok' && !(isOwnPage(subject_type) && s.deleted === true);
}

/** Something to open by a button (ReportedContentMedia). What was deleted or taken down stays closed, and a highlight that leads to a post has nothing of its own. */
function hasOwnMedia({ subject_type, subject_snapshot: s }: ModerationReport): boolean {
  return isOwnPage(subject_type) && s?.state === 'ok' && s.deleted !== true && s.mediaType !== POST_REFERENCE_MEDIA_TYPE;
}
