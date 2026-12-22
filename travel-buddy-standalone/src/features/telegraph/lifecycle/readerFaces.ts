import type { MessageReceipt } from './lifecycleApi.ts';

/** T295. Use only the reader sample on this authorized page. An absent,
 * degraded or explicitly withheld face replaces all earlier answers. */
export function readerFacesFor(
  receipts: Iterable<MessageReceipt>,
  answer?: Readonly<Record<string, string | null>>,
): ReadonlyMap<string, string> {
  const faces = new Map<string, string>();
  if (!answer) return faces;
  for (const receipt of receipts) {
    for (const id of receipt.seenByUserIds) {
      const url = answer[id];
      if (typeof url === 'string' && url) faces.set(id, url);
    }
  }
  return faces;
}

/** Large groups can expose a bounded reader sample smaller than the count. */
export function receiptPage(
  rows: readonly MessageReceipt[], requested: ReadonlySet<string>, viewer: string,
): Map<string, MessageReceipt> | null {
  if (!Array.isArray(rows)) return null;
  const result = new Map<string, MessageReceipt>();
  for (const row of rows) {
    if (!row || !requested.has(row.messageId) || result.has(row.messageId)
      || !['SENT','DELIVERED','SEEN'].includes(row.status)
      || !Number.isSafeInteger(row.seenBy) || row.seenBy < 0
      || !Number.isSafeInteger(row.recipientCount) || row.recipientCount < row.seenBy
      || (row.status === 'SEEN') !== (row.seenBy > 0)
      || !Array.isArray(row.seenByUserIds) || row.seenByUserIds.length > row.seenBy
      || new Set(row.seenByUserIds).size !== row.seenByUserIds.length
      || row.seenByUserIds.some((id: unknown) => typeof id !== 'string' || !id || id === viewer)) return null;
    result.set(row.messageId, row);
  }
  return result;
}
