import type { Message, ThreadSummary } from '../../../services/messaging.ts'; import { tr } from '../../../i18n/index.ts';

// Earlier API versions sent the stored JSON, including at-share place names,
// claims and the sender's note. Only the dedicated, authorized read can use it.
const liveLabel = tr('telegraph.sharedALiveUpdate');
function isLivePayload(body?: string | null): boolean {
  if (!body?.trimStart().startsWith('{') || !body.includes('live_reference')) return false;
  try { return JSON.parse(body)?.type === 'live_reference'; }
  catch { return /"type"\s*:\s*"live_reference"/.test(body); } // shortened quote
}

export function safeHistoryRow(row: Message): Message {
  if (row.deleted) return { ...row, body: '', displayBody: '', originalBody: '', replyToBody: null, card: null, e2eeFailed: false };
  if (row.subtype === 'live_reference' || (row.msgType === 'card' && isLivePayload(row.body))) {
    return {
      ...row, body: liveLabel, displayBody: liveLabel, originalBody: liveLabel,
      replyToBody: null, translated: false, translationLabel: null, canShowOriginal: false,
      card: { kind: 'live_reference', state: 'withheld', reason: 'no_source' },
    };
  }
  return isLivePayload(row.replyToBody) ? { ...row, replyToBody: liveLabel } : row;
}

export function safeInboxRow(thread: ThreadSummary): ThreadSummary {
  const preview = thread.lastMessagePreview;
  if (!preview || (preview.subtype !== 'live_reference' && !isLivePayload(preview.body) && !isLivePayload(preview.displayBody))) return thread;
  return { ...thread, lastMessagePreview: {
    senderId: preview.senderId, createdAt: preview.createdAt, msgType: 'card', subtype: 'live_reference',
    body: liveLabel, displayBody: liveLabel,
  } };
}

// Offline history has no current authority to restore a source projection
// or a quote of one. Preserve ordinary text and the reply target identity.
export function offlineHistory(rows: Message[]): Message[] {
  return rows.filter(row => !row.card && row.subtype !== 'live_reference' && !row.subtype?.endsWith('_card')
    && row.deliveryStatus !== 'sending' && row.deliveryStatus !== 'failed')
    .map(row => row.replyToBody ? { ...row, replyToBody: null } : row);
}

export function offlineInbox(threads: ThreadSummary[]): ThreadSummary[] {
  return threads.map(thread => {
    const preview = thread.lastMessagePreview;
    return preview && (preview.msgType === 'card' || preview.subtype?.endsWith('_card') || preview.subtype === 'live_reference')
      ? { ...thread, lastMessagePreview: null } : thread;
  });
}

/** A message may be retranslated, redacted or reauthorized, or lose its sender's name to a block, without being edited. */
export function historyRowChanged(row: Message, next: Message): boolean {
  return senderShown(next) !== senderShown(row) || next.editedAt !== row.editedAt || next.deleted !== row.deleted ||
    next.replyToBody !== row.replyToBody || next.body !== row.body || next.mediaUrl !== row.mediaUrl ||
    next.translationStatus !== row.translationStatus || next.translated !== row.translated ||
    next.translationLabel !== row.translationLabel || next.displayBody !== row.displayBody ||
    next.originalBody !== row.originalBody || next.originalLanguage !== row.originalLanguage ||
    next.canShowOriginal !== row.canShowOriginal || next.showOriginalAlongside !== row.showOriginalAlongside ||
    next.translationConfidence !== row.translationConfidence ||
    (!!(next.card || row.card) && JSON.stringify(next.card) !== JSON.stringify(row.card));
}

/** Who the row shows as its sender and as the person it quotes; an absent field reads like null. */
function senderShown(row: Message): string {
  return JSON.stringify([row.senderHandle ?? null, row.senderName ?? null, row.senderAvatarUrl ?? null, row.replyToSenderName ?? null]);
}
