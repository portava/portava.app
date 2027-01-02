// Calendar-day arithmetic only. Checkout resolves each local date and time in
// the meeting zone, including nonexistent times and both folds of a repeated hour.
export function recurringDates(first: string, unit: 'day' | 'week', count: number, step: number): string[] {
  if (
    !/^\d{4}-\d\d-\d\d$/.test(first) ||
    !Number.isInteger(count) ||
    count < 2 ||
    count > 32 ||
    !Number.isInteger(step) ||
    step < 1 ||
    step > 52
  )
    return [];
  const day = new Date(first + 'T00:00:00Z');
  if (!Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== first) return [];
  const results = [];
  for (let i = 0; i < count; i++) {
    results.push(day.toISOString().slice(0, 10));
    day.setUTCDate(day.getUTCDate() + step * (unit === 'week' ? 7 : 1));
  }
  return results;
}
