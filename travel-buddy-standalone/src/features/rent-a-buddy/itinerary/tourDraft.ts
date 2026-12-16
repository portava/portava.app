import type { TourStop } from './types.ts';

export function readDraftLandmarks(text: string, remainingStops: number) {
  const names = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const maximum = Math.max(0, Math.min(20, remainingStops));
  if (!names.length) return { names, error: 'Enter at least one landmark.' };
  if (names.length > maximum) return { names, error: `There is room for ${maximum} more ${maximum === 1 ? 'stop' : 'stops'}.` };
  if (names.some(name => name.length > 100)) return { names, error: 'Keep each landmark name within 100 characters.' };
  return { names, error: null };
}

/** Divide only the host's time budget. A longer stop gets twice the weight; no distances or travel times are inferred. */
export function draftTourStops(names: string[], durationMinutes: number, focus: number | null, highlights: Record<number, string>) {
  const total = Number.isFinite(durationMinutes) ? Math.max(0, Math.floor(durationMinutes)) : 0;
  const between = names.length > 1 ? Math.min(Math.round(total * 0.15), Math.max(0, total - names.length)) : 0;
  const available = total - between;
  const weights = names.map((_, index) => index === focus ? 2 : 1);
  const weightSum = weights.reduce((sum, weight) => sum + weight, 0);
  const extras = Math.max(0, available - names.length);
  const exact = weights.map(weight => extras * weight / weightSum);
  const minutes = exact.map(value => 1 + Math.floor(value));
  const leftover = available - minutes.reduce((sum, value) => sum + value, 0);
  const order = exact.map((value, index) => ({ index, fraction: value % 1 })).sort((a, b) => b.fraction - a.fraction);
  for (const { index } of order.slice(0, Math.max(0, leftover))) minutes[index] += 1;

  const stops: TourStop[] = names.map((landmark, index) => ({
    landmark, kind: 'landmark', teaser: (highlights[index] ?? '').trim(), details: '', preview: false,
    ...(available >= names.length ? { minutes: Math.min(1440, minutes[index]) } : {}),
  }));
  return { stops, between };
}
