// A real replay can expose incompatible privileges or payout states. Its own
// ledger, triggers and functions must still agree with the generated verifier.
export function unexpectedStops(report) {
  return report.split('\n').filter(line =>
    /^STOP \| (?:function |trigger |receipt (?:drifted|unproven) \||receipt for a file in neither tree \|)/.test(line));
}

const expectedStops = new Map([
  ['a receipt whose checksum differs', 'receipt drifted | 4046_rent_buddy_host_trip_sharing.sql'],
  ['a receipt from an unknown branch', 'receipt for a file in neither tree | 4365_unknown.sql'],
  ['a disabled trigger', 'trigger not enabled | mention_notice_consent on public.notifications'],
  ['a function body changed outside the ledger', 'function body is not the expected one | public.trip_kernel_execute(jsonb)'],
  ['a grant changed outside the ledger', 'service_role SELECT on public.recommendations | not granted'],
  ['a PR 827 feature switched on', 'PR 827 feature flag rab_verified_booking_commission | ON'],
  ['a role that may not read the rows', 'rows: refunds marked requested with no provider reference; check each with the provider before a server starts | this role cannot count them'],
]);

export function controlProblems(results) {
  const problems = [];
  for (const [name, expected] of expectedStops) {
    if (!results[name]?.noticed?.some(line => line.startsWith('STOP | ' + expected))) {
      problems.push('verifier missed ' + name);
    }
  }
  const before = results.untouched, after = results['after undoing every change'];
  if (!before || !after || before.result !== after.result ||
      JSON.stringify([...before.stops].sort()) !== JSON.stringify([...after.stops].sort())) {
    problems.push('verifier did not return to its original verdict after the controls');
  }
  return problems;
}
