/**
 * The server said no for good, and its `message` is the reason: another try
 * changes nothing. A feature that is switched off answers 404, not 403.
 */
export function isFinalRefusal(status: number, body: { error?: unknown; message?: unknown } | null | undefined): boolean {
  return Boolean(body?.message) && (status === 403 || body?.error === 'feature_disabled');
}
