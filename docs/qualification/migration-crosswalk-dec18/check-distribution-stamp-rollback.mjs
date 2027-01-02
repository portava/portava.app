// Disposable shared-ci only. Probe refusals in independent transactions.
// A different error (including a broken fixture) must fail the rehearsal.
export function checkDistributionStampRollback(psql, number, setup, script) {
  if (!/^BEGIN;$/m.test(script) || !/\nCOMMIT;\s*$/.test(script))
    throw new Error(`unexpected ${number} transaction boundaries`);
  const body = script.replace(/^BEGIN;$/m, '').replace(/\nCOMMIT;\s*$/, '');
  const run = (change, verify = '') => psql(`${setup}\nBEGIN;\n${change}\n${body}\n${verify}\nROLLBACK;`);
  const probes = number === '4075' ? [
    ["SET LOCAL rumazi.discovery_writers_paused='off';", 'Pause distribution writers'],
    ["SET LOCAL rumazi.before_4075='';", 'Missing or mismatched 4075'],
    ["INSERT INTO public.content_distribution_stats(item_id,underexposure_status) VALUES ('fixture','normal');", 'Keep 4075 while distribution data exists'],
    ["REVOKE EXECUTE ON FUNCTION public.increment_distribution_stats(text,text,boolean,integer,double precision) FROM service_role;", 'Unexpected 4075 writer'],
    ["COMMENT ON TYPE public.underexposure_status_enum IS 'different owner change';", 'Unexpected 4075 enum'],
  ] : [
    ["SET LOCAL rumazi.stamp_writers_paused='off';", 'Pause stamp writers'],
    ["SET LOCAL rumazi.before_4076='';", 'Missing or mismatched 4076'],
    ["UPDATE public.stamp_definitions SET name='Updated' WHERE slug='place_contributor_gold';", 'Cannot prove 4076'],
    [`SET LOCAL session_replication_role=replica;
      INSERT INTO public.user_stamps(user_id,stamp_definition_id,visibility) VALUES
        ('00000000-0000-4000-bc00-000000000076','9136899e-ac88-58ee-949c-96d80932201d','private');
      SET LOCAL session_replication_role=origin;`, 'Keep 4076 while stamp history'],
    [`SET LOCAL session_replication_role=replica;
      INSERT INTO public.stamp_award_events(user_id,stamp_definition_id,idempotency_key) VALUES
        ('00000000-0000-4000-bc00-000000000076','ca3f62df-9588-5dea-a1a9-fc587ff78a9c','4076-award');
      SET LOCAL session_replication_role=origin;`, 'Keep 4076 while stamp history'],
    [`SET LOCAL session_replication_role=replica;
      INSERT INTO public.stamp_progress(user_id,stamp_definition_id) VALUES
        ('00000000-0000-4000-bc00-000000000076','78961566-4fac-5089-b986-2fdf9ac5449c');
      SET LOCAL session_replication_role=origin;`, 'Keep 4076 while stamp history'],
  ];
  for (const [change, reason] of probes) {
    try { run(change); }
    catch (e) { if (e.message.includes(reason)) continue; throw e; }
    throw new Error(`${number} failed to refuse: ${reason}`);
  }
  if (number === '4076') {
    // Simulate a target that already owned bronze before the seed ran.
    run(`SELECT set_config('rumazi.before_4076', jsonb_set(current_setting('rumazi.before_4076')::jsonb,
        '{existing,place_contributor_bronze}',to_jsonb(id))::text,true)
        FROM public.stamp_definitions WHERE slug='place_contributor_bronze';
        UPDATE public.stamp_definitions SET name='Earlier bronze' WHERE slug='place_contributor_bronze';`,
      `DO $$ BEGIN
        IF NOT EXISTS (SELECT FROM public.stamp_definitions WHERE slug='place_contributor_bronze' AND name='Earlier bronze')
          OR EXISTS (SELECT FROM public.stamp_definitions WHERE slug IN ('place_contributor_silver','place_contributor_gold'))
        THEN RAISE EXCEPTION '4076 did not preserve exactly the prior tier'; END IF;
      END $$;`);
  }
  console.log(`${number}: ${probes.length} rollback refusal checks passed`);
}
