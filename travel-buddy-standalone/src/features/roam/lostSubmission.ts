import { dayTime } from '../../lib/dateTime/dayTime.ts';

/**
 * What was sent and is not confirmed, in the words of the person who sent it. Only what is kept on this device is said:
 * an outing by its activity, its meeting place and its start. A path or a number of a file says nothing to anybody.
 */
export function lostSubmission({ kind, body }: { kind: string; body: Record<string, unknown> }): string {
  if (kind === 'attach') return body.audience === 'public' ? 'A photo or video for the public recap' : 'A photo or video for the recap of your outing group';
  if (kind === 'group') return 'A photo or video for your outing group';
  const said = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
  const starts = said(body.startsAt), at = Number.isFinite(Date.parse(starts)) ? dayTime(starts) : '';
  return [kind === 'publish' ? 'Your Live Plan' : 'Your outing', said(body.activity), said(body.meeting) && `meeting at ${said(body.meeting)}`, at].filter(Boolean).join(', ');
}
