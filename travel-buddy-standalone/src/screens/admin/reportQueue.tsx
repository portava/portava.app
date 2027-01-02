import React, { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { Alert } from 'react-native';
import { router } from 'expo-router';
import { AdminButton, AdminChecking, AdminNoAccess } from '../../components/admin/AdminKit.tsx';
import { useSession } from '../../context/SessionContext.tsx';
import { useRequireAdmin } from '../../hooks/useRequireAdmin.ts';
import { usePrivateFocusEffect, usePrivateSurfaceKey } from '../../hooks/usePrivateSurfaceKey.ts';
import { captureMessagingOwnerRequest, type MessagingOwnerRequest } from '../../services/messagingOwnerRequest.ts';
import type { OwnedApiContext } from '../../services/ownedApiRequest.ts';
import { ModerationReviewError } from '../../services/reportsAdmin.ts'; import { staffErrorCopy } from '../../lib/errorCopy.ts';

export type ReportQueueProps = { operator: MessagingOwnerRequest };

export function ReportQueueGate({ queue: Queue }: { queue: React.ComponentType<ReportQueueProps> }) {
  'use no memo'; const adminLoading = useRequireAdmin();
  const { userId, role, loading, roleLoaded, isAuthed } = useSession();
  const scope = usePrivateSurfaceKey();
  const [operator] = useState(captureMessagingOwnerRequest);
  if (adminLoading || loading || !roleLoaded) return <AdminChecking />;
  if (!isAuthed || role !== 'admin') return null;
  if (!operator?.isCurrent() || operator.ownerId !== userId) {
    return <AdminNoAccess title="Open this page again" message="It was opened for another sign-in, so nothing is shown.">
      <AdminButton label="Return to the admin console" tone="primary" onPress={() => router.replace('/admin/console')} />
    </AdminNoAccess>;
  }
  return <Queue key={scope} operator={operator} />;
}

/** A private record or settings editor has no queue, but keeps the same
 * operator boundary. Discard drafts and pending callbacks on blur or return. */
export function FocusedAdminRecord({operator,children}: ReportQueueProps & {
  children: (context: Required<OwnedApiContext>) => React.ReactNode;
}) {
  'use no memo'; const [context, setContext] = useState<{ id: number; request: Required<OwnedApiContext> } | null>(null);
  const focus = useRef(0);
  const active = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => { active.current?.abort(); }, []);
  usePrivateFocusEffect(useCallback(() => {
    const controller = new AbortController();
    active.current = controller;
    setContext({ id: ++focus.current, request: {
      owner: operator,
      signal: controller.signal,
      isCurrent: () => operator.isCurrent() && !controller.signal.aborted,
    } });
    return () => {
      controller.abort();
      setContext(null);
    };
  }, [operator]));
  // A background/active pair can be batched into a single render.
  return context?.request.isCurrent()
    ? <React.Fragment key={context.id}>{children(context.request)}</React.Fragment>
    : null;
}

const PAGE = 30;
type QueuePage<R> = {
  reports: R[];
  total: number;
  snapshotsUnavailableFor?: string[];
  capturedContentUnavailable?: boolean;
};

type QueueRead<R, F> = (opts: {page: number; limit: number; status: F}, context: OwnedApiContext) => Promise<QueuePage<R>>;
type Decision<R> = (context: OwnedApiContext) => Promise<{report: {status: string}; audit: unknown; /** What else the answer says of the row. */ row?: Partial<R>} | {removed: true}>;

const NOT_CONFIRMED = 'Unable to verify this decision. Retry to reload the queue and check the current status.';
/** Over the error of a queue. After a decision without a sure answer nothing failed to load: the words over it say what is open. */
export const queueErrorTitle = (error: string, notLoaded?: string) => (error === NOT_CONFIRMED ? 'The decision is not confirmed' : notLoaded);

/** The admin queues share session, paging and prompt lifetimes. Each keeps its own
 * status vocabulary, review contract and server-side permission checks. */
