/**
 * The operator command behind src/scripts/recoverTrailChargebacks.ts, without its I/O.
 *
 * Guard-free on purpose, like src/scripts/lib/migrationLedgerCore.ts: the shell imports
 * src/lib/ciSupabaseGuard.mjs first, and that guard exits the process when it cannot establish
 * the target, so a unit test that imported the shell would die at import. This file names no
 * Supabase credential variable and constructs no client: the shell hands it the configured
 * project URL as a plain string and a `connect` that builds the client.
 *
 * THE ORDER IS THE POINT. Every refusal below happens before `connect` is called, so a refused
 * run has read nothing and posted nothing:
 *
 *   1. the arguments: `--apply` at most once, `--target=<project-ref>` exactly once, nothing else;
 *   2. the intended target: the ref the operator named must be a bare project ref and must be the
 *      ref of the configured project URL. Naming it is the operator saying which project they mean;
 *      the strict front door the shell imports has already refused every project but the sanctioned
 *      CI one, so a run can only ever reach that project, and only when the operator meant it.
 *
 * Exit codes: 0 every recorded loss is posted and none is held; 1 something is still owed or held
 * (run it again, or a person must look); 2 refused before anything was read.
 */
import type { PaymentLedgerPort } from "../../services/payments/bookingPayments/ledgerPostings.js";
import { recoverFareChargebacks } from "../../services/payments/trailFareAuthority.js";

/** The shape rules of .github/scripts/assert-nonprod-supabase.sh, the repo's one statement of what a target is. */
const BARE_REF_RE = /^[a-z0-9]+$/;
const PROJECT_URL_RE = /^https:\/\/([a-z0-9]+)\.supabase\.co\/?$/;

export type RecoveryPlan =
  | { readonly ok: true; readonly apply: boolean; readonly target: string }
  | { readonly ok: false; readonly message: string };

/** Read the arguments and confirm the intended target against the configured project URL. Reads nothing else. */
export function planChargebackRecovery(args: readonly string[], configuredProjectUrl: string): RecoveryPlan {
  const nothing = "Nothing was read or posted.";
  const targets = args.filter((a) => a.startsWith("--target="));
  const unknown = args.filter((a) => a !== "--apply" && !a.startsWith("--target="));
  if (unknown.length) return { ok: false, message: `Unknown argument ${JSON.stringify(unknown[0])}. Only --apply and --target=<project-ref> are accepted. ${nothing}` };
  if (args.filter((a) => a === "--apply").length > 1) return { ok: false, message: `--apply is given more than once. ${nothing}` };
  if (targets.length !== 1) {
    return { ok: false, message: `${targets.length ? "--target is given more than once" : "No --target"}. Name the one project this run is meant for, as --target=<project-ref> (the <project-ref> of https://<project-ref>.supabase.co). ${nothing}` };
  }
  const target = targets[0]!.slice("--target=".length);
  if (!BARE_REF_RE.test(target)) return { ok: false, message: `--target must be a bare project ref (lowercase letters and digits), not a URL or a key. ${nothing}` };
  const configured = PROJECT_URL_RE.exec(configuredProjectUrl)?.[1];
  if (!configured) return { ok: false, message: `The configured project URL is not https://<project-ref>.supabase.co, so it cannot be compared with --target. ${nothing}` };
  if (configured !== target) return { ok: false, message: `The configured project is not the one named by --target. ${nothing}` };
  return { ok: true, apply: args.includes("--apply"), target };
}

/**
 * Plan, then connect, then recover. `connect` is called only for a confirmed plan, and only once.
 * Prints counts, and the fare and reason of each loss held for a person: no payer, dispute
 * reference or amount.
 */
export async function recoverTrailChargebacks(
  args: readonly string[],
  configuredProjectUrl: string,
  connect: () => PaymentLedgerPort | null,
  print: (line: string) => void,
): Promise<number> {
  const plan = planChargebackRecovery(args, configuredProjectUrl);
  if (!plan.ok) {
    print(plan.message);
    return 2;
  }
  const ledger = connect();
  if (!ledger) {
    print("No service client could be constructed for the confirmed target. Nothing was read or posted.");
    return 2;
  }
  const { held, ...counts } = await recoverFareChargebacks(ledger, plan.apply);
  print(JSON.stringify({ mode: plan.apply ? "apply" : "read only", ...counts, held }));
  return counts.after.owed === 0 && held.length === 0 ? 0 : 1;
}
