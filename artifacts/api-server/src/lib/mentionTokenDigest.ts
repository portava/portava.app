import { createHash } from 'node:crypto';

/** Bound to this source and recipient. The digest never travels to the reader. */
export function mentionTokenDigest(sourceType: string, sourceId: string, recipientId: string, handle: string): string {
  return createHash('sha256').update([sourceType, sourceId.toLowerCase(), recipientId.toLowerCase(), handle.toLowerCase()].join(':')).digest('hex');
}

export function missingMentionTokenColumn(error: { code?: string; message?: string } | null): boolean {
  return !!error && ['42703', 'PGRST204'].includes(error.code ?? '') && /\bmention_token_digest\b/.test(error.message ?? '');
}
