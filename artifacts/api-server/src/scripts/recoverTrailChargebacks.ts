// FIRST IMPORT, ON PURPOSE: the strict front door. It refuses every Supabase project but the
// sanctioned CI one (exit 2) before any other module of this process is evaluated, so a refused
// run never loads a client. See src/lib/ciSupabaseGuard.mjs and docs/ci/README.md.
import "../lib/ciSupabaseGuard.mjs";
/**
 * Post the chargebacks of lost trail fare disputes that the journal lacks (4347).
 *
 * A previous worker acknowledged such a loss without posting it, and the
 * processor will not send it again. Run this once no previous worker is left,
 * and repeat it until it exits 0. It is safe beside running workers and beside
 * another copy of itself: a loss has one journal key, so it is booked once.
 *
 * Usage (reads only, unless --apply is given):
 *   SUPABASE_URL=https://<ref>.supabase.co SUPABASE_SERVICE_ROLE_KEY=... \
 *     node --import tsx/esm src/scripts/recoverTrailChargebacks.ts --target=<ref> [--apply]
 *
 * Before anything is read: the guard above must accept the project, and the
 * operator must name it with --target, which must be the project SUPABASE_URL
 * names (src/scripts/lib/trailChargebackRecoveryCore.ts). Either refusal exits
 * 2 with no client constructed. With the strict front door this can reach only
 * the sanctioned CI project; a production run needs a separate, approved path.
 *
 * Prints counts, and the fare and reason of each loss held for a person. No
 * payer, dispute reference or amount. Exits 0 only when every recorded loss is
 * posted and none is held.
 */
import { getServiceClient } from "../lib/supabase.js";
import { paymentLedgerAdapter } from "../services/payments/bookingPayments/ledgerAdapter.js";
import { recoverTrailChargebacks } from "./lib/trailChargebackRecoveryCore.js";

try {
  process.exitCode = await recoverTrailChargebacks(
    process.argv.slice(2),
    process.env.SUPABASE_URL ?? "",
    () => {
      const client = getServiceClient();
      return client ? paymentLedgerAdapter(client) : null;
    },
    (line) => console.log(line),
  );
} catch (e) {
  // What was posted stays posted. Run it again.
  console.error(`Recovery stopped: ${e instanceof Error ? e.message : "unknown error"}`);
  process.exitCode = 1;
}
