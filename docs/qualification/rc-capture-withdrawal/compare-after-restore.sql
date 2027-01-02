-- Read only. After a backup was restored (DRAIN.md, "Money returned by hand"), run it on the damaged and on the restored database
-- and compare the two outputs:
--   psql -XqAt -v ON_ERROR_STOP=1 "$DAMAGED"  -f compare-after-restore.sql > damaged.txt
--   psql -XqAt -v ON_ERROR_STOP=1 "$RESTORED" -f compare-after-restore.sql > restored.txt
--   diff damaged.txt restored.txt
-- One line for every value of every row: table, key of the row, column, checksum of the value. The values themselves are not printed.
-- It fails without 4395, on purpose: install 4395 on the restored database first.
BEGIN TRANSACTION READ ONLY;
SET LOCAL TimeZone = 'UTC';
SELECT r.name, r.key::text, v.key AS field, md5(v.value::text) AS checksum
 FROM (
  SELECT 'trail_fare_bookings' AS name, jsonb_build_array(b.issuer, b.booking) AS key, to_jsonb(b) AS body FROM public.trail_fare_bookings b
  UNION ALL SELECT 'trail_fare_instructions', jsonb_build_array(i.id), to_jsonb(i) FROM public.trail_fare_instructions i
  UNION ALL SELECT 'trail_fare_intent_links', jsonb_build_array(l.instruction), to_jsonb(l) FROM public.trail_fare_intent_links l
  UNION ALL SELECT 'trail_fare_observations', jsonb_build_array(o.instruction, o.provider_time, o.refunded, o.captured, o.state_rank, o.capturable, o.state), to_jsonb(o)
   FROM public.trail_fare_observations o
  UNION ALL SELECT 'trail_fare_disputes', jsonb_build_array(d.instruction, d.processor, d.dispute, d.provider_time, d.state_rank, d.state, d.amount_minor, d.currency), to_jsonb(d)
   FROM public.trail_fare_disputes d
  UNION ALL SELECT 'trail_fare_credit_requests', jsonb_build_array(c.instruction, c.credit), to_jsonb(c) FROM public.trail_fare_credit_requests c
  UNION ALL SELECT 'trail_fare_outside_returns', jsonb_build_array(e.instruction, e.id), to_jsonb(e) FROM public.trail_fare_outside_returns e
  -- A movement without its journal entry shows as a difference too.
  UNION ALL SELECT 'trail_posted_fare_movements', jsonb_build_array(m.instruction, m.operation), to_jsonb(m) || jsonb_build_object('in_journal',
    EXISTS (SELECT FROM public.payment_transactions t WHERE t.scope = 'trail_fare' AND t.idempotency_key = m.journal_key)) FROM public.trail_posted_fare_movements m
 ) r, LATERAL jsonb_each(r.body) v
 ORDER BY r.name COLLATE "C", r.key::text COLLATE "C", v.key COLLATE "C";
COMMIT;
