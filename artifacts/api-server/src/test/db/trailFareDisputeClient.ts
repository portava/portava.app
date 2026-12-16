/**
 * trailFareDisputeClient — creatorPsqlClient plus the two trail fare dispute
 * functions, for the 4320/4347 database suites. Not a test file.
 *
 * The psql client casts every rpc argument to jsonb. These two take
 * (text, jsonb) and (text, integer), so they are sent with their real types, as
 * PostgREST would, in one transaction as service_role.
 *
 * Run directly, it is one recovery worker (trailFareChargebackRecovery R5): it
 * waits until argv[2] (epoch ms), runs the recovery once through the real
 * journal adapter, and prints the result as JSON.
 */
import { pathToFileURL } from "node:url";
import { exec, jsonLiteral } from "./localDb.ts";
import { creatorPsqlClient } from "./creatorLedgerPsqlClient.ts";

const base = creatorPsqlClient();
const text = (v: unknown) => (v === null || v === undefined ? "NULL" : `${jsonLiteral(v)}::jsonb#>>'{}'`);

export const trailFareDisputeClient = {
  ...base,
  async rpc(fn: string, args: Record<string, unknown>) {
    const call = fn === "trail_record_fare_dispute" ? `${text(args.provider)},${jsonLiteral(args.p)}::jsonb`
      : fn === "trail_unposted_fare_losses" ? `${text(args.after_key)},${Number(args.page)}` : null;
    if (call === null) return base.rpc(fn, args);
    try {
      const out = exec(`SET LOCAL ROLE service_role;\nSET LOCAL TimeZone TO 'UTC';\nSELECT coalesce(public.${fn}(${call})::text,'null');`, { single: true });
      return { data: JSON.parse(out.at(-1)!), error: null };
    } catch (e) { return { data: null, error: { message: String(e) } }; }
  },
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { _setTestServiceClient } = await import("../../lib/supabase.ts");
  const { recoverFareChargebacks } = await import("../../services/payments/trailFareAuthority.ts");
  const { paymentLedgerAdapter } = await import("../../services/payments/bookingPayments/ledgerAdapter.ts");
  _setTestServiceClient(trailFareDisputeClient as never);
  await new Promise((r) => setTimeout(r, Math.max(0, Number(process.argv[2] ?? 0) - Date.now())));
  console.log(JSON.stringify(await recoverFareChargebacks(paymentLedgerAdapter(trailFareDisputeClient), true)));
}