export function useReportQueue<R extends {id: string; status: string}, F extends string, D extends string>(
  operator: MessagingOwnerRequest, read: QueueRead<R, F>, initial: F, closeDetail?: () => void,
) {
  type Prompt = { report: R; decision: D };
  const [statusFilter, showFilter] = useState(initial);
  const filter = useRef(initial);
  const live = useRef(false);
  const pending = useRef<AbortController | null>(null);
  const [reports, showRows] = useState<R[]>([]);
  const rows = useRef<R[]>([]);
  const [total, setTotal] = useState(0);
  const [incomplete, setIncomplete] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [actioningId, setActioningId] = useState<string | null>(null);
  const writing = useRef(false);
  const [prompt, showPrompt] = useState<Prompt | null>(null);
  const currentPrompt = useRef<Prompt | null>(null);

  const cancelPrompt = useCallback(() => {
    currentPrompt.current = null;
    showPrompt(null);
  }, []);

  const clear = useCallback(() => {
    pending.current?.abort();
    pending.current = null;
    writing.current = false;
    rows.current = [];
    showRows([]);
    setTotal(0);
    setIncomplete([]);
    setActioningId(null);
    cancelPrompt();
    closeDetail?.();
  }, [cancelPrompt, closeDetail]);

  const begin = useCallback(() => {
    pending.current?.abort();
    const active = new AbortController();
    pending.current = active;
    return {
      owner: operator,
      signal: active.signal,
      isCurrent: () => live.current && operator.isCurrent() && pending.current === active && !active.signal.aborted,
    };
  }, [operator]);

  const load = useCallback(async (page = 1, refresh = false, previousTotal?: number) => {
    if (!live.current || !operator.isCurrent() || writing.current || (page > 1 && pending.current)) return;
    if (page === 1) clear();
    const context = begin();
    setError(null);
    setLoading(page === 1);
    setRefreshing(refresh);
    try {
      const data = await read({ page, limit: PAGE, status: filter.current }, context);
      if (!context.isCurrent()) return;
      const combined = [...rows.current, ...data.reports.map(row => ({ ...row }))];
      if ((previousTotal !== undefined && data.total !== previousTotal)
        || combined.length > data.total || new Set(combined.map(r => r.id)).size !== combined.length) {
        throw new Error('The queue changed while loading. Reload before reviewing.');
      }
      rows.current = combined;
      showRows(combined);
      setTotal(data.total);
      setIncomplete(previous => Array.from(new Set([...previous, ...(data.snapshotsUnavailableFor ?? []),
        ...(data.capturedContentUnavailable ? ['captured content'] : [])])));
    } catch (failure) {
      if (!context.isCurrent()) return;
      clear();
      setError(staffErrorCopy(failure, 'Unable to load reports.'));
      setLoading(false);
      setRefreshing(false);
    } finally {
      if (context.isCurrent()) {
        pending.current = null;
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [operator, read, begin, clear]);

  useLayoutEffect(() => () => {
    live.current = false;
    pending.current?.abort();
  }, []);
  usePrivateFocusEffect(useCallback(() => {
    live.current = true;
    void load();
    return () => { live.current = false; clear(); setLoading(true); setRefreshing(false); };
  }, [clear, load]));

  const setStatusFilter = (next: F) => {
    if (!live.current || !operator.isCurrent() || writing.current) return;
    filter.current = next;
    showFilter(next);
    void load();
  };
  const onLoadMore = () => {
    if (!rows.current.length || rows.current !== reports || currentPrompt.current || reports.length >= total) return;
    // A decision may have removed a row from the filtered result. Never skip
    // the next unseen row by reusing the offset from before that decision.
    if (reports.length % PAGE || (filter.current !== 'all' && reports.some(row => row.status !== filter.current))) void load();
    else void load(1 + reports.length / PAGE, false, total);
  };
  const isQueueCurrent = () => live.current && operator.isCurrent() && !loading && !error
    && rows.current === reports && !writing.current;
  const isCurrentRow = (row: R) => isQueueCurrent() && rows.current.includes(row);
  const ask = (report: R, decision: D) => {
    if (!isCurrentRow(report) || currentPrompt.current) return;
    currentPrompt.current = { report, decision };
    showPrompt(currentPrompt.current);
  };

  const decide = async (report: R, write: Decision<R>, confirmation?: Prompt) => {
    if (!isCurrentRow(report) || currentPrompt.current !== (confirmation ?? null)) return;
    cancelPrompt();
    closeDetail?.();
    const context = begin();
    writing.current = true;
    setActioningId(report.id);
    try {
      const receipt = await write(context);
      if (!context.isCurrent()) return;
      if ('removed' in receipt) {
        rows.current = rows.current.filter(r => r !== report);
        showRows(rows.current);
        setTotal(value => Math.max(0, value - 1));
        // With no mounted list, onEndReached cannot fetch the unseen rows.
        // The removal changed offsets, so start again from page one.
        if (rows.current.length === 0 && total > 1) {
          writing.current = false;
          void load();
        }
        return;
      }
      rows.current = rows.current.map(r => r === report ? { ...r, ...receipt.row, status: receipt.report.status } : r);
      showRows(rows.current);
      if (receipt.audit === 'skipped_no_owner' || receipt.audit === 'skipped_owner_lookup_failed') {
        Alert.alert('Report closed without a user audit', receipt.audit === 'skipped_no_owner'
          ? 'No accountable user was found.' : 'The owner lookup failed. Follow up on the missing audit.');
      }
    } catch (failure) {
      if (!context.isCurrent()) return;
      if (failure instanceof ModerationReviewError && [400, 409].includes(failure.status)) {
        Alert.alert('Decision declined', staffErrorCopy(failure, 'The report changed meanwhile. Reload the queue.'));
      } else {
        clear();
        setError(NOT_CONFIRMED);
      }
    } finally {
      if (context.isCurrent()) {
        writing.current = false;
        pending.current = null;
        setActioningId(null);
      }
    }
  };

  return { reports, total, incomplete, loading, refreshing, error, statusFilter, actioningId,
    prompt, cancelPrompt, ask, decide, isQueueCurrent, isCurrentRow, setStatusFilter, load, onLoadMore,
    onRefresh: () => load(1, true) };
}
