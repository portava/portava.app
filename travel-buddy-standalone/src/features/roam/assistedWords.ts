/** What the host is asked to confirm: every party that is not chosen is declined with the same press. */
export function releaseLabel(chosen: number, all: number): string {
  const every = all === 1 ? 'this party' : `all ${all} parties`;
  if (chosen <= 0) return `Decline ${every}`;
  return chosen >= all ? `Approve ${every}` : `Approve ${chosen}, decline ${all - chosen}`;
}

const RELEASED: Record<string, string> = { approved: 'approved', declined: 'declined', unavailable: 'no longer possible' };

/** What became of the parties, as the server answered it: "2 approved, 1 no longer possible." */
export function releaseResult(outcomes: readonly string[]): string {
  const counts = new Map<string, number>();
  for (const outcome of outcomes) counts.set(outcome, (counts.get(outcome) ?? 0) + 1);
  const words = [...counts].map(([outcome, count]) => `${count} ${RELEASED[outcome] ?? outcome.replaceAll('_', ' ')}`);
  return words.length ? `${words.join(', ')}.` : '';
}
