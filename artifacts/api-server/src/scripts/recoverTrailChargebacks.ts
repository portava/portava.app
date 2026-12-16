/**
 * Post the chargebacks of lost trail fare disputes that the journal lacks (4347).
 *
 * A previous worker acknowledged such a loss without posting it, and the
 * processor will not send it again. Run this once no previous worker is left,
 * and repeat it until it exits 0. It is safe beside running workers and beside
 * another copy of itself: a loss has one journal key, so it is booked once.
 *
 * Usage (reads only, unless --apply is given):
 *   SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... node --import tsx/esm src/scripts/recoverTrailChargebacks.ts [--apply]
 *
 * Prints counts, and the fare and reason of each loss held for a person. No
 * payer, dispute reference or amount. Exits 0 only when every recorded loss is
 * posted and none is held.
 */
import { pathToFileURL } from "node:url";
import { getServiceClient } from "../lib/supabase.js";
import { paymentLedgerAdapter } from "../services/payments/bookingPayments/ledgerAdapter.js";
import type { PaymentLedgerPort } from "../services/payments/bookingPayments/ledgerPostings.js";
import { recoverFareChargebacks } from "../services/payments/trailFareAuthority.js";

export async function recoverTrailChargebacks(args: readonly string[], ledger: PaymentLedgerPort, print: (line: string) => void): Promise<number> {
  const unknown = args.filter((a) => a !== "--apply");
  if (unknown.length) {
    print(`Unknown argument ${JSON.stringify(unknown[0])}. Only --apply is accepted. Nothing was read or posted.`);
    return 2;
  }
  const apply = args.includes("--apply");
  const { held, ...counts } = await recoverFareChargebacks(ledger, apply);
  print(JSON.stringify({ mode: apply ? "apply" : "read only", ...counts, held }));
  return counts.after.owed === 0 && held.length === 0 ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const client = getServiceClient();
    if (!client) throw new Error("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required");
    process.exitCode = await recoverTrailChargebacks(process.argv.slice(2), paymentLedgerAdapter(client), (line) => console.log(line));
  } catch (e) {
    // What was posted stays posted. Run it again.
    console.error(`Recovery stopped: ${e instanceof Error ? e.message : "unknown error"}`);
    process.exitCode = 1;
  }
}
