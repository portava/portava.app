/** Finished deletions that somebody still has to look at. */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Text } from 'react-native';
import { closeDeletionReceipt, listDeletionReceipts, markText, type DeletionReceipt } from '../../services/adminDeletionReceipts.ts';
import type { MessagingOwnerRequest } from '../../services/messagingOwnerRequest.ts';
import { AdminActions, AdminButton, AdminError, AdminField, AdminNotice, AdminRecord, AdminSection, StatusWord, adminLook as a } from './AdminKit.tsx'; import { staffErrorCopy } from '../../lib/errorCopy.ts'; import { dayOnly } from '../../lib/dateTime/dayTime.ts';

type Load = { state: 'loading' } | { state: 'error'; message: string } | { state: 'ready'; rows: DeletionReceipt[]; more: boolean };

/** `version` changes when the queue is read again or an action finished. */
export function DeletionReceipts({ owner, version }: { owner: MessagingOwnerRequest; version: number }) {
  const round = useRef(0);
  const closing = useRef(false);
  const [data, setData] = useState<Load>({ state: 'loading' });
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<{ id: string; message: string } | null>(null);
  const [unconfirmed, setUnconfirmed] = useState<string | null>(null);

  const load = useCallback(async () => {
    const mine = ++round.current, isCurrent = () => round.current === mine && owner.isCurrent();
    setData({ state: 'loading' });
    setFailed(null);
    setUnconfirmed(null);
    const result = await listDeletionReceipts({ owner, isCurrent });
    if (isCurrent()) setData(result.ok ? { state: 'ready', ...result.data } : { state: 'error', message: result.error });
  }, [owner]);
  useEffect(() => { void load(); return () => { round.current++; }; }, [load, version]);

  async function close(receipt: DeletionReceipt) {
    const reason = reasons[receipt.id]?.trim() ?? '';
    if (closing.current || reason.length < 3 || !owner.isCurrent()) return;
    const mine = round.current, isCurrent = () => round.current === mine && owner.isCurrent();
    closing.current = true;
    setBusy(true);
    setFailed(null);
    setUnconfirmed(null);
    try {
      const result = await closeDeletionReceipt(receipt, reason, { owner, isCurrent });
      if (!isCurrent()) return;
      if (result.ok) setData(old => old.state === 'ready' ? { ...old, rows: old.rows.filter(row => row.id !== receipt.id) } : old);
      else if (result.uncertain) {
        // It may be closed: read the list again before anybody says that it is not.
        const reading = round.current + 1;
        await load();
        if (round.current === reading && owner.isCurrent()) setUnconfirmed(`Deletion receipt ${receipt.id}: ${staffErrorCopy(result.error, 'the server gave no reason.')}`);
      } else setFailed({ id: receipt.id, message: staffErrorCopy(result.error, 'The receipt was not closed.') });
    } finally {
      closing.current = false;
      setBusy(false);
    }
  }

  if (data.state === 'loading') return null;
  const notice = unconfirmed && <AdminNotice tone="bad"><Text style={a.error} accessibilityRole="alert">Outcome unconfirmed. {unconfirmed}</Text></AdminNotice>;
  if (data.state === 'error') return <>{notice}<AdminError message={`Couldn't load the finished deletions to check. ${staffErrorCopy(data.message, '')}`.trim()} onRetry={() => void load()} testID="receipts-error" /></>;
  if (data.rows.length === 0 && !data.more) return notice;
  return (
    <AdminSection testID="deletion-receipts" title="Finished, still to check" note="These accounts are deleted. Something was not confirmed, so somebody has to look. Closing one removes nothing.">
      {notice}
      {data.rows.map(row => (
        <AdminRecord key={row.id} testID={`receipt-${row.id}`} title={<Text style={[a.bodyStrong, { flexShrink: 1 }]} selectable>Deletion receipt {row.id}</Text>} meta={`Finished ${dayOnly(row.completedAt)}`} status={<StatusWord tone="wait" label="To check" />}>
          {row.marks.map(mark => <Text key={mark} style={a.bodyStrong}>{markText(mark)}</Text>)}
          {row.files.map(file => <Text key={`${file.bucket}/${file.path}`} style={a.code} selectable>{file.bucket}/{file.path}</Text>)}
          {row.fileCount > row.files.length && <Text style={a.meta}>and {row.fileCount - row.files.length} more file names</Text>}
          <AdminField label="What was checked" accessibilityLabel="What was checked before closing" placeholder="What was checked" value={reasons[row.id] ?? ''} editable={!busy}
            onChangeText={value => setReasons(old => ({ ...old, [row.id]: value }))} testID={`receipt-reason-${row.id}`} />
          <AdminActions><AdminButton label="Close receipt" tone="primary" disabled={busy || (reasons[row.id]?.trim().length ?? 0) < 3} testID={`receipt-close-${row.id}`} onPress={() => void close(row)} /></AdminActions>
          {failed?.id === row.id && <Text style={a.error} accessibilityRole="alert">Not closed: {failed.message}</Text>}
        </AdminRecord>
      ))}
      {data.more && <Text style={a.meta}>More finished deletions are waiting. Close some of these, then refresh to see them.</Text>}
    </AdminSection>
  );
}
