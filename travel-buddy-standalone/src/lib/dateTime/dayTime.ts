/** A moment as people read it, on this phone's clock, without the seconds: "Thu, Dec 24, 2026, 5:43 PM". */
export function dayTime(at: string | number | Date): string {
  return new Date(at).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
}

/** Only the clock: "5:43 PM". */
export function clockTime(at: string | number | Date): string {
  return new Date(at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}
