/**
 * What an opened row of the Safe Return history says when its record holds no event. The server stores a missed check-in
 * first and writes it into that record after, so the row's own state counts: beside "Missed check-in" it is never said
 * that no missed check-in is recorded.
 */
export function nothingRecorded(status: string): string {
  return status === 'missed' ? 'No alert or live share recorded' : 'No alert, missed check-in or live share recorded';
}
