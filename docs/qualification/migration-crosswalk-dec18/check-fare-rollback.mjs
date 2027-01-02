// Exercise the exact 4320 script on the disposable replay just before it runs.
// Keep the refusal probes in a transaction even if a guard regresses.
export function checkFareRollback(psql, script) {
  if (!/^BEGIN;$/m.test(script) || !/\nCOMMIT;\s*$/.test(script))
    throw new Error('unexpected 4320 transaction boundaries');
  const rollback = script.replace(/\nCOMMIT;\s*$/, '\nROLLBACK;');
  const probes = [
    ["SET LOCAL rumazi.fare_writers_paused='off';", 'Pause fare writers'],
    ["UPDATE public.schema_migration_ledger SET checksum=repeat('0',64) WHERE filename='4320_trail_fare_disputes.sql';", 'Missing or changed 4320'],
    ["REVOKE EXECUTE ON FUNCTION public.trail_record_fare_dispute(text,jsonb) FROM service_role;", 'Unexpected 4320 function'],
    ["ALTER FUNCTION public.trail_record_fare_dispute(text,jsonb) SET work_mem='8MB';", 'Unexpected 4320 function'],
    ["INSERT INTO public.schema_migration_ledger(filename, checksum, applied_by) VALUES ('4347_trail_fare_chargeback_recovery.sql',repeat('0',64),'ci');", 'Undo 4385 and 4347'],
    [`SET LOCAL session_replication_role=replica;
      INSERT INTO public.trail_fare_intent_links(instruction,processor,intent,charge_model)
        VALUES ('00000000-0000-4000-bc00-000000000032','fixture','intent','platform');
      SET LOCAL session_replication_role=origin;`, 'Keep 4320 while any fare disputes'],
    // Stand in for a linked dispute without fabricating the whole payment chain.
    [`SET LOCAL session_replication_role=replica;
      INSERT INTO public.trail_fare_disputes VALUES
        ('00000000-0000-4000-bc00-000000000032','fixture','dispute',now(),2,'lost',100,'USD');
      SET LOCAL session_replication_role=origin;`, 'Keep 4320 while any fare disputes'],
  ];
  for (const [setup, reason] of probes) {
    try {
      psql(rollback.replace('BEGIN;', `BEGIN;\nSET LOCAL rumazi.fare_writers_paused='on';\n${setup}`));
    } catch (e) {
      if (e.message.includes(reason)) continue;
      throw e;
    }
    throw new Error(`4320 failed to refuse: ${reason}`);
  }
  console.log(`4320: ${probes.length} rollback refusal checks passed`);
}
