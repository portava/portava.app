// A real replay can expose incompatible privileges or payout states. Its own
// ledger, triggers and functions must still agree with the generated verifier.
export function unexpectedStops(report) {
  return report.split('\n').filter(line =>
    /^STOP \| (?:function |trigger |receipt (?:drifted|unproven) \||receipt for a file in neither tree \|)/.test(line));
}

/**
 * Owner decision D3 of 2026-12-19: PR 827's trial fee rule stays off. `flag` holds the rows
 * feature_flags has for it, `seeded` says whether 4079, which adds the switch, has run.
 * Returns what is wrong, or null.
 */
export function feeRuleProblem(flag, seeded) {
  if (flag.some((f) => f.enabled !== false)) return 'the trial fee rule (rab_verified_booking_commission) is on. Decision D3 keeps it off';
  if (seeded !== (flag.length === 1)) return `4079 ${seeded ? 'ran' : 'did not run'}, and feature_flags has ${flag.length} rows for rab_verified_booking_commission`;
  return null;
}

const expectedStops = new Map([
  ['a receipt whose checksum differs', 'receipt drifted | 4046_rent_buddy_host_trip_sharing.sql'],
  ['a receipt from an unknown branch', 'receipt for a file in neither tree | 4365_unknown.sql'],
  ['a disabled trigger', 'trigger not enabled | mention_notice_consent on public.notifications'],
  ['a function body changed outside the ledger', 'function body is not the expected one | public.trip_kernel_execute(jsonb)'],
  ['a grant changed outside the ledger', 'service_role SELECT on public.recommendations | granted'],
  ['a PR 827 feature switched on', 'PR 827 feature flag rab_verified_booking_commission | ON'],
  ['a role that can read neither the receipts nor the rows', 'ledger is fully visible to this role'],
  ['a role that reads the receipts but not the rows', 'rows: booked chargebacks; 4344 compares each with its payment and may change that payment\'s state | this role cannot count them'],
]);
// The second role must really see the receipts, or it proves the same thing as the first.
const unwanted = new Map([['a role that reads the receipts but not the rows', 'ledger is fully visible to this role']]);

export function controlProblems(results) {
  const problems = [];
  for (const [name, expected] of expectedStops) {
    if (!results[name]?.noticed?.some(line => line.startsWith('STOP | ' + expected))) {
      problems.push('verifier missed ' + name + (results[name]?.result?.startsWith('error') ? ': ' + results[name].result : ''));
    }
    const other = unwanted.get(name);
    if (other && results[name]?.noticed?.some(line => line.startsWith('STOP | ' + other))) problems.push(`${name}: stopped for the wrong reason, ${other}`);
  }
  const before = results.untouched, after = results['after undoing every change'];
  if (!before || !after || before.result !== after.result ||
      JSON.stringify([...before.stops].sort()) !== JSON.stringify([...after.stops].sort())) {
    problems.push('verifier did not return to its original verdict after the controls');
  }
  return problems;
}
